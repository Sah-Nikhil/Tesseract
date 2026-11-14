import { emit, expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.32 Stage B: Settings → Phone sync over the encrypted phone connection (ADR-0055).
 *
 * The desktop key and its two failure states (D6), the firewall row (D13), the UDP
 * port (D7), each phone's Device Key and path, the QR refusing while Phone sync isn't
 * running, and the approval dialog's short code (D5). The mock can't see DPAPI, netsh
 * or a UAC prompt; `user_test.md` § v0.32 is where those get settled.
 */

/** What a command answers on this page: a value, or a rejection with Rust's string. */
type Answer = { value: unknown } | { error: string };

/** Replace commands for this page, counting each call in `window.__calls`. */
async function answer(page: Page, answers: Record<string, Answer>) {
  await page.addInitScript((map) => {
    const w = window as unknown as {
      __calls: Record<string, number>;
      __tesseract_mock?: {
        setCommand: (c: string, h: () => unknown) => void;
        failCommand: (c: string, message: string) => void;
      };
    };
    w.__calls = {};
    const install = window.setInterval(() => {
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      for (const [name, a] of Object.entries(map)) {
        if ("error" in a) {
          w.__tesseract_mock.failCommand(name, a.error);
          continue;
        }
        w.__tesseract_mock.setCommand(name, () => {
          w.__calls[name] = (w.__calls[name] ?? 0) + 1;
          return a.value;
        });
      }
    }, 0);
  }, answers);
}

const calls = (page: Page, command: string) =>
  page.evaluate((c) => (window as unknown as { __calls: Record<string, number> }).__calls[c] ?? 0, command);

async function phoneSync(page: Page) {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "Phone sync", exact: true }).click();
  await page.getByText("Desktop key", { exact: true }).waitFor();
}

/** `server_status` in one of the two identity states: not running, retries stopped. */
const blocked = (identityState: string, identityError: string | null, error: string) => ({
  value: {
    running: false,
    error,
    desktopKeyShort: null,
    relayUrl: null,
    udpPort: null,
    portFallback: false,
    identityState,
    identityError,
  },
});

const DIRECT_ALLOW = "Phones sync directly. Allow makes the first sync after the phone app opens a little faster.";

/** A Settings hint is one line (apps/desktop/CLAUDE.md § Settings): a wrapped inline span
 *  is two line boxes tall. */
async function expectOneLine(hint: ReturnType<Page["getByText"]>) {
  const lineHeight = await hint.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  const box = await hint.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeLessThan(lineHeight * 1.5);
}

const NOT_RUNNING =
  "Phone sync isn't running, so there is nothing for a phone to connect to yet. Turn it on (or fix what Settings → Phone sync reports), then show the code again.";

async function shootNetwork(page: Page, name: string) {
  const network = page.getByRole("heading", { name: "Network" }).locator("xpath=..");
  await network.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await network.screenshot({ path: `../../screenshots/desktop/${name}` });
}

