import type { ObjectType, TesseractObject } from '@tesseract/shared';

import type { IoniconName } from '@/components/ui/primitives';

// v0.20.1: per-type node — icon + human label. This lived privately inside
// timeline.tsx until the Capture Stream's Deletion Markers needed the same glyph
// ("the voice memo icon we use throughout"), which is exactly the moment a second
// hand-rolled copy would have appeared. Desktop already settled this: its
// `src/components/TypeIcon.tsx` is the single map and apps/desktop/CLAUDE.md forbids
// per-screen glyph maps. This file is mobile's equivalent.
//
// `Record<ObjectType, …>` on purpose: a 16th Object Type fails the typecheck here
// rather than rendering a blank circle (the v0.17 `custom_canvas` lesson).
//
// The type-only import above is deliberate — `IoniconName` erases at compile time,
// so this module stays free of any runtime react-native import and remains safe for
// the pure-logic modules that read it.
export const TYPE_META: Record<ObjectType, { icon: IoniconName; label: string }> = {
  note: { icon: 'document-text', label: 'Note' },
  voice_memo: { icon: 'mic', label: 'Voice memo' },
  pdf: { icon: 'document', label: 'PDF' },
  image: { icon: 'image', label: 'Image' },
  video: { icon: 'videocam', label: 'Video' },
  bookmark: { icon: 'bookmark', label: 'Bookmark' },
  website: { icon: 'globe', label: 'Website' },
  canvas_drawing: { icon: 'brush', label: 'Drawing' },
  task: { icon: 'checkbox', label: 'Task' },
  project: { icon: 'briefcase', label: 'Project' },
  contact: { icon: 'person', label: 'Contact' },
  idea: { icon: 'bulb', label: 'Idea' },
  code_snippet: { icon: 'code-slash', label: 'Code' },
  research_paper: { icon: 'library', label: 'Paper' },
  // v0.17: the 15th type. "Canvas" is CONTEXT.md's user-facing word for the surface;
  // the type id stays `custom_canvas`.
  custom_canvas: { icon: 'grid', label: 'Canvas' },
};

// v0.17: `custom_canvas` is the 15th Object Type (ADR-0020). It syncs to the phone
// like any other Object, but there is no canvas UI on mobile — plan §10 item 3 is
// "render it gracefully", not "build it". These two helpers keep that decision in
// one place instead of re-deriving it in the three list screens.

/** Types the phone has a detail screen for. Everything else is still inert on tap.
 *  A `custom_canvas` routes to the same `/note/[id]` screen, which renders the
 *  existing read-only "open on desktop" fallback rather than an editor. */
export function isOpenable(type: ObjectType): boolean {
  return type === 'note' || type === 'custom_canvas';
}

/** Whether the phone may rename this Object. A Custom Canvas's name lives in TWO
 *  places on the desktop — `objects.title` AND `canvases.name`, written together by
 *  `rename_custom_canvas` — and mobile's rename path (`patchLocalObject` →
 *  `needs_push` → `POST /objects`) can only carry the first. Letting it through
 *  would silently diverge the card title from the canvas breadcrumb, so renaming a
 *  canvas stays a desktop action. */
export function isRenamable(type: ObjectType): boolean {
  return type !== 'custom_canvas';
}

/** Human label for a bare list row. Untitled Objects fall back to their raw type in
 *  parens — fine for `note`/`pdf`, but `(custom_canvas)` is internal vocabulary
 *  leaking into the UI, and CONTEXT.md's user-facing word is "Canvas". */
export function rowLabel(o: Pick<TesseractObject, 'title' | 'aiTitle' | 'type'>): string {
  const named = o.title || o.aiTitle;
  if (named) return named;
  return o.type === 'custom_canvas' ? 'Canvas' : `(${o.type})`;
}
