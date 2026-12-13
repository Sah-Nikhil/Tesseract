# Jev and Tesseract: research notes

Doc 1 of 4. Doc 2 is `LAYA_RESEARCH.md`, doc 3 is `JEV_VS_LAYA.md`, doc 4 is
`JEV_VS_LAYA_TESSERACT.md`.

Written 2026-09-22, one week after Jev launched. The question was whether TypeSafe AI's Jev
could handle tagging, transcription or box creation in Tesseract, and whether swapping any
part of the pipeline for it would make the setup better. Sources are listed at the end.
Vendor claims are marked as vendor claims. I checked the Tesseract parts against the code in
`apps/desktop/src-tauri/src/sync/`, `ai/prompts.rs` and `insights/`, not against memory.

## The short answer

Jev can't replace any part of Tesseract outright. It takes text in and returns typed answers
out. It has no audio input, so it can't transcribe. It can't write text, so it can't produce a
title, a summary, a box name or a new tag.

It does fit one kind of job well: picking from a list you already have. Which existing tags
apply to this note. Which existing Collection this Object belongs in. What type a suggested
Relationship should be. Whether two Objects are duplicates. For those jobs it returns a
probability with every answer, and a probability is exactly what Tesseract's Sync/Insights
split has been missing. High probability goes to Sync, medium goes to an Insight, low goes
nowhere.

Putting Jev in the app is still the wrong move, for three reasons:

1. ADR-0008 says all inference runs on-device and ADR-0009 says the laptop is the only
   backend. Jev is a hosted API in the United States with no weights to download.
2. Every tag decision would send the note's text to an early-access startup whose privacy
   policy keeps inputs "as long as reasonably necessary" and offers zero data retention to
   enterprise customers only. This Vault holds voice memo transcripts and personal notes.
3. Sync runs offline today. With Jev in the loop it would fail or quietly degrade whenever
   the laptop has no network.

What's worth taking from Jev is the method: ask closed questions, get one probability per
answer, act on confidence. That runs locally. My recommendation is to rebuild tag choice and
borderline box assignment as scored, closed-set decisions on local models, and to use Jev at
most as a measuring stick on a sample of notes you pick, in a script outside the app.

The dissatisfaction with tagging also isn't mainly a model problem. Four things stand out
from the code and `KNOWN_ISSUES.md`: nothing measures tag quality, tag names like
`hh-essentials` carry almost no meaning for any model, one prompt does two different jobs,
and every suggestion is either applied or dropped with nothing in between. A better model
fixes none of those. The fixes are in the last sections.

## What Jev is

| | |
|---|---|
| Developer | TypeSafe AI, San Francisco, founded 2024. CEO Diogo Almeida, formerly about four years at OpenAI on RLHF, InstructGPT, ChatGPT and GPT-4. Co-founders Erik Gafni and Sasha Sheng. |
| Funding | $40M seed led by DCVC, $200M valuation per Forbes via Wikipedia. |
| Released | 2026-09-15, early access. Current model `jev-1.13.0`. |
| Name | After William Stanley Jevons, of the Jevons paradox: cheaper intelligence gets used more. |
| License | Proprietary. No weights, no parameter count, no paper, no architecture disclosure. TypeSafe says it's a transformer trained only on synthetic data. It keeps a public fork of LLaDA, a diffusion language model, which people have read as a hint. Nothing confirms it. |
| Access | `POST https://api.typesafe.ai/v1/systemone` with a bearer key. Python SDK `typesafe-sdk`, JS SDK `@typesafe-ai/sdk`. Also on Vercel AI Gateway (no waitlist, per MarkTechPost), Cloudflare (`typesafe/jev`, listed at 32k context), Netlify's AI Gateway and OpenRouter's Decisions API. No Rust SDK, though a plain HTTP call is all it needs. |
| Input | Text only: a string, a JSON object or a JSON array of text. No images, audio or video. English first. The docs say other languages, CJK included, "currently have lower accuracy". |
| Output | Typed answers with probabilities. Never free text. |
| Limits | About 64k tokens per request for state plus all questions, and about 32k for state plus the longest single question. Choice takes up to 255 options. Score takes 2 to 10 levels. |
| Price | $0.042 per million input tokens. Output tokens are free. |
| Latency | Vendor figure is 70 to 500 ms end to end, most around 100 ms. |
| Rate limits | 250,000 tokens per second and 1,200 requests per minute, which the docs say are "adjusting dynamically". |
| Privacy | No training on inputs. Hosted in the US. Retention is "as long as reasonably necessary". Zero data retention is for enterprise customers, by email to privacy@typesafe.ai. |

