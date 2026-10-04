import { describe, expect, test } from "bun:test";

import { SMALL_TAG_MAX, splitTags } from "./tagGroups";

const tag = (name: string, count: number) => ({ name, count });
const vault = [tag("tesseract", 16), tag("app ideas", 13), tag("docker", 1), tag("iso", 2), tag("minor", 3), tag("ferrari", 4)];

describe("splitTags", () => {
  test("v0_31_1 tags used by three Objects or fewer are tucked, the order kept", () => {
    const { shown, tucked } = splitTags(vault);
    expect(shown.map((t) => t.name)).toEqual(["tesseract", "app ideas", "ferrari"]);
    expect(tucked.map((t) => t.name)).toEqual(["docker", "iso", "minor"]);
    expect(tucked.every((t) => t.count <= SMALL_TAG_MAX)).toBe(true);
  });

  test("v0_31_1 nothing is tucked while searching", () => {
    expect(splitTags(vault, { searching: true }).tucked).toEqual([]);
  });

  test("v0_31_1 nothing is tucked when every tag is small or only one or two would go", () => {
    expect(splitTags([tag("a", 1), tag("b", 2), tag("c", 1)]).tucked).toEqual([]);
    expect(splitTags([tag("big", 9), tag("a", 1), tag("b", 2)]).tucked).toEqual([]);
  });
});
