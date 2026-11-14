# Laya and Tesseract: research notes

Doc 2 of 4. Doc 1 is `JEV_RESEARCH.md`, doc 3 is `JEV_VS_LAYA.md`, doc 4 is
`JEV_VS_LAYA_TESSERACT.md`.

Written 2026-09-22, four days after Laya was released. It answers the same questions doc 1
asked about Jev: can Laya do tagging, transcription or box creation in Tesseract, and would
swapping any part of the pipeline for it make things better. The Tesseract half of doc 1 was
checked against the code, and this doc reuses it rather than repeating the walk-through.

Three of the five links I was given are posts on X. X served only the first post of each
thread to a logged-out browser, so I could read these and nothing more:

- Maria (@maria_rcks, 2026-09-22): "so laya is just jev but better". 199 likes, 24 replies.
- Hope (@hope_rythmn): "exactly check this out!" with a 26-second video I couldn't play.
- Olli (@Olli0103, 2026-09-21): "I've spent the last two days testing Laya and Jev for my
  Brain. The first test looked bad for both. The second made Jev look excellent. At first
  that made no sense. Then I looked at the jobs I had given them." The rest of the thread is
  behind the login wall. Olli is testing both models for a personal knowledge system, which is
  the closest case to Tesseract anywhere in these links. I'd read the full thread if you have
  an X login.

The Google AI Mode link resolved to a short general summary of Laya with nothing the model
card doesn't say.

## The short answer

Laya is an open-weights copy of the Jev idea. It takes the same three question types in the
same request shape and runs locally under Apache 2.0. That removes the three problems that
ruled Jev out: it can run on-device inside ADR-0008, nothing leaves the laptop, and it works
offline.

It still can't transcribe, write titles or summaries, name a box or invent a tag. Those jobs
stay with Whisper and Qwen, same as with Jev.

The catch is that Laya is weak out of the box, and Tesseract's tagging problem is an
out-of-the-box problem. The base checkpoint scores 0.362 on the typed-decisions benchmark
with no training. That's above random (0.318) and below always guessing the most common
answer (0.461). Its own author's article says Laya is "a fast base to specialise, not a
zero-shot decision engine". The impressive headline numbers come from a checkpoint trained on
that benchmark's own training split. Tesseract's tags are private names like `hackerhut` and
`hh-essentials` that no model has seen, and the Vault had nine user tags on 2026-07-30, each
on exactly one Object. There's nothing to fine-tune on yet.

So Laya is the version of this idea Tesseract is allowed to use, and it isn't ready to be used
yet. The recommendation from doc 1 holds, with one change. Once an evaluation set exists,
Laya becomes the strongest local candidate to test for the "which existing tags apply" and
"which existing Collection" decisions. It becomes a serious one once the Vault has a few
hundred user-confirmed labels to fine-tune on.

## What Laya is

| | |
|---|---|
| Developer | Convai Innovations. Author Nandakishor M, GitHub `NandhaKishorM`. |
| Released | 2026-09-18, three days after Jev. |
| License | Apache 2.0, open weights. PyPI package `laya` for Python 3.10+, transformers 5.x and torch 2.14. |
| Prior work | The author points to two earlier arXiv papers, 2503.23303 (March 2025) and 2510.01237 (September 2025), and argues TypeSafe presented his idea as new. He also posted to Hacker News with the title "I built non-autoregressive decision models with RL a year ago". |
| Popularity | 13.9k GitHub stars and 1.1k forks four days in. That's attention, not evidence. |
| Architecture | ModernBERT-large, a 395M bidirectional encoder, plus a 25.2M decision head with two transformer layers. 421M parameters in total. Each option is scored at its own `[MASK]` marker and softmaxed per question. A separate head outputs act or escalate. |
| Training | The author calls it RLCD, the same name TypeSafe uses: pure policy gradient against strictly proper scoring rules (log, spherical, ranked probability), no supervised cross-entropy. He says the data is 100% human-labeled: customer service chats, banking intents, NLI and fact checking, toxicity, jailbreak and prompt injection examples, and SaaS sales conversations. |
| Question types | Choice, Score and Noul, with the same request and response shape as Jev. A community TypeScript port says its output matches the Python reference to four decimal places. |
| Input | Text only. No audio, no images. |
| Output | Typed answers with probabilities and confidence. Never free text. No embeddings. |

### The three checkpoints

