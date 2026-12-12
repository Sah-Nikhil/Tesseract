import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, open, test, type Page } from "./fixtures";

/**
 * v0.39 fix round 1 (review P3-4): capture a scene the real Excalidraw editor made, for the Rust
 * tests (`drawing_text`, the fingerprint) to read, so they don't only test JSON written by the
 * same hands that wrote the parser.
 *
 * Run only on purpose — it writes a file in the repo:
 *   CAPTURE_SCENE=1 bunx playwright test tests/visual/capture-scene.spec.ts   (in apps/desktop)
 * It opens a new drawing in the browser build (Tauri mocked), draws with the mouse and keyboard
 * — a pen stroke, a box with text typed into it, a named frame, an ellipse then deleted, a photo
 * dropped in — and writes the element array the editor saved to
 * `src-tauri/fixtures/drawings/editor-made-scene.json`. All content is neutral and synthetic.
 */

test.skip(!process.env.CAPTURE_SCENE, "writes a fixture file; run with CAPTURE_SCENE=1");

type Handler = (a: Record<string, unknown>) => unknown;
type MockWindow = Window & { __tesseract_mock: { getCommand: (c: string) => Handler | undefined } };

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "..", "..", "src-tauri", "fixtures", "drawings", "editor-made-scene.json");

async function tool(page: Page, name: string) {
  await page.locator(`[data-testid="toolbar-${name}"]`).click({ force: true });
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
}

test("capture an editor-made scene", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.getByRole("button", { name: "Drawing", exact: true }).first().click();
  await page.locator(".excalidraw").first().waitFor();
  await page.waitForTimeout(1500);

  // A named frame first, so the other shapes can sit inside it.
  await page.keyboard.press("Escape");
  await page.locator(".excalidraw").click({ position: { x: 1000, y: 650 } });
  await page.keyboard.press("f");
  await drag(page, [260, 230], [900, 640]);
  await page.keyboard.press("Escape");
  // Rename it: double-click its name above the top-left corner.
  await page.mouse.dblclick(275, 222);
  await page.waitForTimeout(200);
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Ground floor");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");

  // A pen stroke.
  await tool(page, "freedraw");
  await page.mouse.move(300, 560);
  await page.mouse.down();
  for (let i = 0; i <= 20; i++) await page.mouse.move(300 + i * 8, 560 + Math.round(Math.sin(i / 3) * 20));
  await page.mouse.up();

  // A box with text typed into it (text bound to the container).
  await tool(page, "rectangle");
  await drag(page, [300, 290], [520, 400]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kitchen");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // An ellipse, then deleted: it stays in the scene marked `isDeleted`.
  await tool(page, "ellipse");
  await drag(page, [560, 300], [640, 380]);
  await page.keyboard.press("Delete");
  await page.keyboard.press("Escape");

  // A photo dropped in (a drawn, neutral picture: sky and a circle).
  await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 160;
    c.height = 100;
    const g = c.getContext("2d")!;
    g.fillStyle = "rgb(120,160,200)";
    g.fillRect(0, 0, 160, 100);
    g.fillStyle = "rgb(240,220,120)";
    g.beginPath();
    g.arc(110, 40, 22, 0, Math.PI * 2);
    g.fill();
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "photo.png", { type: "image/png" }));
    const target = document.querySelector(".excalidraw .excalidraw__canvas.interactive") ?? document.querySelector(".excalidraw")!;
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, clientX: 760, clientY: 520, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(1500);
  await page.keyboard.press("Escape");

  // Leave: Back waits until the scene and the photo are stored.
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.locator(".board-card").first().waitFor();

  const { elements, files } = await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const drawings = w.__tesseract_mock.getCommand("list_objects")!({ objectType: "canvas_drawing" }) as { id: string; content: string }[];
    const id = drawings[0].id;
    const files = w.__tesseract_mock.getCommand("drawing_files")!({ drawingId: id }) as { fileId: string }[];
    return { elements: JSON.parse(drawings[0].content) as Record<string, unknown>[], files: files.map((f) => f.fileId) };
  });
  await page.screenshot({ path: join(HERE, "..", "..", "..", "..", "tmp", "capture-scene.png") });

  // Every feature the Rust tests need is really there.
  const live = elements.filter((e) => !e.isDeleted);
  expect(live.some((e) => e.type === "freedraw")).toBe(true);
  const box = live.find((e) => e.type === "rectangle");
  expect(box).toBeTruthy();
  const label = live.find((e) => e.type === "text" && e.containerId === box!.id);
  expect(label?.originalText).toBe("Kitchen");
  expect(live.find((e) => e.type === "frame")?.name).toBe("Ground floor");
  expect(elements.some((e) => e.type === "ellipse" && e.isDeleted === true)).toBe(true);
  const img = live.find((e) => e.type === "image");
  expect(typeof img?.fileId).toBe("string");
  expect(files).toContain(img!.fileId as string);

  writeFileSync(OUT, JSON.stringify(elements, null, 2) + "\n");
});