### The three question types

You send one block of state, such as a note, and a map of named questions. Jev answers every
question in parallel and in isolation, so ten questions cost about the same wall-clock time
as one and only add their own tokens.

- **Noul** is a yes/no question. It returns the probability that the answer is yes, from 0 to 1.
- **Choice** picks one option from a set of up to 255. It returns the winner, a probability
  for every option summing to 1, and a confidence number. Choice is single-select only. For
  multi-label jobs like tagging you ask one Noul per candidate label instead.
- **Score** rates against 2 to 10 ordered levels. It returns a probability-weighted score,
  the distribution over levels, and confidence.

Confidence comes from the shape of the distribution: one peak means high confidence, a flat
spread means low. The docs suggest acting automatically above 0.9, confirming between 0.5 and
0.9 and escalating below 0.5, and they say plainly that no threshold is universal.

### What it's bad at, by TypeSafe's own list

TypeSafe publishes nine "jagged edges" for jev-1.13. These are the ones that matter here:

- **Literal reading.** It answers the question as written. Negations and implied conditions
  are read at face value.
- **Counting, arithmetic and dates.** "Jev is not a calculator." Date comparison is
  unreliable because dates are read as text.
- **Indirection.** A question about a property of a property loses accuracy.
- **Irrelevant state.** Extra detail in the state acts as a distractor.
- **Adversarial content.** Text written to steer the model can shift answers. A bookmark's
  cached page text is third-party content, so it's exactly this case.
- **No cross-question consistency.** Two related questions aren't guaranteed to agree, and
  P(x) + P(not x) = 1 doesn't hold across separate questions. One independent tester saw a
  Noul return 0.22 while a Choice on the same point said "no" at 0.99 confidence.
- **No generation.** Suggested workaround: pick from bounded options.

## How much of the marketing holds up

**"Zero hallucinations"** means zero answers outside the schema you gave it. It can't invent
an option. It can still pick the wrong valid one with high confidence, which was the most
upvoted point in the Hacker News thread and which TypeSafe's own docs concede: "A result with
high confidence can still be wrong."

**Calibration** is the claim that matters most, since it's what RLCD, the training method, is
named for. There is no public reliability curve, no expected calibration error figure and no
ablation. The one independent test I found went the wrong way. XenoSpectrum ran 2,000
phishing emails through a single question each. Jev scored 62.6% accuracy against 81.3% for
Claude Haiku 4.5, AUROC 0.689 against 0.837, and a calibration error of 0.154 against 0.097.
Jev was worse calibrated than the LLM. When the same judgment was split into five narrower
questions, Jev rose to 95.0%, Haiku went to 93.2%, and a two-line regex scored 91.8%. The
difference wasn't statistically significant (p = 0.063), and the regex result suggests that
dataset was easy.

The lesson there is useful for Tesseract. Jev's accuracy moves a lot with how the question is
phrased, and it rewards breaking a judgment into small direct questions. Any adoption would
need an evaluation set to phrase questions against. Tesseract doesn't have one.

**Speed and cost.** The headline "193.6x faster, 444.6x cheaper" comes from workflows
TypeSafe's own capabilities team wrote, graded against GPT-6 Astra and Claude Fable 5.1, and
TypeSafe says the result is "likely to sit at the high end". Independent numbers are smaller
and still large. One GitHub benchmark of 17 clear-cut cases had every model scoring perfectly,
with Jev at 452 ms median against 3,394 ms for Claude Opus 5 and 1,505 ms for GPT-5.6 Terra,
and about 190 times cheaper than Opus. XenoSpectrum measured roughly 5 times faster and 27
times cheaper than Haiku on multi-question calls. MarkTechPost notes nobody can tell whether
the price is subsidized.

**Novelty.** Critics on Hacker News, r/LocalLLaMA and KDnuggets all make the same point:
zero-shot text classification has existed since about 2019, with `facebook/bart-large-mnli`
as the usual example, and reading option probabilities is how MMLU gets scored. The fair
defense is that Jev claims broad general judgment across domains with no fine-tuning, plus
calibration. The first part is plausible. The second is unproven.