| Checkpoint | Backbone | Params | Context | Size | Meant for |
|---|---|---|---|---|---|
| `convaiinnovations/laya` | ModernBERT-large | 421M | 512 tokens | ~808 MB | English |
| `laya-multilingual` | mmBERT-base | 322M | 1,024 tokens, up to 8k | ~647 MB | 100+ languages, about 2.2x faster |
| `laya-typed-decisions` | ModernBERT-large | 421M | 1,024 tokens | ~808 MB | fine-tuned on the typed-decisions train split |

A `Router` class detects the script of the input in under 0.5 ms and sends it to the right
checkpoint. That matters because the English checkpoint breaks on non-Latin scripts while
still sounding sure of itself. It scored 0.000 on Khmer at 0.952 confidence and 0.080 on
Bengali at 0.945 confidence.

### Ways to run it

- **Official**: Python with PyTorch and safetensors.
- **ONNX, community**: `receptron/laya`, MIT-licensed, runs from Node through ONNX Runtime.
  The export is fp32 and about 1.7 GB. Budget about 2 GB of RAM. Three questions take about
  140 ms on an Apple-silicon CPU once warm.
- **GGUF, community**: `mys/laya-GGUF`, built with a compiler called ggmlc. F16 is 807 MB,
  Q8_0 is 431 MB, Q4_K_M is 401 MB. It does not run in llama.cpp or llama-server, only in
  ggmlc's own `laya` binary.

### Limits that matter

- **Context.** 512 tokens on the English checkpoint. Anything longer gets cut.
- **Options per question.** All options share a 192 to 256 token budget, so accuracy drops
  past about 20 options. On Banking77, with 77 options, Laya scored 0.425 against Jev's
  0.870. The workarounds are raising `head_max_len`, shortlisting options with embeddings
  first (`predict_shortlist`), or splitting the question into levels.
- **Score is the weakest question type.** It scored 0.372 on SST-5.
- **Calibration ships off.** Raw English ECE is 0.466, and it drops to 0.081 only after you
  fit a temperature per question type and option count. The multilingual checkpoint ships
  uncalibrated.

## How much of the claim holds up

"Laya is just Jev but better" is true for speed, price and openness. For accuracy it depends
entirely on the job, which is Olli's point.

**Speed holds.** On a Tesla T4: 32.8 ms for one question on the multilingual checkpoint, 39.5
ms on English, 72.3 ms for ten questions and 337.4 ms for fifty. Anthus measured 18 ms for one
question on an M1 Max and about 8 ms for each extra one. The one bad CPU number came from
Flowtivity: a 4-vCPU VPS with no GPU took a median 49.4 seconds per warm prediction. That run
used the PyTorch path on a small server, and every other CPU figure I found is in the hundreds
of milliseconds, so I read it as an outlier. It's still a warning about running the official
package without a GPU.

**Zero-shot accuracy doesn't hold.** Every independent test that ran untrained Laya against
Jev on the same inputs had Jev ahead:

| Test | Laya | Jev | Notes |
|---|---|---|---|
| typed-decisions, base checkpoint | 0.362 | 0.727 | random 0.318, majority 0.461 |
| sysone-bench triage, n=160 | 0.800 | 0.894 | identical byte-for-byte inputs, Jev pinned to 1.13.0 |
| sysone-bench guardrails, n=60 | 0.883 | 0.950 | |
| sysone-bench moderation, n=90 | 0.833 | 0.989 | 6-way intent: 0.725 vs 0.975 |
| Phishing, 2,000 emails, base | 0.505 | 0.626 | Luni's benchmark |
| LargitData multi-turn RAG routing | 0% | 61.4% | turns where all four decisions were right, 322M base |
| Anthus sentiment, 600 held out | 0.722 | 0.768 | both engines alone, no extra layer |

The author's own numbers agree in direction: 83.8% on tasks like its training data and 65.1%
zero-shot, with sentiment and rating tasks at 36.2%.

**Fine-tuned accuracy does hold, and it's the real selling point.** The `laya-typed-decisions`
checkpoint scored 0.766 against Jev's 0.727 on the same benchmark. Anthus fine-tuned Laya on
just 140 labels in about 100 seconds on an M1 Max and got 0.896, ahead of Jev plus a
calibration layer at 0.870 and a fine-tuned DistilBERT at 0.835. More labels helped slowly:
0.902 at 300, 0.926 at 500, 0.942 at 5,140. Jev can't be fine-tuned at all.

Fine-tuning has a cost Anthus measured: after training on one question, the answers to eight
other questions the model wasn't trained on changed in 9% to 75% of cases, 42% on average.
Train it for tagging and its judgment on anything else shifts.

