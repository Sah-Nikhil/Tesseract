# Repo fit: one new image-reading model instead of SmolVLM2 and Moondream2

> Read-only code analysis of 2026-12-24 by a Claude Opus 5.6 delegate. Decides nothing.
>
> **One gap:** it did not know that b11247 resizes images for Qwen models wrongly (fixed in b11747, see
> [IMAGE_READING_MODEL.md](IMAGE_READING_MODEL.md)). The app also never replaces an engine that is already
> installed, so resizing the image in Rust before sending it may be safer than the flag it recommends first.

2026-12-24, read at `6351df8f` (`origin/main`). Read-only: no model was run, no app was started, and the user's
Vault was not opened. llama.cpp facts come from its source at tag `b11247`, the pinned runtime. File sizes come
from the Hugging Face file listing on 2026-12-24.

Paths are shortened: `rs/` means `apps/desktop/src-tauri/src/`.

## Summary

1. **The swap itself is small.** Two code files name the models. The rest is text, one new test and docs.
2. **The current request does not fit Qwen3.5.** A 12-megapixel photo becomes about 4,015 image tokens in a
   4,096-token context. The caption is then either refused or cut off after a few words and saved as if it had
   worked. Fix this before or with the swap. It applies to the 2B and the 4B alike.
3. **Old model files will not be mixed up with the new one, but nothing will ever delete them** (up to 5.45 GB).
4. **Old captions stay as they are.** Nothing re-reads an image that already has text.
5. **Do not share one 4B between text and images now.** It would replace Qwen3-8B, which the 2026-12-22 test favoured.
6. **Recommendation:** fix the request, test 2B and 4B on real images on b11247, then ship one of them. Offer
   "Remove old models" and "Read images again" as buttons the user presses.

## 1. What must change

### Code and shared data

| Place | Change |
|---|---|
| `rs/ai/slots.rs:102-140` | Replace both entries with one. Exact bytes, sha256 and a 40-character revision are required by the test at `slots.rs:275-303`. |
| `packages/shared/ai-setup/desktop-windows.json:7` | New model id. `catalog.rs:121-136` fails if it differs from the registry's first entry. |
| `rs/ai/chat.rs:33,53-72` | Token cap, image-token limit, `-np` (section 4). |
| `rs/ai/chat.rs:2`, `rs/vault.rs:18` | Comments naming SmolVLM2. |
| `rs/ai/mod.rs:32-33` | Comment about a default and a fallback. |
| `apps/desktop/src/screens/Settings.tsx:503-507` | Comment naming Moondream2. The logic still works with one model. |
| `rs/ai/slots.rs:1-3` and the "— default" labels | Wording only. `setup.rs:168` strips the suffix. |

No database, HTTP API or `config.json` change is needed for the swap itself.

### Tests

- `chat.rs:240-243` pins the captioning arguments: no `-np`, `-c 4096`. It must change with the request fix.
- Add a test that every slot has exactly one model. Today only text, image and audio are checked (`catalog.rs:142-154`).
  This makes the user's rule enforceable.
- The mock already shows invented models, two each for text and generative (`apps/desktop/src/mock/vault.ts:909-930`).
  It breaks nothing, but it shows a screen the rule forbids.
- `bun run downloads:check` reads URLs from `slots.rs` (`scripts/lib/download-urls.ts:50-63`), so it covers the new files.

### Licences

Nothing breaks. `bun run notices` lists code dependencies, and `model-notices.ts` is keyed by phone speech candidates.
No desktop model has a notice today. Qwen3.5 is Apache-2.0, as SmolVLM2 is. Tesseract downloads the files rather than
shipping them, so I see no new duty, but I did not do a licence review.

### Docs