My read: it's a real, well-engineered product, and it's narrower than the launch post makes
it sound. It's a zero-shot classifier sold as an API, with a good request shape and a price
that makes calling it a hundred times per note reasonable.

## How Tesseract does these jobs today

| Job | Where | Model | How it decides |
|---|---|---|---|
| Transcription | phone `whisper.rn`, desktop `whisper-server` (ADR-0043, 0044) | Whisper large-v3-turbo q5_0 | audio to text |
| Title and summary | `jobs::drain_title_summary` | Qwen3-8B Q4_K_M | JSON-schema-constrained generation |
| Tag suggestion | `sync::suggest_tags_pass_scoped` | Qwen3-8B | Up to 15 nearest existing tags, capped at a third of the vocabulary and floored at raw cosine 0.45, go into a prompt. The model returns up to 5 existing tags and at most 1 new one. At most 40 Objects per Sync. |
| Box assignment | `sync::algorithmic_pass` | EmbeddingGemma-300m | nearest Collection centroid in mean-centred space, filed if cosine ≥ 0.35 |
| A user tag files the Object | `sync::tag_filing_target` (ADR-0035) | none | a `user`/`import` tag whose name matches a Collection wins over similarity |
| New boxes | `sync::dbscan` | EmbeddingGemma | DBSCAN, eps 0.70, at least 3 members |
| Box names | `sync::name_new_clusters` | Qwen3-8B | generates a 1 to 4 word label from 8 member titles |
| Duplicates | `insights::scan` | EmbeddingGemma, SigLIP2 | cosine ≥ 0.92 for text, ≥ 0.96 for images |
| Relationships | `insights::scan` | EmbeddingGemma | cosine between 0.80 and 0.92 plus at least 2 shared tags. Always suggested as `relatedTo`. |

ADR-0008 already splits this into two halves. Embeddings, centroids and DBSCAN are the fast
classical half, and Qwen is the slow generative half. That's the same System 1 / System 2
split TypeSafe and LangChain describe. ADR-0008 put tag suggestion on the generative side, but only half of tag suggestion
is generation. Choosing among tags that already exist is classification. Only inventing a new
tag needs a generator. Jev makes that misfiling easy to see, and the fix is local.

## Job by job

### Transcription: no

Jev doesn't accept audio. Whisper stays, and nothing here changes that.

### Titles and summaries: no

That's generation, and Jev can't generate. Qwen3-8B stays.

### Naming a new box: not really

Jev can't write a name. It could run a Choice over the tags that the box's members already
carry and pick the most representative one. A deterministic rule does nearly the same job for
free: if half or more of a box's members share a user tag, name the box after that tag. That
rule has a bonus. Because ADR-0035 files anything tagged with a Collection's name into that
Collection, a box named after a tag starts pulling in future Objects with that tag. Qwen stays
as the fallback when no tag dominates.

### Tag suggestion: the best fit

This is where Jev's request shape suits the job. The design would look like this:

- state: the note's title, summary and text, as today
- one Noul per candidate tag: "Is this note about `<tag>`?", with the tag's meaning in the
  criteria
- apply at 0.9 or higher, raise an Insight between 0.6 and 0.9, ignore anything lower

What that buys over the current prompt:

- A probability per tag, which maps straight onto Sync-applies and Insight-suggests.
- It can't invent a tag, so the `crush` / `financial-insecurity` / `internship-reflection`
  class of junk from v0.15 can't happen by construction.
- No GPU time. The 5GB Qwen3-8B doesn't have to be loaded and swapped in by
  `make_room_for`, so the 40-Objects-per-Sync cap, which exists only to bound Sync duration,
  could go.

What it costs:

- **No new tags.** Invention still needs a generator or the user. That can be a separate,
  rarer step that always lands as an Insight, and this is a good change regardless.
- **Tag names mean nothing to it.** Jev reads literally, and `hh-essentials`, `whisprflow`
  and `hackerhut` are private project names it has never seen. Every candidate tag would need
  a one-line description. Tesseract's `tags` table has no such column.
- **Tags don't know about each other.** Nouls are independent, so there's no mutual
  exclusion or ranking across tags. The 5-tag cap stays in code, which is where it lives today.