**Calibration numbers conflict.** The model card says Laya's ECE is 0.081 against Jev's 0.246.
Its own BENCHMARKS.md gives 0.213 for Laya on typed-decisions. Luni's run of the same
benchmark gives Laya 0.156 and Jev 0.144. On phishing, Luni's Laya ECE was 0.441 for the base
checkpoint and 0.679 after fine-tuning, against Jev's 0.154. The sysone-bench head-to-head gave
Laya 0.065 to 0.082 and Jev 0.034 to 0.055. The model card also admits its Jev figures are
"third-party published, never measured here". My read: Jev is better calibrated out of the box,
and Laya can match it only after you fit a temperature on your own labeled data.

**The wide-list weakness is real.** 0.425 on 77 options against Jev's 0.870 comes from the
architecture's shared token budget, not from a bad test.

## Job by job in Tesseract

Doc 1's table of how Tesseract does each job today still applies. The short version: Whisper
for transcription, Qwen3-8B for titles, summaries, box names and tag suggestion, EmbeddingGemma
centroids and DBSCAN for boxes, and cosine thresholds for duplicates and Relationships.

### Transcription: no

Text only. Whisper stays.

### Titles, summaries and box names: no

Laya doesn't generate text. Qwen3-8B stays. Choosing a box name from its members' tags works
the same way it would with Jev, and a plain counting rule does it for free.

### Tag suggestion: possible, and not yet

The shape fits: one Noul per candidate tag, with apply, suggest or ignore routed on the
probability. It runs locally, so the privacy and offline problems from doc 1 go away. Speed is
fine too. Fifteen tag questions per note is roughly 100 to 200 ms on a GPU.

Three things work against it:

1. **Tag names carry no meaning.** Zero-shot Laya is weaker than zero-shot Jev, and Jev
   already needed a one-line description per tag to have a chance with `hh-essentials`.
2. **There's nothing to fine-tune on yet.** Fine-tuning is where Laya pulls ahead, and it wants
   a few hundred labels. The Vault's user tags don't exist in that quantity. The labels
   Tesseract already produces for free would be the source: tags you type (`source='user'`),
   Insights you approve or dismiss, and cards you drag into boxes (`filed_by_user = 1`).
3. **Training needs Python and PyTorch.** Tesseract's AI stack is Rust, llama-server and ONNX
   Runtime, and `docs/ops/models.md` records choosing a pre-exported SigLIP2 file specifically
   so users wouldn't need Python. Every Vault has different tags, so any fine-tuning would have
   to happen per user, inside the app. That's a large project, not a config change.

### Box assignment: possible, as a second opinion

A Choice over Collections plus "none" works only up to about 20 options on Laya. The fix is to
let the existing centroids shortlist the top five Collections and have Laya choose among
those plus "none". Filing gestures are the label source for fine-tuning here: every drag into a
box is a human saying which Collection an Object belongs to.

### Box discovery: no

Same as Jev. Clustering isn't a question about one piece of text.

### Relationship typing: yes, and the easiest place to start

Five options, well under the 20-option limit. The answer lands as an Insight, so a wrong guess
costs one click. It's also a small, low-stakes place to check how Laya behaves on real Vault
text.

### Duplicate checking: use Noul, not Score

Score is Laya's weakest question type, so a three-level Score like TypeSafe's entity-alignment
cookbook is the wrong shape here. A single Noul, "are these the same thing?", on pairs above the
current 0.92 cosine cutoff is the safer design.

## What it would cost to run

**Money:** nothing per call.

**Disk and RAM:** about 0.8 GB for the English safetensors, 0.4 to 0.8 GB for the GGUF builds,
or 1.7 GB for the fp32 ONNX export. That's on top of the desktop's roughly 7.7 GB of default
models. At 2 GB resident it would join the `make_room_for` rotation that keeps model memory
inside ADR-0009's budget.

**Integration:** real but bounded. Tesseract already runs SigLIP2 in-process through the `ort`
crate, so the runtime exists. The work is porting the decision head's pre- and post-processing
to Rust: tokenizing the state, placing option markers, reading each `[MASK]` score, softmaxing
per question and applying temperature. `receptron/laya` shows that port is doable, since it
matches the Python output to four decimals. It would be a new model slot in `ai/slots.rs` and a
row in `docs/ops/models.md`. ADR-0008 already allows swappable slots, so no new ADR is needed to
add one.

**The GGUF build doesn't help.** It isn't llama.cpp-compatible, so it can't reuse the
llama-server path the other text models use.

