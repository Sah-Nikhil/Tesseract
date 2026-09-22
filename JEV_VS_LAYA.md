# Jev vs Laya

Doc 3 of 4. This one compares the two models in general, without Tesseract in mind. Doc 4,
`JEV_VS_LAYA_TESSERACT.md`, does the Tesseract version. Sources and full numbers are in docs
1 and 2. Written 2026-09-22.

## One paragraph

They're the same idea. Both take a block of text and a set of typed questions, never write
text, and return a probability for every answer in one pass. Laya even copies Jev's request
shape and borrows the name of its training method. The difference is who holds the weights.
Jev is a hosted, closed model that is good at judgments it has never been trained for. Laya is
a small open model you run yourself. It's much faster and free per call, weak until you train
it, and strong once you do. "Laya is just Jev but better" is right about speed, price and
control. It's wrong about accuracy out of the box, which is what most people test first.

## Side by side

| | Jev | Laya |
|---|---|---|
| Maker | TypeSafe AI, $40M seed, founded 2024 | Convai Innovations, one lead author |
| Released | 2026-09-15 | 2026-09-18 |
| Weights | closed, size and architecture undisclosed | Apache 2.0, 421M English / 322M multilingual, ModernBERT and mmBERT encoders |
| Where it runs | TypeSafe's US servers, plus Vercel, Cloudflare, Netlify and OpenRouter gateways | anywhere. Python official, ONNX and ggmlc builds from the community |
| Price | $0.042 per million input tokens, output free | your hardware |
| Question types | Choice, Score, Noul | the same three, same request shape |
| Context | about 64k tokens per request, 32k for state plus one question | 512 tokens English, 1,024 multilingual, up to 8k |
| Options per Choice | up to 255 and good at wide lists | accuracy drops past about 20 |
| Languages | English first, others "lower accuracy" | English checkpoint fails on non-Latin scripts at high confidence. Multilingual checkpoint covers 100+ with lower accuracy. |
| Fine-tuning | not offered | yes. 140 labels took about 100 s on an M1 Max. |
| Data leaves your machine | yes | no |
| Works offline | no | yes |

## Accuracy

**Untrained, Jev wins, and not narrowly.** On identical inputs in the sysone-bench head-to-head,
Jev beat base Laya on triage (0.894 vs 0.800), guardrails (0.950 vs 0.883) and moderation
(0.989 vs 0.833). The gap was widest on multi-class questions: 6-way intent at 0.975 vs 0.725.
On typed-decisions, base Laya scored 0.362, below the 0.461 you'd get by always guessing the most
common answer, while Jev scored 0.727. On a multi-turn routing task from LargitData, the Laya
base model got no turn fully right and Jev got 61.4%.

**Trained, Laya wins.** Laya fine-tuned on typed-decisions scored 0.766 against Jev's 0.727.
Fine-tuned on 140 labels in the Anthus test, it scored 0.896 against Jev's 0.870, and Jev
already had a calibration layer on top. Jev has no training path at all.

**Wide option lists favour Jev.** On Banking77, with 77 options, Jev scored 0.870 and Laya
0.425. Laya squeezes every option into one shared 192 to 256 token budget, so a long list leaves
each option only a few tokens.

**Neither is good at counting, arithmetic or dates.** Jev documents that about itself. Nothing
in Laya's design would make it better at it.

## Calibration

This matters because it's what both products sell: a probability you can set a threshold on.

Jev is better calibrated out of the box in every independent test I found. The sysone-bench ECE
was 0.034 to 0.055 for Jev and 0.065 to 0.082 for Laya. On typed-decisions, Luni measured 0.144
for Jev and 0.156 for Laya. On phishing, 0.154 for Jev against 0.441 for base Laya. With a
confidence gate at 0.85 in sysone-bench, Jev auto-answered 83% of cases at 98.8% accuracy, and
Laya auto-answered 69% at 95.3%.

Laya's model card claims the opposite, 0.081 against 0.246. Those Jev figures were taken from
third parties, not measured by the author. Laya's own raw ECE is 0.466 before a temperature fit,
and its multilingual checkpoint ships with no calibration.

