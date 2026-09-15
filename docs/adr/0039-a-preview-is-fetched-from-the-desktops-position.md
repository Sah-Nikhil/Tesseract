# 0039 — A preview is fetched from the desktop's position

**Status:** accepted (2026-08-22). Extends [ADR-0022](0022-link-previews-are-cached-not-embedded.md) (a preview is cached content, not an embed) with the question 0022 did not ask: *whose* network the fetch happens on. Depends on [ADR-0032](0032-the-pairing-code-is-not-the-token.md) for what a paired device is allowed to write, and is the reason **ADR-0033** (reserved, unwritten — planned in full in [`docs/plans/v0.22-encrypted-transport.md`](../plans/v0.22-encrypted-transport.md)) is sequenced ahead of it: a token lifted off the cleartext fallback is the cheapest way to reach this.

## Context

ADR-0022 settled that a Bookmark's title and thumbnail are **fetched once and stored**, rather than rendered live in an `<iframe>`. That decision was made entirely against the *rendering* threat — third-party JS in-process, a widened CSP, outbound tracking on every render — and it closed that threat properly.

It never asked who supplies the URL, because at the time the answer was obvious: the user pasted it. That stopped being true in v0.10, when `POST /objects` and `PATCH /objects/:id` gave a paired phone the ability to write `objects.content` directly, and nothing about the preview pipeline was revisited. By v0.24.10 the full chain was:

1. A device pushes `{ "type": "bookmark", "content": "<any string>" }`. Only `type` is validated; `content` is bound verbatim.
2. `enqueue_for_object` queues a `fetch_link_preview` job whenever a bookmark has no `ai_title`. The feature defaults on.
3. The drain reads `objects.content` and calls `fetch_preview`, whose entire guard was `url.starts_with("http://") || url.starts_with("https://")`.
4. The page's `<title>`/`og:title` is written to `ai_title`; the `og:image` bytes become an `attachments` row.
5. Both sync straight back to the device that pushed the URL.

So the desktop would issue a GET to any address it could reach — `127.0.0.1:<anything>`, the router, a NAS, `169.254.169.254` — and hand back up to 300 characters of the response's title plus up to 5MB of image body. That is server-side request forgery with a partial read-back channel, and the requester is a device that could not have reached any of those addresses itself.

Three things made it worse than the bare shape suggests:

- **The `og:image` hop is second-order.** Its target comes out of the *fetched page's* metadata, so a page the attacker controls chooses the second request outright.
- **reqwest follows up to ten redirects inside `send()`.** A guard at the entry point would have been decorative: a public URL answering `302 Location: http://127.0.0.1:8080/` walks past it.
- **`retry_failed_on_launch` resets failed jobs to `pending` with a clean attempt budget on every Vault open**, so a probe that hits the 3-attempt cap re-arms itself indefinitely.

The related decision is ADR-0033's (reserved; see [`docs/plans/v0.22-encrypted-transport.md`](../plans/v0.22-encrypted-transport.md)): while the cleartext LAN fallback was the shipped default, "holds a device token" included "was on the Wi-Fi once". v0.24.11 flips that default in the same pass, which is what turns this from *reachable by anyone nearby* into *reachable by a device you approved*.

## Decision

**A preview is refused when its target is an address the requester could not have reached itself.**

That is the whole rule, and it is phrased about the *requester* rather than about address ranges on purpose. The ranges are the implementation; the principle is that the desktop does not lend out its network position.

### The guard runs on every hop, not at the entry point

`client()` sets `reqwest::redirect::Policy::none()` and `fetch_and_follow` does the following itself: validate → GET → on a 3xx, join the `Location` against the current URL, validate again, repeat, capped at five hops.

Two alternatives were rejected:

- **`Policy::none()` with no manual loop** (what the assessment proposed). Airtight and about thirty lines smaller. Rejected because a large share of real bookmarks redirect at least once — `http`→`https`, bare→`www`, `/`→`/en` — and every one of those would silently lose its preview. That is a visible regression on the feature's normal case in exchange for closing an abnormal one.
- **`Policy::custom` with a per-hop callback.** reqwest's redirect policy closure is **synchronous**, so it can reject a literal like `http://127.0.0.1/` but cannot resolve `http://internal.corp/`. A guard that covers only the half of the input space an attacker doesn't have to use is worse than none, because it reads as coverage.