for (const theme of ["dark", "light"] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ theme });

    test(`v0_32 the Network group shows the desktop key, firewall, relay and port (${theme})`, async ({ page }) => {
      await phoneSync(page);
      if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
      await expect(page.getByText("7C1E09B4")).toBeVisible();
      await expect(page.getByText(DIRECT_ALLOW)).toBeVisible();
      await expectOneLine(page.getByText(DIRECT_ALLOW, { exact: true }));
      await expect(page.getByText("https://euc1-1.relay.n0.iroh-canary.iroh.link./")).toBeVisible();
      await expect(page.getByText("Listening on UDP 8787.")).toBeVisible();
      // The phone's own row: its Device Key and how it is connected.
      await expect(page.getByText("3F9A21C0")).toBeVisible();
      await expect(page.getByText("· direct", { exact: true })).toBeVisible();
      // v0.32 retired the cleartext switch.
      await expect(page.getByText("Allow sync over local Wi-Fi")).toHaveCount(0);
      await expect(page).toHaveScreenshot(`phone-sync-top-${theme}.png`);
      await shootNetwork(page, `phone-sync-network-${theme}.png`);
      expect(await unhandledCommands(page)).toEqual([]);
    });

    test(`v0_32 the Direct connections row shows while Phone sync is off (${theme})`, async ({ page }) => {
      // A fresh install: Phone sync has never been turned on. Written through the
      // mock's own `update_settings` before the app's first read.
      await page.addInitScript(() => {
        const w = window as unknown as {
          __tesseract_mock?: unknown;
          __TAURI_INTERNALS__?: { invoke: (c: string, a: unknown) => Promise<unknown> };
        };
        const install = window.setInterval(() => {
          if (!w.__tesseract_mock || !w.__TAURI_INTERNALS__) return;
          window.clearInterval(install);
          void w.__TAURI_INTERNALS__.invoke("update_settings", { patch: { serverEnabled: false } });
        }, 0);
      });
      await open(page);
      await rail(page, "Settings");
      await page.getByRole("button", { name: "Phone sync", exact: true }).click();
      await expect(page.getByRole("switch", { name: "Phone sync" })).not.toBeChecked();
      await expect(page.getByText("Direct connections", { exact: true })).toBeVisible();
      await expect(page.getByText(DIRECT_ALLOW)).toBeVisible();
      await expectOneLine(page.getByText(DIRECT_ALLOW, { exact: true }));
      await expect(page.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
      // The rest of the pane stays hidden until Phone sync is on.
      await expect(page.getByRole("heading", { name: "Network" })).toHaveCount(0);
      await expect(page.getByText("Desktop key", { exact: true })).toHaveCount(0);
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`phone-sync-off-firewall-${theme}.png`);
      expect(await unhandledCommands(page)).toEqual([]);
    });

    test(`v0_32 an unreadable desktop key stops Phone sync and offers the reset (${theme})`, async ({ page }) => {
      await answer(page, {
        server_status: blocked(
          "unreadable",
          "DPAPI decrypt failed: The data is invalid. (0x8007000D)",
          "This desktop's key can't be read (DPAPI decrypt failed: The data is invalid. (0x8007000D)), so Phone sync won't start. Reset the desktop identity in Settings → Phone sync, then re-pair your phones.",
        ),
        reset_desktop_identity: { value: null },
      });
      await phoneSync(page);
      await expect(page.getByText("This desktop's key can't be read, so Phone sync won't start.")).toBeVisible();
      await expect(page.getByText("Reason: DPAPI decrypt failed: The data is invalid. (0x8007000D).")).toBeVisible();
      // The switch's generic "Couldn't start … Retrying." would be untrue here.
      await expect(page.getByText("Retrying.", { exact: false })).toHaveCount(0);
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`phone-sync-key-unreadable-${theme}.png`);

      await page.getByRole("button", { name: "Reset desktop identity" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByRole("heading")).toHaveText("Reset the desktop identity?");
      await expect(dialog).toContainText("Every phone is disconnected and must re-pair");
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`phone-sync-reset-confirm-${theme}.png`);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      expect(await calls(page, "reset_desktop_identity")).toBe(0);

      await page.getByRole("button", { name: "Reset desktop identity" }).click();
      await dialog.getByRole("button", { name: "Reset and disconnect phones" }).click();
      await expect(dialog).toBeHidden();
      expect(await calls(page, "reset_desktop_identity")).toBe(1);
    });

    test(`v0_32 a restored Vault waits for the re-pair confirmation (${theme})`, async ({ page }) => {
      await answer(page, {
        server_status: blocked(
          "needsRepairConfirmation",
          null,
          "This Vault was paired from another computer. Re-pair your phones in Settings → Phone sync to start Phone sync on this one.",
        ),
        confirm_repair_after_restore: { value: null },
        reset_desktop_identity: { value: null },
      });
      await phoneSync(page);
      await expect(page.getByText("This Vault was paired from another computer.", { exact: true })).toBeVisible();
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`phone-sync-key-repair-${theme}.png`);

      await page.getByRole("button", { name: "Re-pair phones" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByRole("heading")).toHaveText("Re-pair your phones?");
      await dialog.getByRole("button", { name: "Disconnect and re-pair" }).click();
      await expect(dialog).toBeHidden();
      expect(await calls(page, "confirm_repair_after_restore")).toBe(1);
      expect(await calls(page, "reset_desktop_identity")).toBe(0);
    });

    test(`v0_32 the QR says why it can't be shown while Phone sync isn't running (${theme})`, async ({ page }) => {
      await answer(page, { pairing_info: { error: NOT_RUNNING } });
      await phoneSync(page);
      await page.getByRole("button", { name: /pairing code/i }).click();
      const alert = page.getByRole("alert").filter({ hasText: "Phone sync isn't running" });
      await expect(alert).toHaveText(NOT_RUNNING);
      // No QR, and no blank box where it would have been.
      await expect(page.getByText("Expires in", { exact: false })).toHaveCount(0);
      await alert.locator("xpath=../..").screenshot({ path: `../../screenshots/desktop/phone-sync-qr-refused-${theme}.png` });
    });

    test(`v0_32 the approval dialog shows the phone's Device Key (${theme})`, async ({ page }) => {
      await phoneSync(page);
      await emit(page, "pairing-request", {
        requestId: "req-1",
        deviceName: "Pixel 8",
        platform: "android",
        keyShort: "3F9A21C0",
      });
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("3F9A21C0");
      await expect(dialog).toContainText("Compare this code with the one on the phone's screen.");
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`pairing-approval-${theme}.png`);
    });
  });
}

