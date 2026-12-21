import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.37.1 (device run F4, 2026-12-16): a bookmark comment typed on the phone was lost when the
// user pressed Back with the box still focused: it was saved only on blur, and leaving the screen
// never blurred it. The user's decision: leaving with a changed comment asks "Save this
// comment?" with Save / Discard / Keep editing. The decision itself is the pure
// `lib/comment-leave.ts` (jest); this reads its wiring in the note screen, which imports native
// code jest cannot load.

const screen = readFileSync(join(import.meta.dir, "../../apps/mobile/src/app/note/[id].tsx"), "utf8");
const bookmark = screen.slice(screen.indexOf("function BookmarkDetail("), screen.indexOf("type LeaveAction"));

describe("v0_37_1 Back with an unsaved bookmark comment asks first", () => {
  test("v0_37_1 the native stack guards removal and the screen replays the intercepted action", () => {
    expect(screen.includes("import { usePreventRemove, type NavigationAction } from 'expo-router/react-navigation';")).toBe(true);
    expect(/usePreventRemove\(\s*isSaving \|\| commentLeaveAction\(draft,[^\n]*\) === 'ask'/.test(bookmark)).toBe(true);
    expect(bookmark.includes("setPendingLeave(data.action);")).toBe(true);
    expect(bookmark.includes("navigation.dispatch(action);")).toBe(true);
  });

  test("v0_37_1 the question is the app's Sheet with Save, Discard and Keep editing", () => {
    expect(bookmark.includes("<Sheet open onClose={keepEditing} dismissible={!isSaving} title={COMMENT_LEAVE_TITLE}>")).toBe(true);
    for (const label of ["COMMENT_SAVE", "COMMENT_DISCARD", "COMMENT_KEEP_EDITING"]) {
      expect(new RegExp(`label=\\{${label}\\}\\s+disabled=\\{isSaving\\}`).test(bookmark)).toBe(true);
    }
    // Save writes the comment before the screen goes; Discard just goes.
    expect(/void saveComment\(text\)\s*\.then\(\(\) => leave\(pendingLeave\)\)/.test(bookmark)).toBe(true);
    expect(/label=\{COMMENT_DISCARD\}[^>]*onPress=\{\(\) => \{\s*if \(!saving\.current\) leave\(pendingLeave\)/.test(bookmark)).toBe(true);
  });

  test("v0_37_1 a blur while the question is up never saves behind the answer", () => {
    expect(bookmark.includes("if (holdBlur.current || allowLeave.current || saving.current) return;")).toBe(true);
    expect(/holdBlur\.current = true;\s+setPendingLeave\(data\.action\);/.test(bookmark)).toBe(true);
    expect(/await setBookmarkComment\([^;]+;\s+savedHere\.current =/.test(bookmark)).toBe(true);
  });
});