### The blocklist is wide, and the opt-out is off

Refused: loopback, unspecified, RFC1918, link-local (which is where `169.254.169.254` lives), unique-local, multicast, broadcast, CGNAT `100.64.0.0/10`, and the two notations that write an IPv4 address inside an IPv6 one.

Including CGNAT means **a page hosted on your own tailnet is refused too**, which is the one genuinely arguable entry. It stays in: from the fetcher's point of view a tailnet host is exactly the case the rule describes — reachable from this machine, not from the requester.

The cost of the wide list is close to zero for the feature's actual use. A public URL does not resolve to a private address, so every ordinary bookmark is unaffected; what is lost is previews of self-hosted pages, and what is lost *there* is a title and a thumbnail, not the bookmark. The card falls back to showing the raw URL, which is what every Bookmark did before v0.17.2.

`allow_private_link_previews` (default **false**) is the way back for someone who wants that. It relaxes the **address** check only — the http(s) scheme allowlist is not a setting, because `file://` was never a preview target under any configuration.

### Parsing, not prefix-matching

`preview_host_of` parses with `Url` rather than inspecting the string. This is not tidiness: `http://2130706433/`, `http://0x7f000001/`, `http://0177.0.0.1/` and `http://[::ffff:127.0.0.1]/` are all loopback, and all four pass a `starts_with` check. The parser normalises them to the address they denote before anything decides.

Hostnames are resolved and **every** returned address is checked, not just the first — which is what closes the wildcard-DNS family (`127.0.0.1.nip.io` and relatives).

### The known gap, stated rather than hidden

**DNS is resolved by the guard and resolved again by reqwest at connect time.** A record that answers differently between the two calls (classic DNS rebinding) defeats the hostname arm. Closing it requires pinning the validated socket address onto the outgoing request through a custom resolver.

That is not built. For a single-user local application whose remaining precondition is "holds a device token you approved", the added machinery costs more than the residual risk. It is written down here so the next person does not have to rediscover that it was a decision rather than an oversight. If this ever grows a multi-user or hosted mode, it becomes mandatory.

## Consequences

- **A bookmark to something self-hosted gets no preview until the switch is on.** The card still opens and still works. This is the only user-visible cost and it will surprise someone exactly once.
- **The `og:image` base is now the URL the page finally came from**, not the URL originally requested. This is a correctness fix that arrived with the security one: an `og:image` of `/hero.png` on a page that redirected from `example.com` to `cdn.example.com` resolves against the second host, and previously did not.
- **The preview client no longer follows redirects on its own, and nothing else in the crate may assume it does.** `client()` is private to this module today; a second caller that wants redirects has to go through `fetch_and_follow` and inherit the validation, which is the point.
- **A refusal is a job failure with a reason**, so it surfaces through ADR-0030's path — the Job queue says which address was refused rather than reporting a generic fetch error. That matters more here than usual, because the honest first reaction to a missing preview is "the site blocked us".
- **`retry_failed_on_launch` still re-arms refused jobs on every Vault open.** Harmless now — a refused job re-runs the same check and is refused again, costing a DNS lookup — but it is unchanged, so the amplifier noted in Context is still there for anything that later becomes expensive to retry.
- **The suite settles the arithmetic and the wiring, and cannot settle the regression.** `v0_24_11_fetch_preview_refuses_a_private_target_without_touching_the_network` is what proves the guard is actually called rather than merely present; whether a real redirecting bookmark still gets its title is `docs/records/user_test.md` § v0.24.11, because no unit test in this repo is allowed to make a network request.
- This is the same *shape* the repo keeps meeting: a value that carried an unexamined assumption. ADR-0022 assumed the URL came from the user, exactly as ADR-0028 found `modified_at` assumed every write was an edit. The check to run at design time is "who else can write this field now?".
