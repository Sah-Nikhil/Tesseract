// `scripts/uninstall-macos.sh` run for real, on an invented home folder: it removes only what is
// Tesseract's, also when every question is answered yes. macOS only, like the script.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(ROOT, "scripts", "uninstall-macos.sh");
const source = readFileSync(SCRIPT, "utf8");
const onMac = process.platform === "darwin" ? test : test.skip;

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function home() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tesseract-uninstall-")));
  homes.push(dir);
  const at = (rel: string) => join(dir, rel);
  const put = (rel: string, text = "x") => {
    mkdirSync(dirname(at(rel)), { recursive: true });
    writeFileSync(at(rel), text);
  };
  return { dir, at, put, has: (rel: string) => existsSync(at(rel)) };
}
type Home = ReturnType<typeof home>;

/** Every question gets the same answer. `y` never satisfies the ones that want the word DELETE. */
function run(h: Home, answer: "y" | "DELETE", ...args: string[]): string {
  const r = Bun.spawnSync(["/bin/bash", SCRIPT, ...args], {
    env: { HOME: h.dir, PATH: "/usr/bin:/bin" },
    stdin: Buffer.from(`${answer}\n`.repeat(200)),
  });
  return r.stdout.toString() + r.stderr.toString();
}
const git = (h: Home, ...args: string[]) =>
  Bun.spawnSync(["/usr/bin/git", "-C", h.at("Developer/Tesseract"), "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    env: { HOME: h.dir, PATH: "/usr/bin:/bin" },
  });

