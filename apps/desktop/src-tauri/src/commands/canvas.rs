use crate::commands::attachments::{
    insert_attachment, is_safe_component, persist_attachment, resolve_attachment,
};
use crate::commands::objects::{fetch_one, insert_object, now_ms, row_to_object, COLS};
use crate::commands::tags::with_tags;
use crate::models::{
    Canvas, CanvasBox, CanvasCrumb, CanvasObject, CanvasPreview, Collection,
    CollectionSummary, CustomCanvasView, FolderOverview, NewObject, ObjectWithTags, TagCount,
    TypeCount,
};
use crate::sync::config;
use crate::vault::AppState;
use rusqlite::{named_params, params, Connection, OptionalExtension, Row};
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::State;
use uuid::Uuid;

// Backfill grid geometry (D2). Column count stays Inbox-specific (v0.15.3: keeping
// each caller's column count as-is — only the cell/pad/header metrics are shared);
// cell pitch now comes from `sync::config`, the single source of truth.
const GRID_COLS: i64 = 6;
const GRID_X0: f64 = 100.0;
const GRID_Y0: f64 = 100.0;

// v0.19.4 spawn geometry. Mirrors `src/lib/spawn.ts` — a card's real height varies
// and the true one is only known after layout, so both sides share one generous
// assumption. Keep these in step with that file.
const SPAWN_CARD_W: f64 = 240.0;
const SPAWN_CARD_H: f64 = 160.0;
const SPAWN_GAP: f64 = 16.0;
const SPAWN_MAX_RING: i64 = 12;

/// Grid offsets making up ring `r` of a square spiral, nearest-first.
fn spawn_ring(r: i64) -> Vec<(i64, i64)> {
    if r == 0 {
        return vec![(0, 0)];
    }
    let mut cells: Vec<(i64, i64)> = Vec::new();
    for dx in -r..=r {
        for dy in -r..=r {
            if dx.abs().max(dy.abs()) == r {
                cells.push((dx, dy));
            }
        }
    }
    // Straight up/down/left/right before the diagonals, so one occupied slot pushes
    // the card one step sideways rather than off on a diagonal.
    cells.sort_by_key(|(dx, dy)| dx * dx + dy * dy);
    cells
}

/// The nearest point to `desired`, on a card-sized grid, that no card in `occupied`
/// overlaps and no rectangle in `blocked` covers. Returns `desired` when nothing is
/// in the way — and also when the search area is somehow full, where not hanging
/// matters more than a perfect answer.
///
/// v0.20.4 added `blocked`, which is always Collection **box** bounds. A spawn that
/// ignores them can drop a card inside a box it is not a member of — the card then
/// *reads* as filed (it is drawn inside the frame) while `primary_collection_id` is
/// still NULL, and nothing on either screen explains the difference. Note that the
/// UI's mirror of this spiral (`lib/spawn.ts`) deliberately has no such list: a card
/// created on the Board lands where the user aimed, and `fileIfInsideBox` makes the
/// appearance true (v0.15.3). This function serves the placements nobody aimed — a
/// phone push, and a create made from a screen with no canvas in front of it.
pub(crate) fn free_spot_avoiding(
    desired: (f64, f64),
    occupied: &[(f64, f64)],
    blocked: &[(f64, f64, f64, f64)],
) -> (f64, f64) {
    let (step_x, step_y) = (SPAWN_CARD_W + SPAWN_GAP, SPAWN_CARD_H + SPAWN_GAP);
    for r in 0..=SPAWN_MAX_RING {
        for (dx, dy) in spawn_ring(r) {
            let x = desired.0 + dx as f64 * step_x;
            let y = desired.1 + dy as f64 * step_y;
            if spot_is_free((x, y), occupied, blocked) {
                return (x, y);
            }
        }
    }
    desired
}