| Document | Conflict with "one model per topic" | Amendment |
|---|---|---|
| ADR-0008, paragraph 3 (`0008-ai-layer-architecture.md:9`) | **Direct.** Requires "one or more documented fallback models kept plug-and-play-ready", and names Moondream2. | Dated amendment: one registered model per slot, no fallback. The slot stays replaceable by a code change after a test. |
| ADR-0008, paragraph 4 | None. "The small VLM" is still true. | None |
| ADR-0057:57 | Names SmolVLM2 as the reading quality. | Dated note with the new model and its test result |
| `docs/plans/v1.0-polish.md` D1, D2, §5.1 (lines 39-61) and exit check 1 (line 142) | **Direct.** The swap test needs a fallback for each slot. | Drop the matrix. Replace it with "a model change is tested before release". |
| `v1.0-polish.md:93` | Names SmolVLM2 in the Windows OCR decision. | Rename |
| `ROADMAP.md:344`, `WHATS_LEFT.md:126,140` | Open items to try each fallback. | Close as dropped by the user's decision |
| `IMPLEMENTATION_PLAN.md:1222,1224,1408` | Fallback and swap-test wording. | Update |
| `docs/ops/models.md:11,22,69-73,135` | Has a "Registered vs. documented fallback" section and fallback columns. | Rewrite those parts |
| `docs/ops/run.md:96`, `docs/digest/decisions.md:18` | Name and size; "documented fallback". | Update |

Leave `docs/plans/v0.5-generative-layer.md`, the v0.39 plan, `ROADMAP.md:74` and old test records alone: they are history.
Add a new `user_test.md` section.

An amendment to ADR-0008 is enough. If a new ADR is preferred, do not use 0062: the unmerged branch
`desktop-hindi-speech-engine` has already taken it.

## 2. Existing installs

### How a model is chosen

**Captioning does not use "first `.gguf` in the folder".** `installed_model` (`rs/ai/mod.rs:34-39`) returns the first
registry entry whose files all exist by exact name. The projector is that same entry's second file (`mod.rs:72`). The
"first file in the folder" rule applies to text, image and audio only (`rs/models_host/mod.rs:123-170`).

| Question | Answer |
|---|---|
| Wrong projector paired? | Not with SmolVLM2 or Moondream2: every filename differs. **Possible later:** unsloth names the projector `mmproj-F16.gguf` for both the 2B and the 4B. Only existence is checked (`mod.rs:38`, `download.rs:469`), so a later 2B-to-4B change would keep the wrong one. |
| Wrong model picked? | Not once the old entries are gone. If the new model were added beside SmolVLM2, order would decide. |
| Disk freed? | **Never.** `delete_model` needs a registry entry (`download.rs:747`), so the old files lose their only delete button. SmolVLM2 is 1.71 GB, Moondream2 3.75 GB. Moving the AI folder moves the whole `models` tree, so it carries them along. |
| Captions before the new download? | They wait. The jobs stay pending and nothing fails (`jobs/mod.rs:3032-3034`). `wake_ready_jobs` starts them after the install. |
| Is the user told? | Weakly. Settings shows "Set up AI (x GB)" again. I found no message outside Settings. |

Two existing defects matter here:

- **The running host is cached.** `drain_captions` builds it only when empty (`jobs/mod.rs:3028-3031`). Neither install nor
  delete clears it. A normal upgrade avoids this, because the app restarts and the new model is missing at first. Deleting or
  swapping within one session does not: the app keeps pointing at the old files.
- **Delete hides failures.** `delete_model` ignores every error (`download.rs:760-761`). It does not stop the model server
  first, so a file in use can stay on disk with no message.

The llama.cpp runtime is reused if any copy exists; its version is not checked (`download.rs:512-518`). This looks safe:
`qwen35` is in b10068, b11100 and b11247. An older hand-placed build could fail.

### Smallest safe upgrade

1. Remove both old entries and add the new one. Prefer files whose projector name includes the model. `ggml-org` has that for
   the 4B (`mmproj-Qwen3.5-4B-Q8_0.gguf`). I could not list a `ggml-org` 2B repository, so the 2B means unsloth's generic name.
2. Add a short list of retired files: exact old names and labels, used only to find and delete them.
3. In Settings, under "Image captions", show "Old models: SmolVLM2, Moondream2 (x GB)" with **Remove** and the usual
   confirmation. Show it before the download too, for people short of space.
4. On Remove: stop the captioning server, clear the cached host, delete only those names and their `.part` files, and report
   any file that could not be deleted.
5. Never delete at startup, and never delete by pattern. People may place files there by hand.