- **Bookmark content can steer it.** A bookmark's cached page text is written by whoever owns
  the page, and "adversarial content" is on Jev's own list of weaknesses.

### Box assignment: a good fit, as a second opinion

One Choice with every Collection as an option plus "none of these" gives a probability per
Collection and a real "doesn't belong anywhere" answer. The 255-option cap covers any Vault
with 254 Collections or fewer. That would remove the dependence on `ASSIGN_THRESHOLD = 0.35`,
a number swept on one 21-Object Vault that `KNOWN_ISSUES.md` § v0.19.6 already flags as
"measured once".

Mean-centred cosine already separates members from outsiders well on the measured Vault:
members scored +0.577 to +0.723 against that centroid, and every outsider came in negative.
So a classifier earns its place only in the narrow band where geometry is unsure, roughly
0.20 to 0.45 centred cosine, or where the top two Collections are close. TypeSafe's own
cookbook calls this a cascade: the cheap check first, the verifier only for uncertain cases.

### Box discovery: no

Finding clusters is unsupervised geometry over the whole Vault. Jev answers questions about
one piece of state. You could ask it "do these seven notes share one topic?" about a
DBSCAN cluster, but that question leans on indirection and counting, two of its listed
weaknesses. DBSCAN stays.

### Relationship typing: a good, small fit

`insights/scan.rs` suggests every inferred Relationship as `relatedTo`. A Choice over the
five types (`relatedTo`, `partOf`, `blocks`, `duplicateOf`, `mentions`) is textbook Jev, and
because the answer lands as an Insight, a wrong guess costs one click. A local model can do
the same Choice by reading option probabilities.

### Duplicate checking: a decent fit

TypeSafe's entity-alignment cookbook uses one Score with three levels, "different", "related
variant" and "same thing", plus a few Nouls to route pairs to merge, review or ignore, with fixed cut points
at 0.5 and 1.5 instead of a fitted threshold. Tesseract's 0.92 text cutoff could become the
candidate filter, with a Score deciding. The cookbook reports no accuracy numbers, only the
routing split.

## The costs that aren't per-token

**Money isn't the issue.** A tag request is roughly 500 tokens of note, since the text is
capped at 2,000 characters, plus about 40 tokens for each of 15 candidate Nouls. Call it
1,100 tokens. At $0.042 per million tokens:

| Vault | Tokens for a full re-tag | Cost |
|---|---|---|
| 34 Objects, the size in August | about 37,000 | under $0.01 |
| 1,000 Objects | about 1.1M | about $0.05 |
| 10,000 Objects | about 11M | about $0.46 |

At 1,200 requests per minute, a 10,000-Object re-tag takes about 8 minutes.

**Privacy is the issue.** Tagging reads every Object's text, so the whole Vault would leave
the laptop. `KNOWN_ISSUES.md` § v0.15 records what that text looks like: the junk tags the
old prompt minted were `crush` and `financial-insecurity`. That is the content a personal
digital brain holds. TypeSafe promises not to train on it and says nothing about how long it
keeps it.

**Offline.** Sync is button-triggered on the laptop and needs no network today. A Jev step
would need a fallback path, and a fallback that silently tags worse is the failure mode this
repo has written ADR-0030 against.

**Vendor.** The company is two years old, the product is a week old, and `jev-latest` moves.
Pinning `jev-1.13.0` keeps Sync reproducible until TypeSafe retires that version, and there's
no published deprecation policy.