test("v0_32 Allow adds the firewall rule and the row reads it again", async ({ page }) => {
  // `firewall_allow` answers with the state from before the rule was added, so the
  // row only turns "Allowed" if the UI asks `firewall_state` again afterwards (D13).
  await page.addInitScript(() => {
    const w = window as unknown as {
      __firewall: { added: boolean; readsAfterAllow: number };
      __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
    };
    w.__firewall = { added: false, readsAfterAllow: 0 };
    const install = window.setInterval(() => {
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      w.__tesseract_mock.setCommand("firewall_state", () => {
        if (w.__firewall.added) w.__firewall.readsAfterAllow += 1;
        return w.__firewall.added ? "allowed" : "missing";
      });
      w.__tesseract_mock.setCommand("firewall_allow", () => {
        w.__firewall.added = true;
        return "missing";
      });
    }, 0);
  });
  await phoneSync(page);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByText("Phones connect directly on this network.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
  const reads = await page.evaluate(
    () => (window as unknown as { __firewall: { readsAfterAllow: number } }).__firewall.readsAfterAllow,
  );
  expect(reads).toBeGreaterThanOrEqual(1);
  await shootNetwork(page, "phone-sync-network-allowed.png");
});

// D13 amended 2026-10-19: every state but Allowed is a calm hint in the muted tone, since
// phones sync either way. Public, block-all and work networks offer no Allow; a block rule
// for this app does (decided 2026-10-19, after review r5: Allow replaces it).
for (const [state, text, allow] of [
  ["publicNetwork", "Phones still sync. For a faster first sync at home, set this network to Private in Windows.", false],
  ["blocked", "Phones sync directly. Allow replaces the rule that blocks this app, for a faster first sync.", true],
  ["blockedByRule", "Phones still sync. A rule in Windows Defender Firewall blocks this app.", false],
  ["inboundBlocked", "Phones still sync. Windows blocks all incoming connections on this network.", false],
  ["otherNetwork", "Phones still sync on this network.", false],
  [{ unknown: "Windows Firewall couldn't be read: Access is denied" }, "Couldn't check Windows Firewall. Allow for a faster first sync after the phone app opens.", true],
] as const) {
  const name = typeof state === "string" ? state : "unknown";
  test(`v0_32 the Direct connections row: ${name}`, async ({ page }) => {
    await answer(page, { firewall_state: { value: state } });
    await phoneSync(page);
    const hint = page.getByText(text, { exact: true });
    await expect(hint).toBeVisible();
    // Muted like the Port row's hint, never the amber warning colour.
    const tone = (await hint.getAttribute("class")) ?? "";
    expect(tone).toContain("text-muted-foreground");
    expect(tone).not.toContain("text-warn");
    await expectOneLine(hint);
    await expect(page.getByRole("button", { name: "Allow", exact: true })).toHaveCount(allow ? 1 : 0);
    if (name === "publicNetwork") {
      await expect(hint).toHaveAttribute("title", /Network profile type → Private/);
    }
    if (name === "blockedByRule") {
      await expect(hint).toHaveAttribute("title", "Windows Defender Firewall with Advanced Security → Inbound Rules");
    }
    if (name === "unknown") {
      await expect(hint).toHaveAttribute("title", "Windows Firewall couldn't be read: Access is denied.");
    }
    await shootNetwork(page, `phone-sync-network-firewall-${name}.png`);
    expect(await unhandledCommands(page)).toEqual([]);
  });
}

// Decided 2026-10-19 (user, after device run r7f): phones reach a direct path without the
// rule, so approving a phone asks nothing and raises no UAC prompt. Allow stays on the row.

type FakeFirewall = { state: string; allows: number; reads: number; readsAfterAllow: number; hold: boolean };

/** A firewall the page can change: `firewall_allow` flips it to allowed. Counts reads.
 *  With `hold`, Allow waits (an open UAC prompt) until `window.__fwRelease()`. */
async function fakeFirewall(page: Page, state: string, hold = false) {
  await page.addInitScript(([initial, held]) => {
    const w = window as unknown as {
      __fw: FakeFirewall;
      __fwRelease?: () => void;
      __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
    };
    w.__fw = { state: initial, allows: 0, reads: 0, readsAfterAllow: 0, hold: held };
    const install = window.setInterval(() => {
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      w.__tesseract_mock.setCommand("firewall_state", () => {
        w.__fw.reads += 1;
        if (w.__fw.allows > 0) w.__fw.readsAfterAllow += 1;
        return w.__fw.state;
      });
      w.__tesseract_mock.setCommand("firewall_allow", () => {
        w.__fw.allows += 1;
        const finish = () => {
          w.__fw.state = "allowed";
          return "missing"; // the state from before, as a slow re-read would leave it
        };
        if (!w.__fw.hold) return finish();
        return new Promise((resolve) => {
          w.__fwRelease = () => resolve(finish());
        });
      });
    }, 0);
  }, [state, hold] as const);
}

const fw = (page: Page) => page.evaluate(() => (window as unknown as { __fw: FakeFirewall }).__fw);

for (const state of ["missing", "blocked"] as const) {
  test(`v0_32 approving a phone asks nothing (${state})`, async ({ page }) => {
    await fakeFirewall(page, state);
    await phoneSync(page);
    await emit(page, "pairing-request", {
      requestId: "req-1",
      deviceName: "Pixel 8",
      platform: "android",
      keyShort: "3F9A21C0",
    });
    const pair = page.getByRole("dialog").filter({ hasText: "Pair this device?" });
    await pair.getByRole("button", { name: "Approve" }).click();
    await expect(pair).toBeHidden();
    await expect(page.getByText("Pixel 8 is now paired.")).toBeVisible();
    // Long enough for a question to have come up, had one been asked.
    await page.waitForTimeout(500);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await fw(page)).allows).toBe(0);
    // The row still offers Allow, for later.
    await expect(page.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
    if (state === "missing") await shootNetwork(page, "phone-sync-after-approval.png");
  });
}

