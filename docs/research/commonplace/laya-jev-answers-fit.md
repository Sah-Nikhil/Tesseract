# Can Laya or Jev help Tesseract answer questions?

Reviewed 14 November 2026. This note applies the earlier classifier research to Commonplace's question-answering and contextual editing flows. It is a design assessment, not an implementation plan or a benchmark of either model on Tesseract's Vault.

## Short answer

Laya and Jev can help choose between predefined options. They cannot write a natural-language answer, find evidence by themselves, or create a trustworthy citation. Laya could be tested later as a local second opinion on narrow decisions. Neither model is needed to start a source-linked answer experiment.

The first experiment should use Tesseract's existing local search and generative model. It should show the source passages alongside each answer and say when evidence is missing. Compare that baseline with any optional decision model on the same labeled questions before adding another model slot.

Jev is hosted. Sending Vault passages to it would conflict with the project's existing local-inference and private-Vault decisions. Laya has open weights and can run locally, but needs its own integration, hardware budget and task-specific quality measurements. Running Laya locally can keep note content on the device; the model download itself still requires network access.

## What the models do

Both models accept text and questions with predefined output forms. They can return a choice or a yes/no-style judgment with scores. That makes them plausible candidates for questions such as "Does this candidate passage address the question?" or "Is this a duplicate suggestion?" These are possible uses, not measured Tesseract capabilities.

Neither model writes a synthesis in its own words. Neither accepts audio as its primary input or replaces Whisper transcription. A model choosing a valid option can still choose the wrong option with high confidence. A probability is not proof that an answer is grounded, and a citation is not proof that its source supports the claim. The [Laya model card](https://huggingface.co/convaiinnovations/laya) and [Jev announcement](https://typesafe.ai/blog/introducing-system-one-models-and-jev) describe their typed-decision outputs. The earlier [Laya research](../ai-classifiers/LAYA_RESEARCH.md) and [Jev research](../ai-classifiers/JEV_RESEARCH.md) document their limitations and benchmark context.

## Fit for the proposed features

| Job | Potential contribution | Important limit |
|---|---|---|
| Find candidate sources | Existing hybrid search supplies candidate Objects. A decision model could score a small shortlist against a specific question. | It cannot recover a source excluded by the initial retrieval. Measure recall before filtering; an overconfident filter can discard the answer. |
| Answer in prose with sources | A local generative model can draft from retrieved passages. A decision model could classify an answer-passage pair as potentially supported. | Neither classifier writes the answer or proves entailment. Source identifiers, passage boundaries and navigable citations must come from the application. A model-supplied confidence score is not a guarantee. |
| Contextual edit | A bounded classifier could route a user instruction among explicit action categories or select among candidate Objects. | It cannot author an arbitrary edit. A proposed change still needs target and field validation, a diff, and user approval under the current suggestion-oriented design. |
| Suggested relationships | Classify the kind of relationship among a few predefined options, or flag a candidate for review. | Treat the result as an Insight, not an automatic fact. Measure false positives, missed links and dismissals against labeled examples. |
| Missing information | A local model may help assess whether a specific passage contains a requested fact. | A negative result over retrieved passages cannot prove that the whole Vault lacks the fact. Distinguish "not found in these sources" from "does not exist." |

These are separate design hypotheses. A model performing well on one does not establish that it can safely select sources, check facts and route edits at the same threshold.

## What exists today

- Desktop Search combines FTS5 keyword results, vector candidates and tag matches using reciprocal-rank fusion. See [`search/mod.rs`](../../../apps/desktop/src-tauri/src/search/mod.rs). If the text embedder is missing, Search can fall back to keyword results.
- The result structure includes Objects, a flag indicating whether vectors were used, and keyword-match terms. It does not by itself establish a source-passage citation or an answer-generation pipeline. See [`SearchResults`](../../../apps/desktop/src-tauri/src/search/mod.rs) and the [Search screen](../../../apps/desktop/src/screens/Search.tsx).
- Tesseract already has local EmbeddingGemma for text embeddings and a Qwen3-8B generative slot on the desktop. The model inventory describes their roles and runtime. See [models.md](../../ops/models.md).
- The phone can search its local copy by keyword. Semantic search uses the desktop, with a visible keyword fallback when that route is unavailable. See [phone Search](../../../apps/mobile/src/app/%28tabs%29/search.tsx).
- ADR-0008 assigns retrieval to embeddings and classical methods and keeps inference on-device. An answer feature that generates prose needs a product and architecture decision; this note does not change the ADR. See [ADR-0008](../../adr/0008-ai-layer-architecture.md).

## A practical experiment

1. Assemble a small, user-approved evaluation set with questions, expected answers or "not found," and the exact passages that support them. Include notes, transcripts, conflicting dates, outdated facts, missing answers, ambiguous names and irrelevant but similar text. Use synthetic or explicitly approved material for any external comparison.
2. Measure existing retrieval first. Record whether a supporting Object appears in the candidate set. Preserve a path from each candidate to its original text and a stable location within it; matched search words alone are not enough to identify evidence for a generated claim.
3. Test a read-only local answer using retrieved text and the existing generative model. Require the answer to refer only to application-provided source IDs. Show each supporting passage and allow the user to open the Object. Reject unknown IDs, but do not mistake valid IDs for verified support.
4. Include a clear "not found in the retrieved sources" result. Check whether each claim is actually supported by its cited passage and whether competing or newer evidence was retrieved. Test a relevant source that the retriever misses.
5. Only then compare a narrow Laya scoring step against the same baseline. For example, score whether each candidate passage is relevant. Measure false exclusions and citation support as well as precision. Keep all candidates available for inspection during the experiment. Compare against simple ranking and the existing local model; no claim of improvement follows from adding a classifier.

Measure retrieval recall, answer correctness, unsupported-claim rate, citation accuracy and navigation, abstention on missing evidence, cold and warm latency, memory, and behavior when the desktop or model is unavailable. Test hostile instructions embedded in imported content as data, not commands. None of these measurements has been run for this note.

## Cost and constraints

The earlier [model comparison](../ai-classifiers/JEV_VS_LAYA_TESSERACT.md) found that the Laya checkpoint and serving method matter. Its English base checkpoint has a short context, so long notes or transcripts need careful passage selection. Shortlisting can omit the only useful passage, and scores need calibration on held-out examples from the actual task. Do not reuse thresholds from unrelated benchmarks.

The earlier research estimated roughly 0.8–1.7 GB of model download depending on format and about 2 GB of RAM for the cited fp32 ONNX path. Those are historical estimates for particular exports, not a measurement on this machine or a promise for all current checkpoints. The app uses ONNX Runtime for image embeddings, but that does not make Laya plug-and-play: tokenization, its decision head, model packaging, resource scheduling and output parity still need work. The existing Qwen slot also consumes substantial resources, so measure both cold start and contention with other jobs.

Jev would require network access and transmitting any supplied note text to a hosted provider. Its current terms would need a fresh review if anyone proposed an external benchmark. Existing architecture and the user's privacy expectations make a hosted production integration a separate decision, not a default. The original [comparison](../ai-classifiers/JEV_VS_LAYA_TESSERACT.md) also found weak out-of-the-box Laya results on some unrelated decision benchmarks; those numbers do not measure this question-answering task.

## Recommendation

Treat source-linked answers and contextual editing as separate, opt-in product experiments. Start with read-only answers, real source passages and measurable citations. For edits, show a proposed change and require approval. Explore Laya only if an evaluation demonstrates that a specific decision step benefits enough to justify its runtime and integration. Keep Jev outside the local Vault architecture unless the user deliberately changes those constraints.
