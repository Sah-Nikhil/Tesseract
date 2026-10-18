# Security Findings — Tesseract Assessment (2026-08-21)

White-box security assessment of the full monorepo: Tauri desktop app (`apps/desktop` — React/TS frontend + Rust core), Expo mobile app (`apps/mobile`), shared package (`packages/shared`), and workspace manifests.

> **Status as of 2026-09-15 (working-tree v0.24.11, committed as `e3a26f2`, shipped in
> releases 0.9.5 and 0.11.0 — still not run).** The header said "uncommitted, unreleased"
> until this date; it is now in a published build, which changes nothing about verification.
> All 3 application findings **fixed**; **13 of 17** dependency CVEs cleared. Remaining: 2
> brace-expansion (won't fix — see §2), 2 image-size (no upstream fix). Two of the report's
> own prescriptions were wrong and are corrected inline below. §4's hardening watchlist is
> **untouched** and is still the next phase — `"csp": null` with ~100 IPC commands exposed,
> unscoped `opener` permissions, and no vault-root containment on path-taking commands.
> See `ROADMAP.md` § v0.24.11, `docs/records/KNOWN_ISSUES.md` § v0.24.11, `docs/adr/0039-*`,
> and `docs/records/user_test.md` § v0.24.11 — **nothing here has been verified in the
> running app**, and the one genuine regression risk is whether a real redirecting bookmark
> still gets its title through the new address guard.
>
> **Re-checked against the code 2026-09-24 (`740675f`, working-tree v0.30.4).** v0.24.11 has
> since shipped in every release through 0.12.4 (through 0.14.1 as of 2026-09-26, when the
> command count below was re-measured and still 101), and `user_test.md` § v0.24.11 still has
> no run record. Every §4 item is still open as written: `"csp": null`, `opener:allow-open-url` /
> `allow-open-path` unscoped, **101** registered IPC commands, all 8 registry `sha256` pins
> `None`, no `X-Content-Type-Options` on attachment responses, and `android:allowBackup="true"`.
> §5 items 1–4 are done (v0.24.11); 5–7 are not. §4 gained one entry of our own in v0.30.2.
>
> **One finding outside this report's scope was closed by re-reading the code on 2026-09-15:**
> `docs/records/KNOWN_ISSUES.md` had carried "the API token is compared with `==`" as open
> since v0.18, but v0.21 deleted that code — there is no single API token, and
> `auth_middleware` goes through `pairing::device_for_token`, a `token_hash` lookup filtered
> by `revoked_at IS NULL`.

**Totals:** 20 findings — 8 High, 11 Medium, 1 Low. Full per-finding reports (PoC, evidence, CVSS breakdown, verbatim `fix_before`/`fix_after` blocks) live in `strix_runs/tesseract_2f14/vulnerabilities/vuln-0001.md` … `vuln-0020.md`, with the narrative report in `strix_runs/tesseract_2f14/penetration_test_report.md`.

---

## 1. Application findings

### 1.1 HIGH — Phone-sync bearer tokens travel over cleartext HTTP on all interfaces by default
**✅ FIXED (v0.24.11), partially — expiry deferred.** `default_allow_lan_fallback()` returns `false`; the pinning test was split and now asserts both the new default *and* that a written value still wins. **Item 2 (Settings warning) already existed** since v0.21 (`Settings.tsx:1025-1031`) and was left alone; a first-run paragraph was added instead. **Token expiry (item 4) deliberately deferred** to ADR-0033's encrypted transport, with the two renewal failure modes written up in ADR-0032 § Consequences. Item 5 (`probeHealth` vaultId check) and item 6 (subnet refusal) not done — both are mobile-side and belong with v0.22.
**Correction to the report:** its stated reason for the old default ("would break every paired phone") does not hold — `write_config` serialises every field, so no existing config is affected by a `#[serde(default)]` change.

**v0.32 Stage B update (not yet released; checked by device packet capture: pending).** The active
desktop server now accepts iroh QUIC/TLS 1.3 over UDP, with no plain TCP phone listener. The
phone's Vault client uses iroh, the Android manifest no longer permits cleartext traffic, and
`allowLanFallback` is ignored. A captured bearer token alone cannot authenticate: the desktop
also requires the connection's Device Key to match `devices.endpoint_id` and the row to remain
live. The earlier default and warning items are superseded by removing the fallback; token
expiry and renewal were not built, and the old `probeHealth`/subnet proposals no longer apply to
this transport. Migration 0025 revokes old Devices so they re-pair. The original assessment below
describes the old implementation.

**Report:** `vuln-0018` · **CVSS 8.1** (AV:A/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N) · **CWE-311**

**What happens:** When `allow_lan_fallback` is enabled — the shipped default — the desktop sync server binds `0.0.0.0:7414` over plain TCP with no TLS anywhere in `server/`. The phone sends a long-lived bearer token in a cleartext `Authorization` header (`apps/mobile/src/api/client.ts` builds every request as `http://…`). The `devices` table has no expiry column, so a captured token works until manually revoked. mDNS additionally advertises `{vaultId, port}` to the whole segment.

**Impact:** Anyone passively observing the same LAN segment during any sync exchange captures one header and gains full persistent read/write over the entire Vault from any host that can reach the port.

**Key locations:** `apps/desktop/src-tauri/src/vault.rs:239-241` (default true; pinning test at :941), `apps/desktop/src-tauri/src/server/mod.rs:214-222` (plain bind), `apps/mobile/app.config.ts:44` + `android/app/src/main/AndroidManifest.xml:24` (`usesCleartextTraffic=true`), `apps/desktop/src-tauri/src/db/migrations/0015_devices.sql:50-59` (no expiry).

**Fix (embedded in report as PR-ready blocks):**
1. Flip `default_allow_lan_fallback()` to return `false`; update the pinning test to assert the new default.
2. Surface a Settings warning banner when the user opts in.
3. Follow-ups: short-lived/renewable tokens (expiry column), reject bearer auth from unexpected subnets while fallback is on, verify `body.vaultId` equals the stored pairing in `probeHealth` before persisting rediscovered addresses.
4. Complete fix: the encrypted/fingerprint-pinned transport already reserved as ADR-0033.

### 1.2 MEDIUM — SSRF in link-preview enrichment
**✅ FIXED (v0.24.11), ADR-0039.** Wide blocklist (loopback, unspecified, RFC1918, link-local, ULA, multicast, broadcast, CGNAT, IPv4-in-IPv6), parse-not-prefix-match via `Url`, resolve-and-check every address, applied at **both** fetch sites. New `allow_private_link_previews` opt-out, default off.
**Two corrections to the report's patch.** (1) It resolves with `std::net::ToSocketAddrs`, which is **blocking DNS inside an `async fn`** and stalls a tokio worker — `tokio::net::lookup_host` is used instead. (2) Its CGNAT test is `(octets[1] & 0xc0) == 8`, which is wrong: `64..=127` is `& 0xc0 == 0x40`. Spelled as an explicit range, matching `server::detect_lan_addr`.
**One deviation, deliberate:** `.redirect(Policy::none())` is set, but redirects are then followed **manually** for up to 5 hops with the validator re-run on each — refusing them outright would silently kill previews for every site doing `http`→`https` or bare→`www`. **Not closed:** DNS is resolved twice (guard, then reqwest), so rebinding defeats the hostname arm; stated in ADR-0039. The failure-budget reset amplifier is also unchanged.

**Report:** `vuln-0019` · **CVSS 5.0** (AV:N/AC:L/PR:L/UI:N/S:C/C:L/I:N/A:N) · **CWE-918**

**What happens:** A paired device can push any URL as bookmark content (`POST /objects` / `PATCH /objects/:id` store content verbatim). The enrichment job auto-fetches it whenever `ai_title` is absent and `fetch_link_previews` is on (default). `fetch_preview` validates only the scheme prefix — no loopback/RFC1918/link-local/cloud-metadata guard exists anywhere in the call path — and reqwest's default policy follows up to 10 redirects, defeating any future entry-point check. A second fetch takes its target from the fetched page's own `og:image` meta tag. Results read back to the device: page title → `ai_title`, image bytes → attachment row. Failed probes reset on every Vault open, so probing re-arms indefinitely.

**Impact:** Desktop-positioned GET requests into internal networks (loopback services, LAN peers, `169.254.169.254` metadata on cloud VMs) with partial response read-back delivered to the attacker's device.

**Key locations:** `apps/desktop/src-tauri/src/link_preview.rs:196-205` (client builder, no redirect policy), `:224-229` (scheme-prefix-only check), `:238-240` (unvalidated og:image hop); `jobs/mod.rs:349-352` (auto-enqueue), `vault.rs:247-249` (default on), `jobs/mod.rs:593-598` (failure-budget reset).

**Fix (embedded in report):** one shared `ensure_previewable()` validator — scheme allowlist, IP-literal denylist (loopback/link-local/RFC1918/CGNAT/metadata/IPv4-mapped-IPv6, normalized encodings), DNS resolve-and-check of every socket address at connect time — applied at both hops, plus `.redirect(Policy::none())`. Add unit tests for decimal/hex/nip.io variants. Note CGNAT may be legitimately wanted for tailnet-hosted previews.

### 1.3 MEDIUM — Unauthenticated `/pair` lockout denial of service
**✅ FIXED (v0.24.11).** Per-source-IP token bucket (burst 20 / 60s) on the public router only. Arithmetic extracted to a pure seam (`spend_pair_budget`, `prune_pair_budgets`) with 4 tests, since the axum surface is untested by policy. **Regeneration cooldown and Host-header validation both declined**: the first puts a timer between the user and a button they pressed, the second breaks pairing by mDNS-rediscovered address and by Tailscale name — three legitimate Hosts for one server.

**Report:** `vuln-0020` · **CVSS 4.3** (AV:A/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L) · **CWE-770**

**What happens:** `POST /pair` is the only unauthenticated route and has no rate limit beyond a per-code 5-wrong-guess cap. Codes regenerate without limit, so five garbage guesses kill the currently displayed QR and the cycle repeats forever. The endpoint is browser-reachable (no Origin/Host validation), so a drive-by web page can do this too. Availability-only: the approval dialog never fires without a valid code claim.

**Key locations:** `apps/desktop/src-tauri/src/pairing.rs:43/:48/:140-152` (TTL/attempts/blocked_by), `server/mod.rs:122-136` (standalone router, no limiter).

**Fix (embedded in report):** ~40-line in-memory per-source-IP token bucket (burst 20, ~10/min sustained, idle eviction) wired onto the `/pair` route only; optional cooldown after repeated mismatches across regenerations. Unit-test burst exhaustion, refill, and map pruning.

---

## 2. Dependency CVEs (17)

All verified against GHSA/OSV with installed versions confirmed in range. None are imported directly by application code except where noted; the mermaid/dompurify chain is reachable through `@excalidraw/excalidraw` (used by the drawing feature).

| # | ID | Package | Severity | Issue | Fixed |
|---|----|---------|----------|-------|-------|
| vuln-0001 | CVE-2026-14257 | brace-expansion 5.0.7 | High | DoS via unbounded expansion | 5.0.8 |
| vuln-0002 | CVE-2026-69152 | brace-expansion 5.0.7 | High | Bypasses 14257 mitigation | 5.0.9 |
| vuln-0003 | CVE-2026-67213 | nanoid 3.3.3 | Medium | Infinite loop, zero size | 3.3.18 |
| vuln-0004 | CVE-2026-67214 | nanoid 3.3.3 | Medium | Infinite loop, negative size | 3.3.16 |
| vuln-0005 | CVE-2024-55565 | nanoid 3.3.3 | Medium | Non-integer size mishandling | 3.3.8 |
| vuln-0006 | CVE-2026-73646 | postcss 8.5.16 | High | source-map path traversal | 8.5.18 |
| vuln-0007 | CVE-2026-69153 | postcss 8.5.16 | Medium | Traversal when `from` unset | 8.5.23 |
| vuln-0008 | CVE-2026-59870 | js-yaml 4.3.0/3.15.0 | High | Quadratic CPU in `!!omap` | 4.3.1 / 3.15.1 |
| vuln-0009 | CVE-2025-71329 | image-size 1.2.1 | High | JXL/HEIF infinite loop — **no fix published** | — |
| vuln-0010 | CVE-2025-71330 | image-size 1.2.1 | High | ICNS infinite loop — **no fix published** | — |
| vuln-0011 | CVE-2026-71436 | mermaid 11.16.0 | High | XY-chart infinite-loop DoS | 11.16.1 |
| vuln-0012 | CVE-2026-71437 | mermaid 11.16.0 | Medium | Arch-diagram prototype pollution | 11.16.1 |
| vuln-0013 | CVE-2026-71439 | mermaid 11.16.0 | Medium | Radar-diagram ticks DoS | 11.16.1 |
| vuln-0014 | CVE-2026-50159 | mermaid 11.16.0 | Medium | CSS injection via sibling selectors | 11.16.1 |
| vuln-0015 | CVE-2026-71438 | mermaid 11.16.0 | Low | Config-API prototype pollution | 11.16.1 |
| vuln-0016 | GHSA-55q2-fjhq-7xh7 | dompurify 3.4.11 | Medium | Detached-subtree XSS via IN_PLACE hook | 3.4.13 |
| vuln-0017 | GHSA-c2j3-45gr-mqc4 | dompurify 3.4.11 | Low | Custom-element sanitize bypass | 3.4.12 |

**⚠️ The block below is unsafe as written, and only one of the two reasons was the expected one.** Applied instead: mermaid `^11.16.1`, dompurify `^3.4.13`, nanoid `^3.3.18`, postcss `^8.5.23`, js-yaml `^4.3.1` — resolving to 11.17.0 / 3.4.14 / 3.3.18 / 8.5.26 / 4.3.1, clearing **13 of 17**.

- **js-yaml is safe after all.** The concern was that v3→v4 deleted `safeLoad`. Checking the only v3 consumer disproved it: `@istanbuljs/load-nyc-config` calls `.load()`, which exists in both — and v4's `load` is the safe one. Verified under `jest --coverage`, the only path that reaches it.
- **brace-expansion is not, and it looked like the safer of the two.** v1 is `module.exports = expandTop`, a bare function; v5 exports a **named** `expand`. minimatch v3 does `var expand = require('brace-expansion')` then `expand(pattern)`, so forcing v5 yields `expand is not a function` at runtime inside eslint's and jest's globbing — where nothing typechecks it first. Bun's `overrides` are **flat**, with no npm-style per-path scoping to reach only the v5 consumer. vuln-0001/0002 stay open; both are dev-only.

**Original one-block remediation (clears 15 of 17) — do not apply verbatim:**

```json
"overrides": {
  "mermaid": "^11.16.1",
  "dompurify": "^3.4.13",
  "nanoid": "^3.3.18",
  "postcss": "^8.5.23",
  "brace-expansion": "^5.0.9",
  "js-yaml": "^4.3.1"
}
```

For image-size (no upstream fix): track releases and bump metro/react-native when a patched version ships. The glib RUSTSEC entry in Cargo.lock is Linux-GUI-only and unused here — safe to ignore unless Linux builds ship.

---

## 3. Investigated and ruled out (no report warranted)

- **Suspected hardcoded API key in dist bundle** — the `AIzaSy…` string is Excalidraw's public Firebase web config bundled by the library; `dist/` is not git-tracked. Not a secret.
- **`POST /sync/run` bypassing the unreviewed-import gate** — documented design intent (the phone has no review UI); no privilege boundary crossed since paired devices can write objects directly anyway.
- **Revoked-device authentication gap** — checked specifically; the single auth lookup correctly filters `revoked_at IS NULL`.
- **SQL injection** — all queries parameterized in both apps; FTS5 MATCH properly quoted; no `ATTACH DATABASE`.
- **Command injection** — both subprocess spawns use fixed argv.
- **Zip Slip** — llama-server archive extraction flattens entry names by construction.

## 4. Hardening watchlist (below reporting threshold individually)

> **Untouched as of v0.24.11 — this is the next phase.** Deliberately not folded into the
> security pass: bundling it would have turned four separately-verified changes into one
> unverified one. Tracked in `docs/records/KNOWN_ISSUES.md` § v0.24.11.

- `tauri.conf.json` sets `"csp": null` while exposing ~100 IPC commands — add a strict CSP; scope `opener:allow-open-url`/`allow-open-path` permissions; add vault-root/dialog-provenance checks to path-taking commands (`import_files_to_vault`, `backup_now`, `set_ai_data_dir`, `copy_image_to_clipboard`, …).
- Model/runtime downloads lack integrity pinning: desktop model registry sha256 pins are all `None`; llama-server release zip is executed without digest verification; mobile model downloads check size only. Pin hashes (llama.rn's manifest pattern is the in-repo precedent).
- Mobile: `allowBackup="true"` includes the unencrypted vault DB in auto-backups (**fixed in v0.32.1**: `allowBackup="false"` plus Android 12+ `dataExtractionRules` that exclude every app storage domain from cloud backup and device-to-device transfer, guarded by `scripts/lib/no-android-backup.test.ts`); expo-updates OTA has no code signing configured (**fixed in v0.32.2 by removal**: `expo-updates` is uninstalled and every update is the signed APK, ADR-0018 amended 2026-10-17); the `tesseract://` deep-link scheme is registered but unconsumed (keep inert or remove).
- Attachment responses reflect stored Content-Type without `X-Content-Type-Options: nosniff`.
- Windows filename edges: reserved stems (`CON`, `NUL`) and trailing dots survive the attachment filename allowlist; preserved extensions can produce NTFS alternate-data-stream names.
- `resolve_attachment` trusts stored paths without canonicalize-and-contain — safe today because writers mint UUID names, but worth a containment check before reads/deletes.
- **Added 2026-09-23 (v0.30.2), opened by us, not by the report:** every 401 now carries `x-tesseract-vault-id`, so any unauthenticated request to the sync port learns the Vault's id — a fingerprint, not a credential. Accepted as interim because the port is tailnet-only with the LAN fallback off, and the same id is already in the mDNS TXT record with it on (which is the same problem, also unrecorded until now). Fix directions and the invariant to preserve are in `docs/records/KNOWN_ISSUES.md` § v0.30.2.

  **v0.32 Stage B update (not yet released; checked by live unknown-key probe: pending).** The
  handshake hook refuses unknown keys outside a live Pairing Code window. During that window,
  the outer gate allows an unknown key only to `POST /pair` and rejects other requests without
  `x-tesseract-vault-id`. This fixes unauthenticated Vault-id disclosure in the branch; the
  paired Device still receives the header on a 401 so it can distinguish a revoked credential
  from another Vault.

## 5. Prioritized fix order

1. LAN fallback default off + warning banner (removes the highest-impact attack and the SSRF's easiest precondition).
2. Shared preview-URL validator + redirect policy none.
3. Per-source rate limit on `/pair`.
4. Bun overrides block + lockfile regeneration (15/17 dependency CVEs gone).
5. Token expiry/renewal; probeHealth vaultId check.
6. CSP + opener scoping + IPC path validation.
7. Download integrity pinning; mobile backup/OTA hardening (OTA: done in v0.32.2, removed; backup: done in v0.32.1).

## 6. Method notes & limitations

Assessment followed OWASP WSTG/PTES for thick-client + mobile: full attack-surface mapping, AST structural passes (`ast-grep`) over Rust and TS sinks, secret scanning (`gitleaks`: clean across 115 commits; `trufflehog`: noise plus the false positive above), dependency scanning (`trivy fs`), then component-specialized manual review, independent validation of every candidate, and reporting with inline fixes. Semgrep was attempted twice and aborted after both runs hung (environment/tooling failure; compensated by the AST passes and manual review). Dynamic exploitation against a running instance was not possible in this environment (no Rust toolchain; Windows/Android targets), so application findings were validated by exhaustive static code-path verification including repo-wide negative checks.
