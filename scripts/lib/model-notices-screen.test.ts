// The phone shows the notices for models and word lists under Settings → About → Licences.
//
// The screen and the Settings row import native code jest cannot load, so this scans the source:
// the row must route to the screen, and the screen must render each notice's licence text,
// credit and citation from `MODEL_NOTICES` (never a copy of them).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "../../apps/mobile/src/app");
const read = (f: string) => readFileSync(join(APP, f), "utf8");

describe("v0_37 model notices reach the phone's Settings", () => {
  test("v0_37 About links to the notices screen, which renders every notice from MODEL_NOTICES", () => {
    const settings = read("settings.tsx");
    const about = settings.slice(settings.indexOf("function AboutSection()"));
    expect(about).toContain(`<LinkRow label="Licences" onPress={() => router.push('/model-notices')} />`);

    const screen = read("model-notices.tsx");
    expect(screen).toContain('<ScreenHeader title="Licences"');
    expect(screen).toContain("import { MODEL_NOTICES } from '@tesseract/shared';");
    expect(screen).toContain("MODEL_NOTICES.map((n) =>");
    for (const field of ["{n.credit}", "{n.citation}", "{n.licenceName}", "{n.licenceText}"]) expect(screen).toContain(field);
    // Nothing restated by hand on the screen.
    expect(screen).not.toContain("ARTPARK");
  });
});
