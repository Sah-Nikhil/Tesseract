// v0.36.1 (ADR-0056): the pure parts of Settings → About → Third-party licences
// (`components/ThirdPartyLicences.tsx`), so the search and the row keys have tests.

import type { LicenceComponent, LicenceKind } from "@tesseract/shared";

/** One row's identity. Name alone is not enough: two versions of one package can ship. */
export const licenceKey = (c: LicenceComponent) => `${c.kind}:${c.name}@${c.version}`;

/** The id of a row's expanded panel, for `aria-controls`: letters, digits, `-` and `_` only. */
export const licencePanelId = (c: LicenceComponent) =>
  `licence-${c.kind}-${c.name}-${c.version}`.replace(/[^\w-]/g, "-");

/** What the kind badge says. `c` alone reads as a typo. */
export const KIND_LABEL: Record<LicenceKind, string> = { crate: "crate", c: "C library", npm: "npm", font: "font", data: "word list", model: "speech model" };

/** Name, version, SPDX id or licence name: whatever someone types to find a row. */
export function licenceMatches(c: LicenceComponent, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [c.name, c.version, c.licence ?? "", c.licenceName ?? ""].some((s) => s.toLowerCase().includes(needle));
}

/** The rows a query shows, in the file's order. A blank query shows every row. */
export const filterLicences = (components: LicenceComponent[], query: string) =>
  components.filter((c) => licenceMatches(c, query));