/// Every card position on `canvas_id`, and every Collection box drawn on it.
///
/// Boxes are Inbox-only (D14), which is what the `inbox_id` check encodes: a Custom
/// Canvas gets an empty box list, not the Inbox's boxes. That one line is the thing
/// to change if a box ever reaches a second canvas.
fn canvas_occupancy(
    conn: &Connection,
    canvas_id: &str,
) -> rusqlite::Result<(Vec<(f64, f64)>, Vec<(f64, f64, f64, f64)>)> {
    let cards: Vec<(f64, f64)> = {
        let mut stmt = conn.prepare(
            "SELECT canvas_x, canvas_y FROM objects \
             WHERE canvas_id = ?1 AND deleted_at IS NULL \
             AND canvas_x IS NOT NULL AND canvas_y IS NOT NULL",
        )?;
        let rows = stmt.query_map([canvas_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let boxes: Vec<(f64, f64, f64, f64)> = if inbox_id(conn)?.as_deref() == Some(canvas_id) {
        let mut stmt = conn.prepare(
            "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections \
             WHERE canvas_box_x IS NOT NULL AND canvas_box_y IS NOT NULL \
             AND canvas_box_w IS NOT NULL AND canvas_box_h IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        Vec::new()
    };
    Ok((cards, boxes))
}

/// v0.20.4: where a card lands when **no viewport chose the spot** — a Capture Stream
/// push from the phone, or a create made from a screen that isn't a Canvas.
///
/// Both used to start from the fixed `GRID_X0/GRID_Y0`, i.e. the canvas's top-left
/// corner. That is only "where the work is" on a Vault's first day: a canvas grows
/// downward and sideways as boxes are added and cards are dragged, so on a Vault a
/// few weeks old every phone capture arrived hundreds of pixels above and left of
/// everything the user could see — reliably off-screen, and reliably nowhere near
/// what they were doing.
///
/// The anchor is a **fresh row under the existing content**: left-aligned with it, one
/// card-height clear of its bottom edge. Arrivals therefore group together, in the one
/// place on the canvas that is guaranteed empty, adjacent to the work rather than on
/// top of it — and `fit_view` on arrival (v0.19.8) frames them with everything else.
/// An empty canvas keeps `GRID_X0/GRID_Y0`, which is what it always meant.
/// Pure half, so the rule is testable without a Vault and so callers that have
/// already read the canvas don't read it twice.
pub(crate) fn spawn_anchor_of(
    cards: &[(f64, f64)],
    boxes: &[(f64, f64, f64, f64)],
) -> (f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for (x, y) in cards {
        min_x = min_x.min(*x);
        max_y = max_y.max(y + SPAWN_CARD_H);
    }
    for (x, y, _, h) in boxes {
        min_x = min_x.min(*x);
        max_y = max_y.max(y + h);
    }
    if !min_x.is_finite() || !max_y.is_finite() {
        return (GRID_X0, GRID_Y0);
    }
    (min_x, max_y + SPAWN_CARD_H)
}

/// v0.31.1: where the next unaimed arrival goes, given everything already there.
///
/// `spawn_anchor_of` alone put each arrival one row under the content, and the
/// previous arrival *is* the bottom of the content, so one-at-a-time arrivals (every
/// phone push, every Ctrl+N from the Notes screen) stacked into a column, each a row
/// lower than the last and soon far out of frame. Now the lowest row of cards is
/// filled first, left to right from the content's left edge, `GRID_COLS` wide — but
/// only when that row sits clear below every box, so an arrival never lands among the
/// boxes. A full row starts the next one directly under it. With no such row, the
/// anchor rule stands.
pub(crate) fn arrival_spot(cards: &[(f64, f64)], boxes: &[(f64, f64, f64, f64)]) -> (f64, f64) {
    let lowest = cards.iter().map(|c| c.1).fold(f64::NEG_INFINITY, f64::max);
    let box_bottom = boxes.iter().map(|b| b.1 + b.3).fold(f64::NEG_INFINITY, f64::max);
    if lowest.is_finite() && lowest >= box_bottom {
        let left = cards
            .iter()
            .map(|c| c.0)
            .chain(boxes.iter().map(|b| b.0))
            .fold(f64::INFINITY, f64::min);
        for col in 0..GRID_COLS {
            let x = left + col as f64 * config::CELL_W;
            if spot_is_free((x, lowest), cards, boxes) {
                return (x, lowest);
            }
        }
        return free_spot_avoiding((left, lowest + config::CELL_H), cards, boxes);
    }
    free_spot_avoiding(spawn_anchor_of(cards, boxes), cards, boxes)
}

/// No card overlaps a card-sized rect at `p`, and no box covers it.
fn spot_is_free(p: (f64, f64), occupied: &[(f64, f64)], blocked: &[(f64, f64, f64, f64)]) -> bool {
    !occupied
        .iter()
        .any(|o| (o.0 - p.0).abs() < SPAWN_CARD_W && (o.1 - p.1).abs() < SPAWN_CARD_H)
        && !blocked.iter().any(|(bx, by, bw, bh)| {
            p.0 < bx + bw && p.0 + SPAWN_CARD_W > *bx && p.1 < by + bh && p.1 + SPAWN_CARD_H > *by
        })
}

/// The spot one new card should take on `canvas_id`, with nothing to aim at.
/// `arrival_spot` picks it (v0.31.1).
pub(crate) fn next_spawn_spot_core(
    conn: &Connection,
    canvas_id: &str,
) -> rusqlite::Result<(f64, f64)> {
    let (cards, boxes) = canvas_occupancy(conn, canvas_id)?;
    Ok(arrival_spot(&cards, &boxes))
}

/// Idempotent: ensure an `inbox` canvas exists and every canvas-less Object is laid
/// out on it in a grid (D2), each in a slot no existing card occupies. Returns the
/// inbox id.
pub(crate) fn ensure_inbox(conn: &Connection) -> rusqlite::Result<String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM canvases WHERE kind = 'inbox' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;

    let inbox_id = match existing {
        Some(id) => id,
        None => {
            let id = Uuid::now_v7().to_string();
            conn.execute(
                "INSERT INTO canvases (id, kind, name, created_at) VALUES (?1, 'inbox', 'Inbox', ?2)",
                params![id, now_ms()],
            )?;
            id
        }
    };

    // Backfill only rows still NULL — naturally one-shot.
    let ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM objects WHERE canvas_id IS NULL AND deleted_at IS NULL ORDER BY created_at",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    // v0.19.4: the grid index restarts at 0 on every call, so without this the
    // second batch of canvas-less Objects lands on the same slot again — exactly on
    // top of the first batch. That is the phone's normal case: each push is its own
    // `ensure_inbox` run, so every synced memo/note stacked on the previous one.
    // Same fix as the UI's `lib/spawn.ts` (v0.18.3), and deliberately the same
    // geometry: the grid slot is only the *desired* point, and the spiral walks out
    // from it to a slot nothing already occupies. v0.20.4 adds the box rects to what
    // "occupied" means — see `free_spot_avoiding`.
    let (mut occupied, blocked) = canvas_occupancy(conn, &inbox_id)?;

    // v0.20.4: the grid's origin is the spawn anchor, not the canvas's top-left corner.
    // The corner is only where the work is on day one — see that function for why a
    // phone capture kept landing off-screen on any Vault older than that.
    //
    // v0.31.1: each card asks `arrival_spot`, which fills the bottom row before
    // starting a new one. The anchor used to be read once per call so a batch formed a
    // row, but the phone pushes one Object per call, so its captures formed a column.
    for id in &ids {
        let (x, y) = arrival_spot(&occupied, &blocked);
        occupied.push((x, y));
        conn.execute(
            "UPDATE objects SET canvas_id = ?1, canvas_x = ?2, canvas_y = ?3 WHERE id = ?4",
            params![inbox_id, x, y, id],
        )?;
    }

    Ok(inbox_id)
}

/// v0.17 §7.2: the Inbox's canvas id, or `None` if no Inbox row exists yet.
///
/// A plain SELECT with **no side effects** — unlike `ensure_inbox`, which creates
/// the row and backfills every canvas-less Object into a grid slot. The geometry
/// helpers below need to *ask* which canvas is the Inbox without provoking a write
/// (they run inside other people's transactions, on paths that may legitimately
/// have no Inbox at all — e.g. an early unit test, or a Vault mid-first-boot).
pub(crate) fn inbox_id(conn: &Connection) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT id FROM canvases WHERE kind = 'inbox' LIMIT 1",
        [],
        |r| r.get(0),
    )
    .optional()
}

/// v0.17 §7.2: is this Object subject to **Inbox** geometry?
///
/// Deliberately permissive: `true` unless the Object *demonstrably* lives on some
/// other Canvas. A NULL `canvas_id` (created via the Notes editor, not yet
/// backfilled by `ensure_inbox`), an unknown id, or a Vault with no Inbox row yet
/// all answer `true` — those are exactly the states that behaved as "Inbox" before
/// this function existed, and box geometry must not change behaviour for them.
/// Only a Custom Canvas child (`canvas_id` = a `kind='custom'` canvas) answers
/// `false`.
pub(crate) fn is_on_inbox(conn: &Connection, object_id: &str) -> rusqlite::Result<bool> {
    let Some(inbox) = inbox_id(conn)? else { return Ok(true) };
    let canvas: Option<Option<String>> = conn
        .query_row("SELECT canvas_id FROM objects WHERE id = ?1", [object_id], |r| r.get(0))
        .optional()?;
    Ok(match canvas {
        Some(Some(cid)) => cid == inbox,
        Some(None) => true, // canvas-less ⇒ Inbox-bound at the next backfill
        None => true,       // unknown id ⇒ nothing to scope, behave as before
    })
}

fn row_to_canvas(row: &Row) -> rusqlite::Result<Canvas> {
    Ok(Canvas {
        id: row.get(0)?,
        kind: row.get(1)?,
        name: row.get(2)?,
        scene_json: row.get(3)?,
        created_at: row.get(4)?,
    })
}

/// The column list every `row_to_collection` caller must select, in order. The
/// helper reads by **index**, so a caller that spells its own list and forgets a
/// column fails at runtime with `InvalidColumnIndex`, not at compile time —
/// v0.20 added a tenth column and this constant exists so there is one place to
/// add the eleventh.
const COLLECTION_COLS: &str = "id, name, created_by, created_at, canvas_box_x, canvas_box_y, \
     canvas_box_w, canvas_box_h, suggest_tags, quick_open_rank, layout_locked, part_of";

fn row_to_collection(row: &Row) -> rusqlite::Result<Collection> {
    let x: Option<f64> = row.get(4)?;
    let y: Option<f64> = row.get(5)?;
    let w: Option<f64> = row.get(6)?;
    let h: Option<f64> = row.get(7)?;
    let canvas_box = match (x, y, w, h) {
        (Some(x), Some(y), Some(w), Some(h)) => Some(CanvasBox { x, y, w, h }),
        _ => None,
    };
    Ok(Collection {
        id: row.get(0)?,
        name: row.get(1)?,
        created_by: row.get(2)?,
        created_at: row.get(3)?,
        canvas_box,
        suggest_tags: row.get::<_, i64>(8)? != 0,
        quick_open_rank: row.get(9)?,
        layout_locked: row.get::<_, i64>(10)? != 0,
        part_of: row.get(11)?,
    })
}

macro_rules! conn {
    ($state:expr, $c:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $c = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

#[tauri::command]
pub fn get_inbox(state: State<AppState>) -> Result<Canvas, String> {
    conn!(state, c => {
        let id = ensure_inbox(c).map_err(|e| e.to_string())?;
        c.query_row(
            "SELECT id, kind, name, scene_json, created_at FROM canvases WHERE id = ?1",
            [&id],
            row_to_canvas,
        )
        .map_err(|e| e.to_string())
    })
}

/// v0.20.4: where the UI should put a card it is about to create on `canvas_id`,
/// when no viewport picked the spot (`App.tsx`'s global create/paste, `Notes.tsx`).
///
/// Deliberately the same function the phone's own arrivals go through, rather than a
/// second implementation in TypeScript: `lib/spawn.ts` and this file already carry
/// two copies of the spiral, kept in step by a comment, and the anchor rule is the
/// part with real Vault state in it (every card, every box). A Canvas screen does
/// **not** call this — it has a viewport, and `useSpawnPoint` is the better answer
/// there.
#[tauri::command]
pub fn next_spawn_spot(state: State<AppState>, canvas_id: String) -> Result<(f64, f64), String> {
    conn!(state, c => {
        next_spawn_spot_core(c, &canvas_id).map_err(|e| e.to_string())
    })
}

pub(crate) fn list_canvas_objects_core(
    conn: &Connection,
    vault: &std::path::Path,
    canvas_id: &str,
) -> Result<Vec<CanvasObject>, String> {
    let sql = format!(
        // v0.39: a drawing's picture and photos (migration 0026) are not its card's
        // attachment; a drawing card draws itself from `content`, as it always has.
        "SELECT {COLS}, (SELECT file_path FROM attachments a WHERE a.object_id = objects.id \
         AND a.rendered_from IS NULL AND a.drawing_file_id IS NULL \
         ORDER BY a.created_at LIMIT 1) AS attachment_path \
         FROM objects WHERE canvas_id = ?1 AND deleted_at IS NULL"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([canvas_id], |row| {
            // By NAME, not index: this was `row.get(17)` — correct when COLS had 17
            // columns, silently wrong the day v0.13 appended `content_format` (COLS
            // grew to 18, index 17 became content_format, and every image card's
            // attachmentPath turned into the literal string "tiptap" → asset 403).
            let rel: Option<String> = row.get("attachment_path")?;
            Ok((row_to_object(row)?, rel))
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for r in rows {
        let (object, rel) = r.map_err(|e| e.to_string())?;
        out.push(CanvasObject {
            object,
            attachment_path: rel.map(|s| resolve_attachment(vault, &s)),
        });
    }

    // v0.17: attach `object_ext_task` for `task` rows. `row_to_object` always
    // leaves `ext_task` None (v0.15 Part A2 — only the sync-pull payload populated
    // it), which meant a Custom Canvas todo card rendered its checkbox from a field
    // that could never be anything but None: ticking it wrote `status='done'` to the
    // DB and the card still drew unticked, on this render and after every relaunch.
    // Batched via the same helper `list_since_core` uses, so this stays one extra
    // query for the whole canvas rather than one per card.
    let task_ids: Vec<String> = out
        .iter()
        .filter(|c| c.object.r#type == "task")
        .map(|c| c.object.id.clone())
        .collect();
    if !task_ids.is_empty() {
        let mut exts = crate::commands::objects::ext_tasks_for_objects(conn, &task_ids)
            .map_err(|e| e.to_string())?;
        for c in &mut out {
            if c.object.r#type == "task" {
                c.object.ext_task = exts.remove(&c.object.id);
            }
        }
    }

    // v0.18.2: same treatment for a link's comment — `BookmarkCard` renders it, so
    // it has to be populated on the path that feeds the cards, not just the sync
    // pull. This is the identical shape as the task block above, and for the
    // identical reason (see its comment).
    let bookmark_ids: Vec<String> = out
        .iter()
        .filter(|c| c.object.r#type == "bookmark" || c.object.r#type == "website")
        .map(|c| c.object.id.clone())
        .collect();
    if !bookmark_ids.is_empty() {
        let mut exts = crate::commands::objects::ext_bookmarks_for_objects(conn, &bookmark_ids)
            .map_err(|e| e.to_string())?;
        for c in &mut out {
            if c.object.r#type == "bookmark" || c.object.r#type == "website" {
                c.object.ext_bookmark = exts.remove(&c.object.id);
            }
        }
    }

    Ok(out)
}

#[tauri::command]
pub fn list_canvas_objects(
    state: State<AppState>,
    canvas_id: String,
) -> Result<Vec<CanvasObject>, String> {
    let vault = state
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let c = guard.as_ref().ok_or("vault not initialized")?;
    list_canvas_objects_core(c, &vault, &canvas_id)
}

/// v0.10 D11: shared by the desktop IPC command and `GET /collections`.
pub(crate) fn list_collections_core(conn: &Connection) -> Result<Vec<Collection>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT {COLLECTION_COLS} FROM collections"))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_collection)
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_collections(state: State<AppState>) -> Result<Vec<Collection>, String> {
    conn!(state, c => { list_collections_core(c) })
}

/// Position-only fast path: does NOT bump `modified_at` (§5.3 — spatial rearrangement
/// is not a content edit; must not spam the sync cursor or re-trigger embed jobs).
#[tauri::command]
pub fn update_object_position(
    state: State<AppState>,
    id: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    conn!(state, c => {
        c.execute(
            "UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3",
            params![x, y, id],
        )
        .map_err(|e| e.to_string())?;

        // v0.19.1: a drag makes NO claim about layout. It used to mark the card
        // "placed" if it landed inside its own box, which meant one ordinary drag
        // silently froze a card forever - rejected by the user, and rightly.
        //
        // What a drag still does is enlarge the box if the card now sticks out of it:
        // grow-only, so nothing else on the board moves as a side effect of you moving
        // one card. The next membership change (or a pin) re-flows the grid, which is
        // when an unpinned card returns to its slot.
        let member_of: Option<String> = c
            .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [&id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        if let Some(cid) = member_of {
            ensure_box_fits(c, &cid)?;
        }
        Ok(())
    })
}

#[tauri::command]
pub fn save_canvas_scene(
    state: State<AppState>,
    canvas_id: String,
    scene_json: String,
) -> Result<(), String> {
    conn!(state, c => {
        c.execute(
            "UPDATE canvases SET scene_json = ?1 WHERE id = ?2",
            params![scene_json, canvas_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn create_collection(
    state: State<AppState>,
    name: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<Collection, String> {
    conn!(state, c => {
        let id = Uuid::now_v7().to_string();
        c.execute(
            "INSERT INTO collections (id, name, created_by, created_at, \
             canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
             VALUES (?1, ?2, 'user', ?3, ?4, ?5, ?6, ?7)",
            params![id, name, now_ms(), x, y, w, h],
        )
        .map_err(|e| e.to_string())?;
        c.query_row(
            &format!("SELECT {COLLECTION_COLS} FROM collections WHERE id = ?1"),
            [&id],
            row_to_collection,
        )
        .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn update_collection_bounds(
    state: State<AppState>,
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    conn!(state, c => { update_collection_bounds_core(c, &id, x, y, w, h) })
}

/// v0.24.9: **moving a box moves what is in it.**
///
/// A box and its members are separate rows in absolute canvas coordinates, and until
/// now only the box's row moved - so dragging a box slid the frame off its own cards
/// and left them behind on the canvas, still filed to it. The next layout pass tidied
/// them back, which made it look like a rendering glitch rather than the data change
/// it was; on a locked box (or one holding pinned cards) there is no next pass and they
/// simply stayed behind.
///
/// So a corner move translates every member by the same delta. Three properties matter:
///
///   * It is **one transaction** with the bounds write. A partial translate is a box
///     that has moved half its contents, and nothing would ever repair it.
///   * It moves **every** member, held or flowing alike. A pinned card claims its spot
///     *inside the box* (ADR-0023), not a spot on the canvas - carrying the box out
///     from under it would break exactly the arrangement pinning exists to protect.
///   * It is **Inbox-scoped**, via the same `box_members` predicate layout uses. A
///     Custom Canvas child with a Primary Collection here lives at its own board's
///     coordinates and must not be dragged around by a box on another canvas (D14).
///
/// A pure resize (same corner) translates nothing, so the drag handles are unaffected.
pub(crate) fn update_collection_bounds_core(
    conn: &Connection,
    id: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    let before = box_bounds(conn, id)?;
    let (dx, dy) = match before {
        Some((bx, by, _, _)) => (x - bx, y - by),
        None => (0.0, 0.0),
    };

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE collections SET canvas_box_x = ?1, canvas_box_y = ?2, \
         canvas_box_w = ?3, canvas_box_h = ?4 WHERE id = ?5",
        params![x, y, w, h, id],
    )
    .map_err(|e| e.to_string())?;

    if dx != 0.0 || dy != 0.0 {
        carry_members(&tx, id, dx, dy)?;
        // v0.46: and the boxes inside it, with theirs.
        for part in parts_of(&tx, id)? {
            carry_box(&tx, &part, dx, dy)?;
        }
    }
    // A part belongs inside its box: dropped anywhere else, it goes back to its place there.
    if let Some(whole) = whole_of(&tx, id)? {
        layout_box(&tx, &whole)?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// The boxes inside this one, oldest first.
fn parts_of(conn: &Connection, id: &str) -> Result<Vec<String>, String> {
    conn.prepare("SELECT id FROM collections WHERE part_of = ?1 ORDER BY id")
        .and_then(|mut s| s.query_map([id], |r| r.get(0))?.collect())
        .map_err(|e| e.to_string())
}

/// The box this one is inside, if it is.
fn whole_of(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT part_of FROM collections WHERE id = ?1", [id], |r| r.get(0))
        .optional()
        .map(Option::flatten)
        .map_err(|e| e.to_string())
}

fn carry_members(conn: &Connection, id: &str, dx: f64, dy: f64) -> Result<(), String> {
    let inbox = inbox_id(conn).map_err(|e| e.to_string())?;
    for m in box_members(conn, id, &inbox)? {
        // A member with no position yet is not on the canvas to be carried.
        let (Some(mx), Some(my)) = (m.x, m.y) else { continue };
        conn.execute(
            "UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3",
            params![mx + dx, my + dy, m.id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn carry_box(conn: &Connection, id: &str, dx: f64, dy: f64) -> Result<(), String> {
    conn.execute(
        "UPDATE collections SET canvas_box_x = canvas_box_x + ?1, canvas_box_y = canvas_box_y + ?2 WHERE id = ?3",
        params![dx, dy, id],
    )
    .map_err(|e| e.to_string())?;
    carry_members(conn, id, dx, dy)
}

/// v0.24.9: the "Re-layout" item on a box's right-click menu — arrange this box now,
/// lock or no lock. The manual counterpart to the automatic pass, and the way back
/// from an arrangement you locked and then stopped liking.
#[tauri::command]
pub fn relayout_collection(state: State<AppState>, id: String) -> Result<(), String> {
    conn!(state, c => { layout_box_core(c, &id) })
}

/// v0.24.9: the "Lock arrangement" toggle on a box's right-click menu.
///
/// Locking does **not** tidy the box first and does not untidy it — it freezes what is
/// there. Re-layout is a separate item precisely so "arrange it once" and "keep it
/// arranged" stay two decisions; a lock that laid the box out on its way in would make
/// the last arrangement before locking unreachable.
#[tauri::command]
pub fn set_collection_layout_locked(
    state: State<AppState>,
    id: String,
    locked: bool,
) -> Result<(), String> {
    conn!(state, c => {
        c.execute(
            "UPDATE collections SET layout_locked = ?1 WHERE id = ?2",
            params![i64::from(locked), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// v0.24.7: lay every box in the Vault out once. Returns how many it touched.
///
/// Called from `db::open` on the first launch after the card-height correction, and
/// nowhere else — `layout_box` runs on membership changes, not on read, so without
/// this every box in an existing Vault would keep the old engine's height until the
/// user happened to file something into it.
///
/// It goes through `layout_box`, not `layout_box_core`, so a box the user has locked is
/// left alone even by the upgrade. Nothing is locked on the launch this first runs
/// (0016 defaults the column to 0), which makes the distinction free today and correct
/// if this is ever reached for again.
pub(crate) fn relayout_all_boxes(conn: &Connection) -> Result<usize, String> {
    let ids: Vec<String> = conn
        .prepare("SELECT id FROM collections WHERE canvas_box_w IS NOT NULL")
        .and_then(|mut s| {
            s.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|e| e.to_string())?;
    for id in &ids {
        layout_box(conn, id)?;
    }
    Ok(ids.len())
}

#[tauri::command]
pub fn rename_collection(state: State<AppState>, id: String, name: String) -> Result<(), String> {
    conn!(state, c => { rename_collection_core(c, &id, &name) })
}

/// v0.46: the parts of a project carry its name in front of their own, so they follow it.
pub(crate) fn rename_collection_core(conn: &Connection, id: &str, name: &str) -> Result<(), String> {
    let sep = crate::sync::parts::PART_SEPARATOR;
    conn.execute(
        "UPDATE collections SET name = ?1 || substr(name, (SELECT length(p.name) FROM collections p WHERE p.id = ?2) + 1) \
         WHERE part_of = ?2 AND substr(name, 1, (SELECT length(p.name) + ?4 FROM collections p WHERE p.id = ?2)) \
           = (SELECT p.name || ?3 FROM collections p WHERE p.id = ?2)",
        params![name, id, sep, sep.chars().count() as i64],
    )
    .and_then(|_| conn.execute("UPDATE collections SET name = ?1 WHERE id = ?2", params![name, id]))
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// v0.19.4 (ADR-0024): the per-Collection half of the tag-suggestion switch.
///
/// Silences Sync's tag proposals for Objects filed into this Collection without
/// touching the Vault-wide setting — one busy box shouldn't force a global choice.
/// ANDed with `VaultConfig.suggest_tags_for_filed`; both must be on.
#[tauri::command]
pub fn set_collection_suggest_tags(
    state: State<AppState>,
    id: String,
    suggest: bool,
) -> Result<(), String> {
    conn!(state, c => {
        c.execute(
            "UPDATE collections SET suggest_tags = ?1 WHERE id = ?2",
            params![i64::from(suggest), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// v0.19.1: the footprint a box reserves for one card of this type.
///
/// A card's real height is content-driven and only knowable after layout, which is a
/// frame too late for a server-side layout pass. A single flat number (the old 200px
/// `CELL_H`) is the crude answer and it is what made boxes look empty: a note card is
/// ~110px tall, so every row wasted ~90px. Branching on the Object Type gets most of
/// the way there for free, because the type is already in the row being laid out.
///
/// **v0.24.7: these are now upper bounds derived from the CSS, not estimates.**
/// v0.19.1's numbers were picked by eye and rounded toward the cards, so the tall types
/// were *under*-stated — an image card is `max-height: 260` of picture plus a 27px type
/// row, and it was budgeted 250. The box's own height comes from these figures
/// (`layout_box`'s row cursor and `measure_members` both), so a low estimate does not
/// merely overlap the row below: it makes the box itself too short, and the last row
/// hangs out of the bottom. That is what "cards flow out of their boxes" was.
///
/// Every card element is `max-height`-capped or line-clamped, so an exact ceiling
/// exists for each type; the arithmetic and its ~1.35x `normal` line-height allowance
/// live with the constants in `sync/config.rs`. Over-estimating costs a gap;
/// under-estimating clips. **Each arm cites the file that draws it — change that file
/// and change this.**
fn nominal_card_h(kind: &str) -> f64 {
    config::KIND_ROW_H
        + match kind {
            // object-card.css: `img.card-image` is `max-height: 260`, `object-fit:
            // cover` at the card's fixed 240 width — so any source at least as tall as
            // it is wide renders the full 260. An image card draws nothing else.
            "image" => 260.0,
            // BookmarkCard.tsx: a 120px thumbnail, `py-2.5`, the 2-line title, the host
            // line, then the user's remark clamped to 3 lines at 12px/1.45 (v0.18.2).
            "bookmark" => 120.0 + 20.0 + 37.0 + 20.0 + 61.0,
            // CanvasCardBody.tsx: the title row, a `max-height: 160` cover image, and
            // its own `n items` footer — which is on top of the type row, not instead
            // of it, because `body` only replaces a card's middle (ObjectCard.tsx).
            "custom_canvas" => 37.0 + 160.0 + 26.0,
            // object-card.css: `.card-drawing` is a fixed 150px box.
            "canvas_drawing" => 150.0,
            // The only type `snippetFor` returns text for.
            "note" => config::BODY_TITLE_H + config::BODY_SNIPPET_H,
            // pdf, video, voice_memo, task, contact, idea, project, website,
            // code_snippet, research_paper, and anything a later ADR-0004 revision
            // adds: `.card-body` renders their title and nothing else.
            _ => config::BODY_TITLE_H,
        }
}

/// A Collection's box bounds, or `None` when it has no box yet (any of the four
/// columns NULL - `materialize`'s new-box branch owns initial sizing).
pub(crate) fn box_bounds(conn: &Connection, collection_id: &str) -> Result<Option<(f64, f64, f64, f64)>, String> {
    Ok(conn
        .query_row(
            "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
            [collection_id],
            |r| {
                Ok((
                    r.get::<_, Option<f64>>(0)?,
                    r.get::<_, Option<f64>>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .and_then(|(x, y, w, h)| match (x, y, w, h) {
            (Some(x), Some(y), Some(w), Some(h)) => Some((x, y, w, h)),
            _ => None,
        }))
}

/// One member of a box, in the terms layout cares about.
struct Member {
    id: String,
    kind: String,
    /// `box_placed` - the user pinned this card, so the box holds it in place and
    /// sizes around it. NOT `pinned`: filing a card sets `pinned = 1` for membership
    /// (ADR-0002/D7), so reading that here would mark every member held and the box
    /// would arrange nothing at all.
    held: bool,
    x: Option<f64>,
    y: Option<f64>,
}

/// A box's members, Inbox-scoped and in a stable order.
///
/// **Inbox-scoped** for the reason v0.17 section 7.2 gives (D14: `collections` has no
/// `canvas_id`, so a box is structurally an Inbox concept, but a Custom Canvas child
/// *may* still have a Primary Collection per ADR-0002). A child sitting at (3000,
/// 4000) on its own board must neither be re-gridded into an Inbox box nor stretch it
/// to 3000x4000. No Inbox row yet means no predicate, i.e. the pre-v0.17 behaviour.
///
/// Ordered by id - UUIDv7, so creation order, and the same order `materialize` sorts
/// by. Two layout passes must not shuffle the same cards differently.
fn box_members(
    conn: &Connection,
    collection_id: &str,
    inbox: &Option<String>,
) -> Result<Vec<Member>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, type, box_placed, canvas_x, canvas_y FROM objects \
             WHERE primary_collection_id = ?1 AND deleted_at IS NULL \
             AND (?2 IS NULL OR canvas_id IS NULL OR canvas_id = ?2) ORDER BY id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![collection_id, inbox], |r| {
            Ok(Member {
                id: r.get(0)?,
                kind: r.get(1)?,
                held: r.get::<_, i64>(2)? != 0,
                x: r.get(3)?,
                y: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// The box size that contains every member *where it currently sits*, in box-relative
/// terms. Moves nothing. Shared by the grow-only and the arranging path so the two can
/// never disagree about what "this card sticks out to here" means.
fn measure_members(members: &[Member], bx: f64, by: f64) -> (f64, f64) {
    let (mut w, mut h) = (0.0f64, 0.0f64);
    for m in members {
        let (Some(x), Some(y)) = (m.x, m.y) else { continue };
        w = w.max((x - bx) + config::CARD_W + config::BOX_PAD);
        h = h.max((y - by) + nominal_card_h(&m.kind) + config::BOX_PAD);
    }
    (w, h)
}

fn write_box_size(
    conn: &Connection,
    collection_id: &str,
    (bw, bh): (f64, f64),
    (new_w, new_h): (f64, f64),
) -> Result<(), String> {
    if (new_w - bw).abs() > f64::EPSILON || (new_h - bh).abs() > f64::EPSILON {
        conn.execute(
            "UPDATE collections SET canvas_box_w = ?1, canvas_box_h = ?2 WHERE id = ?3",
            params![new_w, new_h, collection_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// v0.15.3: grow (never shrink, never reposition, never re-arrange) a Collection's box
/// so every member fits where it already is.
///
/// The conservative half of box sizing, for callers that must not move a user's cards
/// as a side effect of something they did not do on the canvas: a mobile push landing
/// on an already-filed Object, an approved import placement, an Insight action, and a
/// plain drag *within* a box. Membership changes use `layout_box` instead.
///
/// A no-op when the Collection has no bounds yet - `materialize`'s new-box branch owns
/// initial sizing (ADR-0002 / D10: `x`/`y` are only ever moved by the user).
pub(crate) fn ensure_box_fits(conn: &Connection, collection_id: &str) -> Result<(), String> {
    let inbox = inbox_id(conn).map_err(|e| e.to_string())?;
    let Some((bx, by, bw, bh)) = box_bounds(conn, collection_id)? else { return Ok(()) };
    let members = box_members(conn, collection_id, &inbox)?;
    let (mut content_w, mut content_h) = measure_members(&members, bx, by);
    for part in parts_of(conn, collection_id)? {
        if let Some((x, y, w, h)) = box_bounds(conn, &part)? {
            content_w = content_w.max(x + w + config::BOX_PAD - bx);
            content_h = content_h.max(y + h + config::BOX_PAD - by);
        }
    }
    write_box_size(conn, collection_id, (bw, bh), (bw.max(content_w), bh.max(content_h)))?;
    match whole_of(conn, collection_id)? {
        Some(whole) => ensure_box_fits(conn, &whole),
        None => Ok(()),
    }
}

/// v0.19.1 (ADR-0023): lay a box out and size it to what it holds. The automatic half.
///
/// Runs on every membership change, in both directions, plus pin/unpin and Sync - a
/// box that only grows is a high-water mark, not a container.
///
/// ```text
///   +- header ---------------------------+
///   | +------+ +------+ +------+ +------+|   MAX_COLS cards per row,
///   | | card | | card | | card | | card ||   CARD_W wide + CARD_GAP,
///   | +------+ +------+ +------+ +------+|   each row as tall as its
///   | +------+                           |   tallest card's type.
///   | | card |                           |
///   | +------+                           |
///   +------------------------------------+
/// ```
///
/// Three rules, all the user's:
///   1. **Pinned means held.** A pinned member keeps its exact position and the box
///      sizes around it; everything else is flowed into the grid. Pinning is the ONLY
///      way to fix a card's spot - v0.19's "any drag inside the box freezes the card"
///      was rejected outright, and `box_placed` now moves only with `set_pinned`.
///   2. **No square constraint.** Cards fill a row up to `MAX_COLS`, then wrap. The
///      box's width is therefore stable at 4 columns instead of oscillating between
///      tall and wide as the count changes, which is what "squarest box" produced.
///   3. **The box hugs its cards**, using the real 240px card width and a per-type
///      nominal height rather than Sync's 300x200 canvas cell.
///
/// `x`/`y` are never touched (D10) - a box tightens toward its own top-left corner.
///
/// v0.24.9: a box the user has **locked** is not arranged. It falls through to
/// `ensure_box_fits` rather than to nothing at all, so a locked box still accepts new
/// members and still grows to contain a card dropped past its edge - it simply never
/// re-flows or shrinks. See migration 0016's header for what the lock does and does
/// not stop, and `layout_box_core` for the path that runs through it.
///
/// v0.46: a part is laid out with the box it is in, whose size and other parts depend on it.
pub(crate) fn layout_box(conn: &Connection, collection_id: &str) -> Result<(), String> {
    if let Some(whole) = whole_of(conn, collection_id)? {
        if layout_locked(conn, &whole)? {
            layout_one(conn, collection_id)?;
            return ensure_box_fits(conn, &whole);
        }
        return layout_box_core(conn, &whole);
    }
    if layout_locked(conn, collection_id)? {
        return ensure_box_fits(conn, collection_id);
    }
    layout_box_core(conn, collection_id)
}

/// One box by itself, lock respected.
fn layout_one(conn: &Connection, collection_id: &str) -> Result<(), String> {
    if layout_locked(conn, collection_id)? {
        return ensure_box_fits(conn, collection_id);
    }
    flow_cards(conn, collection_id)
}

/// Is this box the user's to arrange? A missing row reads as unlocked - the caller is
/// about to no-op on the absent bounds anyway.
fn layout_locked(conn: &Connection, collection_id: &str) -> Result<bool, String> {
    Ok(conn
        .query_row(
            "SELECT layout_locked FROM collections WHERE id = ?1",
            [collection_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(0)
        != 0)
}

/// `layout_box` with the lock ignored: the arrange step itself.
///
/// The only caller that skips the check is `relayout_collection`, the menu item - an
/// action the user just clicked outranks a preference the user set earlier, and a
/// "Re-layout" that silently did nothing on the boxes most likely to need it would be
/// worse than not offering it. Everything automatic goes through `layout_box`.
///
/// v0.46 (ADR-0065): a box that holds others has its own cards on top and the parts below them,
/// `PARTS_PER_ROW` to a row.
pub(crate) fn layout_box_core(conn: &Connection, collection_id: &str) -> Result<(), String> {
    flow_cards(conn, collection_id)?;
    if let Some(whole) = whole_of(conn, collection_id)? {
        return layout_box(conn, &whole);
    }
    let parts = parts_of(conn, collection_id)?;
    let Some((bx, by, bw, bh)) = box_bounds(conn, collection_id)?.filter(|_| !parts.is_empty()) else { return Ok(()) };
    let inbox = inbox_id(conn).map_err(|e| e.to_string())?;
    let own = box_members(conn, collection_id, &inbox)?;
    let (mut w, own_h) = measure_members(&own, bx, by);
    let mut y = by + own_h.max(config::HEADER + config::BOX_PAD);
    for row in parts.chunks(PARTS_PER_ROW) {
        let (mut x, mut row_h) = (bx + config::BOX_PAD, 0.0f64);
        for part in row {
            match box_bounds(conn, part)? {
                Some((px, py, _, _)) => carry_box(conn, part, x - px, y - py)?,
                None => {
                    conn.execute(
                        "UPDATE collections SET canvas_box_x = ?1, canvas_box_y = ?2, canvas_box_w = ?3, canvas_box_h = ?4 WHERE id = ?5",
                        params![x, y, config::MIN_BOX_W, config::MIN_BOX_H, part],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            layout_one(conn, part)?;
            let Some((_, _, pw, ph)) = box_bounds(conn, part)? else { continue };
            x += pw + config::BOX_PAD;
            row_h = row_h.max(ph);
        }
        w = w.max(x - bx);
        y += row_h + config::BOX_PAD;
    }
    write_box_size(conn, collection_id, (bw, bh), (w.max(config::MIN_BOX_W), y - by))
}

const PARTS_PER_ROW: usize = 2;

/// Puts a box's cards in the grid and sizes it to them.
fn flow_cards(conn: &Connection, collection_id: &str) -> Result<(), String> {
    let inbox = inbox_id(conn).map_err(|e| e.to_string())?;
    let Some((bx, by, bw, bh)) = box_bounds(conn, collection_id)? else { return Ok(()) };

    let mut members = box_members(conn, collection_id, &inbox)?;

    // Flow the unpinned ones. Held (pinned) cards are skipped entirely - they are not
    // laid out, they are laid out *around*.
    let flowing: Vec<usize> = (0..members.len()).filter(|&i| !members[i].held).collect();
    let cols = config::MAX_COLS.min(flowing.len().max(1));

    let mut y_cursor = by + config::HEADER + config::BOX_PAD;
    let mut content_w = 0.0f64;
    for row in flowing.chunks(cols) {
        let row_h = row.iter().map(|&i| nominal_card_h(&members[i].kind)).fold(0.0f64, f64::max);
        for (col, &i) in row.iter().enumerate() {
            let x = bx + config::BOX_PAD + col as f64 * (config::CARD_W + config::CARD_GAP);
            conn.execute(
                "UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3",
                params![x, y_cursor, members[i].id],
            )
            .map_err(|e| e.to_string())?;
            // Keep the in-memory copy true, so the measure below sees the new layout.
            members[i].x = Some(x);
            members[i].y = Some(y_cursor);
            content_w = content_w.max((x - bx) + config::CARD_W + config::BOX_PAD);
        }
        y_cursor += row_h + config::CARD_GAP;
    }

    // The trailing gap after the last row is not content; the bottom pad is.
    let flowed_h =
        if flowing.is_empty() { 0.0 } else { (y_cursor - config::CARD_GAP + config::BOX_PAD) - by };

    // ...then let the held cards enlarge it if they stick out further.
    let (measured_w, measured_h) = measure_members(&members, bx, by);
    let new_w = content_w.max(measured_w).max(config::MIN_BOX_W);
    let new_h = flowed_h.max(measured_h).max(config::MIN_BOX_H);
    write_box_size(conn, collection_id, (bw, bh), (new_w, new_h))
}

/// The single write path for canvas membership: set (or clear) the Primary Collection
/// and record that the *user* chose it (`filed_by_user`), so Sync leaves the
/// membership alone (ADR-0024).
///
/// v0.19.4: this used to write `pinned = 1` unconditionally, which was the bug.
/// Clearing a membership — dragging a card OUT of a box — went through here too, so
/// it produced `pinned = 1, primary_collection_id = NULL`: an Object in no box that
/// Sync was permanently forbidden from touching. There was no way back short of
/// finding it and un-pinning it by hand. `pinned` now moves only in `set_pinned`.
pub(crate) fn assign_to_collection_core(
    conn: &Connection,
    object_id: &str,
    collection_id: Option<&str>,
) -> Result<(), String> {
    // v0.18.4: read the OLD membership first — this is the only place that knows a
    // box just lost a member, and before now it threw that away. Dragging a card out
    // of a box grew nothing and shrank nothing, so an emptied box stayed full-size.
    let previous: Option<String> = conn
        .query_row(
            "SELECT primary_collection_id FROM objects WHERE id = ?1",
            [object_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();

    let changed = previous.as_deref() != collection_id;

    // v0.19.1: filing hands the card's LAYOUT to the box (`box_placed = 0`), so the
    // pass below can flow it into the grid. Only ONE gesture sets `box_placed`:
    // pinning (`set_pinned`). v0.19 also set it from any drag that ended inside the
    // box, which the user rejected - a drag is how you move a card, not how you make
    // a claim about it.
    //
    // v0.19.4 (ADR-0024): `filed_by_user` tracks membership and follows the
    // membership exactly - 1 when filing into a Collection, 0 when clearing it. That
    // symmetry is the whole fix: dragging a card out of a box now RESTORES it to
    // Sync's control instead of stranding it. `pinned` is not touched here at all.
    // v0.20.2 (ADR-0028): `synced_at`, never `modified_at`. Filing is not a content
    // edit — bumping the content clock would re-date the row and float it to the top
    // of the Timeline, Notes, Recent and Search, all of which sort by `modified_at`.
    // But the phone's Folder view renders membership, so the pull has to see it.
    conn.execute(
        "UPDATE objects SET primary_collection_id = ?1, filed_by_user = ?2, box_placed = 0, \
         synced_at = ?3 WHERE id = ?4",
        params![
            collection_id,
            i64::from(collection_id.is_some()),
            crate::commands::objects::next_watermark(conn)?,
            object_id
        ],
    )
    .map_err(|e| e.to_string())?;

    if let Some(cid) = collection_id {
        // v0.20.6 (ADR-0031): filing by hand stamps the Collection's name onto the
        // Object as a Tag, so a filing decision is visible to every Tag-shaped surface
        // (FilterBar's Tag chip, the Tags tab, mobile) and not only to Collection ones.
        // This path is *user* filing by definition — `filed_by_user` is set two
        // statements up — which is why it writes the tag outright where Sync has to
        // ask first via a `collection_tag` Insight.
        //
        // Moving A -> B still leaves BOTH tags — that is the half of ADR-0031 that
        // stands, and deleting one by hand still records an opt-out. What changed in
        // v0.21.4 is only the explicit un-file; see the `else` branch below.
        crate::commands::tags::apply_collection_tag(conn, object_id, cid)?;
        // Lay out, not merely grow: a dropped card takes a slot and the box re-sizes
        // around its new contents.
        layout_box(conn, cid)?;
    } else if let Some(prev) = &previous {
        // v0.21.4: dragging a card OUT drops that Collection's stamp.
        //
        // ADR-0031's original rule was that leaving keeps the tag, on the grounds that
        // vocabulary is a separate axis from membership. That stopped being tenable
        // when a tag naming a Collection began *causing* filing (`sync::
        // tag_filing_target`): the stamp a drag-in wrote would re-file the Object on
        // the next Sync, so dragging it out did nothing at all — v0.19.4's "leaving a
        // box hands the card back to Sync" quietly stopped being true.
        //
        // Narrow on purpose: only the Collection just left, and only on an explicit
        // un-file. **Known residual** — an Object moved A -> B -> out keeps A's stamp
        // and will be re-filed into A. That needs a move-then-remove sequence to reach,
        // and widening this to "remove every Collection-name stamp" would delete
        // vocabulary for Collections the user never said anything about.
        crate::commands::tags::remove_collection_tag(conn, object_id, prev)?;
    }
    // Destination first, then the source: a card moved between boxes is never
    // momentarily outside both.
    if changed {
        if let Some(prev) = previous {
            layout_box(conn, &prev)?;
        }
    }
    Ok(())
}

/// v0.19.1: **pinning is the only way to hold a card's spot inside a box.**
///
/// Called from `set_pinned` and nowhere else. v0.19 also set this from any drag that
/// ended inside the box; the user rejected that outright - dragging is how you move a
/// card, not how you declare that it must never move again. So the claim is now made
/// by the one gesture that already means "I have decided about this card".
///
/// Re-lays the card's box straight after, because un-pinning has to hand the card back
/// to the grid immediately rather than at some later membership change.
pub(crate) fn set_box_placed(conn: &Connection, object_id: &str, placed: bool) -> Result<(), String> {
    conn.execute(
        "UPDATE objects SET box_placed = ?1 WHERE id = ?2",
        params![i64::from(placed), object_id],
    )
    .map_err(|e| e.to_string())?;

    let cid: Option<String> = conn
        .query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [object_id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    if let Some(cid) = cid {
        layout_box(conn, &cid)?;
    }
    Ok(())
}

#[tauri::command]
pub fn assign_to_collection(
    state: State<AppState>,
    object_id: String,
    collection_id: Option<String>,
) -> Result<(), String> {
    conn!(state, c => { assign_to_collection_core(c, &object_id, collection_id.as_deref()) })
}

/// Atomic canvas capture: create an Object at a canvas position, optionally with an
/// attachment file (image/pdf drop). Returns the card-ready CanvasObject.
#[tauri::command]
pub fn create_canvas_object(
    state: State<AppState>,
    input: NewObject,
    bytes: Option<Vec<u8>>,
    mime: Option<String>,
) -> Result<CanvasObject, String> {
    let vault = state
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let c = guard.as_ref().ok_or("vault not initialized")?;

    let id = insert_object(c, &input).map_err(|e| e.to_string())?;

    let attachment_path = match (bytes, mime) {
        (Some(b), Some(m)) => Some(persist_attachment(c, &vault, &id, &b, &m)?.file_path),
        _ => None,
    };

    let object = fetch_one(c, &id)?;
    Ok(CanvasObject {
        object,
        attachment_path,
    })
}

/// Map a file extension to (Object type, mime) for canvas import. Only image/pdf
/// are accepted; anything else is skipped.
fn classify(ext: &str) -> Option<(&'static str, &'static str)> {
    match ext {
        "png" => Some(("image", "image/png")),
        "jpg" | "jpeg" => Some(("image", "image/jpeg")),
        "gif" => Some(("image", "image/gif")),
        "webp" => Some(("image", "image/webp")),
        "bmp" => Some(("image", "image/bmp")),
        "svg" => Some(("image", "image/svg+xml")),
        "avif" => Some(("image", "image/avif")),
        "pdf" => Some(("pdf", "application/pdf")),
        _ => None,
    }
}

/// v0.8 D1: the Folder tree in one round trip — every Collection with its member
/// count and tag histogram (subfolders), plus the *Unfiled* pseudo-folder's count.
/// User-created Collections sort before sync-created ones (§3: "user-created first"),
/// alphabetically within each group.
pub(crate) fn list_collections_with_counts_core(conn: &Connection) -> Result<FolderOverview, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {COLLECTION_COLS} FROM collections ORDER BY (created_by != 'user'), name"
        ))
        .map_err(|e| e.to_string())?;
    let colls: Vec<Collection> = stmt
        .query_map([], row_to_collection)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);

    let mut out = Vec::with_capacity(colls.len());
    for collection in colls {
        let member_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM objects WHERE deleted_at IS NULL AND (primary_collection_id = ?1 \
                 OR primary_collection_id IN (SELECT id FROM collections WHERE part_of = ?1))",
                [&collection.id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let mut tag_stmt = conn
            .prepare(
                "SELECT t.id, t.name, COUNT(*) FROM object_tags ot \
                 JOIN tags t ON t.id = ot.tag_id \
                 JOIN objects o ON o.id = ot.object_id \
                 WHERE o.deleted_at IS NULL AND (o.primary_collection_id = ?1 \
                 OR o.primary_collection_id IN (SELECT id FROM collections WHERE part_of = ?1)) \
                 GROUP BY t.id, t.name ORDER BY t.name",
            )
            .map_err(|e| e.to_string())?;
        let tags = tag_stmt
            .query_map([&collection.id], |r| {
                Ok(TagCount { id: r.get(0)?, name: r.get(1)?, count: r.get(2)? })
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        drop(tag_stmt);

        // v0.20: the type histogram behind a Collection card's glyphs. Same
        // membership and the same `deleted_at IS NULL` guard as `member_count`
        // above, so these always sum to it — a trashed Object must not keep
        // contributing a glyph to a card.
        let mut type_stmt = conn
            .prepare(
                "SELECT o.type, COUNT(*) FROM objects o \
                 WHERE o.deleted_at IS NULL AND (o.primary_collection_id = ?1 \
                 OR o.primary_collection_id IN (SELECT id FROM collections WHERE part_of = ?1)) \
                 GROUP BY o.type ORDER BY COUNT(*) DESC, o.type",
            )
            .map_err(|e| e.to_string())?;
        let type_counts = type_stmt
            .query_map([&collection.id], |r| {
                Ok(TypeCount { r#type: r.get(0)?, count: r.get(1)? })
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;

        out.push(CollectionSummary { collection, member_count, tags, type_counts });
    }

    let unfiled_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM objects WHERE primary_collection_id IS NULL AND deleted_at IS NULL",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;

    Ok(FolderOverview { collections: out, unfiled_count })
}

#[tauri::command]
pub fn list_collections_with_counts(state: State<AppState>) -> Result<FolderOverview, String> {
    conn!(state, c => { list_collections_with_counts_core(c) })
}

// ---------------------------------------------------------------------------
// v0.20 — Quick Open (the Folder view's root shelf)
// ---------------------------------------------------------------------------

/// The shelf's members, in shelf order. `quick_open_rank IS NOT NULL` is the
/// membership test; the ORDER BY is what makes the sequence meaningful.
fn quick_open_ids(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id FROM collections WHERE quick_open_rank IS NOT NULL \
             ORDER BY quick_open_rank, name",
        )
        .map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(ids)
}

/// Rewrite the given ids' ranks as a dense `0..n`. The one writer of
/// `quick_open_rank` for anything already on the shelf — add, remove, reorder,
/// Collection delete and Collection merge all funnel through it, so the dense
/// invariant has a single place it can be broken.
///
/// Sparse ranks would still *sort* correctly, which is exactly the hazard: a gap
/// left by a delete is invisible until someone writes code that reads a rank as a
/// position (e.g. "insert at index 2"). The tests assert density directly rather
/// than assert on rendered order, for that reason.
fn write_dense_ranks(conn: &Connection, ordered_ids: &[String]) -> Result<(), String> {
    for (i, id) in ordered_ids.iter().enumerate() {
        conn.execute(
            "UPDATE collections SET quick_open_rank = ?1 WHERE id = ?2",
            params![i as i64, id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Re-densify whatever is currently on the shelf, preserving relative order.
/// Called after any path that can remove a row from the middle of the sequence.
pub(crate) fn densify_quick_open(conn: &Connection) -> Result<(), String> {
    let ids = quick_open_ids(conn)?;
    write_dense_ranks(conn, &ids)
}

/// v0.20: put a Collection on the Quick Open shelf, or take it off.
///
/// On → appended at the end (rank = current length), because the user is saying
/// "I want this reachable", not "I want this first"; ordering is the drag's job.
/// Off → `NULL`, then re-densify the survivors.
///
/// Idempotent both ways: adding something already on the shelf leaves its position
/// alone rather than moving it to the end, which would make a double-click on the
/// menu item silently reorder the shelf.
pub(crate) fn set_collection_quick_open_core(
    conn: &Connection,
    id: &str,
    on: bool,
) -> Result<(), String> {
    let mut ids = quick_open_ids(conn)?;
    let already = ids.iter().any(|existing| existing == id);
    if on {
        if already {
            return Ok(());
        }
        // Verify the Collection exists before granting it a rank — an unknown id
        // would otherwise no-op silently and the caller would report success.
        let exists: i64 = conn
            .query_row("SELECT COUNT(*) FROM collections WHERE id = ?1", [id], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if exists == 0 {
            return Err(format!("no such collection: {id}"));
        }
        ids.push(id.to_string());
    } else {
        if !already {
            return Ok(());
        }
        conn.execute("UPDATE collections SET quick_open_rank = NULL WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
        ids.retain(|existing| existing != id);
    }
    write_dense_ranks(conn, &ids)
}

#[tauri::command]
pub fn set_collection_quick_open(state: State<AppState>, id: String, on: bool) -> Result<(), String> {
    conn!(state, c => { set_collection_quick_open_core(c, &id, on) })
}

/// v0.20: commit a drag-reorder of the shelf. The frontend sends the full ordered
/// list once, on drop — not one move per hover.
///
/// Ids that are not currently on the shelf are ignored rather than joining it: this
/// command's job is ordering, and a stale frontend list (a Collection deleted in
/// another window) must not resurrect anything. Conversely, a shelf member missing
/// from the list keeps its membership and is re-densified onto the end, so a
/// truncated payload can never silently empty the shelf.
pub(crate) fn reorder_quick_open_core(conn: &Connection, ordered_ids: &[String]) -> Result<(), String> {
    let current = quick_open_ids(conn)?;
    let mut next: Vec<String> =
        ordered_ids.iter().filter(|id| current.contains(id)).cloned().collect();
    for id in current {
        if !next.contains(&id) {
            next.push(id);
        }
    }
    write_dense_ranks(conn, &next)
}

#[tauri::command]
pub fn reorder_quick_open(state: State<AppState>, ordered_ids: Vec<String>) -> Result<(), String> {
    conn!(state, c => { reorder_quick_open_core(c, &ordered_ids) })
}

/// v0.8 D1: the folder content query — a Collection's members, those in its parts too (v0.46)
/// (`collection_id = None` means *Unfiled*), optionally filtered to one tag subfolder. Always live, never cached
/// server-side (D7 — this must never be able to disagree with the Canvas).
#[tauri::command]
pub fn list_collection_members(
    state: State<AppState>,
    collection_id: Option<String>,
    tag_id: Option<String>,
) -> Result<Vec<ObjectWithTags>, String> {
    // Taken before the db lock, same order as `list_canvas_objects`.
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    conn!(state, c => {
        let sql = format!(
            "SELECT {COLS} FROM objects o WHERE o.deleted_at IS NULL \
             AND ((:collection_id IS NULL AND o.primary_collection_id IS NULL) \
                  OR o.primary_collection_id = :collection_id \
                  OR o.primary_collection_id IN (SELECT id FROM collections WHERE part_of = :collection_id)) \
             AND (:tag_id IS NULL OR EXISTS ( \
                    SELECT 1 FROM object_tags ot WHERE ot.object_id = o.id AND ot.tag_id = :tag_id)) \
             ORDER BY o.modified_at DESC"
        );
        let mut stmt = c.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query_map(
                named_params! { ":collection_id": collection_id, ":tag_id": tag_id },
                row_to_object,
            )
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        // v0.20.2: the Folder view's rows draw a picture for an image instead of the
        // type glyph, so this path has to carry one.
        crate::commands::objects::attach_thumbnails(c, &vault, &mut rows)?;
        with_tags(c, rows).map_err(|e| e.to_string())
    })
}

/// v0.8 D4: union two Collections — repoint members' `primary_collection_id` from the
/// loser to the survivor, then drop the loser row (which also drops its canvas box).
/// Members' `pinned` state is untouched — merging is a rename-plus-union, not a
/// re-classification.
pub(crate) fn merge_collections_core(conn: &Connection, loser_id: &str, survivor_id: &str) -> Result<(), String> {
    // v0.20.2 (ADR-0028): the members' membership changed, so the phone must re-pull
    // them. One watermark for the whole batch is fine — the pull's cursor is a
    // composite `(watermark, id)`, so a page boundary inside this group resumes
    // inside it rather than skipping the remainder.
    conn.execute(
        "UPDATE objects SET primary_collection_id = ?1, synced_at = ?2 \
         WHERE primary_collection_id = ?3",
        params![survivor_id, crate::commands::objects::next_watermark(conn)?, loser_id],
    )
    .map_err(|e| e.to_string())?;
    // v0.46: a project follows its notes, and the loser's parts go inside the survivor, unless that
    // is a part itself: one level only.
    conn.execute("UPDATE projects SET collection_id = ?1 WHERE collection_id = ?2", [survivor_id, loser_id])
        .and_then(|_| {
            conn.execute(
                "UPDATE collections SET part_of = CASE WHEN id <> ?1 AND \
                 (SELECT part_of FROM collections WHERE id = ?1) IS NULL THEN ?1 END WHERE part_of = ?2",
                [survivor_id, loser_id],
            )
        })
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM collections WHERE id = ?1", [loser_id])
        // v0.49: the user has decided what this box holds, so no card asks about it.
        .and_then(|_| conn.execute("DELETE FROM unchecked_boxes WHERE collection_id = ?1", [survivor_id]))
        .map_err(|e| e.to_string())?;
    // v0.20: the loser may have been on the Quick Open shelf, and its row is gone
    // — which leaves the survivors' ranks sparse. Nothing *looks* broken (the
    // ORDER BY still sorts) which is precisely why this is easy to omit.
    densify_quick_open(conn)?;
    Ok(())
}

#[tauri::command]
pub fn merge_collections(state: State<AppState>, loser_id: String, survivor_id: String) -> Result<(), String> {
    conn!(state, c => { merge_collections_core(c, &loser_id, &survivor_id) })
}

/// v0.8 D3: delete a Collection. `unpin_members` ON (default) also clears the members'
/// explicit `pinned`, so a card the user had pinned inside this box goes back to being
/// fully Sync-managed; OFF leaves each member's own Pin as they set it.
///
/// v0.19.4 (ADR-0024): `filed_by_user` is cleared in BOTH branches. It means "the user
/// filed this Object into *this* Collection", and the Collection is being deleted — the
/// claim has nothing left to refer to. Keeping it would recreate the pinned-loose
/// stranding this release exists to remove, just under a different column. `unpin_members`
/// therefore now only governs `pinned`, which is the one thing that is genuinely the
/// user's separate decision.
///
/// v0.46: the parts inside its box go with it.
pub(crate) fn delete_collection_core(conn: &Connection, id: &str, unpin_members: bool) -> Result<(), String> {
    for part in parts_of(conn, id)? {
        delete_collection_core(conn, &part, unpin_members)?;
    }
    // v0.20.2 (ADR-0028): these members are becoming Unfiled, which is a membership
    // change the phone renders — same batch-watermark reasoning as the merge above.
    let watermark = crate::commands::objects::next_watermark(conn)?;
    if unpin_members {
        conn.execute(
            "UPDATE objects SET primary_collection_id = NULL, filed_by_user = 0, pinned = 0, \
             box_placed = 0, synced_at = ?1 WHERE primary_collection_id = ?2",
            params![watermark, id],
        )
    } else {
        conn.execute(
            "UPDATE objects SET primary_collection_id = NULL, filed_by_user = 0, synced_at = ?1 \
             WHERE primary_collection_id = ?2",
            params![watermark, id],
        )
    }
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM collections WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    // v0.20: same as `merge_collections_core` — a deleted shelf member leaves a
    // gap in the rank sequence.
    densify_quick_open(conn)?;
    Ok(())
}

#[tauri::command]
pub fn delete_collection(state: State<AppState>, id: String, unpin_members: bool) -> Result<(), String> {
    conn!(state, c => { delete_collection_core(c, &id, unpin_members) })
}

/// Grid the Move-to / File-as target's box, so an Object filed from the Folder view
/// lands where the Board would have put it.
///
/// v0.19.1: this used to compute a slot for the one Object by counting the box's
/// existing members. It is now simply the box's own layout pass - `assign_to_collection`
/// has already run (D2's single membership write path), so the Object is a member and
/// `layout_box` places it along with everything else, under one set of rules instead of
/// two that had to be kept in agreement.
///
/// v0.17 section 7.2: still a no-op for a Custom Canvas child. ADR-0002 lets such a
/// child have a Primary Collection, but D14 says it is not rendered in that
/// Collection's Inbox box, so it must not be dragged into one by a filing action.
pub(crate) fn place_object_in_box_core(
    conn: &Connection,
    object_id: &str,
    collection_id: Option<&str>,
) -> Result<(), String> {
    let Some(collection_id) = collection_id else { return Ok(()) };
    if !is_on_inbox(conn, object_id).map_err(|e| e.to_string())? {
        return Ok(());
    }
    layout_box(conn, collection_id)
}

#[tauri::command]
pub fn place_object_in_box(
    state: State<AppState>,
    object_id: String,
    collection_id: Option<String>,
) -> Result<(), String> {
    conn!(state, c => { place_object_in_box_core(c, &object_id, collection_id.as_deref()) })
}

/// Native drag-drop / file-picker import: copy each file into the Vault (disk-to-disk,
/// no bytes through IPC) and create one Object per accepted file. Positions cascade
/// from (base_x, base_y). Non-image/pdf files are skipped.
///
/// v0.33: async, and the whole import runs on a blocking thread. It used to be a
/// synchronous command (so it ran on the main thread) holding `AppState.db` across the
/// copy of every file; a 200 MB import froze the window and every phone request (they
/// take that lock at auth) for as long as the copy took. `import_files_into` copies with
/// no lock held and takes it only for the rows. Nothing here awaits while holding a guard.
#[tauri::command]
pub async fn import_files_to_vault(
    app: tauri::AppHandle,
    paths: Vec<String>,
    canvas_id: String,
    base_x: f64,
    base_y: f64,
) -> Result<Vec<CanvasObject>, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let vault = state
            .vault
            .lock()
            .unwrap()
            .clone()
            .ok_or("vault not initialized")?;
        import_files_into(&state.db, &vault, &paths, &canvas_id, base_x, base_y, &copy_file)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How an import copies a file into the Vault: `copy_file`, except in a test that needs
/// the copy to stall or fail.
pub(crate) type CopyFile<'a> =
    dyn Fn(&std::path::Path, &std::path::Path) -> std::io::Result<u64> + Sync + 'a;

/// The import's copy: the bytes into a new file, never `std::fs::copy`. On Windows
/// `fs::copy` (CopyFileEx) also copies the source's modified time and its read-only bit,
/// so the `.part` of an old photo looked abandoned to the `.part` sweeps
/// (`server::sweep_stale_parts`, `trash::sweep_orphans`) the moment it closed, and a
/// read-only source made a `.part` that couldn't even be re-dated. A new file is dated by
/// its own writes and is writable. No `sync_all`, as with uploads (`stream_to_file`): the
/// rename makes a half-written file invisible.
pub(crate) fn copy_file(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<u64> {
    let mut reader = std::io::BufReader::with_capacity(1 << 20, std::fs::File::open(from)?);
    let mut writer = std::fs::File::create(to)?;
    std::io::copy(&mut reader, &mut writer)
}

/// One accepted file of an import, copied into the Vault under a temp name but not yet
/// recorded (v0.33).
pub(crate) struct StagedImport {
    title: Option<String>,
    type_: &'static str,
    mime: &'static str,
    attachment_id: String,
    /// Vault-relative final path, `attachments/<id>.<ext>`, as stored in the row.
    rel: String,
    /// Absolute final path; nothing is there until `record_imports` renames onto it.
    dest: PathBuf,
    /// `attachments/<id>.<uuid>.part`, where the copy went.
    part: PathBuf,
    x: f64,
    y: f64,
}

/// Remove whatever an import put on disk, final names and `.part`s alike. Best-effort:
/// it runs on a path that is already failing, and the error that matters is that one.
fn discard_staged(staged: &[StagedImport]) {
    for s in staged {
        let _ = std::fs::remove_file(&s.part);
        let _ = std::fs::remove_file(&s.dest);
    }
}

/// v0.33 step 1, **no database lock**: copy every accepted file to a uniquely named
/// `.part` beside its final name. The temp name is `<id>.<uuid>.part`, never `<id>.part`,
/// as with the phone's upload (v0.31.21). The final name is checked with v0.18's
/// `is_safe_component` before anything is copied; the extension is already one `classify`
/// accepted, so this is the second wall. If any copy fails, every `.part` this import
/// wrote is removed (its own half-written one too) and the error names the file.
pub(crate) fn stage_imports(
    vault: &std::path::Path,
    paths: &[String],
    base_x: f64,
    base_y: f64,
    copy: &CopyFile<'_>,
) -> Result<Vec<StagedImport>, String> {
    let dir = vault.join("attachments");
    let mut staged: Vec<StagedImport> = Vec::new();
    let mut i = 0.0;
    for p in paths {
        let src = PathBuf::from(p);
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let Some((type_, mime)) = classify(&ext) else {
            continue;
        };
        let attachment_id = Uuid::now_v7().to_string();
        if !is_safe_component(&attachment_id) || !is_safe_component(&ext) {
            discard_staged(&staged);
            return Err(format!("{}: invalid attachment name", src.display()));
        }
        if let Err(e) = std::fs::create_dir_all(&dir) {
            discard_staged(&staged);
            return Err(e.to_string());
        }
        let rel = format!("attachments/{attachment_id}.{ext}");
        // Joined onto `dir`, not `vault.join(&rel)`, so the path the card gets back has
        // one kind of separator, the same string `resolve_attachment` gives on a reload.
        let dest = dir.join(format!("{attachment_id}.{ext}"));
        let part = dir.join(format!("{attachment_id}.{}.part", Uuid::now_v7()));
        // Pushed before the copy, so a failing copy's own half-written `.part` is removed
        // with the others.
        staged.push(StagedImport {
            title: src.file_name().and_then(|f| f.to_str()).map(str::to_string),
            type_,
            mime,
            attachment_id,
            rel,
            dest,
            part: part.clone(),
            x: base_x + i * 28.0,
            y: base_y + i * 28.0,
        });
        if let Err(e) = copy(&src, &part) {
            discard_staged(&staged);
            // Name the failing file in the error — makes a bad import diagnosable from the toast.
            return Err(format!("{}: {e}", src.display()));
        }
        i += 1.0;
    }
    Ok(staged)
}

/// v0.33 step 2, under the database lock and short: one transaction inserts every
/// Object and its `attachments` row and renames each `.part` onto its final name, then
/// commits. The rename comes before the commit, so a committed row always has its file;
/// the other order could commit and then fail the rename, leaving the "ghost" Object
/// v0.3's transaction exists to prevent. On any failure (insert, rename or commit) the
/// rows roll back and every file the import placed is removed: all or nothing, for the
/// files as well as the rows.
pub(crate) fn record_imports(
    conn: &Connection,
    canvas_id: &str,
    staged: &[StagedImport],
) -> Result<Vec<CanvasObject>, String> {
    let result = (|| {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        // The window no longer freezes during the copy, so the canvas can be moved to the
        // Trash before the rows are written. Its host Object carries the `deleted_at`.
        let canvas_trashed: bool = tx
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM object_ext_canvas ec JOIN objects h ON h.id = ec.object_id \
                 WHERE ec.canvas_id = ?1 AND h.deleted_at IS NOT NULL)",
                [canvas_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if canvas_trashed {
            return Err("the canvas was moved to the Trash while the file copied".to_string());
        }
        let mut out = Vec::with_capacity(staged.len());
        for s in staged {
            let input = NewObject {
                r#type: s.type_.to_string(),
                title: s.title.clone(),
                content: None,
                source: "inbox".to_string(),
                canvas_id: Some(canvas_id.to_string()),
                canvas_x: Some(s.x),
                canvas_y: Some(s.y),
                content_format: None,
            };
            let id = insert_object(&tx, &input).map_err(|e| e.to_string())?;
            insert_attachment(&tx, &s.attachment_id, &id, &s.rel, s.mime, now_ms())?;
            std::fs::rename(&s.part, &s.dest).map_err(|e| e.to_string())?;
            let object = fetch_one(&tx, &id)?;
            out.push(CanvasObject {
                object,
                attachment_path: Some(s.dest.to_string_lossy().to_string()),
            });
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(out)
    })();
    if result.is_err() {
        discard_staged(staged);
    }
    result
}

/// v0.33: the import against the app's shared connection, which is locked only for
/// `record_imports`. The copy in `stage_imports` runs with the lock free, so the phone's
/// requests and the rest of the app keep answering during a 200 MB copy.
pub(crate) fn import_files_into(
    db: &std::sync::Mutex<Option<Connection>>,
    vault: &std::path::Path,
    paths: &[String],
    canvas_id: &str,
    base_x: f64,
    base_y: f64,
    copy: &CopyFile<'_>,
) -> Result<Vec<CanvasObject>, String> {
    let staged = stage_imports(vault, paths, base_x, base_y, copy)?;
    if staged.is_empty() {
        return Ok(Vec::new());
    }
    let guard = db.lock().unwrap();
    let Some(conn) = guard.as_ref() else {
        discard_staged(&staged);
        return Err("vault not initialized".to_string());
    };
    record_imports(conn, canvas_id, &staged)
}

/// Test core: the same two steps on a connection the caller already holds, so there is
/// no lock to keep free. Atomic as before: a copy or insert failure leaves no Object (a
/// row that shows a title in the Inbox/Folders but has no attachment to open was the
/// drag-drop bug) and, since v0.33, no file either. The app goes through
/// `import_files_into`.
#[cfg(test)]
pub(crate) fn import_files_core(
    conn: &Connection,
    vault: &std::path::Path,
    paths: Vec<String>,
    canvas_id: &str,
    base_x: f64,
    base_y: f64,
) -> Result<Vec<CanvasObject>, String> {
    let staged = stage_imports(vault, &paths, base_x, base_y, &copy_file)?;
    record_imports(conn, canvas_id, &staged)
}

// ---------------------------------------------------------------------------
// v0.17 — Custom Canvas (ADR-0020)
// ---------------------------------------------------------------------------

/// D13's hard nesting cap: Inbox → Canvas → Canvas. `object_ext_canvas.depth` is 1
/// for a canvas hosted on the Inbox, so 2 is the deepest legal value. Unbounded
/// nesting makes breadcrumbs unbounded and back-nav ambiguous, and it is the one
/// shape that could become a cycle if a future "move to canvas" action ships.
pub(crate) const MAX_CANVAS_DEPTH: i64 = 2;

/// Typed error string for the depth cap, so the UI can match on it (disable the
/// `＋ Canvas` button) instead of string-sniffing a sentence.
pub(crate) const ERR_CANVAS_DEPTH_LIMIT: &str = "CANVAS_DEPTH_LIMIT";

/// Cycle guard for every upward/downward walk over the canvas tree. D13 caps real
/// depth at 2; 8 is generous enough that a legitimate chain never hits it and tight
/// enough that a corrupted parent loop terminates immediately.
const MAX_CANVAS_WALK: usize = 8;

/// `(canvas_id, depth)` for a Custom Canvas **host** Object, or `None` if this
/// Object doesn't host one.
pub(crate) fn canvas_of_host(conn: &Connection, object_id: &str) -> rusqlite::Result<Option<(String, i64)>> {
    conn.query_row(
        "SELECT canvas_id, depth FROM object_ext_canvas WHERE object_id = ?1",
        [object_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// The host Object of a Custom Canvas (the inverse of `canvas_of_host`; D4's UNIQUE
/// makes this at most one row).
fn host_of_canvas(conn: &Connection, canvas_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT object_id FROM object_ext_canvas WHERE canvas_id = ?1",
        [canvas_id],
        |r| r.get(0),
    )
    .optional()
}

fn canvas_name_of(conn: &Connection, canvas_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT name FROM canvases WHERE id = ?1", [canvas_id], |r| r.get(0))
        .optional()
        .map(Option::flatten)
}

/// `rename_custom_canvas` keeps `canvases.name` and `objects.title` in lockstep, so
/// either is correct — prefer the canvas's own name and fall back defensively.
fn crumb_name(canvas_name: Option<&str>, title: Option<&str>) -> String {
    canvas_name
        .or(title)
        .map(str::to_string)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Untitled canvas".to_string())
}

/// v0.17: create a Custom Canvas — the `canvases` row, its host Object, and the 1:1
/// `object_ext_canvas` mapping, in ONE transaction (D1/D4: a half-written canvas is
/// an orphan, which D4's UNIQUE exists to make impossible).
pub(crate) fn create_custom_canvas_core(
    conn: &Connection,
    name: &str,
    parent_canvas_id: &str,
    x: f64,
    y: f64,
) -> Result<CanvasObject, String> {
    let inbox = inbox_id(conn).map_err(|e| e.to_string())?;
    let parent_depth: i64 = if inbox.as_deref() == Some(parent_canvas_id) {
        0
    } else {
        conn.query_row(
            "SELECT depth FROM object_ext_canvas WHERE canvas_id = ?1",
            [parent_canvas_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("parent canvas not found")?
    };
    let depth = parent_depth + 1;
    if depth > MAX_CANVAS_DEPTH {
        return Err(ERR_CANVAS_DEPTH_LIMIT.to_string());
    }

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let canvas_id = Uuid::now_v7().to_string();
    tx.execute(
        "INSERT INTO canvases (id, kind, name, created_at) VALUES (?1, 'custom', ?2, ?3)",
        params![canvas_id, name, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    // The host is an ordinary Object on the PARENT canvas (ADR-0001: it was placed
    // there, so it is an Object) — `canvas_id` below is the parent, not the new one.
    let object_id = insert_object(
        &tx,
        &NewObject {
            r#type: "custom_canvas".to_string(),
            title: Some(name.to_string()),
            content: None,
            source: "inbox".to_string(),
            canvas_id: Some(parent_canvas_id.to_string()),
            canvas_x: Some(x),
            canvas_y: Some(y),
            content_format: None,
        },
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO object_ext_canvas (object_id, canvas_id, depth) VALUES (?1, ?2, ?3)",
        params![object_id, canvas_id, depth],
    )
    .map_err(|e| e.to_string())?;
    let object = fetch_one(&tx, &object_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(CanvasObject { object, attachment_path: None })
}

#[tauri::command]
pub fn create_custom_canvas(
    state: State<AppState>,
    name: String,
    parent_canvas_id: String,
    x: f64,
    y: f64,
) -> Result<CanvasObject, String> {
    conn!(state, c => { create_custom_canvas_core(c, &name, &parent_canvas_id, x, y) })
}

/// v0.17: the CustomCanvas screen's chrome in one round trip. The breadcrumb is
/// computed **server-side** by walking `objects.canvas_id → object_ext_canvas.canvas_id
/// → object_id` upward, so a deep link from Search lands with a correct trail rather
/// than an empty one. Root crumb is always `{ objectId: None, name: "Inbox" }`.
pub(crate) fn get_custom_canvas_core(
    conn: &Connection,
    object_id: &str,
) -> Result<CustomCanvasView, String> {
    let (canvas_id, depth) = canvas_of_host(conn, object_id)
        .map_err(|e| e.to_string())?
        .ok_or("not a Custom Canvas")?;
    let canvas = conn
        .query_row(
            "SELECT id, kind, name, scene_json, created_at FROM canvases WHERE id = ?1",
            [&canvas_id],
            row_to_canvas,
        )
        .map_err(|e| e.to_string())?;
    let host_object = fetch_one(conn, object_id)?;

    let inbox = inbox_id(conn).map_err(|e| e.to_string())?;
    let mut breadcrumb: Vec<CanvasCrumb> = Vec::new();
    let mut cur_object = host_object.clone();
    let mut cur_canvas_name = canvas.name.clone();
    for _ in 0..MAX_CANVAS_WALK {
        breadcrumb.push(CanvasCrumb {
            object_id: Some(cur_object.id.clone()),
            name: crumb_name(cur_canvas_name.as_deref(), cur_object.title.as_deref()),
        });
        let Some(parent_canvas) = cur_object.canvas_id.clone() else { break };
        if inbox.as_deref() == Some(parent_canvas.as_str()) {
            break;
        }
        let Some(parent_host) = host_of_canvas(conn, &parent_canvas).map_err(|e| e.to_string())?
        else {
            break; // a non-Inbox canvas with no host: truncate rather than loop
        };
        if breadcrumb.iter().any(|c| c.object_id.as_deref() == Some(parent_host.as_str())) {
            break; // cycle
        }
        cur_canvas_name = canvas_name_of(conn, &parent_canvas).map_err(|e| e.to_string())?;
        cur_object = fetch_one(conn, &parent_host)?;
    }
    // The Inbox is the only root, and the UI always wants it — appended even when
    // the walk truncated early, so the breadcrumb is never rootless.
    breadcrumb.push(CanvasCrumb { object_id: None, name: "Inbox".to_string() });
    breadcrumb.reverse();

    Ok(CustomCanvasView { canvas, host_object, breadcrumb, depth })
}

#[tauri::command]
pub fn get_custom_canvas(
    state: State<AppState>,
    object_id: String,
) -> Result<CustomCanvasView, String> {
    conn!(state, c => { get_custom_canvas_core(c, &object_id) })
}

/// v0.17: rename writes `objects.title` AND `canvases.name` in one transaction —
/// they are two renderings of one name and must not diverge (the card shows the
/// title, the breadcrumb shows the canvas name).
pub(crate) fn rename_custom_canvas_core(
    conn: &Connection,
    object_id: &str,
    name: &str,
) -> Result<(), String> {
    let (canvas_id, _) = canvas_of_host(conn, object_id)
        .map_err(|e| e.to_string())?
        .ok_or("not a Custom Canvas")?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE objects SET title = ?1, modified_at = ?2 WHERE id = ?3",
        params![name, now_ms(), object_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("UPDATE canvases SET name = ?1 WHERE id = ?2", params![name, canvas_id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn rename_custom_canvas(
    state: State<AppState>,
    object_id: String,
    name: String,
) -> Result<(), String> {
    conn!(state, c => { rename_custom_canvas_core(c, &object_id, &name) })
}

/// v0.31.1: the live Custom Canvas Object that owns `canvas_id` — `None` for the Inbox
/// (it has no host Object) or a trashed host. Ctrl+K uses it to open a note on the
/// canvas it lives on instead of in the Notes editor.
pub(crate) fn canvas_host_object_core(conn: &Connection, canvas_id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT e.object_id FROM object_ext_canvas e JOIN objects o ON o.id = e.object_id \
         WHERE e.canvas_id = ?1 AND o.deleted_at IS NULL",
        [canvas_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn canvas_host_object(state: State<AppState>, canvas_id: String) -> Result<Option<String>, String> {
    conn!(state, c => { canvas_host_object_core(c, &canvas_id) })
}

/// `?,?,?` placeholders for an `IN (...)` list — rusqlite has no array bind (nor
/// does SQLite), same approach as `objects::tags_for_objects`.
fn placeholders(n: usize) -> String {
    vec!["?"; n].join(",")
}

/// v0.17 D5: Custom Canvas card previews, derived live and never stored.
///
/// **Keyed by HOST OBJECT id, not canvas id** — the Inbox only ever has the host
/// Objects in hand. Four constant-cost queries regardless of how many canvases are
/// on screen (a per-card round trip would be N+1 on the Inbox's hottest render).
pub(crate) fn canvas_previews_core(
    conn: &Connection,
    vault: &std::path::Path,
    object_ids: &[String],
) -> Result<Vec<CanvasPreview>, String> {
    canvas_previews_counted(conn, vault, object_ids).map(|(previews, _)| previews)
}

/// Same thing, plus the number of SQL statements it prepared.
///
/// The count exists so `v0_17_canvas_previews_batches_without_n_plus_one` can assert
/// the real property — cost constant in the number of canvases — rather than merely
/// checking the output looks right. rusqlite's authorizer, the natural way to count
/// statements from outside, sits behind a Cargo feature this build doesn't enable,
/// and this runs on the Inbox's hottest render, so the guarantee earns an explicit
/// counter. `canvas_previews_core` discards it.
fn canvas_previews_counted(
    conn: &Connection,
    vault: &std::path::Path,
    object_ids: &[String],
) -> Result<(Vec<CanvasPreview>, usize), String> {
    let mut statements = 0usize;
    if object_ids.is_empty() {
        return Ok((Vec::new(), statements));
    }
    let ph = placeholders(object_ids.len());
    let bind: Vec<&dyn rusqlite::ToSql> =
        object_ids.iter().map(|i| i as &dyn rusqlite::ToSql).collect();

    // 1. host object -> its canvas (and back, for keying the aggregates below).
    let mut host_to_canvas: Vec<(String, String)> = Vec::new();
    {
        let sql = format!(
            "SELECT object_id, canvas_id FROM object_ext_canvas WHERE object_id IN ({ph})"
        );
        statements += 1;
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(bind.as_slice(), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows {
            host_to_canvas.push(row.map_err(|e| e.to_string())?);
        }
    }
    if host_to_canvas.is_empty() {
        return Ok((Vec::new(), statements));
    }
    let canvas_ids: Vec<String> = host_to_canvas.iter().map(|(_, c)| c.clone()).collect();
    let cph = placeholders(canvas_ids.len());
    let cbind: Vec<&dyn rusqlite::ToSql> =
        canvas_ids.iter().map(|i| i as &dyn rusqlite::ToSql).collect();

    // 2. child count + type histogram, one grouped query.
    let mut counts: HashMap<String, Vec<TypeCount>> = HashMap::new();
    {
        let sql = format!(
            "SELECT canvas_id, type, COUNT(*) FROM objects \
             WHERE canvas_id IN ({cph}) AND deleted_at IS NULL \
             GROUP BY canvas_id, type ORDER BY COUNT(*) DESC, type"
        );
        statements += 1;
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(cbind.as_slice(), |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (cid, ty, n) = row.map_err(|e| e.to_string())?;
            counts.entry(cid).or_default().push(TypeCount { r#type: ty, count: n });
        }
    }

    // 3. cover image: the oldest image child that actually has an attachment. Read
    //    the path BY NAME — `list_canvas_objects_core`'s comment documents the v0.13
    //    regression where a positional read silently returned `content_format`.
    let mut covers: HashMap<String, String> = HashMap::new();
    {
        let sql = format!(
            "SELECT o.canvas_id AS canvas_id, a.file_path AS attachment_path FROM objects o \
             JOIN attachments a ON a.object_id = o.id \
             WHERE o.canvas_id IN ({cph}) AND o.deleted_at IS NULL AND o.type = 'image' \
             ORDER BY o.created_at, a.created_at"
        );
        statements += 1;
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(cbind.as_slice(), |r| {
                Ok((r.get::<_, String>("canvas_id")?, r.get::<_, String>("attachment_path")?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (cid, path) = row.map_err(|e| e.to_string())?;
            covers.entry(cid).or_insert(path); // first (oldest) wins
        }
    }

    // 4. up to 3 sample titles per canvas.
    let mut titles: HashMap<String, Vec<String>> = HashMap::new();
    {
        let sql = format!(
            "SELECT canvas_id, COALESCE(NULLIF(TRIM(title), ''), NULLIF(TRIM(ai_title), '')) \
             FROM objects WHERE canvas_id IN ({cph}) AND deleted_at IS NULL ORDER BY created_at"
        );
        statements += 1;
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(cbind.as_slice(), |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (cid, title) = row.map_err(|e| e.to_string())?;
            let Some(title) = title else { continue };
            let bucket = titles.entry(cid).or_default();
            if bucket.len() < 3 {
                bucket.push(title);
            }
        }
    }

    // Emit in the caller's order; ids that host no canvas simply have no preview.
    let mut out = Vec::with_capacity(host_to_canvas.len());
    for requested in object_ids {
        let Some((_, canvas_id)) = host_to_canvas.iter().find(|(o, _)| o == requested) else {
            continue;
        };
        let type_counts = counts.remove(canvas_id).unwrap_or_default();
        out.push(CanvasPreview {
            object_id: requested.clone(),
            child_count: type_counts.iter().map(|t| t.count).sum(),
            type_counts,
            cover_attachment_path: covers
                .remove(canvas_id)
                .map(|rel| resolve_attachment(vault, &rel)),
            sample_titles: titles.remove(canvas_id).unwrap_or_default(),
        });
    }
    Ok((out, statements))
}

#[tauri::command]
pub fn canvas_previews(
    state: State<AppState>,
    object_ids: Vec<String>,
) -> Result<Vec<CanvasPreview>, String> {
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let c = guard.as_ref().ok_or("vault not initialized")?;
    canvas_previews_core(c, &vault, &object_ids)
}

/// v0.17 D7's standalone todo card. `object_ext_task.status` has a CHECK, but a
/// constraint failure reads "CHECK constraint failed: object_ext_task" — validate
/// here so the toast names the offending value.
pub(crate) const TASK_STATUSES: &[&str] = &["todo", "in_progress", "done"];

pub(crate) fn set_task_status_core(
    conn: &Connection,
    object_id: &str,
    status: &str,
) -> Result<(), String> {
    if !TASK_STATUSES.contains(&status) {
        return Err(format!(
            "unknown task status '{status}' (expected one of: {})",
            TASK_STATUSES.join(", ")
        ));
    }
    conn.execute(
        "INSERT INTO object_ext_task (object_id, status) VALUES (?1, ?2) \
         ON CONFLICT(object_id) DO UPDATE SET status = excluded.status",
        params![object_id, status],
    )
    .map_err(|e| e.to_string())?;
    // Ticking a checkbox is a content edit — it must ride the `?since=modified_at`
    // sync pull like any other (unlike `update_object_position`, which deliberately
    // doesn't bump it).
    conn.execute(
        "UPDATE objects SET modified_at = ?1 WHERE id = ?2",
        params![now_ms(), object_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn set_task_status(
    state: State<AppState>,
    object_id: String,
    status: String,
) -> Result<(), String> {
    conn!(state, c => { set_task_status_core(c, &object_id, &status) })
}

/// v0.17: every Object reachable *below* a Custom Canvas host — its canvas's
/// children, their canvases' children, and so on. Includes soft-deleted rows; the
/// callers (recursive Trash / restore / the confirm count) each apply their own
/// `deleted_at` predicate, because they need different ones.
pub(crate) fn descendant_object_ids(
    conn: &Connection,
    host_object_id: &str,
) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> =
        std::collections::HashSet::from([host_object_id.to_string()]);
    let mut frontier = vec![host_object_id.to_string()];

    for _ in 0..MAX_CANVAS_WALK {
        let mut next: Vec<String> = Vec::new();
        for host in &frontier {
            let Some((canvas_id, _)) = canvas_of_host(conn, host).map_err(|e| e.to_string())?
            else {
                continue;
            };
            let mut stmt = conn
                .prepare("SELECT id FROM objects WHERE canvas_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([&canvas_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                let child = row.map_err(|e| e.to_string())?;
                if seen.insert(child.clone()) {
                    out.push(child.clone());
                    next.push(child);
                }
            }
        }
        if next.is_empty() {
            break;
        }
        frontier = next;
    }
    Ok(out)
}

/// v0.17: the number the delete-confirm dialog must state — one click can Trash 50
/// Objects, so the count is recursive (nested canvases included) and excludes rows
/// already in the Trash.
#[tauri::command]
pub fn canvas_descendant_count(state: State<AppState>, object_id: String) -> Result<i64, String> {
    conn!(state, c => {
        let ids = descendant_object_ids(c, &object_id)?;
        let mut n = 0i64;
        for id in &ids {
            let live: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM objects WHERE id = ?1 AND deleted_at IS NULL",
                    [id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            n += live;
        }
        Ok(n)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    /// v0.15 regression: `list_canvas_objects` read the attachment-path subquery by
    /// positional index 17 — correct until v0.13 appended `content_format` to COLS
    /// (index 17 became content_format), after which every image object's
    /// `attachment_path` was the literal string "tiptap"/"markdown" and the asset
    /// protocol 403'd all previews. Locks in the by-name read.
    #[test]
    fn v0_15_canvas_objects_attachment_path_not_content_format() {
        let v = TestVault::new();
        let canvas = ensure_inbox(&v.conn).unwrap();
        let obj = make_object(&v.conn, "image", "a pic");
        v.conn
            .execute("UPDATE objects SET canvas_id = ?1, content_format = 'tiptap' WHERE id = ?2", [&canvas, &obj])
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                 VALUES ('att-x', ?1, 'attachments/x.png', 'image/png', 0)",
                [&obj],
            )
            .unwrap();

        let out = list_canvas_objects_core(&v.conn, v.vault_path(), &canvas).unwrap();
        let card = out.iter().find(|c| c.object.id == obj).unwrap();
        let path = card.attachment_path.as_deref().unwrap();
        assert!(
            path.ends_with("x.png") && !path.ends_with("tiptap"),
            "attachment_path must come from the attachments row, got {path:?}"
        );
    }

    #[test]
    fn v0_3_ensure_inbox_idempotent() {
        let v = TestVault::new();
        let id1 = ensure_inbox(&v.conn).unwrap();
        let id2 = ensure_inbox(&v.conn).unwrap();
        assert_eq!(id1, id2);
        let count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM canvases WHERE kind = 'inbox'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn v0_3_ensure_inbox_backfills_canvasless_objects() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "loose");
        let inbox = ensure_inbox(&v.conn).unwrap();
        let obj = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(obj.canvas_id.as_deref(), Some(inbox.as_str()));
        assert!(obj.canvas_x.is_some() && obj.canvas_y.is_some());
    }

    /// v0.19.4: the grid index restarts every call, so successive backfills used to
    /// re-place at GRID_X0/GRID_Y0 — one card exactly under the other. This is the
    /// phone's push path (one `ensure_inbox` per synced Object).
    #[test]
    fn v0_19_4_ensure_inbox_does_not_stack_later_backfills() {
        let v = TestVault::new();
        let mut spots: Vec<(f64, f64)> = Vec::new();
        for i in 0..5 {
            let id = make_object(&v.conn, "note", &format!("synced {i}"));
            ensure_inbox(&v.conn).unwrap();
            let o = fetch_one(&v.conn, &id).unwrap();
            spots.push((o.canvas_x.unwrap(), o.canvas_y.unwrap()));
        }
        for a in 0..spots.len() {
            for b in (a + 1)..spots.len() {
                assert!(
                    (spots[a].0 - spots[b].0).abs() >= SPAWN_CARD_W
                        || (spots[a].1 - spots[b].1).abs() >= SPAWN_CARD_H,
                    "cards {a} and {b} overlap: {:?} vs {:?}",
                    spots[a],
                    spots[b]
                );
            }
        }
    }

    /// A single batch still lays out as the tidy grid — `free_spot` only moves a
    /// card when something is genuinely in the way.
    #[test]
    fn v0_19_4_first_backfill_keeps_the_grid() {
        let v = TestVault::new();
        let first = make_object(&v.conn, "note", "a");
        let second = make_object(&v.conn, "note", "b");
        ensure_inbox(&v.conn).unwrap();
        let a = fetch_one(&v.conn, &first).unwrap();
        let b = fetch_one(&v.conn, &second).unwrap();
        assert_eq!((a.canvas_x, a.canvas_y), (Some(GRID_X0), Some(GRID_Y0)));
        assert_eq!(
            (b.canvas_x, b.canvas_y),
            (Some(GRID_X0 + config::CELL_W), Some(GRID_Y0))
        );
    }

    #[test]
    fn v0_19_4_free_spot_returns_desired_when_clear() {
        assert_eq!(free_spot_avoiding((400.0, 300.0), &[], &[]), (400.0, 300.0));
        assert_eq!(
            free_spot_avoiding((400.0, 300.0), &[(4000.0, 3000.0)], &[]),
            (400.0, 300.0)
        );
    }

    #[test]
    fn v0_19_4_free_spot_steps_off_an_occupied_slot() {
        let p = free_spot_avoiding((400.0, 300.0), &[(400.0, 300.0)], &[]);
        assert_ne!(p, (400.0, 300.0));
        assert!((p.0 - 400.0).abs() >= SPAWN_CARD_W || (p.1 - 300.0).abs() >= SPAWN_CARD_H);
    }

    /// v0.20.4: an arrival with no viewport behind it lands under the live content,
    /// not at the canvas's top-left corner. On a Vault whose work has drifted down
    /// the canvas, the corner is hundreds of pixels off-screen — which is what every
    /// phone capture and every Ctrl+N-from-elsewhere note did until here.
    #[test]
    fn v0_20_4_arrival_lands_below_the_live_content() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, &Uuid::now_v7().to_string(), 20.0, 600.0, 1068.0, 480.0);

        let (cards, boxes) = canvas_occupancy(&v.conn, &inbox).unwrap();
        let (x, y) = spawn_anchor_of(&cards, &boxes);
        assert_eq!(x, 20.0, "left-aligned with the content, not with the corner");
        assert!(y >= 1080.0, "below the box's bottom edge, got {y}");

        let id = make_object(&v.conn, "note", "from the phone");
        ensure_inbox(&v.conn).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert!(
            o.canvas_y.unwrap() > 600.0,
            "the capture landed at {:?}, back up at the corner",
            (o.canvas_x, o.canvas_y)
        );
    }

    /// v0.31.1: arrivals that come one at a time (a phone push, a Ctrl+N from the Notes
    /// screen) fill a row along the bottom instead of stacking into a column, each a
    /// row lower than the last and soon out of frame.
    #[test]
    fn v0_31_1_one_at_a_time_arrivals_fill_a_row() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, &Uuid::now_v7().to_string(), 20.0, 100.0, 1068.0, 480.0);

        let mut spots = Vec::new();
        for i in 0..(GRID_COLS + 1) {
            let id = make_object(&v.conn, "note", &format!("capture {i}"));
            ensure_inbox(&v.conn).unwrap();
            let o = fetch_one(&v.conn, &id).unwrap();
            spots.push((o.canvas_x.unwrap(), o.canvas_y.unwrap()));
        }
        let row_y = spots[0].1;
        assert!(row_y >= 580.0, "under the box, got {row_y}");
        for (i, s) in spots.iter().take(GRID_COLS as usize).enumerate() {
            assert_eq!(*s, (20.0 + i as f64 * config::CELL_W, row_y), "arrival {i}: {spots:?}");
        }
        // A full row starts the next one directly under it, back at the left edge.
        assert_eq!(spots[GRID_COLS as usize], (20.0, row_y + config::CELL_H));
        // And the desktop's own off-canvas create asks the same question.
        assert_eq!(
            next_spawn_spot_core(&v.conn, &inbox).unwrap(),
            (20.0 + config::CELL_W, row_y + config::CELL_H)
        );
    }

    /// The spot must be outside every box, not merely off every card. A card drawn
    /// inside a box it is not a member of reads as filed while `primary_collection_id`
    /// is still NULL, and nothing on either screen explains the difference.
    #[test]
    fn v0_20_4_arrival_never_lands_inside_a_box() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        // A box far below the corner, so the pre-v0.20.4 anchor would have aimed at
        // it only by accident — and one that straddles the new anchor row, so the
        // spiral has to step around it.
        let (bx, by, bw, bh) = (0.0, 200.0, 900.0, 400.0);
        make_box(&v.conn, &Uuid::now_v7().to_string(), bx, by, bw, bh);

        for i in 0..6 {
            let id = make_object(&v.conn, "note", &format!("capture {i}"));
            ensure_inbox(&v.conn).unwrap();
            let o = fetch_one(&v.conn, &id).unwrap();
            let (x, y) = (o.canvas_x.unwrap(), o.canvas_y.unwrap());
            assert!(
                !(x < bx + bw && x + SPAWN_CARD_W > bx && y < by + bh && y + SPAWN_CARD_H > by),
                "capture {i} landed inside the box at {:?}",
                (x, y)
            );
        }
    }

    /// An empty canvas has no content to anchor under, so the corner still means what
    /// it always meant — and `v0_19_4_first_backfill_keeps_the_grid` still holds.
    #[test]
    fn v0_20_4_empty_canvas_keeps_the_corner() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let (cards, boxes) = canvas_occupancy(&v.conn, &inbox).unwrap();
        assert_eq!(spawn_anchor_of(&cards, &boxes), (GRID_X0, GRID_Y0));
        assert_eq!(next_spawn_spot_core(&v.conn, &inbox).unwrap(), (GRID_X0, GRID_Y0));
    }

    /// The UI's off-canvas create path (`defaultSpot` → `next_spawn_spot`) and the
    /// phone's arrival path must agree — that is the whole reason the anchor lives in
    /// Rust rather than in a second TypeScript copy.
    #[test]
    fn v0_20_4_next_spawn_spot_agrees_with_an_arrival() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, &Uuid::now_v7().to_string(), 40.0, 500.0, 600.0, 300.0);

        let asked = next_spawn_spot_core(&v.conn, &inbox).unwrap();
        let id = make_object(&v.conn, "note", "arrived instead");
        ensure_inbox(&v.conn).unwrap();
        let o = fetch_one(&v.conn, &id).unwrap();
        assert_eq!((o.canvas_x.unwrap(), o.canvas_y.unwrap()), asked);
    }

    /// And the spot it hands out is free: ask, place a card there, ask again.
    #[test]
    fn v0_20_4_next_spawn_spot_moves_off_what_it_just_handed_out() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let first = next_spawn_spot_core(&v.conn, &inbox).unwrap();
        let id = make_object(&v.conn, "note", "placed");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = ?2, canvas_y = ?3 WHERE id = ?4",
                params![inbox, first.0, first.1, id],
            )
            .unwrap();
        let second = next_spawn_spot_core(&v.conn, &inbox).unwrap();
        assert!(
            (first.0 - second.0).abs() >= SPAWN_CARD_W || (first.1 - second.1).abs() >= SPAWN_CARD_H,
            "second spot {second:?} overlaps the first {first:?}"
        );
    }

    #[test]
    fn v0_3_assign_to_collection_sets_primary_and_pins() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "note", "A");
        let coll_id = Uuid::now_v7().to_string();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, 'Box', 'user', 0)",
                [&coll_id],
            )
            .unwrap();

        assign_to_collection_core(&v.conn, &object_id, Some(&coll_id)).unwrap();

        let obj = fetch_one(&v.conn, &object_id).unwrap();
        assert_eq!(obj.primary_collection_id.as_deref(), Some(coll_id.as_str()));
        assert!(obj.filed_by_user, "ADR-0024: manual assignment claims the membership");
        assert!(!obj.pinned, "ADR-0024: ...but filing is not pinning — only set_pinned pins");
    }

    /// v0.20.6 (ADR-0031): filing by hand stamps the Collection's name as a Tag, so the
    /// filing is visible to Tag-shaped surfaces (FilterBar's Tag chip, the Tags tab,
    /// mobile) and not only to Collection ones.
    #[test]
    fn v0_20_6_filing_stamps_the_collection_tag() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "note", "A");
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Formula 1', 'user', 0)",
                [],
            )
            .unwrap();

        assign_to_collection_core(&v.conn, &object_id, Some("c1")).unwrap();

        let names: Vec<String> = crate::commands::tags::tags_for_object(&v.conn, &object_id)
            .unwrap()
            .into_iter()
            .map(|t| t.name)
            .collect();
        assert_eq!(names, vec!["formula 1".to_string()]);
    }

    /// v0.21.4 amends this. Un-filing now drops the stamp of the Collection being left,
    /// because a tag naming a Collection causes filing (`sync::tag_filing_target`) and
    /// the leftover stamp made drag-out a no-op — Sync put the card straight back.
    ///
    /// What survives from ADR-0031: a move A -> B keeps **both** names (asserted here),
    /// and deleting a tag by hand still records the opt-out that stops it returning.
    #[test]
    fn v0_21_4_leaving_a_collection_drops_only_that_collections_stamp() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "note", "A");
        for (id, name) in [("c1", "Formula 1"), ("c2", "Rally")] {
            v.conn
                .execute(
                    "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'user', 0)",
                    params![id, name],
                )
                .unwrap();
        }

        assign_to_collection_core(&v.conn, &object_id, Some("c1")).unwrap();
        assign_to_collection_core(&v.conn, &object_id, Some("c2")).unwrap();

        let mut moved: Vec<String> = crate::commands::tags::tags_for_object(&v.conn, &object_id)
            .unwrap()
            .into_iter()
            .map(|t| t.name)
            .collect();
        moved.sort();
        assert_eq!(
            moved,
            vec!["formula 1".to_string(), "rally".to_string()],
            "a move keeps both stamps — a drag between boxes never deletes vocabulary"
        );

        assign_to_collection_core(&v.conn, &object_id, None).unwrap();

        let names: Vec<String> = crate::commands::tags::tags_for_object(&v.conn, &object_id)
            .unwrap()
            .into_iter()
            .map(|t| t.name)
            .collect();
        assert_eq!(
            names,
            vec!["formula 1".to_string()],
            "leaving c2 drops only c2's stamp; the known residual is that c1's remains"
        );
        assert!(
            !fetch_one(&v.conn, &object_id).unwrap().filed_by_user,
            "while the membership claim itself is still released (ADR-0024)"
        );
    }

    /// v0.19.4 (ADR-0024): the headline fix. Dragging a card out of a box used to
    /// leave it `pinned = 1` with no Collection — in no box and permanently invisible
    /// to Sync, with no way back except finding it and un-pinning it by hand. Clearing
    /// a membership now RESTORES the card to Sync's control.
    #[test]
    fn v0_19_4_assign_to_collection_none_returns_the_card_to_sync() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "note", "A");
        let coll_id = Uuid::now_v7().to_string();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, 'Box', 'user', 0)",
                [&coll_id],
            )
            .unwrap();

        assign_to_collection_core(&v.conn, &object_id, Some(&coll_id)).unwrap();
        assert!(fetch_one(&v.conn, &object_id).unwrap().filed_by_user);

        assign_to_collection_core(&v.conn, &object_id, None).unwrap();

        let obj = fetch_one(&v.conn, &object_id).unwrap();
        assert_eq!(obj.primary_collection_id, None);
        assert!(!obj.filed_by_user, "leaving the box drops the user's claim on the membership");
        assert!(!obj.pinned, "and it must NOT be left pinned-loose — that was the bug");
    }

    #[test]
    fn v0_3_classify_extension_gate() {
        assert_eq!(classify("png"), Some(("image", "image/png")));
        assert_eq!(classify("pdf"), Some(("pdf", "application/pdf")));
        assert_eq!(classify("docx"), None, "non-image/pdf extensions are skipped");
    }

    #[test]
    fn v0_3_import_files_happy_path_creates_object_and_copies_file() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let src = v.vault_path().join("src.png");
        std::fs::write(&src, b"pngbytes").unwrap();

        let out = import_files_core(
            &v.conn,
            v.vault_path(),
            vec![src.to_string_lossy().to_string()],
            &inbox,
            0.0,
            0.0,
        )
        .unwrap();

        assert_eq!(out.len(), 1);
        let att = out[0].attachment_path.as_ref().unwrap();
        assert!(std::path::Path::new(att).exists(), "attachment file copied into Vault");
        let objects: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM objects WHERE deleted_at IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(objects, 1);
    }

    #[test]
    fn v0_3_import_files_copy_failure_leaves_no_ghost_object() {
        // Regression: an unreadable/missing source used to commit the Object row before
        // the copy failed, leaving a title-only "ghost" that couldn't be opened. The
        // batch is now transactional — a copy failure must roll back the Object too.
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let missing = v.vault_path().join("does_not_exist.png");

        let res = import_files_core(
            &v.conn,
            v.vault_path(),
            vec![missing.to_string_lossy().to_string()],
            &inbox,
            0.0,
            0.0,
        );

        assert!(res.is_err(), "import of an unreadable file must fail");
        let objects: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM objects WHERE deleted_at IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(objects, 0, "no ghost Object left behind on copy failure");
        let atts: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM attachments", [], |r| r.get(0))
            .unwrap();
        assert_eq!(atts, 0);
    }

    /// v0.33: every file name in a Vault's `attachments/`, sorted.
    fn attachment_files(v: &TestVault) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(v.vault_path().join("attachments"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        names
    }

    fn count(v: &TestVault, sql: &str) -> i64 {
        v.conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn v0_33_import_copies_bytes_and_leaves_no_part() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let a = v.vault_path().join("a.png");
        let b = v.vault_path().join("b.PDF");
        std::fs::write(&a, b"first file's bytes").unwrap();
        std::fs::write(&b, vec![7u8; 300_000]).unwrap();

        let out = import_files_core(
            &v.conn,
            v.vault_path(),
            vec![a.to_string_lossy().to_string(), b.to_string_lossy().to_string()],
            &inbox,
            0.0,
            0.0,
        )
        .unwrap();

        assert_eq!(out.len(), 2);
        for (o, src) in out.iter().zip([&a, &b]) {
            let dest = o.attachment_path.as_ref().unwrap();
            assert_eq!(std::fs::read(dest).unwrap(), std::fs::read(src).unwrap(), "bytes identical");
            let rel: String = v
                .conn
                .query_row("SELECT file_path FROM attachments WHERE object_id = ?1", [&o.object.id], |r| r.get(0))
                .unwrap();
            assert!(rel.starts_with("attachments/") && !rel.ends_with(".part"), "row points at the final name: {rel}");
            assert_eq!(resolve_attachment(v.vault_path(), &rel), *dest);
        }
        assert!(out[1].attachment_path.as_ref().unwrap().ends_with(".pdf"), "source extension kept, lowercased");
        let files = attachment_files(&v);
        assert_eq!(files.len(), 2, "two final files: {files:?}");
        assert!(files.iter().all(|f| !f.ends_with(".part")), "no .part left: {files:?}");
    }

    #[test]
    fn v0_33_failed_copy_leaves_no_object_and_no_file() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let good = v.vault_path().join("good.png");
        std::fs::write(&good, b"copied first").unwrap();
        let missing = v.vault_path().join("missing.png");

        let err = import_files_core(
            &v.conn,
            v.vault_path(),
            vec![good.to_string_lossy().to_string(), missing.to_string_lossy().to_string()],
            &inbox,
            0.0,
            0.0,
        )
        .unwrap_err();

        assert!(err.contains("missing.png"), "the error names the file: {err}");
        assert_eq!(count(&v, "SELECT COUNT(*) FROM objects"), 0, "no Object");
        assert_eq!(count(&v, "SELECT COUNT(*) FROM attachments"), 0, "no attachment row");
        assert_eq!(attachment_files(&v), Vec::<String>::new(), "the first file's copy was removed too");
    }

    #[test]
    fn v0_33_failed_insert_leaves_no_file() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        // The second attachment row fails, after the first file was already renamed into
        // its final name inside the transaction.
        v.conn
            .execute_batch(
                "CREATE TRIGGER v0_33_fail BEFORE INSERT ON attachments \
                 WHEN (SELECT COUNT(*) FROM attachments) >= 1 \
                 BEGIN SELECT RAISE(ABORT, 'v0_33 insert refused'); END;",
            )
            .unwrap();
        let a = v.vault_path().join("a.png");
        let b = v.vault_path().join("b.png");
        std::fs::write(&a, b"a").unwrap();
        std::fs::write(&b, b"b").unwrap();

        let err = import_files_core(
            &v.conn,
            v.vault_path(),
            vec![a.to_string_lossy().to_string(), b.to_string_lossy().to_string()],
            &inbox,
            0.0,
            0.0,
        )
        .unwrap_err();

        assert!(err.contains("v0_33 insert refused"), "{err}");
        assert_eq!(count(&v, "SELECT COUNT(*) FROM objects"), 0, "the first Object rolled back too");
        assert_eq!(count(&v, "SELECT COUNT(*) FROM attachments"), 0);
        assert_eq!(attachment_files(&v), Vec::<String>::new(), "no .part and no final file left");
    }

    #[test]
    fn v0_33_a_staged_part_is_dated_now_not_like_its_source() {
        let v = TestVault::new();
        let src = v.vault_path().join("old.png");
        std::fs::write(&src, b"an old photo").unwrap();
        let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(400 * 24 * 60 * 60);
        std::fs::File::options().write(true).open(&src).unwrap().set_modified(long_ago).unwrap();

        let staged = stage_imports(v.vault_path(), &[src.to_string_lossy().to_string()], 0.0, 0.0, &copy_file).unwrap();

        let age = std::fs::metadata(&staged[0].part)
            .unwrap()
            .modified()
            .unwrap()
            .elapsed()
            .unwrap_or_default();
        discard_staged(&staged);
        assert!(age < std::time::Duration::from_secs(60), "the .part must not look abandoned: {age:?} old");
    }

    #[test]
    fn v0_33_a_read_only_old_source_still_stages_a_fresh_part() {
        let v = TestVault::new();
        let src = v.vault_path().join("locked.png");
        std::fs::write(&src, b"a read-only old photo").unwrap();
        let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(400 * 24 * 60 * 60);
        std::fs::File::options().write(true).open(&src).unwrap().set_modified(long_ago).unwrap();
        let mut perms = std::fs::metadata(&src).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&src, perms).unwrap();

        let staged = stage_imports(v.vault_path(), &[src.to_string_lossy().to_string()], 0.0, 0.0, &copy_file).unwrap();

        let meta = std::fs::metadata(&staged[0].part).unwrap();
        let age = meta.modified().unwrap().elapsed().unwrap_or_default();
        let read_only = meta.permissions().readonly();
        let swept = crate::trash::sweep_orphans(&v.conn, v.vault_path());
        let survived = staged[0].part.exists();
        discard_staged(&staged);
        let mut perms = std::fs::metadata(&src).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&src, perms).unwrap();

        assert!(age < std::time::Duration::from_secs(60), "the .part must not inherit the source's date: {age:?} old");
        assert!(!read_only, "the .part must not inherit the source's read-only bit");
        assert_eq!(swept, 0);
        assert!(survived, "the Trash's orphan sweep must leave the staged .part alone");
    }

    #[test]
    fn v0_33_import_onto_a_trashed_canvas_leaves_nothing() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let host = create_custom_canvas_core(&v.conn, "Board", &inbox, 0.0, 0.0).unwrap();
        let canvas_id: String = v
            .conn
            .query_row("SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1", [&host.object.id], |r| r.get(0))
            .unwrap();
        // Trashed after the drop, while the file was copying.
        crate::commands::objects::delete_object_core(&v.conn, &host.object.id).unwrap();
        let src = v.vault_path().join("late.png");
        std::fs::write(&src, b"late").unwrap();

        let err = import_files_core(&v.conn, v.vault_path(), vec![src.to_string_lossy().to_string()], &canvas_id, 0.0, 0.0)
            .unwrap_err();

        assert!(err.contains("Trash"), "{err}");
        assert_eq!(count(&v, "SELECT COUNT(*) FROM objects WHERE type = 'image'"), 0);
        assert_eq!(count(&v, "SELECT COUNT(*) FROM attachments"), 0);
        assert_eq!(attachment_files(&v), Vec::<String>::new());
    }

    #[test]
    fn v0_33_database_lock_is_free_while_a_copy_runs() {
        let mut v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let src = v.vault_path().join("big.png");
        std::fs::write(&src, b"pretend this is 200 MB").unwrap();
        let vault = v.vault_path().to_path_buf();
        let db = std::sync::Mutex::new(Some(std::mem::replace(
            &mut v.conn,
            Connection::open_in_memory().unwrap(),
        )));

        let (entered_tx, entered_rx) = std::sync::mpsc::channel::<()>();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let entered_tx = std::sync::Mutex::new(entered_tx);
        let release_rx = std::sync::Mutex::new(release_rx);
        // A copy that stops half way until the test lets it go on.
        let stalled = |from: &std::path::Path, to: &std::path::Path| {
            entered_tx.lock().unwrap().send(()).unwrap();
            release_rx.lock().unwrap().recv().unwrap();
            std::fs::copy(from, to)
        };

        let paths = vec![src.to_string_lossy().to_string()];
        let out = std::thread::scope(|s| {
            let import = s.spawn(|| import_files_into(&db, &vault, &paths, &inbox, 0.0, 0.0, &stalled));
            entered_rx.recv_timeout(std::time::Duration::from_secs(10)).expect("the copy started");
            let free = db.try_lock().is_ok();
            release_tx.send(()).unwrap();
            let out = import.join().unwrap();
            assert!(free, "the database lock must be free while a file copies");
            out
        })
        .unwrap();

        assert_eq!(out.len(), 1);
        v.conn = db.into_inner().unwrap().unwrap();
        assert_eq!(count(&v, "SELECT COUNT(*) FROM objects WHERE type = 'image'"), 1);
        assert_eq!(std::fs::read(out[0].attachment_path.as_ref().unwrap()).unwrap(), b"pretend this is 200 MB");
    }

    #[test]
    fn v0_3_create_canvas_object_persists_position() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("dropped".to_string()),
                content: None,
                source: "inbox".to_string(),
                canvas_id: Some(inbox.clone()),
                canvas_x: Some(123.5),
                canvas_y: Some(456.5),
                content_format: None,
            },
        )
        .unwrap();
        let obj = fetch_one(&v.conn, &id).unwrap();
        assert_eq!(obj.canvas_id.as_deref(), Some(inbox.as_str()));
        assert_eq!(obj.canvas_x, Some(123.5));
        assert_eq!(obj.canvas_y, Some(456.5));
    }

    #[test]
    fn v0_8_folder_counts_match_membership() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Box', 'user', 0)", [])
            .unwrap();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id IN (?1, ?2)", [&a, &b]).unwrap();

        let overview = list_collections_with_counts_core(&v.conn).unwrap();
        let summary = overview.collections.iter().find(|c| c.collection.id == "c1").unwrap();
        assert_eq!(summary.member_count, 2);
    }

    #[test]
    fn v0_8_merge_collections_moves_members_and_deletes_loser() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('loser', 'A', 'user', 0)", [])
            .unwrap();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('survivor', 'B', 'user', 0)", [])
            .unwrap();
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("UPDATE objects SET primary_collection_id = 'loser' WHERE id = ?1", [&obj]).unwrap();

        merge_collections_core(&v.conn, "loser", "survivor").unwrap();

        let coll = fetch_one(&v.conn, &obj).unwrap().primary_collection_id;
        assert_eq!(coll.as_deref(), Some("survivor"));
        let loser_gone: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM collections WHERE id = 'loser'", [], |r| r.get(0)).unwrap();
        assert_eq!(loser_gone, 0);
    }

    #[test]
    fn v0_8_delete_collection_unpin_true_clears_membership_and_pin() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'A', 'user', 0)", [])
            .unwrap();
        let obj = make_object(&v.conn, "note", "A");
        v.conn
            .execute("UPDATE objects SET primary_collection_id = 'c1', pinned = 1 WHERE id = ?1", [&obj])
            .unwrap();

        delete_collection_core(&v.conn, "c1", true).unwrap();

        let after = fetch_one(&v.conn, &obj).unwrap();
        assert_eq!(after.primary_collection_id, None);
        assert!(!after.pinned, "unpin_members=true should clear the Sync pin too");
    }

    #[test]
    fn v0_8_delete_collection_unpin_false_leaves_members_pinned_loose() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'A', 'user', 0)", [])
            .unwrap();
        let obj = make_object(&v.conn, "note", "A");
        v.conn
            .execute("UPDATE objects SET primary_collection_id = 'c1', pinned = 1 WHERE id = ?1", [&obj])
            .unwrap();

        delete_collection_core(&v.conn, "c1", false).unwrap();

        let after = fetch_one(&v.conn, &obj).unwrap();
        assert_eq!(after.primary_collection_id, None);
        assert!(after.pinned, "unpin_members=false should leave the member pinned-loose (Sync never touches it)");
    }

    // --- v0.20: Quick Open (the Folder view's root shelf) ---

    fn make_collection(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'user', 0)",
            params![id, name],
        )
        .unwrap();
    }

    /// The whole point of the invariant: ranks are `0..n` with no gaps. Read back
    /// directly rather than through `quick_open_ids`, which sorts and would hide a
    /// gap behind a correct-looking order.
    fn assert_dense(conn: &Connection, expected: &[&str]) {
        let mut stmt = conn
            .prepare(
                "SELECT id, quick_open_rank FROM collections \
                 WHERE quick_open_rank IS NOT NULL ORDER BY quick_open_rank",
            )
            .unwrap();
        let rows: Vec<(String, i64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        let ids: Vec<&str> = rows.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, expected, "shelf membership/order");
        let ranks: Vec<i64> = rows.iter().map(|(_, r)| *r).collect();
        let dense: Vec<i64> = (0..expected.len() as i64).collect();
        assert_eq!(ranks, dense, "ranks must be dense 0..n, not merely sorted");
    }

    #[test]
    fn v0_20_collection_starts_off_the_shelf() {
        let v = TestVault::new();
        make_collection(&v.conn, "c1", "A");
        let overview = list_collections_with_counts_core(&v.conn).unwrap();
        let c = overview.collections.iter().find(|c| c.collection.id == "c1").unwrap();
        assert_eq!(
            c.collection.quick_open_rank, None,
            "a Collection nobody added must round-trip as not-on-the-shelf, not rank 0"
        );
    }

    #[test]
    fn v0_20_add_appends_and_remove_redensifies() {
        let v = TestVault::new();
        for (id, name) in [("c1", "A"), ("c2", "B"), ("c3", "C")] {
            make_collection(&v.conn, id, name);
        }

        set_collection_quick_open_core(&v.conn, "c1", true).unwrap();
        set_collection_quick_open_core(&v.conn, "c2", true).unwrap();
        set_collection_quick_open_core(&v.conn, "c3", true).unwrap();
        assert_dense(&v.conn, &["c1", "c2", "c3"]);

        // Removing from the MIDDLE is the case that leaves a gap.
        set_collection_quick_open_core(&v.conn, "c2", false).unwrap();
        assert_dense(&v.conn, &["c1", "c3"]);
    }

    #[test]
    fn v0_20_add_is_idempotent_and_does_not_reorder() {
        let v = TestVault::new();
        make_collection(&v.conn, "c1", "A");
        make_collection(&v.conn, "c2", "B");
        set_collection_quick_open_core(&v.conn, "c1", true).unwrap();
        set_collection_quick_open_core(&v.conn, "c2", true).unwrap();

        // Adding something already on the shelf must not move it to the end — a
        // double-click on the menu item would otherwise silently reorder the shelf.
        set_collection_quick_open_core(&v.conn, "c1", true).unwrap();
        assert_dense(&v.conn, &["c1", "c2"]);

        // Removing something that was never on it is a no-op, not an error.
        make_collection(&v.conn, "c3", "C");
        set_collection_quick_open_core(&v.conn, "c3", false).unwrap();
        assert_dense(&v.conn, &["c1", "c2"]);
    }

    #[test]
    fn v0_20_add_unknown_collection_is_an_error() {
        let v = TestVault::new();
        let res = set_collection_quick_open_core(&v.conn, "nope", true);
        assert!(res.is_err(), "an unknown id must fail loudly, not no-op as success");
    }

    #[test]
    fn v0_20_reorder_rewrites_dense_and_ignores_strangers() {
        let v = TestVault::new();
        for (id, name) in [("c1", "A"), ("c2", "B"), ("c3", "C"), ("c4", "D")] {
            make_collection(&v.conn, id, name);
        }
        for id in ["c1", "c2", "c3"] {
            set_collection_quick_open_core(&v.conn, id, true).unwrap();
        }

        // Drag the last to the front, and include an id that is NOT on the shelf
        // plus one that doesn't exist at all — a stale frontend list must not be
        // able to add members through the ordering command.
        reorder_quick_open_core(
            &v.conn,
            &["c3".into(), "c4".into(), "c1".into(), "ghost".into(), "c2".into()],
        )
        .unwrap();
        assert_dense(&v.conn, &["c3", "c1", "c2"]);
    }

    #[test]
    fn v0_20_reorder_with_a_truncated_list_keeps_the_missing_members() {
        let v = TestVault::new();
        for (id, name) in [("c1", "A"), ("c2", "B"), ("c3", "C")] {
            make_collection(&v.conn, id, name);
        }
        for id in ["c1", "c2", "c3"] {
            set_collection_quick_open_core(&v.conn, id, true).unwrap();
        }

        // A partial payload must never silently empty the shelf; the omitted
        // member keeps its membership and lands on the end.
        reorder_quick_open_core(&v.conn, &["c2".into(), "c1".into()]).unwrap();
        assert_dense(&v.conn, &["c2", "c1", "c3"]);
    }

    #[test]
    fn v0_20_deleting_a_shelf_member_leaves_no_rank_gap() {
        let v = TestVault::new();
        for (id, name) in [("c1", "A"), ("c2", "B"), ("c3", "C")] {
            make_collection(&v.conn, id, name);
        }
        for id in ["c1", "c2", "c3"] {
            set_collection_quick_open_core(&v.conn, id, true).unwrap();
        }

        delete_collection_core(&v.conn, "c2", true).unwrap();
        assert_dense(&v.conn, &["c1", "c3"]);
    }

    #[test]
    fn v0_20_merging_a_shelf_member_leaves_no_rank_gap() {
        let v = TestVault::new();
        for (id, name) in [("c1", "A"), ("c2", "B"), ("c3", "C")] {
            make_collection(&v.conn, id, name);
        }
        for id in ["c1", "c2", "c3"] {
            set_collection_quick_open_core(&v.conn, id, true).unwrap();
        }

        // The loser row is DELETEd by the merge, taking its rank with it.
        merge_collections_core(&v.conn, "c2", "c3").unwrap();
        assert_dense(&v.conn, &["c1", "c3"]);
    }

    #[test]
    fn v0_20_type_counts_sum_to_member_count_and_skip_trashed() {
        let v = TestVault::new();
        make_collection(&v.conn, "c1", "A");
        let n1 = make_object(&v.conn, "note", "n1");
        let n2 = make_object(&v.conn, "note", "n2");
        let b1 = make_object(&v.conn, "bookmark", "b1");
        let gone = make_object(&v.conn, "task", "trashed");
        for id in [&n1, &n2, &b1, &gone] {
            v.conn
                .execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [id])
                .unwrap();
        }
        v.conn
            .execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&gone])
            .unwrap();

        let overview = list_collections_with_counts_core(&v.conn).unwrap();
        let c = overview.collections.iter().find(|c| c.collection.id == "c1").unwrap();

        assert_eq!(c.member_count, 3, "the trashed Object must not be counted");
        let total: i64 = c.type_counts.iter().map(|t| t.count).sum();
        assert_eq!(total, c.member_count, "type_counts must sum to member_count");
        // Ordered by count DESC — the card shows the top few, so the busiest type
        // must be first.
        assert_eq!(c.type_counts[0].r#type, "note");
        assert_eq!(c.type_counts[0].count, 2);
        assert!(
            !c.type_counts.iter().any(|t| t.r#type == "task"),
            "a trashed Object must not keep contributing a glyph"
        );
    }

    // --- v0.15.3: ensure_box_fits (auto-grow) ---

    fn make_box(conn: &Connection, id: &str, x: f64, y: f64, w: f64, h: f64) {
        conn.execute(
            "INSERT INTO collections (id, name, created_by, created_at, \
             canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) \
             VALUES (?1, 'Box', 'user', 0, ?2, ?3, ?4, ?5)",
            params![id, x, y, w, h],
        )
        .unwrap();
    }

    /// `ensure_box_fits` is the conservative half: it grows a box so nothing sticks
    /// out, and it moves NOTHING. v0.19.1 dropped its old grid-capacity floor (rows
    /// needed x CELL_H) along with the cell fiction — `layout_box` is what decides how
    /// many rows there are, and it sizes the box itself.
    #[test]
    fn v0_15_3_ensure_box_fits_grows_without_moving_anything() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 300.0, 200.0);

        // A member sitting well past the box's bottom-right corner.
        let obj = make_object(&v.conn, "note", "outlier");
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c1', canvas_x = 600, canvas_y = 500 \
                 WHERE id = ?1",
                [&obj],
            )
            .unwrap();

        ensure_box_fits(&v.conn, "c1").unwrap();

        assert_eq!(pos_of(&v.conn, &obj), (600.0, 500.0), "grow-only must never re-position a card");
        let (w, h) = box_wh(&v.conn, "c1");
        assert_eq!(w, 600.0 + config::CARD_W + config::BOX_PAD, "wide enough to contain it");
        assert_eq!(
            h,
            500.0 + config::NOMINAL_NOTE_H + config::BOX_PAD,
            "and tall enough, at the note's nominal height"
        );
    }

    /// A member with no canvas position at all contributes nothing to sizing — there
    /// is no "capacity" notion left, only where cards actually are.
    #[test]
    fn v0_15_3_ensure_box_fits_ignores_members_with_no_position() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 300.0, 200.0);
        for i in 0..5 {
            let obj = make_object(&v.conn, "note", &format!("N{i}"));
            v.conn
                .execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [&obj])
                .unwrap();
        }

        ensure_box_fits(&v.conn, "c1").unwrap();

        assert_eq!(box_wh(&v.conn, "c1"), (300.0, 200.0), "nothing to enclose, nothing to grow for");
    }

    /// A held (pinned) member parked far from the box's corner still has to fit.
    #[test]
    fn v0_15_3_ensure_box_fits_encloses_far_positioned_pinned_member() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 100.0, 100.0);
        let obj = make_object(&v.conn, "note", "far");
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c1', pinned = 1, box_placed = 1,                  canvas_x = 500, canvas_y = 700 WHERE id = ?1",
                [&obj],
            )
            .unwrap();

        ensure_box_fits(&v.conn, "c1").unwrap();

        let (w, h) = box_wh(&v.conn, "c1");
        // v0.19.1: the card's own footprint (240 wide, one note's nominal height), not
        // a 300x200 Sync cell.
        assert!(w >= 500.0 + config::CARD_W, "box must widen to enclose the far pinned member");
        assert!(
            h >= 700.0 + config::NOMINAL_NOTE_H,
            "box must heighten to enclose the far pinned member"
        );
    }

    #[test]
    fn v0_15_3_ensure_box_fits_never_shrinks() {
        let v = TestVault::new();
        make_box(&v.conn, "c1", 10.0, 20.0, 2000.0, 2000.0);
        // No members at all — grid/position floors are both far below the stored size.

        ensure_box_fits(&v.conn, "c1").unwrap();

        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(w, 2000.0, "an oversized box must never shrink");
        assert_eq!(h, 2000.0, "an oversized box must never shrink");
    }

    #[test]
    fn v0_15_3_ensure_box_fits_never_moves_xy() {
        let v = TestVault::new();
        make_box(&v.conn, "c1", 50.0, 75.0, 100.0, 100.0);
        let obj = make_object(&v.conn, "note", "far");
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c1', pinned = 1, canvas_x = 1000, canvas_y = 1000 \
                 WHERE id = ?1",
                [&obj],
            )
            .unwrap();

        ensure_box_fits(&v.conn, "c1").unwrap();

        let (x, y): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_x, canvas_box_y FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(x, 50.0, "growth must never reposition the box (ADR-0002/D10)");
        assert_eq!(y, 75.0, "growth must never reposition the box (ADR-0002/D10)");
    }

    #[test]
    fn v0_15_3_ensure_box_fits_noop_when_no_bounds() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'A', 'user', 0)", [])
            .unwrap();
        // No canvas_box_* set (all NULL) — materialize's new-box branch owns initial sizing.
        ensure_box_fits(&v.conn, "c1").unwrap();

        let w: Option<f64> = v
            .conn
            .query_row("SELECT canvas_box_w FROM collections WHERE id = 'c1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(w, None, "a boxless Collection stays boxless");
    }

    // --- v0.17: Custom Canvas ---

    /// Seed a Custom Canvas on the Inbox and return `(host_object_id, canvas_id)`.
    pub(crate) fn make_custom_canvas(conn: &Connection, name: &str, parent_canvas_id: &str) -> (String, String) {
        let card = create_custom_canvas_core(conn, name, parent_canvas_id, 0.0, 0.0).unwrap();
        let (canvas_id, _) = canvas_of_host(conn, &card.object.id).unwrap().unwrap();
        (card.object.id, canvas_id)
    }

    /// v0.31.1: Ctrl+K finds a canvas note's host Object from the note's `canvas_id`.
    #[test]
    fn v0_31_1_a_canvas_knows_its_host_object() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let card = create_custom_canvas_core(&v.conn, "Marathon", &inbox, 0.0, 0.0).unwrap();
        let canvas: String = v
            .conn
            .query_row("SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1", [&card.object.id], |r| r.get(0))
            .unwrap();
        assert_eq!(canvas_host_object_core(&v.conn, &canvas).unwrap(), Some(card.object.id.clone()));
        assert_eq!(canvas_host_object_core(&v.conn, &inbox).unwrap(), None, "the Inbox has no host");
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&card.object.id]).unwrap();
        assert_eq!(canvas_host_object_core(&v.conn, &canvas).unwrap(), None, "a trashed host");
    }

    #[test]
    fn v0_17_create_custom_canvas_writes_all_three_rows() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();

        let card = create_custom_canvas_core(&v.conn, "Marathon", &inbox, 120.0, 240.0).unwrap();

        // 1. the objects row — a normal Object on the PARENT canvas (the Inbox).
        assert_eq!(card.object.r#type, "custom_canvas");
        assert_eq!(card.object.title.as_deref(), Some("Marathon"));
        assert_eq!(card.object.canvas_id.as_deref(), Some(inbox.as_str()));
        assert_eq!(card.object.canvas_x, Some(120.0));
        assert_eq!(card.object.canvas_y, Some(240.0));

        // 2. the object_ext_canvas row (D1/D4), depth 1 = hosted on the Inbox.
        let (canvas_id, depth) = canvas_of_host(&v.conn, &card.object.id).unwrap().unwrap();
        assert_eq!(depth, 1);
        assert_ne!(canvas_id, inbox, "the hosted canvas is a NEW canvas, not the parent");

        // 3. the canvases row.
        let (kind, name): (String, Option<String>) = v
            .conn
            .query_row("SELECT kind, name FROM canvases WHERE id = ?1", [&canvas_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(kind, "custom");
        assert_eq!(name.as_deref(), Some("Marathon"));
    }

    #[test]
    fn v0_17_create_custom_canvas_rejects_depth_three() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();

        let (_, level1) = make_custom_canvas(&v.conn, "Marathon", &inbox);
        let (_, level2) = make_custom_canvas(&v.conn, "Week 4", &level1);

        let err = create_custom_canvas_core(&v.conn, "Too deep", &level2, 0.0, 0.0).unwrap_err();
        assert_eq!(err, ERR_CANVAS_DEPTH_LIMIT, "D13: Inbox -> Canvas -> Canvas is the cap");

        let canvases: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM canvases WHERE kind = 'custom'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(canvases, 2, "a rejected create must not leave a half-written canvas behind");
        let objects: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM objects WHERE type = 'custom_canvas'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(objects, 2);
    }

    /// §7.2's worst leak: a Custom Canvas child at (3000, 4000) sharing a Primary
    /// Collection with an Inbox member would stretch that Collection's Inbox box to
    /// 3000x4000 px through the position-bounding floor.
    #[test]
    fn v0_17_ensure_box_fits_ignores_custom_canvas_children() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 400.0, 300.0);
        let (_, canvas) = make_custom_canvas(&v.conn, "Marathon", &inbox);

        // A Custom Canvas child, filed into the same Collection, sitting far out on
        // its OWN board (ADR-0002 allows the membership; D14 forbids the box).
        let child = make_object(&v.conn, "note", "far child");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = 3000, canvas_y = 4000, \
                 primary_collection_id = 'c1', pinned = 1 WHERE id = ?2",
                params![canvas, child],
            )
            .unwrap();
        // ...and 20 unpinned ones, which would otherwise inflate the grid-capacity floor.
        for i in 0..20 {
            let extra = make_object(&v.conn, "note", &format!("child {i}"));
            v.conn
                .execute(
                    "UPDATE objects SET canvas_id = ?1, primary_collection_id = 'c1', pinned = 0 WHERE id = ?2",
                    params![canvas, extra],
                )
                .unwrap();
        }

        ensure_box_fits(&v.conn, "c1").unwrap();

        let (w, h): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(w, 400.0, "a Custom Canvas child must never widen an Inbox box");
        assert_eq!(h, 300.0, "a Custom Canvas child must never heighten an Inbox box");
    }

    // --- v0.19.1: layout_box — the box lays itself out and hugs its cards ---

    fn box_wh(conn: &Connection, id: &str) -> (f64, f64) {
        conn.query_row(
            "SELECT canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    }

    fn pos_of(conn: &Connection, id: &str) -> (f64, f64) {
        conn.query_row("SELECT canvas_x, canvas_y FROM objects WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap()
    }

    fn placed_flag(conn: &Connection, id: &str) -> i64 {
        conn.query_row("SELECT box_placed FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    /// Fill a box with `n` notes, filed the way the Board files them.
    fn fill_box(conn: &Connection, cid: &str, n: usize) -> Vec<String> {
        let mut ids = Vec::new();
        for i in 0..n {
            let obj = make_object(conn, "note", &format!("N{i}"));
            assign_to_collection_core(conn, &obj, Some(cid)).unwrap();
            ids.push(obj);
        }
        ids
    }

    /// The width one row of `cols` cards needs. Cards are the real 240px wide with a
    /// 20px gap — NOT v0.19's 300px Sync cell, which is what left a box ~40% empty.
    fn row_w(cols: usize) -> f64 {
        (cols - 1) as f64 * (config::CARD_W + config::CARD_GAP) + config::CARD_W + 2.0 * config::BOX_PAD
    }

    #[test]
    fn v0_19_1_box_hugs_its_cards_rather_than_sync_cells() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        fill_box(&v.conn, "c1", 1);

        let (w, h) = box_wh(&v.conn, "c1");
        // One note card: 240 + padding either side, and one note's nominal height
        // under the header. The old engine sized this box 480x360.
        assert_eq!(w, config::CARD_W + 2.0 * config::BOX_PAD);
        assert_eq!(h, config::HEADER + 2.0 * config::BOX_PAD + config::NOMINAL_NOTE_H);
        assert!(w < 480.0 && h < 360.0, "must be smaller than the old fixed floor");
    }

    /// No square constraint any more (the user rejected it): cards fill a row up to
    /// MAX_COLS and then wrap, so the box widens predictably instead of oscillating
    /// between tall and wide as the count changes.
    #[test]
    fn v0_19_1_cards_fill_a_row_then_wrap() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 480.0, 360.0);

        let ids = fill_box(&v.conn, "c1", 2);
        assert_eq!(box_wh(&v.conn, "c1").0, row_w(2), "two cards sit side by side, not stacked");
        assert_eq!(pos_of(&v.conn, &ids[1]).1, pos_of(&v.conn, &ids[0]).1, "...on the same row");

        let ids = fill_box(&v.conn, "c1", 3); // 5 members now
        assert_eq!(box_wh(&v.conn, "c1").0, row_w(config::MAX_COLS), "capped at MAX_COLS");
        // The 5th card wrapped to a second row.
        assert!(pos_of(&v.conn, ids.last().unwrap()).1 > pos_of(&v.conn, &ids[0]).1);
    }

    #[test]
    fn v0_19_1_rows_are_as_tall_as_their_tallest_card() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 480.0, 360.0);

        // A box of notes (120) is shorter than a box of images (250), same count.
        fill_box(&v.conn, "c1", 2);
        let notes_h = box_wh(&v.conn, "c1").1;

        let img = make_object(&v.conn, "image", "photo");
        assign_to_collection_core(&v.conn, &img, Some("c1")).unwrap();
        let mixed_h = box_wh(&v.conn, "c1").1;
        assert!(mixed_h > notes_h, "an image card makes its row taller ({notes_h} -> {mixed_h})");
    }

    /// v0.24.7: the box's own bottom edge has to clear the tallest card in its last
    /// row, and its rows have to clear each other.
    ///
    /// The two heights below are spelled out from the stylesheets rather than read from
    /// `config`, and that is the entire point of this test: v0.19.1's numbers were too
    /// small, and every test written in terms of `nominal_card_h` agreed with them
    /// because they were the same number. This one fails if the budget is ever lowered
    /// back toward the cards. If a CSS change makes it fail *legitimately*, the fix is
    /// to raise `config`'s constants and these literals together — never to relax the
    /// assertion.
    #[test]
    fn v0_24_7_a_card_never_hangs_out_of_the_bottom_of_its_box() {
        // object-card.css: `img.card-image` is `max-height: 260`, and `.card-kind` is a
        // 12px icon beside 11px text (~14px line box at the `normal` line-height
        // global.css leaves in place), 5px padding above and below, 1px top border.
        const REAL_IMAGE_CARD_H: f64 = 260.0 + 25.0;
        // `.card-body`'s 10px padding twice, `.card-title` at 14px/1.3 clamped to two
        // lines, `.card-snippet`'s 4px margin plus three 12px lines, then `.card-kind`.
        const REAL_NOTE_CARD_H: f64 = 20.0 + 37.0 + 4.0 + 49.0 + 25.0;

        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 480.0, 360.0);

        // Four notes fill the first row; the image wraps onto the last row alone —
        // which is exactly the arrangement that was hanging out of the box.
        let notes = fill_box(&v.conn, "c1", config::MAX_COLS);
        let img = make_object(&v.conn, "image", "a portrait photo");
        assign_to_collection_core(&v.conn, &img, Some("c1")).unwrap();

        let (_, box_h) = box_wh(&v.conn, "c1");
        let img_y = pos_of(&v.conn, &img).1;
        let note_y = pos_of(&v.conn, &notes[0]).1;

        assert!(img_y > note_y, "the image wrapped to its own row");
        assert!(
            note_y + REAL_NOTE_CARD_H <= img_y,
            "a full note card ({REAL_NOTE_CARD_H}px from y={note_y}) must not reach into \
             the row below it at y={img_y}"
        );
        assert!(
            img_y + REAL_IMAGE_CARD_H <= box_h,
            "an image card ({REAL_IMAGE_CARD_H}px from y={img_y}) must fit inside a box \
             {box_h} tall"
        );
    }

    #[test]
    fn v0_19_1_removing_a_card_re_flows_and_shrinks() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 480.0, 360.0);
        let ids = fill_box(&v.conn, "c1", 6);
        let (w6, h6) = box_wh(&v.conn, "c1");
        assert_eq!(w6, row_w(config::MAX_COLS));

        for id in ids.iter().take(4) {
            assign_to_collection_core(&v.conn, id, None).unwrap();
        }

        let (w2, h2) = box_wh(&v.conn, "c1");
        assert_eq!(w2, row_w(2), "two survivors need two columns");
        assert!(h2 < h6, "and one row instead of two");
        assert!(w2 < w6);
    }

    #[test]
    fn v0_19_1_emptying_a_box_stops_at_one_card_of_space() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 3);
        for id in &ids {
            assign_to_collection_core(&v.conn, id, None).unwrap();
        }

        assert_eq!(
            box_wh(&v.conn, "c1"),
            (config::MIN_BOX_W, config::MIN_BOX_H),
            "an emptied box is one card big, not a 480x360 slab"
        );
    }

    #[test]
    fn v0_19_1_layout_never_moves_the_box() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 50.0, 75.0, 2000.0, 2000.0);
        fill_box(&v.conn, "c1", 3);

        let (x, y): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_box_x, canvas_box_y FROM collections WHERE id = 'c1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((x, y), (50.0, 75.0), "only the user moves a box (D10)");
    }

    #[test]
    fn v0_19_1_layout_noop_when_the_collection_has_no_box() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'A', 'user', 0)", [])
            .unwrap();

        layout_box(&v.conn, "c1").unwrap();

        let w: Option<f64> = v
            .conn
            .query_row("SELECT canvas_box_w FROM collections WHERE id = 'c1'", [], |r| r.get(0))
            .unwrap();
        assert!(w.is_none(), "a Collection with no box must not gain one by being laid out");
    }

    /// v0.17 section 7.2 in both directions: a Custom Canvas child sharing the
    /// Collection is neither re-gridded into the Inbox box nor allowed to inflate it.
    #[test]
    fn v0_19_1_layout_ignores_custom_canvas_children() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let (_, canvas) = make_custom_canvas(&v.conn, "Marathon", &inbox);

        let child = make_object(&v.conn, "note", "child");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = 3000, canvas_y = 4000, \
                 primary_collection_id = 'c1', pinned = 0 WHERE id = ?2",
                params![canvas, child],
            )
            .unwrap();

        layout_box(&v.conn, "c1").unwrap();

        assert_eq!(pos_of(&v.conn, &child), (3000.0, 4000.0), "not laid out by an Inbox box");
        assert_eq!(box_wh(&v.conn, "c1"), (config::MIN_BOX_W, config::MIN_BOX_H), "nor holding it open");
    }

    // --- v0.19.1: pinning is the ONLY thing that holds a card's spot ---

    /// The correction the user asked for: v0.19 froze a card whenever a drag happened
    /// to end inside its box. A drag is how you move a card, not how you claim a spot.
    #[test]
    fn v0_19_1_a_plain_drag_inside_the_box_does_not_freeze_the_card() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 2);

        // Move card A by hand to somewhere else inside the box, as a drag would.
        v.conn
            .execute("UPDATE objects SET canvas_x = 900, canvas_y = 700 WHERE id = ?1", [&ids[0]])
            .unwrap();
        assert_eq!(placed_flag(&v.conn, &ids[0]), 0, "a move makes no claim");

        // ...so the next layout pass flows it back into the grid.
        layout_box(&v.conn, "c1").unwrap();
        assert_eq!(pos_of(&v.conn, &ids[0]), (config::BOX_PAD, config::HEADER + config::BOX_PAD));
    }

    #[test]
    fn v0_19_1_pinning_holds_a_card_and_the_box_sizes_around_it() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 2);

        v.conn
            .execute("UPDATE objects SET canvas_x = 900, canvas_y = 700 WHERE id = ?1", [&ids[0]])
            .unwrap();
        set_box_placed(&v.conn, &ids[0], true).unwrap();
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&ids[0]]).unwrap();

        // A later membership change re-flows everything else, and must leave this one.
        let extra = make_object(&v.conn, "note", "late arrival");
        assign_to_collection_core(&v.conn, &extra, Some("c1")).unwrap();

        assert_eq!(pos_of(&v.conn, &ids[0]), (900.0, 700.0), "a pinned card is where you pinned it");
        let (w, h) = box_wh(&v.conn, "c1");
        assert!(
            w >= 900.0 + config::CARD_W && h >= 700.0 + config::NOMINAL_NOTE_H,
            "the box sizes around it"
        );
    }

    #[test]
    fn v0_19_1_unpinning_hands_the_card_back_to_the_grid_immediately() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 1);
        v.conn
            .execute("UPDATE objects SET canvas_x = 900, canvas_y = 700, pinned = 1 WHERE id = ?1", [&ids[0]])
            .unwrap();
        set_box_placed(&v.conn, &ids[0], true).unwrap();

        v.conn.execute("UPDATE objects SET pinned = 0 WHERE id = ?1", [&ids[0]]).unwrap();
        set_box_placed(&v.conn, &ids[0], false).unwrap();

        assert_eq!(
            pos_of(&v.conn, &ids[0]),
            (config::BOX_PAD, config::HEADER + config::BOX_PAD),
            "back into slot one, without waiting for some later membership change"
        );
        assert_eq!(box_wh(&v.conn, "c1"), (config::MIN_BOX_W, config::MIN_BOX_H));
    }

    /// Filing claims MEMBERSHIP (so Sync can't re-file it) but leaves LAYOUT to the
    /// box. That combination is why the flags are separate columns.
    ///
    /// v0.19.4 (ADR-0024): the membership claim is `filed_by_user`, not `pinned` —
    /// filing must not also silence tag suggestions or strand the card if it later
    /// leaves the box.
    #[test]
    fn v0_19_1_filing_claims_membership_but_not_position() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let obj = make_object(&v.conn, "note", "dropped");
        v.conn
            .execute("UPDATE objects SET canvas_x = 1700, canvas_y = 1900 WHERE id = ?1", [&obj])
            .unwrap();

        assign_to_collection_core(&v.conn, &obj, Some("c1")).unwrap();

        let (pinned, filed): (i64, i64) = v
            .conn
            .query_row("SELECT pinned, filed_by_user FROM objects WHERE id = ?1", [&obj], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(filed, 1, "Sync must not re-file a hand-placed card (ADR-0002/D7)");
        assert_eq!(pinned, 0, "ADR-0024: but filing alone never pins");
        assert_eq!(placed_flag(&v.conn, &obj), 0, "but the box owns where it sits");
        assert_eq!(
            pos_of(&v.conn, &obj),
            (config::BOX_PAD, config::HEADER + config::BOX_PAD),
            "so it takes a slot rather than staying where it was dropped"
        );
    }

    #[test]
    fn v0_19_1_leaving_a_box_clears_the_pin_claim_on_layout() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 1);
        set_box_placed(&v.conn, &ids[0], true).unwrap();

        assign_to_collection_core(&v.conn, &ids[0], None).unwrap();

        assert_eq!(placed_flag(&v.conn, &ids[0]), 0, "out of the box, out of the claim");
    }

    #[test]
    fn v0_19_1_moving_between_boxes_lays_out_both() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        make_box(&v.conn, "c2", 3000.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 2);

        assign_to_collection_core(&v.conn, &ids[0], Some("c2")).unwrap();

        assert_eq!(box_wh(&v.conn, "c1"), (config::MIN_BOX_W, config::MIN_BOX_H), "source re-flows");
        assert_eq!(box_wh(&v.conn, "c2"), (config::MIN_BOX_W, config::MIN_BOX_H), "destination too");
        assert_eq!(
            pos_of(&v.conn, &ids[0]),
            (3000.0 + config::BOX_PAD, config::HEADER + config::BOX_PAD),
            "and the mover lands in its new box's first slot"
        );
    }

    #[test]
    fn v0_17_place_object_in_box_noop_for_custom_canvas_child() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 500.0, 600.0, 400.0, 300.0);
        let (_, canvas) = make_custom_canvas(&v.conn, "Marathon", &inbox);

        let child = make_object(&v.conn, "note", "child");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = 40, canvas_y = 50, \
                 primary_collection_id = 'c1' WHERE id = ?2",
                params![canvas, child],
            )
            .unwrap();

        place_object_in_box_core(&v.conn, &child, Some("c1")).unwrap();

        let (x, y): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_x, canvas_y FROM objects WHERE id = ?1", [&child], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((x, y), (40.0, 50.0), "grid-packing a Custom Canvas child would teleport it on its own board");

        // An Inbox member with the same Collection is still packed, as before.
        let inbox_member = make_object(&v.conn, "note", "inbox member");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = 0, canvas_y = 0, \
                 primary_collection_id = 'c1' WHERE id = ?2",
                params![inbox, inbox_member],
            )
            .unwrap();
        place_object_in_box_core(&v.conn, &inbox_member, Some("c1")).unwrap();
        let moved_x: f64 = v
            .conn
            .query_row("SELECT canvas_x FROM objects WHERE id = ?1", [&inbox_member], |r| r.get(0))
            .unwrap();
        assert!(moved_x >= 500.0, "an Inbox member must still be packed into the box");
    }

    /// §7.2: `ensure_inbox`'s backfill is `WHERE canvas_id IS NULL`, and a Custom
    /// Canvas child always has `canvas_id` set at insert — so a backfill run (which
    /// happens on every mobile push and every `get_inbox`) must never re-home one.
    #[test]
    fn v0_17_ensure_inbox_backfill_leaves_custom_canvas_children_alone() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let (_, canvas) = make_custom_canvas(&v.conn, "Marathon", &inbox);
        let child = make_object(&v.conn, "note", "child");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, canvas_x = 11, canvas_y = 22 WHERE id = ?2",
                params![canvas, child],
            )
            .unwrap();

        // A canvas-less Object exists too, so the backfill definitely runs.
        make_object(&v.conn, "note", "loose");
        ensure_inbox(&v.conn).unwrap();

        let after = fetch_one(&v.conn, &child).unwrap();
        assert_eq!(after.canvas_id.as_deref(), Some(canvas.as_str()));
        assert_eq!(after.canvas_x, Some(11.0));
        assert_eq!(after.canvas_y, Some(22.0));
    }

    #[test]
    fn v0_17_get_custom_canvas_breadcrumb_in_order() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let (marathon_obj, marathon_canvas) = make_custom_canvas(&v.conn, "Marathon", &inbox);
        let (week4_obj, _) = make_custom_canvas(&v.conn, "Week 4", &marathon_canvas);

        let view = get_custom_canvas_core(&v.conn, &week4_obj).unwrap();

        assert_eq!(view.depth, 2);
        assert_eq!(view.canvas.kind, "custom");
        assert_eq!(view.host_object.id, week4_obj);
        let names: Vec<&str> = view.breadcrumb.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["Inbox", "Marathon", "Week 4"], "root first, leaf last");
        let ids: Vec<Option<&str>> = view.breadcrumb.iter().map(|c| c.object_id.as_deref()).collect();
        assert_eq!(ids, vec![None, Some(marathon_obj.as_str()), Some(week4_obj.as_str())]);
    }

    #[test]
    fn v0_17_rename_writes_both_title_and_canvas_name() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let (host, canvas) = make_custom_canvas(&v.conn, "Marathon", &inbox);

        rename_custom_canvas_core(&v.conn, &host, "Ultra").unwrap();

        assert_eq!(fetch_one(&v.conn, &host).unwrap().title.as_deref(), Some("Ultra"));
        let name: Option<String> = v
            .conn
            .query_row("SELECT name FROM canvases WHERE id = ?1", [&canvas], |r| r.get(0))
            .unwrap();
        assert_eq!(name.as_deref(), Some("Ultra"), "the card title and the breadcrumb must not diverge");
        // ...and the breadcrumb, which reads the canvas name, agrees.
        let view = get_custom_canvas_core(&v.conn, &host).unwrap();
        assert_eq!(view.breadcrumb.last().unwrap().name, "Ultra");
    }

    /// D5's preview is derived live on the Inbox's hottest render, once per visible
    /// card — so its cost must not scale with the number of canvases. The same number
    /// of SQL statements must be prepared for 1 canvas as for 4.
    #[test]
    fn v0_17_canvas_previews_batches_without_n_plus_one() {
        fn seed(v: &TestVault, inbox: &str, n: usize) -> Vec<String> {
            let mut hosts = Vec::new();
            for i in 0..n {
                let (host, canvas) = make_custom_canvas(&v.conn, &format!("C{i}"), inbox);
                for j in 0..3 {
                    let child = make_object(&v.conn, "note", &format!("child {i}-{j}"));
                    v.conn
                        .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![canvas, child])
                        .unwrap();
                }
                hosts.push(host);
            }
            hosts
        }

        fn count_statements(v: &TestVault, hosts: &[String]) -> usize {
            let (out, statements) = canvas_previews_counted(&v.conn, v.vault_path(), hosts).unwrap();
            assert_eq!(out.len(), hosts.len());
            statements
        }

        let one = TestVault::new();
        let inbox_one = ensure_inbox(&one.conn).unwrap();
        let hosts_one = seed(&one, &inbox_one, 1);
        let statements_for_one = count_statements(&one, &hosts_one);

        let many = TestVault::new();
        let inbox_many = ensure_inbox(&many.conn).unwrap();
        let hosts_many = seed(&many, &inbox_many, 4);
        let statements_for_many = count_statements(&many, &hosts_many);

        assert_eq!(
            statements_for_one, statements_for_many,
            "preview cost must be constant in the number of canvases, not N+1"
        );

        // ...and the aggregates are actually right.
        let preview = canvas_previews_core(&many.conn, many.vault_path(), &hosts_many).unwrap();
        assert_eq!(preview[0].object_id, hosts_many[0]);
        assert_eq!(preview[0].child_count, 3);
        let type_counts: Vec<(&str, i64)> =
            preview[0].type_counts.iter().map(|t| (t.r#type.as_str(), t.count)).collect();
        assert_eq!(type_counts, vec![("note", 3)]);
        assert_eq!(preview[0].sample_titles.len(), 3);
        assert!(preview[0].cover_attachment_path.is_none(), "no image children ⇒ no cover");
    }

    /// The cover path comes from `attachments.file_path`, read BY NAME — the v0.13
    /// regression at the top of this file was a positional read of the same shape.
    #[test]
    fn v0_17_canvas_previews_cover_comes_from_attachments_not_content_format() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let (host, canvas) = make_custom_canvas(&v.conn, "Marathon", &inbox);
        let img = make_object(&v.conn, "image", "a pic");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, content_format = 'tiptap' WHERE id = ?2",
                params![canvas, img],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                 VALUES ('att-cover', ?1, 'attachments/cover.png', 'image/png', 0)",
                [&img],
            )
            .unwrap();

        let preview = canvas_previews_core(&v.conn, v.vault_path(), &[host]).unwrap();
        let cover = preview[0].cover_attachment_path.as_deref().unwrap();
        assert!(cover.ends_with("cover.png"), "cover must resolve the attachment path, got {cover:?}");
    }

    /// v0.17 regression: a todo card's checkbox reads `extTask.status`, and
    /// `row_to_object` always leaves that `None` (v0.15 Part A2 populated it only on
    /// the sync-pull payload). Without the batched attach in `list_canvas_objects_core`
    /// the box drew unticked forever, no matter what the DB said — the exact
    /// "tick it, relaunch, still ticked" step in docs/records/user_test.md would have failed.
    #[test]
    fn v0_17_list_canvas_objects_attaches_task_status() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let task = make_object(&v.conn, "task", "Long run");
        let note = make_object(&v.conn, "note", "Not a task");
        for id in [&task, &note] {
            v.conn
                .execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", rusqlite::params![inbox, id])
                .unwrap();
        }
        set_task_status_core(&v.conn, &task, "done").unwrap();

        let out = list_canvas_objects_core(&v.conn, v.vault_path(), &inbox).unwrap();
        let got = out.iter().find(|c| c.object.id == task).unwrap();
        assert_eq!(
            got.object.ext_task.as_ref().map(|e| e.status.as_str()),
            Some("done"),
            "a task card must carry its status or the checkbox can never render ticked"
        );
        // Non-task rows are untouched — no accidental cross-contamination.
        let other = out.iter().find(|c| c.object.id == note).unwrap();
        assert!(other.object.ext_task.is_none());
    }

    #[test]
    fn v0_17_set_task_status_upserts_and_rejects_unknown() {
        let v = TestVault::new();
        let task = make_object(&v.conn, "task", "Run 10k");

        set_task_status_core(&v.conn, &task, "in_progress").unwrap();
        let status: String = v
            .conn
            .query_row("SELECT status FROM object_ext_task WHERE object_id = ?1", [&task], |r| r.get(0))
            .unwrap();
        assert_eq!(status, "in_progress");

        set_task_status_core(&v.conn, &task, "done").unwrap();
        let status: String = v
            .conn
            .query_row("SELECT status FROM object_ext_task WHERE object_id = ?1", [&task], |r| r.get(0))
            .unwrap();
        assert_eq!(status, "done", "a second call upserts rather than failing on the PK");

        let err = set_task_status_core(&v.conn, &task, "maybe").unwrap_err();
        assert!(err.contains("maybe"), "the error must name the offending status, got {err:?}");
    }

    #[test]
    fn v0_15_3_place_object_in_box_slot_fits_after_grow() {
        let v = TestVault::new();
        // 4-col-wide box (matches both this fn's width-derived `cols` AND
        // `ensure_box_fits`'s fixed 4-col grid-capacity formula — same as
        // `materialize`'s layout), sized for exactly 1 row (4 members).
        let cell_w = crate::sync::config::CELL_W;
        let cell_h = crate::sync::config::CELL_H;
        let pad = crate::sync::config::BOX_PAD;
        let header = crate::sync::config::HEADER;
        let bw = 4.0 * cell_w + 2.0 * pad;
        let bh_original = 1.0 * cell_h + header + 2.0 * pad;
        make_box(&v.conn, "c1", 0.0, 0.0, bw, bh_original);

        // Fill the single row to capacity: 4 existing members already in c1.
        for i in 0..4 {
            let obj = make_object(&v.conn, "note", &format!("N{i}"));
            v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [&obj]).unwrap();
        }

        // A 5th member joins the same Collection (membership already written, as the
        // real Move-to flow does via assign_to_collection before this call) — it
        // needs a second row, which the OLD box height doesn't have room for.
        let fifth = make_object(&v.conn, "note", "fifth");
        v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [&fifth]).unwrap();

        place_object_in_box_core(&v.conn, &fifth, Some("c1")).unwrap();

        let (bx, by, new_bw, new_bh): (f64, f64, f64, f64) = v
            .conn
            .query_row(
                "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = 'c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert!(new_bh > bh_original, "box must grow taller to fit the second row before the slot is computed");

        let (x, y): (f64, f64) = v
            .conn
            .query_row("SELECT canvas_x, canvas_y FROM objects WHERE id = ?1", [&fifth], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert!(x >= bx && x < bx + new_bw, "fifth member's slot must land inside the grown box (x)");
        assert!(y >= by && y < by + new_bh, "fifth member's slot must land inside the grown box (y)");
    }

    // --- v0.24.9: a box you arrange yourself, and a box that carries its contents ---

    fn set_locked(conn: &Connection, id: &str, locked: bool) {
        conn.execute(
            "UPDATE collections SET layout_locked = ?1 WHERE id = ?2",
            params![i64::from(locked), id],
        )
        .unwrap();
    }

    /// The lock's whole job: an automatic pass must not re-flow a locked box.
    #[test]
    fn v0_24_9_a_locked_box_is_not_rearranged_by_a_membership_change() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 3);

        // Arrange it by hand, the way a user dragging cards around would.
        for (i, id) in ids.iter().enumerate() {
            v.conn
                .execute(
                    "UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3",
                    params![40.0 + i as f64 * 7.0, 600.0 - i as f64 * 11.0, id],
                )
                .unwrap();
        }
        let hand_placed: Vec<(f64, f64)> = ids.iter().map(|id| pos_of(&v.conn, id)).collect();
        set_locked(&v.conn, "c1", true);

        // Filing a fourth card in is exactly the event that re-flows an unlocked box.
        let extra = make_object(&v.conn, "note", "late arrival");
        assign_to_collection_core(&v.conn, &extra, Some("c1")).unwrap();

        for (id, was) in ids.iter().zip(&hand_placed) {
            assert_eq!(pos_of(&v.conn, id), *was, "a locked box keeps every card where it is");
        }
    }

    /// ...but it is not inert. New Objects are still accepted, so a locked box falls
    /// through to the grow-only path rather than to nothing at all.
    #[test]
    fn v0_24_9_a_locked_box_still_grows_to_fit_what_is_added() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 300.0, 200.0);
        set_locked(&v.conn, "c1", true);

        let obj = make_object(&v.conn, "note", "way out past the corner");
        assign_to_collection_core(&v.conn, &obj, Some("c1")).unwrap();
        v.conn
            .execute("UPDATE objects SET canvas_x = 900, canvas_y = 700 WHERE id = ?1", [&obj])
            .unwrap();
        layout_box(&v.conn, "c1").unwrap();

        let (w, h) = box_wh(&v.conn, "c1");
        assert_eq!(pos_of(&v.conn, &obj), (900.0, 700.0), "and still moves nothing");
        assert!(w >= 900.0 + config::CARD_W, "a locked box widens to contain a new member");
        assert!(h >= 700.0 + config::NOMINAL_NOTE_H, "and heightens");
    }

    /// The menu item runs *through* the lock — a click now outranks a preference set
    /// earlier, and without this a locked box could never be tidied again.
    #[test]
    fn v0_24_9_an_explicit_relayout_runs_through_the_lock() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        let ids = fill_box(&v.conn, "c1", 2);
        v.conn
            .execute("UPDATE objects SET canvas_x = 777, canvas_y = 888 WHERE id = ?1", [&ids[0]])
            .unwrap();
        set_locked(&v.conn, "c1", true);

        layout_box(&v.conn, "c1").unwrap();
        assert_eq!(pos_of(&v.conn, &ids[0]), (777.0, 888.0), "the automatic pass respects it");

        layout_box_core(&v.conn, "c1").unwrap();
        assert_ne!(pos_of(&v.conn, &ids[0]), (777.0, 888.0), "the explicit one does not");
    }

    /// Moving a box moves what is in it. Before v0.24.9 only the box's own row moved,
    /// so dragging a box slid the frame off its own cards and left them behind.
    #[test]
    fn v0_24_9_moving_a_box_carries_its_members() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 100.0, 100.0, 480.0, 360.0);
        let ids = fill_box(&v.conn, "c1", 3);
        // A held card must travel too: it claims a spot *inside the box*, not on the
        // canvas, so leaving it behind breaks the very thing pinning protects.
        set_box_placed(&v.conn, &ids[2], true).unwrap();
        let before: Vec<(f64, f64)> = ids.iter().map(|id| pos_of(&v.conn, id)).collect();

        update_collection_bounds_core(&v.conn, "c1", 400.0, 250.0, 480.0, 360.0).unwrap();

        for (id, was) in ids.iter().zip(&before) {
            assert_eq!(
                pos_of(&v.conn, id),
                (was.0 + 300.0, was.1 + 150.0),
                "every member moves by the box's delta"
            );
        }
    }

    /// A pure resize is not a move: the drag handles must not drag the contents.
    #[test]
    fn v0_24_9_resizing_a_box_moves_nothing_inside_it() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 100.0, 100.0, 480.0, 360.0);
        let ids = fill_box(&v.conn, "c1", 2);
        let before: Vec<(f64, f64)> = ids.iter().map(|id| pos_of(&v.conn, id)).collect();

        update_collection_bounds_core(&v.conn, "c1", 100.0, 100.0, 900.0, 700.0).unwrap();

        for (id, was) in ids.iter().zip(&before) {
            assert_eq!(pos_of(&v.conn, id), *was, "same corner, nothing carried");
        }
    }

    /// A Custom Canvas child filed here lives at its own board's coordinates (D14) and
    /// must not be dragged around by a box on another canvas.
    #[test]
    fn v0_24_9_moving_a_box_leaves_custom_canvas_children_alone() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 100.0, 100.0, 480.0, 360.0);
        let (_, canvas) = make_custom_canvas(&v.conn, "Elsewhere", &inbox);
        let child = make_object(&v.conn, "note", "lives on the other board");
        v.conn
            .execute(
                "UPDATE objects SET primary_collection_id = 'c1', canvas_id = ?1, \
                 canvas_x = 3000, canvas_y = 4000 WHERE id = ?2",
                params![canvas, child],
            )
            .unwrap();

        update_collection_bounds_core(&v.conn, "c1", 400.0, 250.0, 480.0, 360.0).unwrap();

        assert_eq!(pos_of(&v.conn, &child), (3000.0, 4000.0));
    }

    /// The one-time upgrade pass: every box in the Vault, laid out once.
    #[test]
    fn v0_24_9_relayout_all_boxes_touches_every_box_and_skips_locked_ones() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 2000.0, 2000.0);
        make_box(&v.conn, "c2", 0.0, 3000.0, 2000.0, 2000.0);
        fill_box(&v.conn, "c1", 2);
        let locked = fill_box(&v.conn, "c2", 2);
        v.conn
            .execute("UPDATE objects SET canvas_x = 555, canvas_y = 3555 WHERE id = ?1", [
                &locked[0]
            ])
            .unwrap();
        set_locked(&v.conn, "c2", true);

        let n = relayout_all_boxes(&v.conn).unwrap();

        assert_eq!(n, 2, "both boxes are visited");
        assert_eq!(box_wh(&v.conn, "c1").0, row_w(2), "the unlocked one is re-laid out");
        assert_eq!(
            pos_of(&v.conn, &locked[0]),
            (555.0, 3555.0),
            "the locked one is left exactly as the user arranged it, even by the upgrade"
        );
    }

    /// A Collection with no box is not a box. `relayout_all_boxes` must not count it,
    /// or the launch log claims work it did not do.
    #[test]
    fn v0_24_9_relayout_all_boxes_ignores_collections_without_bounds() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) \
                 VALUES ('c9', 'No box', 'sync', 0)",
                [],
            )
            .unwrap();
        make_box(&v.conn, "c1", 0.0, 0.0, 480.0, 360.0);

        assert_eq!(relayout_all_boxes(&v.conn).unwrap(), 1);
    }
}