**The ADRs.** Any in-app use contradicts ADR-0008 ("all inference ... runs on-device by
default") and ADR-0009. Per `CLAUDE.md` that's a settled decision, so it would need a new ADR
amending both. I'm flagging it, not deciding it. The next free number is 0046.

**Plumbing.** Small but real. An API key needs somewhere to live that isn't `config.json`,
since that file travels with the Vault. A new outbound network edge also needs the same
scrutiny ADR-0039 gave link previews.

## So is Jev procedurally better?

The method is better. The product isn't a fit.

The method is: ask one closed question per candidate, get a probability back, and route on
confidence. Tesseract's Sync/Insights split from ADR-0003 is already a two-threshold system
waiting for a probability. Today the tag pass gets a JSON list out of a sampler, and each tag
on that list is either applied or dropped. Nothing says how sure the model was, so nothing can
go to Insights as "maybe".

Three local ways to get the same method:

**A. Token probabilities from the Qwen3-8B already installed.** Ask "Does tag X apply to this
note?" constrained to `yes` or `no` and read P(yes) from the logprobs. llama-server's
OpenAI-compatible endpoint returns `logprobs` and `top_logprobs`, but check that against the
pinned llama.cpp build before designing around it. The note is a shared prefix across all the
per-tag questions, so prompt caching keeps repeat questions cheap. This adds no model and no
download. Raw LLM probabilities are usually overconfident, so fit a Platt-scaling
calibration on the evaluation set below.

**B. A small zero-shot classifier on ONNX Runtime.** Tesseract already ships the `ort` crate
for SigLIP2. GLiClass `modern-base-v3.0` is 151M parameters, 606 MB, Apache-2.0 licensed,
multi-label, and scores up to 128 labels in one forward pass per its model card. Its average
zero-shot F1 across 14 datasets is 0.557, so it isn't magic either. The model card doesn't
mention an ONNX export. Knowledgator does publish a C inference engine, GLiClass.c. This path
means a new model slot, which ADR-0008 already allows ("each model slot ... swappable").

**C. Tag prototypes in the embedding space you already have.** For every tag on three or more
user-tagged Objects, average those Objects' centred vectors and score new Objects against the
average. It's classical ML, fully inside ADR-0008, and needs nothing new. It only works once
tags have members, though. On 2026-07-30 the Vault had nine user tags, each on exactly one
Object.

The order I'd try them in: fix the inputs first, meaning tag descriptions and an evaluation
set, both covered below. Then A, since it costs nothing to try. Move to B only if A measures badly. Keep C for
when the vocabulary has grown into it.

## What would improve tagging

In order of payoff:

1. **Build an evaluation set.** Hand-tag 60 to 100 real Objects. Measure precision of
   auto-applied tags, recall, and junk rate. `KNOWN_ISSUES.md` § v0.19.6 already names this as
   the open problem: "Nothing measures whether the tags actually got better." Without it, Qwen
   against Jev against GLiClass comes down to vibes, and Jev's phrasing sensitivity makes that
   worse. One evening's work.
2. **Give every tag a meaning.** Add a one-line description per tag, drafted by Qwen and
   editable by you, saying what `hh-essentials` actually covers in your Vault. Embed
   "name: description" for the shortlist instead of the bare name. `TAG_MIN_SIM` compares a
   document embedding against a tag-name embedding, and a kebab-case private name embeds as
   near-noise. This helps every option above, Jev included. It's a schema change, so it gets
   an `IMPLEMENTATION_PLAN.md` amendment in the same session.
3. **Split choosing from inventing.** A scored, closed-set pass decides which existing tags
   apply. Inventing a new tag becomes its own rarer step whose output only ever lands as an
   Insight. Today one prompt does both, and the inventing half produced every junk tag on
   record.
4. **Route on probability in three bands.** High: Sync applies it with `source='ai'`. Middle:
   a tag-suggestion Insight. Low: nothing. This fits ADR-0003 without changing it, and
   ADR-0031's `collection_tag` Insight is the precedent for an Insight that proposes a tag.
5. **Tag-seeded Collections, when the data supports it.** `docs/plans/tags-as-a-clustering-signal.md`
   already recommends its design B: a user tag on three or more Objects becomes a Collection.
   It was parked because no user tag had three members. Revisit once one does. It needs its own
   ADR.

## What would improve boxes

1. **Add a margin rule to assignment.** File an Object only when the best Collection beats the
   second best by a clear gap. Otherwise leave it loose or raise an Insight. Today a 0.36 score
   files an Object even if a second Collection scores 0.35.
2. **Name boxes from their tags first.** The rule from the naming section above. It's
   deterministic, and it links up with ADR-0035.
3. **A second opinion for the uncertain band only.** Option A or B, run on assignments that
   land near the threshold or with a narrow margin. Geometry keeps handling the clear cases.
4. **Re-sweep the constants as the Vault grows.** `ASSIGN_THRESHOLD` and `DBSCAN_EPS` were
   measured on 21 Objects. `KNOWN_ISSUES.md` already says to re-run the sweep before blaming
   the method.
5. **Consider HDBSCAN at a few hundred Objects.** A single DBSCAN eps assumes every topic is
   equally dense, and a personal Vault isn't. The v0.4 plan originally named the `hdbscan`
   crate. At 34 Objects this doesn't matter yet.

## If you still want to try Jev

Do it as an experiment outside the app, on data you choose:

1. Export the evaluation set above. Leave out anything you wouldn't want on a US server.
2. Write a throwaway bun script that posts to `/v1/systemone`: one Noul per candidate tag,
   and one Choice over Collections plus "none". Access is through the TypeSafe console, or
   through Vercel AI Gateway to skip the waitlist.
3. Run the same set through the current Qwen pass, option A and option B. Compare precision,
   recall and junk rate.
4. The whole experiment costs well under a cent.

Jev earns a place in the app only if it beats the best local option by a wide margin, say ten
points of precision at the same recall, and even then it should be opt-in behind a new ADR.
Given the independent phishing results, I'd bet it won't clear that bar on short, messy
personal notes full of private project names. The experiment is cheap enough that it's worth
finding out for sure.

## Decisions this would need

| Change | Needs |
|---|---|
| Any Jev call from inside the app | a new ADR amending ADR-0008 and ADR-0009 (next free: 0046) |
| `tags.description` | an `IMPLEMENTATION_PLAN.md` schema amendment |
| Tag suggestions as Insights | a new Insight kind, documented in `CONTEXT.md` |
| Tag-seeded Collections | its own ADR, per the parked plan |
| A zero-shot classifier slot | an entry in `ai/slots.rs` and `docs/ops/models.md`. ADR-0008 already allows it. |

## Sources

- [TypeSafe: Introducing System One Models & Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev)
- [Wikipedia: Jev (AI model)](https://en.wikipedia.org/wiki/Jev_(AI_model))
- [LangChain: Building a harness with Jev](https://www.langchain.com/blog/building-a-harness-with-jev)
- [TypeSafe docs index](https://docs.typesafe.ai/llms.txt), with [API reference](https://docs.typesafe.ai/api.md), [Models](https://docs.typesafe.ai/models.md), [Choice](https://docs.typesafe.ai/primitives/choice.md), [Confidence](https://docs.typesafe.ai/confidence.md), [State](https://docs.typesafe.ai/concepts/state.md), [Quick start](https://docs.typesafe.ai/introduction/quickstart.md), [Legal](https://docs.typesafe.ai/legal.md)
- [TypeSafe: jev-1.13 jaggedness](https://docs.typesafe.ai/model-jaggedness/jev-1.13.md)
- [TypeSafe cookbook: hierarchical classification](https://docs.typesafe.ai/cookbooks/hierarchical_classification.md)
- [TypeSafe cookbook: entity alignment](https://docs.typesafe.ai/cookbooks/entity_alignment.md)
- [TypeSafe privacy policy](https://typesafe.ai/legal/privacy-policy)
- [Flavio Copes: a deep dive into Jev](https://flaviocopes.com/jev/)
- [XenoSpectrum: accuracy swings with how you ask](https://xenospectrum.com/en/jev-typesafe-bert-classifier-decomposition/)
- [souvikr/jev-test benchmark](https://github.com/souvikr/jev-test)
- [KDnuggets: what everyone is getting wrong about Jev](https://www.kdnuggets.com/what-everyone-is-getting-wrong-about-typesafe-ais-jev)
- [Hacker News thread](https://news.ycombinator.com/item?id=49767192)
- [MarkTechPost launch coverage](https://www.marktechpost.com/2026/09/19/typesafe-ai-releases-jev/)
- [Cloudflare: Jev model page](https://developers.cloudflare.com/ai/models/typesafe/jev/)
- [pjburnhill's Jev reference gist](https://gist.github.com/pjburnhill/adf8d28efcad9df037bfdece178ef965)
- [GLiClass modern-base-v3.0 model card](https://huggingface.co/knowledgator/gliclass-modern-base-v3.0) and [GLiClass.c](https://github.com/Knowledgator/GLiClass.c)
- Tesseract: `sync/mod.rs`, `sync/config.rs`, `ai/prompts.rs`, `insights/config.rs`, `insights/scan.rs`, `docs/ops/models.md`, ADR-0003, 0008, 0035, `docs/plans/tags-as-a-clustering-signal.md`, `docs/records/KNOWN_ISSUES.md` §§ v0.15, v0.19.6
