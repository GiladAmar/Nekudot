# Are there better models? (surveyed and measured 2026-12-19)

Every number below was measured here on the held-out Nakdimon test set
(`tests/new`: 110 docs, ~20.5k words; method in `BENCHMARK.md`).
- **WOR**: words fully right.
- **VOC**: words pronounced right.
- **OOV**: words absent from the Nakdimon training corpus.
- **Homographs**: the 22 targets in `testset.json`.
- **100-sent**: strict WOR on `testset.json`.

| model | WOR | VOC | WOR (OOV) | homographs | 100-sent | runs where | download | license |
|---|---:|---:|---:|---:|---:|---|---:|---|
| **Dicta Nakdan, live API (Dec 2026)** | **95.17** | **96.07** | **80.11** | **20/22** | **94.9** | Dicta's servers | — | Dicta's terms (check before shipping) |
| Dicta Nakdan, 2021 outputs (in corpus) | 94.11 | 94.92 | 79.33 | — | — | Dicta's servers | — | |
| **DictaBERT-large-char-menaked** (int8) | 93.36 | 94.75 | 73.43 | 18/22 | 92.0 | offline, ~75 ch/s in browser WASM | 307 MB | CC BY 4.0 |
| Phonikud (int8) | = DictaBERT | | | | | offline | 308 MB | MIT |
| Morfix (2021 outputs) | 90.38 | 92.39 | 72.52 | — | — | web service | — | proprietary |
| Nakdimon v1 | 89.75 | 91.64 | 63.64 | — | — | offline | 21 MB | MIT |
| **Nakdimon v1 weights in the extension** | 89.54 | 91.50 | 63.32 | 12/22 | 88.9 | offline, ~1,300 ch/s | 10.6 MB | MIT |
| Interscript heb-vocalized-plane-3.0 (Nov 2026) | 89.24 | 91.03 | 67.00 | 14/22 | 88.7 | offline, ~360 ch/s native | 416 MB | BSD-3 |
| Nakdimon v2 (2026) | 88.75 | 90.76 | 59.53 | — | — | offline | 21 MB | MIT |
| current extension model | 87.12 | 89.30 | 56.38 | 14/22 | 87.2 | offline, ~1,300 ch/s | 10.6 MB | — |
| Horse Nikud 1.1 (npm) | 71.90 | 76.37 | 40.65 | — | — | offline, fast | 5.4 MB | non-commercial only |

How each model was run:
- **Live Nakdan:** `scripts/run_nakdan_api.mjs`. Nakdan returns defective spelling; its vowels are
  projected back onto the plene input. 9 of 20,563 words could not be aligned and score as wrong.
- **DictaBERT/Phonikud:** `scripts/run_dictabert.mjs --male`. Interscript: `scripts/run_plane.mjs
  --male`, a reimplementation of the published K=3 mask-predict decode.
- **Convention mapping (`--male`):** Dicta's plene convention (vowel on the consonant, bare mater vav)
  is mapped onto the corpus's. Pronunciation is unchanged.

## Findings

- **Dicta's live Nakdan is the best system available**: about 1 wrong word in 20,
  against 1 in 8 for the current extension.
  - It beats Dicta's own open model by 1.8 WOR and 7 points on unseen words.
  - It is the only system that gets "the uncle / the boiler" and "reigned" right.
  - It requires sending the user's text to Dicta. Dicta may also have seen these
    public 2021 web texts, so its edge on this set could be slightly flattered.
- **DictaBERT is the best offline model** (93.4).
  - **Phonikud adds nothing for niqqud:** its niqqud output is byte-identical to
    DictaBERT's, because it puts phonetic heads on a frozen copy.
- **Interscript plane-3.0 does not live up to its "new Hebrew frontier" claim on this
  benchmark.**
  - **Score:** 89.2 WOR, below Nakdimon v1, at 40× the size.
  - **Caveat:** its card reports a different metric (seq2seq DER) on the same test set, and
    it trained on Nakdimon's corpus. The decode is reimplemented from their published code.
- **D-Nikud was not run.** Its paper reports 90.76 WOR on this exact test set with
  this exact metric, below DictaBERT and Nakdan, so it is not a contender for best.
- **Frontier LLMs were not run.**
  - **Claude:** an API key can't be passed into this cloud session (see the session notes).
  - **DictaLM 3.0 (1.7B, 12B, 24B):** needs a GPU. Dicta's own report finds nikud hard for LLMs.
- **Horse Nikud 1.1 scores 71.9 WOR**, run through its own SDK, with no input refused.
  That is far below every other system, with real errors, not a convention mismatch
  (שֶׁמֶּחַקְרוּ for שֶׁמֶּחְקָרוֹ). Small, but not usable.

> **Done (see `eval/RUNTIME.md`):** the extension now ships the Nakdimon v1 weights,
> int8, on onnxruntime-web with 4 threads in an offscreen document.
> Measured in the real extension: 6.6× faster per paragraph, 13× per page, and WOR 89.59.
> The sections below are the analysis that led there.

## Recommendation for the extension (offline only, no LLMs)

