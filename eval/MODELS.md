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

## Recommendation for the extension (offline only, no LLMs)

The extension stays fully offline. The live Nakdan API and LLMs are out of scope,
which leaves two offline options:

| | Nakdimon v1 weights | DictaBERT (int8) |
|---|---|---|
| words fully right | 89.5% | 93.4% |
| unseen words | 63.3% | 73.4% |
| homographs | 12/22 | 18/22 |
| download | 10.6 MB (bundled) | 307 MB (one-time, on first use) |
| browser speed, WASM 1 thread | ~1,300 ch/s | ~75 ch/s |
| browser speed, WASM 4 threads | — | ~250 ch/s (500-char paragraph ≈ 2 s; 20k-char page ≈ 80 s) |
| runtime | tfjs (existing) | onnxruntime-web (new); threads need the extension page cross-origin isolated |

Plan:
1. **Swap in the Nakdimon v1 weights.** It is a weight copy with no code changes: +2.4 WOR, same size and speed.
2. **Add DictaBERT as an opt-in "accurate" mode,** downloaded once and cached. Run it in an
   offscreen document with multi-threaded WASM. Use it for selected text, or
   progressively: show the fast model's result instantly, then replace it with DictaBERT's,
   paragraph by paragraph. WebGPU could make it much faster, but that is untested here.
3. **Longer term, distill.** Label a large text corpus with DictaBERT and retrain the small
   BiLSTM on it. The aim is to lift the 10 MB default toward DictaBERT's accuracy, with no download.
