# Benchmark against the Nakdimon held-out test set

> **Note (v2.1).** "Extension" in this file is the v2.0.1 model (WOR 87.12).
> The extension now ships Nakdimon v1 int8 on onnxruntime-web, which scores
> **WOR 89.59 / VOC 91.54 / WOR_oov 63.42** on `tests/new`
> (`Shipped_v2.1` in `benchmark_results.json`). See `RUNTIME.md` and `README.md`.

The 100-sentence set in `testset.json` is a set of targeted probes. This is the
large, independent measurement: the **held-out modern test set (`tests/new`)**
published by the Nakdimon project (Gershuni & Pinter, *Restoring Hebrew
Diacritics Without a Dictionary*, Findings of NAACL 2022). It has 110 documents from
11 sources (books, news sites, Wikipedia, forums, court verdicts, subtitles),
about 20.5k scored words, and gold niqqud that was reviewed by hand and corrected in Dec 2026.
The same folder holds the outputs of Dicta, Morfix, Snopi and both Nakdimon
releases, so every system is scored on identical text.

Sources: `github.com/elazarg/nakdimon` @ `66ec5b6`, corpus
`github.com/elazarg/hebrew_diacritized` @ `cb1dfa1` (2026-12-10).

## Results: `tests/new`, macro-averaged over the 11 sources

| system | DEC | CHA | WOR | VOC | WOR (OOV) | VOC (OOV) |
|---|---:|---:|---:|---:|---:|---:|
| Dicta Nakdan, live API Dec 2026 (`scripts/run_nakdan_api.mjs`) | 98.85 | 98.02 | 95.17 | 96.07 | 80.11 | 82.24 |
| Interscript heb-vocalized-plane-3.0 (`scripts/run_plane.mjs --male`) | 97.78 | 96.17 | 89.24 | 91.03 | 67.00 | 71.02 |
| Dicta (commercial, morphology + dictionary) | 97.95 | 96.77 | **94.11** | **94.92** | 79.33 | 80.95 |
| DictaBERT-large-char-menaked, int8, open (`scripts/run_dictabert.mjs --male`) | 98.71 | 97.74 | 93.36 | 94.75 | 73.43 | 77.34 |
| Morfix | 96.84 | 94.92 | 90.38 | 92.39 | 72.52 | 76.06 |
| Nakdimon v1 (2022 release) | 97.91 | 96.37 | 89.75 | 91.64 | 63.64 | 68.32 |
| Nakdimon v2 (2026 release) | 97.75 | 96.06 | 88.75 | 90.76 | 59.53 | 64.59 |
| **This extension** | 97.34 | 95.39 | **87.12** | **89.30** | 56.38 | 61.31 |
| Extension + Nakdimon v1 weights (`scripts/transplant_nakdimon_v1.py`) | 97.87 | 96.30 | 89.54 | 91.50 | 63.32 | 68.13 |
| Horse Nikud 1.1 (npm SDK) | 93.61 | 89.10 | 71.90 | 76.37 | 40.65 | 47.20 |
| Snopi | 91.29 | 85.84 | 76.45 | 78.91 | 50.90 | 52.88 |
| Majority-vote dictionary baseline (MajMod) | 88.04 | 81.22 | 76.14 | 77.10 | 0.85 | 0.85 |

- **DEC**: accuracy per decision. Each niqqud, dagesh and shin/sin choice is scored separately.
- **CHA**: letters with all marks correct.
- **WOR**: words entirely correct.
- **VOC**: words whose pronunciation is correct. Vowel classes are merged and inaudible marks are ignored.
- **OOV**: only the 2,529 words that never appear in the project's modern training corpus.

### Word accuracy by source (WOR %)

| source | docs | Extension | Nakdimon v1 | Nakdimon v2 | Morfix | Dicta |
|---|---:|---:|---:|---:|---:|---:|
| books | 10 | 88.6 | 91.5 | 90.5 | 91.4 | 93.7 |
| eureka | 10 | 88.0 | 89.4 | 87.6 | 90.2 | 93.9 |
| kol | 10 | 86.0 | 91.6 | 92.9 | 89.0 | 94.5 |
| nrg | 10 | 85.6 | 88.4 | 86.8 | 89.5 | 91.7 |
| president | 10 | 86.1 | 88.6 | 88.0 | 90.7 | 95.4 |
| saloona | 10 | 87.0 | 89.0 | 88.2 | 90.9 | 93.6 |
| subs | 10 | 86.8 | 90.2 | 89.9 | 89.9 | 93.0 |
| tapuz | 10 | 88.9 | 91.9 | 90.7 | 91.8 | 95.6 |
| verdicts | 10 | 87.4 | 89.5 | 88.5 | 91.6 | 95.4 |
| wiki | 10 | 86.5 | 88.6 | 86.4 | 89.4 | 94.6 |
| ynet | 10 | 87.5 | 88.3 | 86.9 | 89.8 | 93.9 |

## Findings

1. **The extension gets about 87% of words fully right and about 89% right by pronunciation.**
   In ordinary prose that is roughly one wrong word in eight. On words absent from
   the training corpus, it gets only 56% right.
2. **It is 2.6 points behind Nakdimon v1 and trails it in all 11 sources** (sign test
   p ≈ 0.001). Its predictions match Nakdimon v1's on only 89% of words, so it has
   different weights, not the same model run differently. Neither of these explains the gap:
   - **Row length:** 80, 90 and 120 characters give 87.07, 87.12 and 87.23 WOR.
   - **Float16 quantization (the build users get):** predictions are byte-identical to float32.
3. **Dicta is 7 points better (94.1%)** and far better on unseen words (79% vs 56%).
   That is about what a morphology- and dictionary-backed system buys over a
   character-level BiLSTM.
4. **These numbers agree with the hand-written 100-sentence set** (89.7% exact words, 92.0%
   VOC there; that set accepts alternative readings and uses short, clean sentences).

## Sets not used for the headline (contaminated)

| set | words | Extension WOR | Note |
|---|---:|---:|---|
| `tests/dicta` (22 docs) | 5.9k | 95.82 (94.46 on OOV words) | Beats Dicta's own 89.2%. The model was trained on this text, and the Nakdimon tooling itself refuses to score Nakdimon models on it. |
| `tests/validation` (40 docs) | 27.7k | 95.50 | 8 points above the clean test, so this text was evidently in training or model selection. |

These scores measure memorization, not accuracy. They are kept only as evidence.

## Reproduce

```sh
git clone --depth 1 https://github.com/elazarg/nakdimon.git
git clone --depth 1 https://github.com/elazarg/hebrew_diacritized.git
# 1. diacritize the stripped gold with the extension pipeline (~90 s, wasm CPU)
node scripts/run_benchmark.mjs nakdimon/tests/new            # writes tests/new/Extension
#    add `--model <file.onnx>` to score another model, e.g. an fp32 or int8 variant
# 2. score every system folder; --golden checks the port against published numbers
node scripts/benchmark_metrics.mjs nakdimon/tests/new hebrew_diacritized/modern \
     --golden nakdimon/spec/golden/metrics_v2.json
```

`scripts/benchmark_metrics.mjs` is a Node port of the project's
`nakdimon_train/metrics.py`. It reproduces the project's published golden
metrics for Dicta, Morfix, Snopi, Nakdimon v1/v2 and both majority baselines
**to 0.0000 pp on every metric**, so the extension's numbers are directly
comparable. Raw numbers: `benchmark_results.json`. Alternative models: `MODELS.md`.
