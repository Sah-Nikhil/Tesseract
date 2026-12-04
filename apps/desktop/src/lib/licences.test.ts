import { describe, expect, test } from "bun:test";
import type { LicenceComponent } from "@tesseract/shared";

import { filterLicences, licenceKey, licenceMatches, licencePanelId } from "./licences";

const row = (over: Partial<LicenceComponent>): LicenceComponent => ({
  kind: "crate",
  name: "serde",
  version: "1.0.0",
  licence: "MIT OR Apache-2.0",
  licenceName: "MIT License (MIT) OR Apache License 2.0 (Apache-2.0)",
  repository: null,
  texts: [],
  canonical: false,
  ...over,
});

const libopus = row({
  kind: "c",
  name: "libopus",
  version: "1.6.1",
  licence: "BSD-3-Clause",
  licenceName: 'BSD 3-Clause "New" or "Revised" License (BSD-3-Clause)',
});
const react = row({ kind: "npm", name: "react", version: "19.1.0", licence: "MIT", licenceName: "MIT License (MIT)" });
const rows = [row({}), libopus, react];

describe("licences", () => {
  test("v0_36_1 search matches name, version, SPDX id and licence name, ignoring case and spaces", () => {
    expect(filterLicences(rows, "  LIBOPUS ")).toEqual([libopus]);
    expect(filterLicences(rows, "19.1")).toEqual([react]);
    expect(filterLicences(rows, "bsd-3")).toEqual([libopus]);
    expect(filterLicences(rows, "revised")).toEqual([libopus]);
    expect(filterLicences(rows, "mit").map((c) => c.name)).toEqual(["serde", "react"]);
  });

  test("v0_36_1 a blank search shows every row and an unmatched one shows none", () => {
    expect(filterLicences(rows, "   ")).toEqual(rows);
    expect(filterLicences(rows, "gpl")).toEqual([]);
  });

  test("v0_36_1 a component with no declared licence is still found by name", () => {
    const bare = row({ name: "mystery", licence: null, licenceName: null });
    expect(licenceMatches(bare, "myst")).toBe(true);
    expect(licenceMatches(bare, "mit")).toBe(false);
  });

  test("v0_36_1 two versions of one package get different keys and panel ids", () => {
    const a = row({ name: "@radix-ui/react-id", version: "1.0.0", kind: "npm" });
    const b = row({ name: "@radix-ui/react-id", version: "1.1.0", kind: "npm" });
    expect(licenceKey(a)).not.toBe(licenceKey(b));
    expect(licencePanelId(a)).not.toBe(licencePanelId(b));
    expect(licencePanelId(a)).toMatch(/^[\w-]+$/);
  });
});