## 3. Existing captions, readings, titles and embeddings

**All old text stays.** No column records which model wrote a caption.

| Data | Why it is not re-made |
|---|---|
| Photo caption (`objects.content`) | Queued only when empty (`jobs/mod.rs:559-562`) |
| Image inside a note (`attachments.extracted_text`) | Queued only when NULL (`:578-588`) |
| Drawing reading (same column) | Only an unread picture is queued (`:735-749`) |
| AI title and summary | Only when there is no AI title (`:608-613`); drawings re-title on a new reading (`:3156-3163`) |
| Text embedding and search text | Follow the text by hash, so they update only if the caption does (`:468-488`) |
| SigLIP2 image embedding | Unaffected. It never reads the caption. |

### A re-read

The `caption` job type already exists, so no migration is needed for the job.

- **Photos:** queue `caption`. The job does not check for existing text (`:3221-3232`) and replaces it in one transaction
  (`:3139-3167`). If the model fails, the old caption stays.
- **Note images and drawings:** the job reads only rows where `extracted_text IS NULL` (`:3083-3092`, `:3244-3247`). The simple
  way is to clear them first, but then a failure loses the old reading. The safer way is a new column naming the model that
  wrote each reading. That needs a migration, and makes a long run resumable.

What it overwrites:

- **User edits:** none that I found. No desktop screen edits a photo's caption; the rename paths send only the title. The user's
  own `title` is never touched. A direct HTTP `PATCH` could have written a photo's `content`, and a re-read would replace it.
- **AI titles and summaries:** replaced only if the run also queues `title_summary`. Without that, old titles stay beside new
  captions. For photos it must be queued outright.
- **Search and Sync:** new embeddings can change search results and suggestions. Sync sees changed text and may ask for tags again
  (`sync/mod.rs:1267`).

**The phone can bring an old caption back.** `store_caption` does not move `synced_at`, so the phone does not hear about a new
caption by itself. The phone sends `content` with each pushed row (`apps/mobile/src/api/sync.ts:439`), and the desktop protects
stored text only for voice memos (`commands/objects.rs:1552,1677`). A later phone change to that photo can therefore restore the old
caption. A re-read should move `synced_at` for photos.

Recommendation: do not re-read automatically. Ship the swap first, then a "Read images again" button with a count and Cancel.

## 4. Does the request fit?

### Large images: the main blocker

`caption_target` sends the original file, with no resizing (`jobs/mod.rs:3267-3278`). llama.cpp b11247 allows Qwen images up to
4,096 tokens of 32x32 pixels (`tools/mtmd/clip.cpp:1675`). Our whole context is 4,096 (`chat.rs:48,62`). SmolVLM2 uses a
different resizing path, so this problem is new.

I calculated these with llama.cpp's own sizing formula; they are not measured:

| Image | Image tokens now | With a 2,048 limit | With a 1,024 limit |
|---|---|---|---|
| Drawing, 1024 longest side | up to 1,024 | same | same |
| Screenshot 1920x1080 | 2,040 | 2,040 | 1,008 |
| Screenshot 2560x1440 | 3,600 | 1,980 | 1,008 |
| Photo 4000x3000 | **4,015** | 2,028 | 972 |
| Photo 4000x2250, or a 4K screenshot | **4,080** | 1,980 | 1,008 |

The prompt adds roughly 60 to 100 tokens (my estimate). So:

- **At 4,080 tokens** the request is probably refused: "exceeds the available context size". The job fails after 3 attempts, and is
  retried at every launch. The stored reason would say only the HTTP status, because `chat.rs:150-152` drops the server's message.
- **At 4,015 tokens** the request probably fits with a few tokens left. The server stops at the context limit
  (`server-context.cpp:1867-1873`). The app does not check why it stopped, so a caption of a few words is saved as success.
- Images above about 3.9 megapixels cannot get the full 256 answer tokens.

Drawings are safe: they are exported at 1024 pixels at most (`apps/desktop/src/lib/drawingExport.ts:14`).

### Other settings

