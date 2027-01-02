import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { markWindowHidden, markWindowShown, rememberKeptOnHide, setKeptOnHidePresenter, takeKeptOnHide } from "./keptOnHide";

/** What the app was asked to show, as `note:version`. */
let shown: string[] = [];
beforeEach(() => {
  shown = [];
  takeKeptOnHide();
  markWindowShown();
  setKeptOnHidePresenter((e) => shown.push(`${e.noteId}:${e.versionId}`));
});
afterEach(() => setKeptOnHidePresenter(null));

describe("offering the phone's version after a hide kept the typing over it", () => {
  test("nothing is said while the window is hidden; it is offered once when the window is back", () => {
    markWindowHidden();
    rememberKeptOnHide({ noteId: "a", versionId: "v1" });
    expect(shown).toEqual([]);
    markWindowShown();
    expect(shown).toEqual(["a:v1"]);
    markWindowHidden();
    markWindowShown();
    expect(shown).toEqual(["a:v1"]);
  });

  test("a keep that answers after the window is back is offered at once", () => {
    markWindowHidden();
    markWindowShown();
    rememberKeptOnHide({ noteId: "a", versionId: "v1" });
    expect(shown).toEqual(["a:v1"]);
  });

  test("two keeps of one Note offer only the newer version, and another Note keeps its own", () => {
    markWindowHidden();
    rememberKeptOnHide({ noteId: "a", versionId: "v1" });
    rememberKeptOnHide({ noteId: "b", versionId: "v2" });
    rememberKeptOnHide({ noteId: "a", versionId: "v3" });
    markWindowShown();
    expect(shown.sort()).toEqual(["a:v3", "b:v2"]);
  });
});
