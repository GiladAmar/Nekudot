# Are there better models? (surveyed and measured 2026-12-19)

All rows were scored on the held-out Nakdimon test set (`tests/new`: 110 docs, about 20.5k
words; method in `BENCHMARK.md`).
- **WOR**: words fully right.
- **VOC**: words pronounced right.
- **OOV**: words absent from the Nakdimon training corpus.
- **Homographs**: the 22 targets in `testset.json`.

| model | WOR | VOC | WOR (OOV) | homographs | download | browser speed* | license |
|---|---:|---:|---:|---:|---:|---:|---|
| current extension model | 87.12 | 89.30 | 56.38 | 14/22 | 10.6 MB | ~1,300 ch/s | — |
| **Nakdimon v1 weights in the extension** | **89.54** | **91.50** | **63.32** | 12/22 | 10.6 MB | same | MIT |
| Nakdimon v2 (2026) | 88.75 | 90.76 | 59.53 | — | 21 MB | similar | MIT |
| Morfix (web service) | 90.38 | 92.39 | 72.52 | — | online | — | proprietary |
| **DictaBERT-large-char-menaked** (int8) | **93.36** | **94.75** | **73.43** | **18/22** | **307 MB** | **~75 ch/s** | CC BY 4.0 |
| Dicta Nakdan (web service) | 94.11 | 94.92 | 79.33 | — | online | — | Dicta's terms |
| D-Nikud | 90.76 (paper) | | | | large | | unstated; weights on Google Drive |
| Horse Nikud 1.1 (npm) | not run | | | | 5.4 MB | | non-commercial only |

\* "Browser speed" means onnxruntime-web WASM on one thread, the default
for an extension page that is not cross-origin isolated. DictaBERT runs at
about 1,500 ch/s with native multi-threaded onnxruntime. In the browser it is about 17× slower than the
current model, so a 500-character paragraph takes about 7 s and a full news page several
minutes.

## Notes on the DictaBERT measurement
- **Model and code.** The model is the int8 ONNX export from `github.com/thewh1teagle/dicta-onnx`,
  run by `scripts/run_dictabert.mjs`. That script has its own tokenizer and decoder; only the
  graph comes from outside.
- **Convention mapping.** Dicta writes plene spelling with the vowel on the consonant and the
  mater vav bare (מְבֻולְבָּל). The corpus puts shuruk/holam on the vav (מְבוּלְבָּל).
  `--male` maps one onto the other, which changes no pronunciation. Unmapped (raw), it scores
  88.68 WOR. Qamats qatan is folded to qamats, as the corpus does.
- **Training data is unknown.** Dicta trained it on its own expert-vocalized corpus, which is
  not public, so overlap with these web texts can't be ruled out. Its 100-sentence result
  (92.0% strict) agrees with the benchmark, which is some reassurance.
- **Weak spots that remain.** הַסַּפָּר still comes out as "the book", שֵׂעָר as שַׂעַר, and
  מָלַךְ as מֶלֶךְ.

## Recommendations
1. **Ship the Nakdimon v1 weights now.** It is a weight copy (`scripts/transplant_nakdimon_v1.py`)
   that changes nothing else: +2.4 WOR, +7 on unseen words.
2. **Offer DictaBERT as an opt-in "accurate" mode for selected text.**
   - **Size:** a 307 MB download on first use, stored in the extension's cache.
   - **Runtime:** onnxruntime-web in an offscreen document, with attribution under CC BY 4.0.
   - **Why it's worth it:** +6 WOR over the current model and far better homographs.
   - **Speed:** acceptable for a paragraph, not for a whole page.
   - **Ways to make it faster:**
     - Multi-threaded WASM (make the extension page cross-origin isolated via the manifest's COOP/COEP keys).
     - WebGPU.
     - 4-bit weights (about 170 MB).
3. **The bigger win is distillation.** Label a large web corpus with DictaBERT, then
   retrain the extension's small BiLSTM on it. That keeps the current size and speed
   and inherits much of Dicta's accuracy. Nakdimon-scale models train in minutes on one GPU.
   The labels' CC BY 4.0 license allows this with attribution. How much of the 4-point gap it closes is
   an open question; test it on this benchmark.
4. **Skip Nakdimon v2 and D-Nikud.** Neither beats the alternatives above.