Jev's calibration isn't proven either. TypeSafe has published no reliability curve, and in
XenoSpectrum's single-question phishing test Jev was worse calibrated than Claude Haiku 4.5
(0.154 vs 0.097).

Either way, fit your own calibration on your own labeled data before trusting a threshold. For
Laya that's required. For Jev it's prudent.

## Speed

| | One question | Several questions |
|---|---|---|
| Jev | 70 to 500 ms by the vendor's figure, 150 to 276 ms in third-party runs | about the same for several, since they run in parallel. sysone-bench: 885 to 1,017 ms per 5-question call. |
| Laya on a T4 GPU | 33 to 40 ms | 72 ms for 10, 337 ms for 50 |
| Laya on an M1 Max | 18 ms | about 8 ms per extra question |
| Laya on CPU | 140 ms for 3 questions on Apple silicon via ONNX. sysone-bench: 375 to 476 ms per 5 questions. One 4-vCPU VPS run was 49 s, an outlier. | |

Laya is faster wherever it has a GPU or a modern laptop chip, and it has no network round trip.

## Cost

Jev is cheap enough that cost rarely decides anything. A million short classifications at 1,000
tokens each comes to about $42. Laya is free per call, and the costs move elsewhere: a GPU or a
fast CPU, about 1 to 2 GB of RAM, and your time to host, calibrate and possibly fine-tune it.

## Risk

| | Jev | Laya |
|---|---|---|
| Vendor | Two-year-old startup, one-week-old product, early access. Rate limits "adjusting dynamically". Pin `jev-1.13.0` or the model changes under you. | No vendor to lose. The weights are yours for good. The project is four days old and mostly one person's work. |
| Privacy | Inputs go to US servers. No training on them. Retention "as long as reasonably necessary". Zero data retention is enterprise-only. | Nothing leaves your machine. |
| Prompt injection | "Adversarial content" is on Jev's own list of weaknesses. | Same exposure. It's the same design. |
| Drift | You can't change it, and neither can anyone else once pinned. | Fine-tuning changes answers to questions you didn't train on, 42% on average in Anthus's test. |
| Provenance | Trained only on synthetic data, per TypeSafe. | Human-labeled data, per its author. |

## Where each one wins

**Pick Jev when** you have no labels, the option lists are long, you want calibrated answers
without fitting anything, and sending the text to a US API is acceptable.

**Pick Laya when** the data can't leave the machine, you need to work offline, you're making
millions of calls, you need answers in tens of milliseconds, or you have a few hundred labeled
examples to fine-tune on.

**Pick neither when** the answer isn't a fixed list, the question involves numbers or dates, or
you need text back. Every tester who got good results kept the model to narrow, direct
questions and left everything else to ordinary code.

## What Olli's tweet is pointing at

Olli tested both "for my Brain", a personal knowledge system, and found the results flipped
depending on "the jobs I had given them." I can't read the rest of the thread, but every result
above points the same way. Wide, fuzzy, untrained judgments go to Jev. Narrow, repeated
judgments with labels behind them go to Laya once trained. The ikkun1222 test found the same
split with a different small encoder. A model trained on 250 labels beat Jev by 12 points on
9-class topic classification, a vocabulary problem, and tied it on sentiment, a judgment
problem. The task decides the winner more than the model does.

## Sources

The source lists at the end of `JEV_RESEARCH.md` and `LAYA_RESEARCH.md` cover every number
here. The head-to-head numbers come mainly from:

- [sysone-bench, via HF discussion #6](https://huggingface.co/convaiinnovations/laya/discussions/6)
- [Anthus](https://anth.us/blog/jev-vs-laya/)
- [Luni/laya-jev-benchmark](https://huggingface.co/datasets/Luni/laya-jev-benchmark)
- [Laya BENCHMARKS.md](https://github.com/NandhaKishorM/laya/blob/main/BENCHMARKS.md)
- [jamilxt](https://dev.to/jamilxt/jev-vs-laya-the-same-ai-idea-one-closed-and-one-open-3c6e)
- [XenoSpectrum](https://xenospectrum.com/en/jev-typesafe-bert-classifier-decomposition/)
- [ikkun1222](https://dev.to/ikkun1222/jev-vs-a-310m-encoder-i-trained-myself-750-rows-three-tasks-two-different-winners-242e)
