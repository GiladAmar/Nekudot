# Are there better models? (surveyed 2026-12-19)

Scored on the held-out Nakdimon test set (`tests/new`, 110 docs, ~20.5k
words; method in `BENCHMARK.md`). WOR = words fully right, VOC = words
pronounced right, OOV = words absent from the training corpus.

| model | WOR | VOC | WOR (OOV) | size | runs offline in the extension? | license | status |
|---|---:|---:|---:|---:|---|---|---|
| **current extension model** | 87.12 | 89.30 | 56.38 | 21 MB (10.6 MB fp16) | yes | — | measured |
| **Nakdimon v1 weights, in the extension** | **89.54** | **91.50** | **63.32** | same | **yes, drop-in** | MIT | **measured** |
| Nakdimon v2 (2026) | 88.75 | 90.76 | 59.53 | 21 MB | needs ORT + 128/64 window | MIT | published outputs |
| Morfix (web service) | 90.38 | 92.39 | 72.52 | — | no | proprietary | published outputs |
| Dicta Nakdan (web service/API) | 94.11 | 94.92 | 79.33 | — | no; sends text to Dicta | free API, terms apply | published outputs |
| DictaBERT-large-char-menaked (open) | claimed SOTA | | | 307 MB int8 ONNX (~300M params) | possible as an opt-in download; slow on CPU | CC BY 4.0 (per card, unverified) | **not yet measured** (tokenizer on Hugging Face, blocked here) |
| Phonikud (DictaBERT fine-tune, adds stress/phonetics) | — | | | ~300 MB int8 | as above | CC BY 4.0 | not measured (Hugging Face) |
| D-Nikud (TavBERT + BiLSTM) | 90.76 (paper) | | | large | no | unstated | weights on Google Drive; skipped |
| Horse Nikud 1.1 (npm, 6-layer transformer) | ? | | | 5.4 MB int8 | yes (onnxruntime-web) | **non-commercial only**; training data undisclosed | awaiting approval to run |

## Recommendations

1. **Swap in Nakdimon v1's weights now.** The architecture is identical, so it
   is a weight copy (`scripts/transplant_nakdimon_v1.py`), not a rewrite.
   - **Gains:** +2.4 WOR, +2.2 VOC, +6.9 on unseen words. On the 100-sentence set, words go
     89.7 → 91.1% and sentences 53 → 61%.
   - **Unchanged:** size, speed and code.
   - **Cost:** one locked test case regresses (אוֹכֵל → אוֹכַל in `diacritization_accuracy.test.mjs`).
     Small homograph sets move both ways (14 → 12 of 22 on mine).
2. **Don't move to Nakdimon v2.** It scores below v1 on this benchmark and would
   need a runtime change.
3. **For a real step up (~94%), the only candidates are Dicta-based.**
   - **Dicta's API:** best measured, but it is online and sends the
     user's text to a third party. That's a privacy change for the extension.
   - **DictaBERT-large-char-menaked:** the open model, which should come close
     offline, but it is about 15× the download and far slower on CPU. Run it in
     transformers.js/onnxruntime-web (WebGPU if available), downloaded on first use, as an
     opt-in "high accuracy" mode.
   - **Next step:** measure it on `tests/new` before committing. That needs
     `huggingface.co` allowed in this environment.
4. **Horse Nikud** is small enough to replace the current model outright. But:
   - It publishes no accuracy figure.
   - It doesn't disclose its main training data, so the test set could be in it.
   - It is non-commercial only (a free, ad-free extension qualifies; anything monetised wouldn't).
   - Benchmark before considering it, and treat a very high score with suspicion.