// Review r5 (L3): while Allow's UAC prompt is open the button waits, so a second click
// can't raise a second prompt.
test("v0_32 the row's Allow waits while its UAC prompt is open", async ({ page }) => {
  await fakeFirewall(page, "missing", true);
  await phoneSync(page);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const waiting = page.getByRole("button", { name: "Waiting…" });
  await expect(waiting).toBeDisabled();
  await expect(page.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
  expect((await fw(page)).allows).toBe(1);
  await page.evaluate(() => (window as unknown as { __fwRelease: () => void }).__fwRelease());
  await expect(page.getByText("Phones connect directly on this network.")).toBeVisible();
  const after = await fw(page);
  expect(after.allows).toBe(1);
  expect(after.readsAfterAllow).toBeGreaterThanOrEqual(1);
});

test("v0_32 a taken port shows the port Phone sync fell back to", async ({ page }) => {
  await answer(page, {
    server_status: {
      value: {
        running: true,
        error: null,
        desktopKeyShort: "7C1E09B4",
        relayUrl: null,
        udpPort: 53122,
        portFallback: true,
        identityState: "ready",
        identityError: null,
      },
    },
  });
  await phoneSync(page);
  await expect(page.getByText("Port 8787 was taken, so Phone sync is using UDP 53122 for now.")).toBeVisible();
  await expect(page.getByText("None yet.", { exact: true })).toBeVisible();
  await shootNetwork(page, "phone-sync-network-port-fallback.png");
});
