# Local test: Qwen3-8B against Qwen3.5-4B and Qwen3.5-9B

A dated snapshot from 2026-12-22 that decides nothing. No note text is included, because the test used
private notes.

## Result

**No reason to replace Qwen3-8B.** The 4B tied it on titles and summaries and was weaker on tags. The 9B
was about four times slower and added the most details the notes do not contain.

| | Qwen3-8B (current) | Qwen3.5-4B | Qwen3.5-9B |
|---|---|---|---|
| Title and summary score, 40 real notes (of 5) | 3.80 | 3.98 | 3.85 |
| Real notes with a wrong or invented detail | 3 of 40 | 6 of 40 | 13 of 40 |
| Invented Hindi and Hinglish notes with a wrong or invented detail | 3 of 12 | 5 of 12 | 2 of 12 |
| Devanagari notes answered in Devanagari | 5 of 5 | 3 of 5 | 2 of 5 |
| Titles over 60 characters, of 52 (two runs) | 1, 2 | 6, 8 | 13, 15 |
| Tags that fit, after an approximate tag filter (two runs) | 67 %, 65 % | 60 %, 55 % | 75 %, 70 % |
| Good Collection names, first run | 2 of 7 | 6 of 7 | 4 of 7 |
| Valid JSON, both runs | 186 of 186 | 186 of 186 | 186 of 186 |
| Seconds per title and summary (controlled check) | 1.0 to 1.3 | 0.9 to 1.6 | 4.3 to 4.5 |
| Graphics memory added | 4.8 GB | 3.5 GB | 4.6 GB |
| Download | 5.03 GB | 3.03 GB | 5.68 GB |

## Method

- **Files:** `Qwen/Qwen3-8B-GGUF` Q4_K_M as installed, `ggml-org/Qwen3.5-4B-GGUF` Q4_K_M and
  `unsloth/Qwen3.5-9B-GGUF` Q4_K_M; the two downloads were checked against their published sha256.
- **Engine:** the installed `llama-server`, build 11100 (Vulkan), on an RTX 4060 Laptop with 8 GB.
- **Requests:** the prompts and JSON schemas in `ai/prompts.rs`, with the settings in `ai/chat.rs`
  (`-ngl 99 -c 8192 -np 2`, temperature 0.4, thinking off), two at a time. 93 requests per run, two runs
  per model: 52 titles and summaries, 34 tag picks and 7 Collection names.
- **Data:** a copy of a real Vault (40 notes and memos of all lengths), plus 12 notes invented for the
  test in Hindi, Hinglish and a mix, because no Hindi or Hinglish was found in the Vault.
- **Scoring:** one judge (Claude Opus 5.6), first run only, with the model names hidden and the order
  shuffled. Tags were compared with a hand-made list of fitting tags per note.

## Limits

- Differences of a few tenths in the scores can be chance. 12 invented notes are too few to judge Hindi.
- The tag test read summaries that Qwen3-8B had written, which favours it a little.
- The tag filter left out the word-masking step in `sync/mod.rs`.
- The laptop reached 88 to 92 °C and slowed down, so the 8B and 4B speeds should be read as equal. The 9B
  ran fully on the GPU and stayed near 8 tokens a second; the cause was not found.
- Not tested: reading images, and llama.cpp b11247, the build the next release pins.
