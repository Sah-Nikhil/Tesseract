# 0009 — Laptop-only backend for v1; Tailscale for remote reachability; dedicated home server deferred

**Status:** accepted (2026-07-13). **Two mechanisms were corrected later:** the mobile pull cursor by [ADR-0028](0028-the-pull-cursor-is-not-the-edit-clock.md), and pairing by [ADR-0032](0032-the-pairing-code-is-not-the-token.md) (a per-device, revocable token instead of one shared token carried in the QR). The laptop-only backend itself stands. *(Pointer added 2026-09-24.)* **Transport amended by [ADR-0055](0055-phone-traffic-rides-iroh-to-paired-keys.md)** (2026-10-17, conditional on v0.32's gate): iroh first, Tailscale only as a network iroh dials, and one small relay we run. Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

Given Raspberry Pi 5 pricing at an adequate RAM tier exceeds budget right now, v1 runs both storage and compute on the primary laptop (RTX 4060, 16GB RAM). The 500GB SSD attached to the laptop is the canonical Vault store; a separate external SSD is a periodic backup target. Sync, Insights, and heavier AI jobs run as opportunistic batch jobs whenever the laptop is awake and reachable — not as an always-resident daemon — so sleep/hibernate simply defers processing to the next wake, consistent with the accepted "processing can wait until I'm back with my laptop" usage pattern. The phone reaches the laptop via two independent transports, tried in order: Tailscale first (works regardless of network), falling back to direct discovery over the local network when both devices are on the same trusted WiFi — so a Tailscale outage doesn't block sync when the phone is simply home on the same network as the laptop.

Backup to the external SSD is manually triggered — a button in the app, offered when the external drive is detected as connected — rather than scheduled, since the external drive is not always plugged in and cannot be relied on to be present at a fixed time.

## Considered Options

- Dedicated Raspberry Pi 5 as an always-on storage/coordination hub — deferred: adequate RAM tiers (2GB/4GB) are out of stock or over budget, and higher tiers are well outside budget.
- Headscale (self-hosted Tailscale control plane) — rejected for now: it would itself require an always-on box to run, reintroducing the exact complexity avoided by dropping the Pi.

## Consequences

If Tailscale's hosted control plane is ever unreachable, already-established connections keep working, and the worst case is delayed sync — captured data is never lost, since on-device transcription and the Capture Stream never depend on connectivity. Storage and compute can migrate to a dedicated always-on box later (Pi, NAS, etc.) without redesigning the sync/job-queue architecture, since it does not structurally depend on which physical machine hosts it.
