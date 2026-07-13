# Sync mutates, Insights only ever suggests

The "AI organizes my stuff" concept is split into two processes with a hard boundary. Sync is explicit and button-triggered, and is the only process allowed to mutate an Object's Primary Collection, Tags, or Collections. Insights (aka Nudges) runs continuously/in the background and only ever surfaces suggestions (duplicates, related Objects, "this belongs to Startup X") that the user must approve before anything actually changes.

## Consequences

A background process can never silently touch a Pinned Object or reorganize the Vault without consent. All autonomous mutation goes through the one auditable, user-invoked Sync action; Insights is purely additive and reversible by simply dismissing a suggestion.