const plist = (id: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`;
const loginItem = (program: string) => `<plist version="1.0"><dict><key>ProgramArguments</key><array><string>${program}</string></array></dict></plist>`;
const DATA = "Library/Application Support/com.v3sper.tesseract";
const APP = "Applications/Tesseract.app/Contents/Info.plist";
const LOGIN = "Library/LaunchAgents/Tesseract.plist";

describe("the Mac uninstaller", () => {
  onMac("v0_48 yes to everything removes Tesseract's own files", () => {
    const h = home();
    h.put(APP, plist("com.v3sper.tesseract"));
    h.put(LOGIN, loginItem("/Applications/Tesseract.app/Contents/MacOS/desktop"));
    h.put(`${DATA}/config.json`, "{}");
    h.put("Library/Caches/com.v3sper.tesseract/a");
    // Its config names no Vault, so the settings stay; everything else goes.
    run(h, "y");
    expect([h.has("Applications/Tesseract.app"), h.has(LOGIN), h.has("Library/Caches/com.v3sper.tesseract")]).toEqual([false, false, false]);
    expect(h.has(`${DATA}/config.json`)).toBe(true);
  });

  onMac("v0_48 a stranger's things stay, whatever is answered", () => {
    for (const answer of ["y", "DELETE"] as const) {
      const h = home();
      const theirs = [
        ".ssh/id_ed25519",
        ".ssh/id_ed25519.pub",
        ".cargo/bin/rustup",
        ".rustup/settings.toml",
        ".bun/bin/bun",
        ".bun/install/cache/a",
        "Library/Caches/desktop/a",
        "Library/WebKit/desktop/a",
      ];
      for (const f of theirs) h.put(f);
      h.put(".zshrc", 'export BUN_INSTALL="$HOME/.bun"\n');
      h.put(APP, plist("org.example.tesseract-ocr"));
      h.put(LOGIN, loginItem("/Applications/Other.app/Contents/MacOS/desktop"));
      const out = run(h, answer);
      for (const f of [...theirs, APP, LOGIN]) expect([f, h.has(f)]).toEqual([f, true]);
      expect(readFileSync(h.at(".zshrc"), "utf8")).toContain("BUN_INSTALL");
      expect(out).toContain("SSH keys");
    }
  });

  onMac("v0_48 a chosen AI folder loses only the files the app downloaded", () => {
    const h = home();
    h.put(`${DATA}/config.json`, JSON.stringify({ vaultPath: h.at("Notes"), aiDataDir: h.at("Models") }));
    const ours = [
      "Models/models/generative/Qwen3-8B-Q4_K_M.gguf",
      "Models/models/text/embeddinggemma-300M-Q8_0.gguf.part",
      "Models/bin/llama/llama-server",
      "Models/bin/llama/libggml.0.dylib",
    ];
    const theirs = ["Models/models/generative/my-own.gguf", "Models/models/image/sd.safetensors", "Models/bin/llama/my-tool", "Models/other/x"];
    for (const f of [...ours, ...theirs]) h.put(f);
    const out = run(h, "y");
    for (const f of ours) expect([f, h.has(f)]).toEqual([f, false]);
    for (const f of theirs) expect([f, h.has(f)]).toEqual([f, true]);
    expect(h.has("Models/models/text")).toBe(false); // emptied by this, so it goes
    expect(out).toContain("my-own.gguf");
  });

  onMac("v0_48 a Vault with somebody's own file inside is left alone, also deep down", () => {
    const note = "attachments/01a2ac46-bd8b-7c69-b05d-d9d0a0dd4196.m4a";
    const vault = (extra: string | null) => {
      const h = home();
      h.put(`${DATA}/config.json`, JSON.stringify({ vaultPath: h.at("Notes") }));
      for (const f of ["tesseract.db", "tesseract.config.json", note, "ai/models/text/embeddinggemma-300M-Q8_0.gguf"]) h.put(`Notes/${f}`);
      if (extra) h.put(`Notes/${extra}`);
      return h;
    };
    const asked = vault(null);
    run(asked, "y");
    expect(asked.has("Notes/tesseract.db")).toBe(true); // only the word DELETE
    for (const extra of [null, "attachments/holiday.jpg", "ai/models/text/my-own.gguf", "ai/readme.txt"]) {
      const h = vault(extra);
      const out = run(h, "DELETE");
      expect([extra, h.has("Notes")]).toEqual([extra, extra !== null]);
      if (extra) expect(out).toContain(extra);
    }
  });

  onMac("v0_48 the checkout's ignored files are named, and yes alone doesn't remove them", () => {
    const h = home();
    const repo = "Developer/Tesseract";
    h.put(`${repo}/apps/desktop/src-tauri/tauri.conf.json`, '{ "identifier": "com.v3sper.tesseract" }');
    h.put(`${repo}/.gitignore`, "tmp/\nnode_modules/\n*.keystore\n");
    git(h, "init", "-q");
    git(h, "add", "-A");
    git(h, "commit", "-qm", "a");
    git(h, "update-ref", "refs/remotes/origin/main", "HEAD"); // everything is on the server
    h.put(`${repo}/node_modules/a`);
    h.put(`${repo}/tmp/notes.txt`);
    h.put(`${repo}/release.keystore`);
    const out = run(h, "y");
    expect(out).toContain("release.keystore is ignored by git");
    expect(out).toContain("tmp/ is ignored by git");
    expect(out).not.toContain("node_modules/ is ignored");
    expect([h.has(`${repo}/node_modules`), h.has(`${repo}/tmp/notes.txt`), h.has(`${repo}/release.keystore`)]).toEqual([false, true, true]);
    run(h, "DELETE");
    expect(h.has(repo)).toBe(false);
  });

  onMac("v0_48 a dry run removes nothing", () => {
    const h = home();
    h.put(APP, plist("com.v3sper.tesseract"));
    h.put("Library/Caches/com.v3sper.tesseract/a");
    expect(run(h, "y", "--dry-run", "--tools")).toContain("would remove");
    expect([h.has(APP), h.has("Library/Caches/com.v3sper.tesseract/a")]).toEqual([true, true]);
  });

  test("v0_48 the script knows every model file the app downloads", () => {
    const slots = readFileSync(join(ROOT, "apps/desktop/src-tauri/src/ai/slots.rs"), "utf8");
    const names = [...slots.matchAll(/filename: "([^"]+)"/g)].map((m) => m[1]);
    for (const f of ["sravaani-1.5.json", "whisper-turbo.json"])
      names.push(JSON.parse(readFileSync(join(ROOT, "packages/shared/ai-setup", f), "utf8")).filename);
    expect(names.length).toBeGreaterThan(8);
    const listed = /MODEL_FILES="([^"]+)"/.exec(source)![1].split(/\s+/);
    expect(listed.sort()).toEqual([...new Set(names)].sort());
    const dirs = [...slots.matchAll(/Slot::\w+ => "([a-z-]+)"/g)].map((m) => m[1]);
    expect(/AI_SLOTS="([^"]+)"/.exec(source)![1].split(" ").sort()).toEqual([...new Set(dirs)].sort());
  });

  test("v0_48 the script never touches an SSH key", () => {
    expect(source).not.toContain("id_ed25519");
  });
});