| Item | Finding | Change |
|---|---|---|
| No `-np` | b11247 then uses 4 slots sharing one context (`server.cpp:156-160`). We send one image at a time. | `-np 1` |
| Image tokens | No limit is passed. | `--image-max-tokens 2048` to start; compare 1,024 and 1,536 |
| `-c 4096` | Enough for 2,048 + prompt + answer. | Keep. Raise only if the test needs more detail. |
| `CAPTION_MAX_TOKENS` 256 | The prompt asks for all legible text. A dense screenshot is cut, silently. Drawings list words first, so "Shows:" is what gets lost. | Test 512. Keep a cap: an unlimited caption once ran to 21,493 characters (`chat.rs:21-33`). |
| Thinking off | Correct for both templates. The 4B thinks unless told `false`; the 2B thinks only when told `true`. | Keep, and test it |
| Empty answer | Saved as success. An empty photo caption is queued again at each launch; an empty note image is never retried. | Treat empty as a failure |
| Stop reason | Ignored | Record or reject an answer stopped by the context limit |
| Error text | Server's message dropped, against the rule in `src-tauri/CLAUDE.md` | Include it |

### Prompts

Nothing in the prompts is specific to SmolVLM2 (`prompts.rs:89-114`). Bold labels such as `**Words:**` are already handled in Rust and
TypeScript. Things to look for in the test: Markdown or headings in captions, translated Hindi, long lists, and repetition.

### File formats

llama.cpp cannot decode WebP without an external ffmpeg, and does not read HEIC. It also does not appear to apply photo rotation. These
limits exist today. Resizing in Rust before sending would fix size, WebP and rotation together, because the `image` crate is already a
dependency with WebP on (`Cargo.toml:65`). It is more work than the flag, so I would do the flag first.

### Memory

Not measured for images on this machine. In the text test the 4B added 3.5 GB of graphics memory, without a projector. Measure peak use with
a 12-megapixel photo on Vulkan.

## 5. One Qwen3.5-4B for text and images?

Possible, but not worth it now.

| Setup | Download |
|---|---|
| Today: Qwen3-8B + SmolVLM2 | 6.73 GB |
| Qwen3-8B + Qwen3.5-2B | 6.98 GB |
| Qwen3-8B + Qwen3.5-4B | 8.43 GB |
| Qwen3.5-4B for both | 3.40 GB |

**For:** saves about 5 GB against using both, and removes the model reload between titles and captions.

**Against:** it replaces Qwen3-8B. In the 2026-12-22 test the 4B tied on titles and summaries, but had more notes with wrong details
(6 against 3 of 40), fewer fitting tags (60 % and 55 % against 67 % and 65 %), and answered 3 of 5 Devanagari notes in Devanagari against
5 of 5. It named Collections better. The samples are small.

What it would touch:

- `slots.rs`, `catalog.rs`, `setup.rs`, `system.rs`: two slots naming one file, without downloading it twice or deleting it from under the other.
- `ai/mod.rs`: folder and host building. `chat.rs`: one server with a projector, two slots and a larger context.
- `vault.rs`, `lib.rs`: two cached hosts become one, including shutdown and idle unload.
- `jobs/mod.rs`: `make_room_for` shuts "generative" when captioning starts (`:1642-1665`), which would kill the shared server.
- `jobs/mod.rs`, `sync/mod.rs`, `sync/retag.rs`: about eight places that lock the generative host.
- Settings, plus re-tuning titles, tags and names.

The supervisor itself needs no change. I estimate 10 to 14 files and 10 or more tests, against 3 or 4 code files for the plain swap. Two servers
reading one shared file would save disk with less work, but would still move text to the 4B.

Reconsider only if a later 4B-class model beats Qwen3-8B on the user's own notes.

## 6. Every topic and its models

### Desktop

| Topic | Registered | Follows the rule? |
|---|---|---|
| Search embedding | EmbeddingGemma 300m | Yes |
| Titles, tags, names | Qwen3-8B | Yes. The docs still name Qwen3-4B and LFM2 as alternatives. |
| **Image reading** | **SmolVLM2, Moondream2** | **No** |
| Image similarity | SigLIP2 | Yes |
| Transcription | Whisper large-v3-turbo | Yes on `main` |

