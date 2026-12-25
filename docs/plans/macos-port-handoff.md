# macOS port: start here on a new Mac

**Delete this file before the pull request.** It hands the work from one Mac to another. The design and
the reasons are in [macos-port.md](macos-port.md); this file says how to set up, what is done, what to
do next and which rules hold.

**If you are the coding agent:** the user has asked you to finish the macOS port on this Mac and
install a fully working Tesseract in `/Applications`. Read `CLAUDE.md`, then this file, then
`macos-port.md`, and work through "What to do" in order without waiting for more instructions, except
where "Ask first" says so.

**If you are the user:** the commands you run yourself are the ones in "Set up a fresh Mac" that ask for your
Mac password or a GitHub sign-in. The agent does the rest.

## Rules

- **Never push to `main`.** Work only on `Nishant/macDev`. Install the hook below on every new clone.
- Committing and pushing to `Nishant/macDev` is allowed. **Ask first** before opening a pull request,
  publishing a release, or using a real Vault or the user's everyday phone app.
- Commit messages are one short line, with no `Co-Authored-By` and no tool attribution.
- Commit only this project's files. Never `git add` anything else that happens to be in the folder.
- **Nothing in Documents, Desktop or any folder iCloud syncs**: not the checkout, not the test Vault, not the
  models. iCloud uploaded gigabytes of build files, slowed the first Mac down and turned files inside `.git`
  into online-only placeholders.
- Keep Windows behaviour the same. Mac code goes behind `#[cfg(target_os = "macos")]` or `isMacOS`.
- `bun` only, never npm, npx, yarn or pnpm. Tests only through `bun run test`, `test:rust`, `test:ts`, `test:mobile`.
- `CLAUDE.md` asks for the `/homonid` skill. If it isn't installed on this Mac, keep replies short and plain.
- If the user is using the Mac, run long builds as `taskpolicy -b <command>` with `CARGO_BUILD_JOBS=4`.
- Keep a list of everything you install (see "Uninstall").

## Set up a fresh Mac

```bash
xcode-select --install          # opens a window; wait until it finishes
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"   # asks for the Mac password
eval "$(/opt/homebrew/bin/brew shellenv)"
brew install cmake gh
gh auth login                   # GitHub.com, HTTPS, sign in with the browser
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
curl -fsSL https://bun.sh/install | bash
```

Open a new terminal, then:

```bash
mkdir -p ~/Developer && cd ~/Developer
gh repo clone Sah-Nikhil/Tesseract && cd Tesseract
git switch Nishant/macDev
cat > .git/hooks/pre-push <<'HOOK'
#!/bin/sh
# Local guard: never push to main from this copy.
while read -r _ _ remote_ref _; do
  [ "$remote_ref" = "refs/heads/main" ] && { echo "Blocked: pushing to main is not allowed from this copy." >&2; exit 1; }
done
exit 0
HOOK
chmod +x .git/hooks/pre-push
git config user.name && git config user.email   # set both if empty
bun install --frozen-lockfile
bunx --version                  # must work: the typecheck script calls it
```

Write down the chip, memory and macOS version (`system_profiler SPHardwareDataType`, `sw_vers`) for the test
record. Have about 40 GB free.

## What is done

