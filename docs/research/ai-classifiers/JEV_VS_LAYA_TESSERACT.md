# Jev vs Laya for Tesseract

Doc 4 of 4. Docs 1 and 2 cover each model against Tesseract on its own, and doc 3 compares them
in general. This one answers the practical question: for the jobs Tesseract actually has,
which one is better, and is either better than what Tesseract already runs? Written 2026-09-22.

## Verdict

**If one of them goes into Tesseract, it's Laya.** That isn't because Laya is the better model.
Jev is disqualified by Tesseract's own rules: ADR-0008 says inference runs on-device, ADR-0009
says the laptop is the only backend, the Vault is private, and Sync works offline. Laya breaks
none of those.

**Neither belongs in the app today.** On the one job where these models fit best, choosing which
existing tags apply to a note, both need something Tesseract doesn't have yet. Jev needs a
description for every tag and would still be guessing at private names. Laya needs a few hundred
of your own labeled decisions to fine-tune on, because untrained it scores below "always guess
the most common answer" on typed-decisions. The Vault had 34 Objects on 2026-08-14 and nine user
tags on 2026-07-30, each on exactly one Object.

**The right move is to set up the conditions under which Laya could win.** Build an evaluation
set and give each tag a one-line description. Log your tagging and filing decisions as training
labels. Put a single yes/no/choice interface in front of the model so backends can be swapped and
compared. Then try the free baseline first, Qwen3-8B token probabilities, and Laya second. Use Jev,
if at all, as an outside yardstick on a sample you pick.

## The constraints that decide it

| Tesseract constraint | Jev | Laya |
|---|---|---|
| ADR-0008: inference on-device | breaks it, needs a new ADR | fits. It's a new model slot, which the ADR already allows. |
| ADR-0009: laptop is the only backend | breaks it | fits |
| Vault text stays private | leaves the laptop for US servers, retention unspecified | never leaves |
| Sync works offline | fails with no network | works |
| Private tag names nobody has seen | better untrained, still needs a description per tag | weak untrained, strong once trained on your labels |
| Labels available today | none needed, which is Jev's advantage | too few to fine-tune on |
| Note length: the tag pass sends title plus summary, capped at 2,000 characters, about 500 tokens | fits easily in 32k | just fits the English checkpoint's 512 tokens |
| Choosing among all Collections at once | one Choice handles up to 255 | past about 20 options, shortlist first |
| Runtime already in the app | none. It'd be a new HTTP client plus API-key storage. | `ort` already runs SigLIP2 in-process, so the decision head needs a Rust port |
| RAM budget (ADR-0009 D5, `make_room_for`) | nothing local | about 2 GB for fp32 ONNX, joins the rotation |
| Non-English notes | "lower accuracy" | English checkpoint fails on non-Latin scripts at high confidence, so route to the multilingual checkpoint |
| Changes under you | yes, unless pinned to `jev-1.13.0` | never, unless you fine-tune it |

The first four rows are hard constraints. Jev fails all four. Everything below them is a quality
question, and on quality Jev wins today.

## Job by job

| Tesseract job | Jev | Laya | What Tesseract has, or could have locally | Best for Tesseract |
|---|---|---|---|---|
| Voice memo transcription | can't, text only | can't, text only | Whisper large-v3-turbo on phone and desktop | Whisper, no contest |
| Titles and summaries | can't generate | can't generate | Qwen3-8B | Qwen |
| Naming a new box | can't generate, could pick a member's tag | same | name it after a user tag most members share, else Qwen | the counting rule, then Qwen |
| Which existing tags apply | good untrained with tag descriptions | poor untrained, good after fine-tuning | Qwen3-8B JSON prompt today. Qwen yes/no token probabilities are the free upgrade. | measure first. Likely Qwen-probabilities now, fine-tuned Laya later. |
| Inventing a new tag | can't | can't | Qwen, landing only as an Insight | Qwen |
| Which existing Collection | one Choice over all of them plus "none" | Choice over a top-5 centroid shortlist plus "none" | mean-centred centroid, cosine ≥ 0.35 | centroids for clear cases, Laya as the second opinion in the uncertain band |
| Discovering new boxes | can't | can't | DBSCAN | DBSCAN |
| Relationship type | Choice over 5 types | Choice over 5 types, inside its comfort zone | always `relatedTo` today | Laya. Easy, local, errors cost a click. |
| Duplicate check | Score with 3 levels, or a Noul | Noul. Score is Laya's weakest type. | cosine ≥ 0.92 text, ≥ 0.96 image | a Laya Noul on pairs above the cosine cutoff |

## The tag job in detail

It's the one you're unhappy with, and it's where the two models differ most.

Both models take the same request, which is the most useful fact in this doc for Tesseract.
Something like:

```json
{
  "state": {
    "title": "Box layout clips image cards",
    "summary": "Image cards hang out of Collection boxes because card heights were guessed."
  },
  "questions": {
    "tag_tesseract": {
      "type": "noul",
      "instructions": "Is this note about the Tesseract app itself?",
      "criteria": { "true": "Tesseract's code, design, bugs or roadmap", "false": "anything else" }
    },
    "tag_hackerhut": {
      "type": "noul",
      "instructions": "Is this note about HackerHut?",
      "criteria": { "true": "<your one-line description of what HackerHut is>", "false": "anything else" }
    }
  }
}
```

One probability per tag comes back. From there, Tesseract code decides the routing. At 0.9 or
higher, Sync applies the tag with `source='ai'`. Between 0.6 and 0.9, it becomes an Insight.
Below that, nothing happens. Those cut-offs are placeholders to fit on the evaluation set.

