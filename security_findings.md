# Security Findings — Tesseract Assessment (2026-08-21)

White-box security assessment of the full monorepo: Tauri desktop app (`apps/desktop` — React/TS frontend + Rust core), Expo mobile app (`apps/mobile`), shared package (`packages/shared`), and workspace manifests.

**Totals:** 20 findings — 8 High, 11 Medium, 1 Low. Full per-finding reports (PoC, evidence, CVSS breakdown, verbatim `fix_before`/`fix_after` blocks) live in `strix_runs/tesseract_2f14/vulnerabilities/vuln-0001.md` … `vuln-0020.md`, with the narrative report in `strix_runs/tesseract_2f14/penetration_test_report.md`.

---

## 1. Application findings

### 1.1 HIGH — Phone-sync bearer tokens travel over cleartext HTTP on all interfaces by default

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

**Report:** `vuln-0019` · **CVSS 5.0** (AV:N/AC:L/PR:L/UI:N/S:C/C:L/I:N/A:N) · **CWE-918**

**What happens:** A paired device can push any URL as bookmark content (`POST /objects` / `PATCH /objects/:id` store content verbatim). The enrichment job auto-fetches it whenever `ai_title` is absent and `fetch_link_previews` is on (default). `fetch_preview` validates only the scheme prefix — no loopback/RFC1918/link-local/cloud-metadata guard exists anywhere in the call path — and reqwest's default policy follows up to 10 redirects, defeating any future entry-point check. A second fetch takes its target from the fetched page's own `og:image` meta tag. Results read back to the device: page title → `ai_title`, image bytes → attachment row. Failed probes reset on every Vault open, so probing re-arms indefinitely.

**Impact:** Desktop-positioned GET requests into internal networks (loopback services, LAN peers, `169.254.169.254` metadata on cloud VMs) with partial response read-back delivered to the attacker's device.

**Key locations:** `apps/desktop/src-tauri/src/link_preview.rs:196-205` (client builder, no redirect policy), `:224-229` (scheme-prefix-only check), `:238-240` (unvalidated og:image hop); `jobs/mod.rs:349-352` (auto-enqueue), `vault.rs:247-249` (default on), `jobs/mod.rs:593-598` (failure-budget reset).

**Fix (embedded in report):** one shared `ensure_previewable()` validator — scheme allowlist, IP-literal denylist (loopback/link-local/RFC1918/CGNAT/metadata/IPv4-mapped-IPv6, normalized encodings), DNS resolve-and-check of every socket address at connect time — applied at both hops, plus `.redirect(Policy::none())`. Add unit tests for decimal/hex/nip.io variants. Note CGNAT may be legitimately wanted for tailnet-hosted previews.

### 1.3 MEDIUM — Unauthenticated `/pair` lockout denial of service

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

**One-block remediation (clears 15 of 17):** add to root `package.json` overrides and regenerate the lockfile:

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

- `tauri.conf.json` sets `"csp": null` while exposing ~100 IPC commands — add a strict CSP; scope `opener:allow-open-url`/`allow-open-path` permissions; add vault-root/dialog-provenance checks to path-taking commands (`import_files_to_vault`, `backup_now`, `set_ai_data_dir`, `copy_image_to_clipboard`, …).
- Model/runtime downloads lack integrity pinning: desktop model registry sha256 pins are all `None`; llama-server release zip is executed without digest verification; mobile model downloads check size only. Pin hashes (llama.rn's manifest pattern is the in-repo precedent).
- Mobile: `allowBackup="true"` includes the unencrypted vault DB in auto-backups; expo-updates OTA has no code signing configured; the `tesseract://` deep-link scheme is registered but unconsumed (keep inert or remove).
- Attachment responses reflect stored Content-Type without `X-Content-Type-Options: nosniff`.
- Windows filename edges: reserved stems (`CON`, `NUL`) and trailing dots survive the attachment filename allowlist; preserved extensions can produce NTFS alternate-data-stream names.
- `resolve_attachment` trusts stored paths without canonicalize-and-contain — safe today because writers mint UUID names, but worth a containment check before reads/deletes.

## 5. Prioritized fix order

1. LAN fallback default off + warning banner (removes the highest-impact attack and the SSRF's easiest precondition).
2. Shared preview-URL validator + redirect policy none.
3. Per-source rate limit on `/pair`.
4. Bun overrides block + lockfile regeneration (15/17 dependency CVEs gone).
5. Token expiry/renewal; probeHealth vaultId check.
6. CSP + opener scoping + IPC path validation.
7. Download integrity pinning; mobile backup/OTA hardening.

## 6. Method notes & limitations

Assessment followed OWASP WSTG/PTES for thick-client + mobile: full attack-surface mapping, AST structural passes (`ast-grep`) over Rust and TS sinks, secret scanning (`gitleaks`: clean across 115 commits; `trufflehog`: noise plus the false positive above), dependency scanning (`trivy fs`), then component-specialized manual review, independent validation of every candidate, and reporting with inline fixes. Semgrep was attempted twice and aborted after both runs hung (environment/tooling failure; compensated by the AST passes and manual review). Dynamic exploitation against a running instance was not possible in this environment (no Rust toolchain; Windows/Android targets), so application findings were validated by exhaustive static code-path verification including repo-wide negative checks.