The extension stays fully offline. The live Nakdan API and LLMs are out of scope,
which leaves two offline options:

| | Nakdimon v1 weights | DictaBERT (int8) |
|---|---|---|
| words fully right | 89.5% | 93.4% |
| unseen words | 63.3% | 73.4% |
| homographs | 12/22 | 18/22 |
| download | 10.6 MB (bundled) | 307 MB (one-time, on first use) |
| browser speed, best config | 8,100 ch/s (onnxruntime-web, 4 threads) | 250 ch/s (onnxruntime-web, 4 threads) |
| runtime | tfjs today; onnxruntime-web is 2.3–6.5× faster | onnxruntime-web; threads need an offscreen document |

Plan:
1. **Swap in the Nakdimon v1 weights.** It is a weight copy with no code changes: +2.4 WOR, same size and speed.
2. **Add DictaBERT as an opt-in "accurate" mode,** downloaded once and cached. Run it in an
   offscreen document with multi-threaded WASM. Use it for selected text, or
   progressively: show the fast model's result instantly, then replace it with DictaBERT's,
   paragraph by paragraph. WebGPU could make it much faster, but that is untested here.
3. **Longer term, distill.** Label a large text corpus with DictaBERT and retrain the small
   BiLSTM on it. The aim is to lift the 10 MB default toward DictaBERT's accuracy, with no download.

## Speed in the browser (measured)

Headless Chromium, 4-core container, WASM SIMD, page cross-origin isolated (needed for threads).
Same undotted `tests/new` text for every row: a 400-char paragraph and a 5,000-char page.
Timings are the median of 3 runs after a warm-up. Harness: `scripts/speed/`. Raw results: `eval/speed_results.jsonl`.

| Model / runtime | Threads | Paragraph (400 ch) | Page (5,000 ch) | Speed vs shipped |
|---|---:|---:|---:|---:|
| **Current extension** (tfjs-wasm, shipped config) | 1 | 515 ms | 4.0 s · 1,241 ch/s | 1.0× |
| Nakdimon v1 weights, tfjs-wasm | 1 | 513 ms | 4.0 s · 1,262 ch/s | 1.0× |
| Current model, tfjs-wasm | 4 | 437 ms | 3.2 s · 1,577 ch/s | 1.3× |
| Nakdimon v1, onnxruntime-web | 1 | 319 ms | 1.8 s · 2,819 ch/s | 2.3× |
| Nakdimon v1, onnxruntime-web | 2 | 201 ms | 1.0 s · 4,984 ch/s | 4.0× |
| Nakdimon v1, onnxruntime-web | 4 | 142 ms | 0.6 s · 8,133 ch/s | 6.5× |
| DictaBERT int8, onnxruntime-web | 1 | 4.6 s | 57 s · 88 ch/s | 0.07× (14× slower) |
| DictaBERT int8, onnxruntime-web | 4 | 1.5 s | 20 s · 251 ch/s | 0.20× (5× slower) |

Findings:
- **Nakdimon v1 weights cost nothing in speed.** The architecture is identical.
- **The runtime is the bigger lever, not the model.** The same BiLSTM on onnxruntime-web is 2.3×
  faster single-threaded than tfjs, and 6.5× faster with 4 threads. tfjs threading adds only 1.3×.
- **DictaBERT is 5× slower than the shipped extension at best,** and about 32× slower than Nakdimon v1
  on ORT with 4 threads. Chunk size (150 vs 500 chars) and batching chunks made no difference
  (250 / 253 / 236 ch/s). Expect about 1.5 s per paragraph, and about 80 s for a 20k-char page on 4 cores.
  It scales roughly with core count: 1→4 threads gave 2.9×.
- **Load time:** 0.4 s for tfjs, 0.7 s for ORT Nakdimon, and 2.2 s for DictaBERT from a warm cache,
  not counting its 307 MB first download.
- **Not measured:**
  - WebGPU: there is no GPU here, and DictaBERT is the model that would gain most from it.
  - Machines with more than 4 cores: threaded numbers would rise.

Integration caveats (not verified in the extension itself):
- Inference runs in the MV3 service worker today. A service worker has no `Worker` API, so **no
  WASM threads can run there**, for any runtime.
- Threads need an offscreen document made cross-origin isolated with the manifest keys
  `cross_origin_embedder_policy` and `cross_origin_opener_policy`. The worker script must be a
  `chrome-extension://` URL, not `blob:`, because the CSP forbids `blob:`.
- Service workers also forbid dynamic `import()`. onnxruntime-web would need a bundled build
  there, or simply the offscreen document.

Revised plan:
1. Swap in the Nakdimon v1 weights (+2.4 WOR, no change in speed).
2. Move the BiLSTM from tfjs to onnxruntime-web, running `NakdimonV1.onnx` directly.
   Single-threaded in the service worker it is 2.3× faster; in an offscreen document with
   threads it is 6.5× faster. This also removes the weight-transplant step.
3. DictaBERT as an opt-in mode only, in the same offscreen document. It is too slow to be the default.