Whisper's runtime has an NVIDIA and a CPU build. They run the same model.

**Coming conflict:** the unmerged `desktop-hindi-speech-engine` branch adds SraVaani 1.5 for Hindi beside Whisper. Its ADR-0062 records this as the
user's decision of 2026-12-23. That branch also still registers Moondream2, and it edits `slots.rs`, `chat.rs`, `setup.rs`, `download.rs` and
`jobs/mod.rs`, so this work will conflict with it.

### Phone

| Topic | Shipped | Follows the rule? |
|---|---|---|
| **Speech** | **Six candidates** (`speech-setup.ts:489-496`): Whisper large-v3-turbo, Whisper small, Whisper base, Parakeet TDT 0.6B v3, Nemotron 3.5 ASR 0.6B, SraVaani 1.0 | **Not in the catalogue.** One is in use at a time; the previous one is kept only until the new one has proven itself (ADR-0058, 2026-12-10). |
| Titles | Qwen3-1.7B | Yes |

The Hindi branch raises the speech list to seven with SraVaani 1.5. `labCatalog.ts` holds many more, plus a voice-activity model, but that is for
the lab test app only.

For the user to decide: does the rule mean one model **installed** per topic, or one **registered**? The phone picks by language and hardware under
ADR-0058, so "registered" would reverse that ADR. If only trimming is wanted, two entries look weakest from the recorded rows. Whisper large-v3-turbo
writes words during silence, which the ranker rejects, though it is still the fallback for unmeasured phones. Whisper base has 104.7 % word error in
Hindi and 18.4 % in English.

## Risks, highest first

| # | Risk | Likelihood | Effect | Answer |
|---|---|---|---|---|
| 1 | Large photos refused or cut short | Very high without the fix | Bad captions saved as good ones | Image-token limit, `-np 1`, check the stop reason |
| 2 | New model is not better on the user's images | Unknown: no local image test exists | Download for nothing | Test first |
| 3 | Old files never removed | Certain without a cleanup | Up to 5.45 GB lost | Remove button |
| 4 | Captions stop quietly until the download | High | Images not searchable meanwhile | Say so in Settings and the release notes |
| 5 | A re-read loses readings, or the phone restores old captions | Medium, only with a re-read | Lost or stale text | Keep the old text until replaced; move `synced_at` |
| 6 | Too little graphics memory for large images | Unknown | Slow or crashing | Measure on 8 GB |
| 7 | Merge conflicts with the Hindi branch | High | Rework | Agree the order first |
| 8 | Wrong projector after a later 2B-to-4B change | Low | Failed or poor captions | Use a model-specific filename |

## Size of the work (estimate)

| Step | Code files | Tests | Docs |
|---|---|---|---|
| A. Request fix (limit, `-np`, stop reason, empty answer, error text) | 1 or 2 | 3 or 4 | 1 |
| B. Swap and one-model rule | 3 or 4, mostly comments | 1 new | about 9 |
| C. Remove old models, clear the cached host | 4 to 6 | 3 or 4 | 1 or 2 |
| D. "Read images again" (optional) | 5 to 8, and a migration if the model is recorded | 6 to 8 | 2 or 3 |

A, B and C belong in one release. D can follow.

## Recommendation

1. Do step A first. It is needed for either size.
2. Test SmolVLM2, Qwen3.5-2B and Qwen3.5-4B on b11247 with the fixed request: 12-megapixel photos, dense screenshots, Hindi and Hinglish text,
   handwriting and drawings. Record peak graphics memory and time per image.
3. **Choose the 2B unless the 4B is clearly better on that test.** The 2B adds 0.24 GB over SmolVLM2; the 4B adds 1.69 GB. The code is the same.
4. Ship A, B and C together, with Qwen3-8B unchanged.
5. Amend ADR-0008 and drop the v1.0 swap test in the same change.

Decisions for the user: what "one model" means for the phone's speech list, whether to offer a re-read, and whether this goes before or after the
Hindi branch.

## Not checked

- No caption was generated, so quality, speed, memory and the exact prompt token count are unknown.
- Phone-side display of captions was only searched, not run.
- Photo rotation in llama.cpp is inferred from its image loader, not tested.
