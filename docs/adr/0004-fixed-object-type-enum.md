# Object Types are a fixed, code-defined enum, not user-extensible

The v1 set is: Note, Voice Memo, PDF, Image, Video, Bookmark, Website, Canvas Drawing, Task, Project, Contact, Idea, Code Snippet, Research Paper. Every type shares a common base schema (Tags, backlinks, AI summary, AI-generated title, created/modified dates, source, attachments, relationships); a few types add their own type-specific fields (e.g. Task: status + due date; Contact: email/phone/handle; Project: a curated list of member Objects).

## Considered Options

- Fully user-definable custom types with arbitrary fields — rejected: real flexibility is already provided by Tags and Collections, so open-ended types would add significant schema-validation and UI complexity for little additional expressiveness.

## Consequences

Adding a new Object Type later is a code change, not a runtime or user action.
