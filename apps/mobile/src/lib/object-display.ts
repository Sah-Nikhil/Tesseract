import type { ObjectType, TesseractObject } from '@tesseract/shared';
import { UNTITLED_LABEL } from '@tesseract/shared';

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
// "render it gracefully", not "build it". These helpers keep that decision in one
// place instead of re-deriving it in the three list screens.

/**
 * v0.20.8: **where a tap on this Object goes.** This is mobile's equivalent of the
 * desktop's "opening an Object is decided in six places" rule (apps/desktop/CLAUDE.md)
 * — except mobile collapses it into one function, because the same defect bit it
 * three times over: Browse, Search and Timeline each called
 * `isOpenable(type) && router.push('/note/' + id)`, and `isOpenable` admitted **only**
 * `note` and `custom_canvas`. So tapping a photo, a voice memo, a bookmark or a PDF
 * anywhere outside the Capture Stream did nothing at all, silently — the row looked
 * pressable and wasn't.
 *
 * **A route is now returned for every type**, and `Record<ObjectType, …>` is the point:
 * a 16th Object Type fails the typecheck here rather than quietly becoming inert again.
 * `/note/[id]` is the general detail screen and already fans out internally
 * (bookmark → link + comment, canvas/markdown/unsupported → read-only banner); the two
 * exceptions have surfaces of their own because their content is a file, not prose.
 */
const ROUTE_BY_TYPE: Record<ObjectType, 'image' | 'memo' | 'note'> = {
  image: 'image',
  voice_memo: 'memo',
  note: 'note',
  custom_canvas: 'note',
  bookmark: 'note',
  website: 'note',
  // No viewer of their own yet — `/note/[id]` renders each as a read-only detail with
  // an "open on desktop" banner (the `noMobileViewer` branch there). That is a screen
  // that says what the Object is, which is strictly more than the nothing they did
  // before; it is not a claim that the phone can render a PDF.
  pdf: 'note',
  video: 'note',
  canvas_drawing: 'note',
  task: 'note',
  project: 'note',
  contact: 'note',
  idea: 'note',
  code_snippet: 'note',
  research_paper: 'note',
};

/** The route to push for this Object. Never null — every type opens somewhere. */
/** A type's name with a count in front: "1 PDF", "2 Notes". */
export function typeCountLabel(type: ObjectType, count: number): string {
  const label = TYPE_META[type]?.label ?? String(type);
  return `${count} ${label}${count === 1 ? '' : label.endsWith('s') ? 'es' : 's'}`;
}

export function openRouteFor(type: ObjectType, id: string): string {
  return `/${ROUTE_BY_TYPE[type]}/${id}`;
}

/** Types `/note/[id]` has no meaningful renderer for: their content is a binary file
 *  the phone can't display, so the editor must never be handed their `content`. */
export function hasNoMobileViewer(type: ObjectType): boolean {
  return type === 'pdf' || type === 'video' || type === 'canvas_drawing';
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

/** Human label for a bare list row. v0.31.1: an untitled Object is called what the
 *  desktop calls it (`UNTITLED_LABEL`: "New note", "Voice memo", "Canvas"…). It used to
 *  be the raw type in brackets, "(note)", where the desktop said "New note". */
export function rowLabel(o: Pick<TesseractObject, 'title' | 'aiTitle' | 'type'>): string {
  return o.title || o.aiTitle || UNTITLED_LABEL[o.type] || o.type;
}