What decides which model wins this job in your Vault:

- **The `criteria` text is doing the work.** Neither model knows what HackerHut is. The
  description is its only source of meaning, and that's why tag descriptions come before any
  model swap. They also help today's Qwen prompt and the embedding shortlist.
- **Jev reads that description better untrained.** Every independent head-to-head had it ahead
  of base Laya, by 7 to 25 points on multi-class questions.
- **Laya learns your tags if you give it examples.** 140 labels got Anthus from 0.722 to 0.896,
  past Jev. Tagging is a vocabulary problem, the kind where the ikkun1222 test found a small
  trained model beat Jev by 12 points. That's the strongest argument for Laya in this repo. It
  only applies once the labels exist.
- **Fine-tuning moves everything.** Train Laya on tags and its answers to other questions shift,
  42% on average in Anthus's test. If one Laya model does tags, Collections and relationship
  types, fine-tuning it for one job means re-checking the other two.

Speed doesn't separate them for Tesseract. Sync is a button press, not a live request path.
Fifteen tag questions for each of 40 Objects is 600 questions. From third-party CPU figures,
that's roughly tens of seconds on Laya without a GPU. With Jev it's 40 API calls. I haven't
measured either on your laptop.

## What each would cost to build into Tesseract

**Laya:**
- Rust port of the decision head's pre- and post-processing on top of `ort` and the
  `tokenizers` crate. `receptron/laya` matched the Python output to four decimals, so the logic
  is known.
- One temperature per question type, fitted on your labels and stored with the model.
- A slot in `ai/slots.rs`, a row in `docs/ops/models.md`, and roughly 0.8 to 1.7 GB of download.
- For fine-tuning later: a training loop. Every Vault has its own tags, so it would run per user.
  That means Python and PyTorch, which this repo has avoided so far, or ONNX Runtime's training
  API. This is the expensive part, and it's a plan-and-ADR-sized decision.

**Jev:**
- A new ADR amending ADR-0008 and ADR-0009 before anything else. The next free number is 0046.
- A `reqwest` call to `/v1/systemone`, API-key storage outside `config.json` because that file
  travels with the Vault, and a fallback for when there's no network.
- A privacy decision you'd have to make as the user, and that every future user of the app
  would inherit.

## Scorecard

Weighted for Tesseract. The first three rows are pass/fail.

| | Jev | Laya |
|---|---|---|
| Allowed without changing ADR-0008/0009 | fail | pass |
| Vault text stays on the laptop | fail | pass |
| Works offline | fail | pass |
| Tag accuracy today, with tag descriptions | better | worse |
| Tag accuracy after a few hundred labels | unchanged | likely best of everything considered |
| Calibration out of the box | better | needs fitting |
| Choosing among many Collections | better | needs a shortlist |
| Build effort | small code, large decision | medium code, small decision, large if fine-tuning |
| Ongoing cost | pennies | nothing |
| Vendor risk | high | low |

## The plan

Each step has an exit condition, and each step is useful even if the next never happens.

1. **Evaluation set and tag descriptions.** Hand-tag 60 to 100 real Objects. Add a
   `tags.description` column with its `IMPLEMENTATION_PLAN.md` amendment, have Qwen draft the
   descriptions, and edit them yourself. Done when the set exists and the current Qwen pass has a
   measured precision, recall and junk rate.
2. **One decision interface, three backends.** Define Noul, Choice and Score once in Rust, since
   the request shape is shared. Back it first with Qwen3-8B token probabilities, which need no new
   model. Done when that backend is scored on the set with a fitted calibration.
3. **Laya, zero-shot, outside the app.** Run the same set through the community ONNX export from
   a script. Fit temperatures on half the set and score the other half. Done when you have a
   number. If it's close to Qwen's, relationship typing is the first in-app use.
4. **Jev as a yardstick, optional.** Run the same set, minus anything private, through Jev once.
   It costs under a cent. It tells you how far the local options are from the best untrained
   model, which says whether step 5 is worth its cost.
5. **Log labels from now on.** Tags added and removed, Insights approved and dismissed, drags into
   boxes. The tables already hold most of it. Timestamps and the rejected alternatives are what's
   missing.
6. **Fine-tune Laya on your labels,** once there are a few hundred and step 3 showed promise. This
   needs its own plan in `docs/plans/` and probably an ADR, because it puts a training loop inside
   the product.

## What would change this answer

- TypeSafe ships downloadable weights or an on-device build. Jev would then face only the quality
  comparison, and it would likely win the untrained case.
- Convai ships a base checkpoint that does well untrained. Laya would win outright.
- You decide an opt-in cloud mode is acceptable for Tesseract. That's a new ADR, and Jev becomes a
  candidate for the users who opt in.
- The Vault grows to hundreds of user-confirmed tags. Fine-tuned Laya moves from "later" to "next".

## Decisions this needs from you

| Decision | Where it lands |
|---|---|
| Add `tags.description` | `IMPLEMENTATION_PLAN.md` schema amendment |
| Tag suggestions arriving as Insights | a new Insight kind in `CONTEXT.md` |
| A decision-model slot, Laya or Qwen-probabilities | `ai/slots.rs` and `docs/ops/models.md`. ADR-0008 already allows it. |
| Fine-tuning inside the product | a new plan and ADR |
| Any Jev call from the app | a new ADR amending 0008 and 0009 |

Sources are listed in docs 1, 2 and 3. Tesseract facts come from `sync/config.rs`,
`sync/mod.rs`, `ai/prompts.rs`, `insights/scan.rs`, `docs/ops/models.md` and
`docs/records/KNOWN_ISSUES.md`.
