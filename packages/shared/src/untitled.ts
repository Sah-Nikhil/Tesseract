import type { ObjectType } from './schema';

/**
 * v0.31.1: what an Object with no name is called, on both apps.
 *
 * The phone said "(note)", its raw type in brackets, where the desktop said "New
 * note"; and the desktop fell back to the raw type ("image", "pdf") for the rest. The
 * same untitled Object read differently depending on the device. A `Record` over every
 * type, so a new type fails the typecheck until it has a name here.
 */
export const UNTITLED_LABEL: Record<ObjectType, string> = {
  note: 'New note',
  voice_memo: 'Voice memo',
  pdf: 'PDF',
  image: 'Image',
  video: 'Video',
  bookmark: 'Bookmark',
  website: 'Website',
  canvas_drawing: 'Drawing',
  task: 'Task',
  project: 'Project',
  contact: 'Contact',
  idea: 'Idea',
  code_snippet: 'Code snippet',
  research_paper: 'Research paper',
  custom_canvas: 'Canvas',
};
