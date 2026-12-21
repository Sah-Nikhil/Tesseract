import { expect, open, test, unhandledCommands } from "./fixtures";

/**
 * v0.37.1 (the user's decision of 2026-12-16): a memo whose transcription stayed in a script none
 * of its languages use (a Hindi memo written as Urdu, in Arabic script) stores no transcript. Its
 * failed `transcribe` job carries the message, and the Memo View shows it in place of the empty
 * transcript, with "Transcribe again". What the Rust core decides (the re-decode, the failure at
 * once, nothing stored) is `cargo test v0_37_1_`.
 */

const MESSAGE = "Couldn't transcribe this memo in Hindi.";

test("v0_37_1 a memo that stayed in the wrong script says so and offers Transcribe again", async ({ page }) => {
  await open(page);
  await page.evaluate((message) => {
    type Obj = Record<string, unknown> & { id: string };
    const mock = (window as unknown as {
      __tesseract_mock: {
        getCommand: (c: string) => ((a: Record<string, unknown>) => unknown) | undefined;
        setCommand: (c: string, h: (a: Record<string, unknown>) => unknown) => void;
      };
    }).__tesseract_mock;
    const get = mock.getCommand("get_object")!;
    mock.setCommand("get_object", (a) => {
      const o = get(a) as Obj | null;
      if (!o || o.id !== "obj-memo-standup") return o;
      return { ...o, content: null, transcriptSegments: null, transcriptOriginal: null, transcriptBy: "desktop_pending" };
    });
    mock.setCommand("failed_jobs_for_object", (a) =>
      a.objectId === "obj-memo-standup"
        ? [
            {
              id: "job-transcribe-1",
              jobType: "transcribe",
              objectId: "obj-memo-standup",
              objectTitle: "Walk-and-talk",
              attempts: 1,
              lastError: message,
              lastFailedAt: 0,
            },
          ]
        : [],
    );
  }, MESSAGE);
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  const line = page.getByTestId("memo-wrong-script");
  await expect(line).toContainText(MESSAGE);
  await expect(page.getByText("No transcript.", { exact: false })).toHaveCount(0);
  const again = line.getByRole("button", { name: "Transcribe again" });
  await expect(again).toBeEnabled();
  await page.screenshot({ path: "../../screenshots/desktop/memo-wrong-script.png" });
  await again.click();
  await expect(page.getByText("Transcribing again on this computer")).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_37_1 a memo with no such failure shows no message", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("Okay so the point of point twelve").waitFor();
  await expect(page.getByTestId("memo-wrong-script")).toHaveCount(0);
});