**Languages:** if any notes are written in a non-Latin script, the English checkpoint will get
them wrong at high confidence. The Router exists for that. Hinglish in Latin script wasn't
tested anywhere I found.

## Is Laya procedurally better for Tesseract?

It has the same method as Jev, and it's the only version of that method that fits Tesseract's
rules. Asking one closed question per candidate, reading a probability and routing on confidence
maps onto the Sync/Insights split exactly the way doc 1 described. Laya can do that on the
laptop with no network and no per-call cost.

What it lacks is the thing Tesseract needs most right now: good judgment with no training data,
on labels it has never seen. For that one property, hosted Jev is ahead in every independent
test. A tagging system built on untrained Laya today would likely be worse than the current Qwen
prompt.

## What I'd do

This extends the plan in doc 1 without replacing it:

1. **Build the evaluation set and tag descriptions first.** Both are prerequisites for judging
   any of these options. Doc 1 explains why.
2. **Measure the free baseline.** Read yes/no probabilities from the Qwen3-8B that's already
   installed. It needs no new model.
3. **Run Laya zero-shot on the same set**, from a throwaway Python or Node script using the
   community ONNX export. Fit one temperature per question type on half the set and score it on
   the other half. It costs nothing and sends nothing anywhere.
4. **Pick relationship typing as the first in-app use** if Laya does well in step 3. It's five
   options, it lands as an Insight, and it needs no fine-tuning.
5. **Log labels from now on.** Record every tag you add or remove, every Insight you approve or
   dismiss, and every drag into a box, in a form a training script can read. `object_tags.source`,
   `object_tag_optouts`, the insights table and `filed_by_user` already hold most of this. What's
   missing is timestamps and the rejected alternatives. Once a few hundred exist, fine-tuning
   Laya on your own decisions is the step most likely to beat everything else in these docs. It
   would need a plan and probably an ADR, because it brings a training loop into the product.

## Sources

- [Laya model card](https://huggingface.co/convaiinnovations/laya), [laya-typed-decisions](https://huggingface.co/convaiinnovations/laya-typed-decisions)
- [Laya GitHub README](https://github.com/NandhaKishorM/laya) and [BENCHMARKS.md](https://github.com/NandhaKishorM/laya/blob/main/BENCHMARKS.md)
- [Laya site](https://laya.convaiinnovations.com/)
- [Author's article on prior work](https://dev.to/nandakishor_m_6cc0adfde9f/i-built-non-autoregressive-decision-models-a-year-ago-then-a-frontier-lab-called-it-a-18me) and [Hacker News thread](https://news.ycombinator.com/item?id=49765348)
- [Independent head-to-head, HF discussion #6](https://huggingface.co/convaiinnovations/laya/discussions/6), code at [instax-dutta/sysone-bench](https://github.com/instax-dutta/sysone-bench)
- [Anthus: Jev vs Laya, same labels, same questions](https://anth.us/blog/jev-vs-laya/)
- [Luni/laya-jev-benchmark](https://huggingface.co/datasets/Luni/laya-jev-benchmark)
- [LargitData benchmark post](https://www.largitdata.com/en/blog/jev-system-one-model-open-source-benchmark/), as reported in [jamilxt's comparison](https://dev.to/jamilxt/jev-vs-laya-the-same-ai-idea-one-closed-and-one-open-3c6e)
- [techaiwire: Laya is a 421M open-weights answer to Jev](https://dev.to/techaiwire/laya-is-a-421m-open-weights-answer-to-jev-4n97)
- [Flowtivity: benchmarked honestly](https://flowtivity.ai/blog/laya-open-source-jev-alternative/)
- [eesel: Laya AI](https://www.eesel.ai/blog/laya-ai)
- [receptron/laya ONNX port](https://github.com/receptron/laya), [mys/laya-GGUF](https://huggingface.co/mys/laya-GGUF)
- [ikkun1222: Jev vs a 310M encoder I trained myself](https://dev.to/ikkun1222/jev-vs-a-310m-encoder-i-trained-myself-750-rows-three-tasks-two-different-winners-242e)
- X posts: [Maria](https://x.com/maria_rcks/status/2102186535617495296), [Hope](https://x.com/hope_rythmn/status/2102328936059543997), [Olli](https://x.com/Olli0103/status/2101942849965043897). First posts only.
- Tesseract: `docs/ops/models.md`, `docs/plans/tags-as-a-clustering-signal.md`, `insights/scan.rs`, and doc 1 for everything else