The table in [macos-port.md § Progress](macos-port.md#progress-2026-12-25) has every part and its state. In short:
the Mac code for quitting, the Dock, the menu bar, shortcuts, AI setup, `whisper-server`, backup and
packaging is written and compiles. **The app has never been opened on a Mac, the Rust tests have never finished on
one, and no app bundle has been built.**

Where things are:

| Topic | Files |
|---|---|
| Quit, disks | `apps/desktop/src-tauri/src/macos.rs`, `close.rs`, `backup.rs` |
| Dock, menu bar, close button | `lib.rs`, `tray.rs` |
| Shortcuts, wording | `apps/desktop/src/lib/shortcuts.ts`, `lib/platform.ts`, `screens/Settings.tsx`, `components/StartupSection.tsx` |
| AI engines and models | `ai/catalog.rs`, `ai/download.rs`, `ai/setup.rs`, `models_host/mod.rs`, `packages/shared/ai-setup/desktop-macos.json` |
| `whisper-server` | `scripts/build-whisper-server-macos.ts` (`bun run whisper:macos`), `tauri.bundle.macos.conf.json` |
| App and disk image | `scripts/build-macos.ts` (`bun run build:macos`), `tauri.macos.conf.json`, `Info.plist` |
| CI | `.github/workflows/macos.yml`, the Mac job in `release.yml` |

## What to do, in order

1. **Merge `main` into the branch.** v0.40 (pull requests #65 to #67) landed after the branch was made. A trial merge
   gave one conflict, in `apps/desktop/src-tauri/src/lib.rs`. After it, read what v0.40 changed in `ai/setup.rs`,
   `ai/download.rs`, `ai/slots.rs` and the bundle configs: it adds a Hindi engine built for Windows only. The Mac must
   neither offer that engine nor fail because it is missing.
2. **Checks.** `bun run typecheck`, `bun run lint`, `bun run test`. A test that only makes sense on Windows gets
   `#[cfg(windows)]`; a test that finds a real Mac bug gets a fix.
3. **`bun run whisper:macos`**, so a development build finds `whisper-server`.
4. **Open the app** as a separate test app (below) with a new empty Vault such as `~/TesseractTest`. Check notes,
   drawings, a photo dropped from Finder, paste, a canvas, search, a restart, `.m4a` and `.ogg` playback. Then the Mac
   behaviour: ⌘ shortcuts, typing and pressing ⌘Q at once (the text must be saved), Dock → Quit, the red button hides,
   a Dock click brings the window back, the menu bar icon in light and dark.
5. **AI.** Install everything through the app's own setup, from an empty app-data folder. Run a real job in each of the
   five slots and confirm the servers use the GPU. Record memory and time per slot. The large model needs about 6 GB
   with its two request slots; if this Mac swaps, use one slot (`GENERATIVE_PARALLEL` in `ai/chat.rs`, which also sets
   `-c`) or a smaller model on low-memory Macs, and ask the user which.
6. **Install.** `bun run build:macos`, check with `codesign --verify --deep --strict`, install from the `.dmg` into
   `/Applications`, open it, restart the Mac, open it again.
7. **System features** (step 5 of the plan): launch at login, phone sync over Tailscale and Wi-Fi, the local network
   permission, sleep and wake, backup to a USB drive. These need the user; ask when you get there.
8. **Docs.** Amend ADR-0019 (a local Mac build works, D4 changed), update `macos-port.md`, `KNOWN_ISSUES.md`,
   `docs/ops/run.md`, `docs/ops/models.md`, `WHATS_LEFT.md`, the Mac notes in the `CLAUDE.md` files, and add a "macOS port"
   section to `docs/records/user_test.md`. Tick only what was seen on the Mac.
9. Commit and push along the way. At the end, tell the user what was seen working and what was only tested in code.

**Finished means:** Tesseract opens from `/Applications` after a restart, keeps its notes, quits without losing text,
and all five AI slots complete a real job.

## Run it as a separate test app

Never test against the real app's data. A different identifier gives the test app its own data folder,
`~/Library/Application Support/com.v3sper.tesseract.test`:

```bash
bun --cwd=apps/desktop run tauri dev \
  --config '{"identifier":"com.v3sper.tesseract.test","productName":"TesseractTest"}'
```

**Driving the window from a terminal.** macOS blocks screenshots and clicks from an agent until the user allows Screen
Recording and Accessibility for the terminal app in System Settings → Privacy & Security. Without that, this
Vite config runs JavaScript inside the real window. Its queue has been tried against the dev server, not yet in the app's own window. Save it outside the repository
as `vite.config.mts` (the ending matters) and put the checkout's absolute path in both places marked `/PATH/TO`:

```ts
import base from "/PATH/TO/Tesseract/apps/desktop/vite.config"; // the checkout's absolute path, here and below
const REPO = "/PATH/TO/Tesseract";
const q: any[] = []; const waiters: any[] = []; const pending = new Map<string, any>(); let n = 0;
const body = (req: any) => new Promise<string>((r) => { let s = ""; req.on("data", (d: any) => (s += d)); req.on("end", () => r(s)); });
const client = `(async()=>{const I=window.__TAURI_INTERNALS__;window.inv=(c,a)=>I.invoke(c,a);
window.$t=(s,root=document)=>[...root.querySelectorAll('button,a,[role=button],[role=menuitem],[role=switch],label')].find(e=>(e.innerText||e.getAttribute('aria-label')||e.title||'').trim().startsWith(s));
window.errs=[];addEventListener('error',e=>errs.push(String(e.message)));addEventListener('unhandledrejection',e=>errs.push('rej '+String(e.reason)));
for(;;){try{const r=await fetch('/__h/next');if(r.status!==200){continue}const {id,code}=await r.json();let out;try{out={ok:await (0,eval)('(async()=>{'+code+'})()')}}catch(e){out={err:String(e&&e.stack||e)}}
await fetch('/__h/result?id='+id,{method:'POST',body:JSON.stringify(out)})}catch(e){await new Promise(r=>setTimeout(r,500))}}})();`;
export default async (env: any) => {
  const b: any = typeof base === "function" ? await (base as any)(env) : base;
  return { ...b, root: `${REPO}/apps/desktop`, cacheDir: `${REPO}/node_modules/.vite-harness`,
    plugins: [...b.plugins, { name: "h",
      transformIndexHtml: () => [{ tag: "script", children: client, injectTo: "head" }],
      configureServer(s: any) { s.middlewares.use(async (req: any, res: any, next: any) => {
        const u = req.url || "";
        if (!u.startsWith("/__h/")) return next();
        if (u.startsWith("/__h/next")) {
          const give = (j: any) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(j)); };
          if (q.length) return give(q.shift());
          const w = { give, t: setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); res.statusCode = 204; res.end(); }, 20000) };
          waiters.push(w); req.on("close", () => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); clearTimeout(w.t); } }); return;
        }
        if (u.startsWith("/__h/result")) { const id = u.split("id=")[1]!; const r = pending.get(id); pending.delete(id); r?.(await body(req)); return res.end(); }
        const code = await body(req); const id = String(++n); const job = { id, code };
        pending.set(id, (t: string) => res.end(t));
        setTimeout(() => { if (pending.delete(id)) res.end('{"err":"timeout"}'); }, 55000);
        const w = waiters.shift(); if (w) { clearTimeout(w.t); w.give(job); } else q.push(job);
      }); } }] };
};
```

Start the app with this added to the `--config` JSON:
`"build":{"beforeDevCommand":"bun x vite --config /path/to/vite.config.mts"}`. Then:

```bash
curl -s --data-binary 'return await inv("vault_status")' http://localhost:1420/__h/run
curl -s --data-binary '$t("Use default").click(); return document.body.innerText.slice(0,500)' http://localhost:1420/__h/run
```

`inv` calls a Rust command, `$t` finds a button by its text, and `errs` lists page errors. It can't show how the
window looks: ask the user, or get the permission.

## Uninstall

The user was promised one script at the end that removes everything and **asks before it touches notes**. It covers:

- `/Applications/Tesseract.app`
- `~/Library/Application Support/com.v3sper.tesseract`, the same with `.test`, and the `.vault` folder beside each
- `~/Library/Caches`, `~/Library/WebKit`, `~/Library/Preferences` and `~/Library/Saved Application State` entries with those names
- the login item in `~/Library/LaunchAgents`
- the checkout (`node_modules` and `target` are the large part) and `~/.bun/install/cache`
- the test Vault, and only after asking, any real one
- tools installed for this: Rust (`rustup self uninstall`), bun, and Homebrew's cmake and gh. Ask before removing these:
  other projects may use them.
