# Nekudot model research: index

This folder records how Nekudot's niqqud model and runtime were chosen (Dec 2026),
so none of it has to be rediscovered. Start here. The detail lives in the linked files.

## What ships (v2.1) and why

**Nakdimon v1 BiLSTM, int8, on onnxruntime-web, with 4 WASM threads in an offscreen document.**

| | v2.0.1 | v2.1 |
|---|---:|---:|
| Words fully right (WOR), `tests/new`, 20k words | 87.1% | **89.6%** |
| Unseen-word WOR | 56.4% | **63.4%** |
| 100-sentence set: words / sentences / homographs | 89.7% / 53% / 14 of 22 | **91.3% / 61%** / 12 of 22 |
| Paragraph, 400 chars, real extension p50 | 500 ms | **76 ms** |
| Page, 5k chars, real extension p50 | 4.4 s | **0.34 s** |
| Download (zip) | 10.4 MB | **7.9 MB** |

Priorities were accuracy first and speed second. DictaBERT is the most accurate
offline model: 93.4% WOR, 18 of 22 homographs. But it is about 55× slower than
v2.1 (15 s per 5k-char page on 4 cores), needs a 307 MB download and about
1.2 GB of RAM, so it was **not** shipped. The options for it are in "Open options" below.

## Documents

| File | What it answers |
|---|---|
| `RESULTS.md`, `results.json`, `testset.json` | The hand-written 100-sentence test set: 9 categories, 22 homograph targets, gold alternatives. Per-word errors for the shipped model. `npm run eval` regenerates it. |
| `BENCHMARK.md`, `benchmark_results.json` | The reliable large benchmark: Nakdimon's held-out `tests/new`, 110 docs and 20k words. Why `tests/dicta` and `tests/validation` are contaminated. The metric port, validated to 0.0000 pp against the published golden metrics. |
| `MODELS.md` | Every alternative model surveyed and measured: DictaBERT, Phonikud, Interscript plane, Horse, Nakdan live API, D-Nikud and LLMs, each with accuracy, licence and convention caveats. |
| `RUNTIME.md` | Runtime and architecture: candidates timed in their best configuration (load, p50/p95, CPU, memory, size), quantisation accuracy, conversion parity, runtimes ruled out and why, the offscreen design, and before/after in the real extension. |
| `speed_results.jsonl` | Raw timing records behind `RUNTIME.md`. |

## Key findings (one line each)

1. **Only `tests/new` is clean.** The old model scores 95.8 and 95.5 WOR on
   `tests/dicta` and `tests/validation` because it trained on them.
2. **Same architecture, better weights.** Nakdimon v1's published weights are
   +2.5 WOR over the original Nekudot weights, at identical cost.
3. **Runtime beats model.** The same BiLSTM runs 2.3× faster on onnxruntime-web
   than on tfjs. int8 doubles that again with no accuracy loss (89.59 vs 89.54),
   and 4 threads add 3.4× on a page.
4. **Threads need an offscreen document.** An MV3 service worker has no `Worker`
   API, and Chrome stops it after about 30 s idle, which reloads the model.
5. **Dicta-family convention.** Dicta models (DictaBERT, Phonikud, Nakdan,
   Interscript) leave the mater vav bare. Without the `--male` mapping they are
   under-scored by about 5 WOR. Qamats qatan (U+05C7) must be folded to qamats.
6. **DictaBERT is the accuracy ceiling offline** (93.4 WOR), but at 0.3k ch/s it
   is only viable as an opt-in mode.
7. **Not viable:** Horse (71.9 WOR, non-commercial licence), Interscript plane-3
   (89.2 WOR at 416 MB), LLMs (excluded: not offline), and the live Nakdan API (online).
8. **The 90-char row window is not a lever.** On `tests/new`, rows of
   60/90/120/180/300 chars score 89.56/89.59/89.72/89.60/89.73 WOR, which is
   within noise (one SE is about 0.2 pt on 20k words), and longer rows are
   slower. The BiLSTM's useful context saturates early. (The Tashkeel CATT
   transformer did gain from a wider window; this model doesn't.) To re-run,
   change `MAXLEN` in `text_encoding.mjs`; the graph's time axis is dynamic.
9. **Invisible in-word characters used to change the vowels.** A soft hyphen,
   RLM/LRM, ZWJ/ZWNJ, ZWSP, BOM or a bidi isolate inside a word reached the
   model as an unknown token and changed predictions for that word and its
   neighbours. The Hebrew geresh `׳` was unknown too, so ג׳ירפה got no vowels.
   Ignorables are now hidden from the model and kept in the output, and the
   geresh reads as an apostrophe. None of the benchmark corpora contain these
   characters, so the scores above are unaffected; real web pages do contain them.
10. **int8 is batch-dependent, but not less accurate.** Its marks shift with
    the other text in the same call (0.57% of characters), which is jitter of
    ±0.05 WOR around the same mean; fp32 is batch-independent and no better.
    Packing unrelated page segments into shared rows costs nothing either,
    unlike the Tashkeel transformer. Through the extension's real page path
    (`run_benchmark.mjs --page`) the shipped model scores 89.55 WOR. Details:
    `RUNTIME.md` §2.
11. **Chrome 109 does not work**, despite offscreen documents existing there:
    it rejects the `WORKERS` reason. Checked on a real Chromium 109 build.

## Scripts

| Script | Purpose |
|---|---|
| `scripts/tfjs_to_onnx.py` | Builds `model/nekudot.onnx` from upstream `NakdimonV1.onnx` (byte-identical rebuild with `--int8`), or from a tfjs model dir. A hand-built ONNX graph; no TensorFlow needed. |
| `scripts/eval_testset.mjs` | 100-sentence evaluation → `RESULTS.md` (`npm run eval`). |
| `scripts/run_benchmark.mjs` | Shipped pipeline over `<set>/expected` → `<set>/<name>` (`--model x.onnx` for variants, `--page` for the whole-page batching path). |
| `scripts/testset_scoring.mjs` | Scoring for the 100-sentence set, shared by `eval_testset.mjs` and `tests/testset_accuracy.test.mjs`. |
| `scripts/dev/probe_old_chrome.cjs` | Does the built extension load its model on a given old Chromium? Check before lowering `minimum_chrome_version`. |
| `scripts/benchmark_metrics.mjs` | Nakdimon metrics port: DEC/CHA/WOR/VOC and OOV, `--golden` self-check, `--json`. |
| `scripts/run_dictabert.mjs` | DictaBERT or Phonikud int8 ONNX runner (own tokenizer and decoder), `--male`. |
| `scripts/run_plane.mjs` | Interscript plane runner (reimplemented K-pass decode), `--male`. |
| `scripts/run_nakdan_api.mjs` | Live Dicta Nakdan API runner (online; reference only). |
| `scripts/packing_accuracy.mjs`, `show_context_windows.mjs` | Effect of segment packing and of the 90-char row windows. |
| `scripts/speed/` | Browser speed harness (`build.mjs`, `drive.mjs`, `entry.mjs`, `sample.json`) and real-extension latency (`extension_bench.mjs`). |
| `scripts/dev/fetch_research_assets.sh` | Downloads every dataset and model above into `.research/`, pinned and checksummed. |
| `scripts/dev/parity_tfjs_onnx.mjs` | tfjs vs ONNX class-level parity (the conversion check). |
| `scripts/dev/run_horse.mjs` | Horse Nikud runner. It executes the package's SDK code, so review it first. |
| `scripts/dev/check_paste_page.mjs` | Smoke test: the paste page works under COOP/COEP. |

## Reproduce everything

```sh
npm ci
scripts/dev/fetch_research_assets.sh            # -> .research/ (~1.3 GB; pip install onnx onnxruntime numpy)
R=.research; T=$R/nakdimon/tests/new; V=$R/hebrew_diacritized/modern

# Accuracy, shipped model
npm test                                         # unit + locked-accuracy tests, on the shipped ONNX
npm run eval                                     # 100-sentence set -> eval/RESULTS.md
node scripts/run_benchmark.mjs $T Shipped
node scripts/benchmark_metrics.mjs $T $V --golden $R/nakdimon/spec/golden/metrics_v2.json Shipped

# Accuracy, alternatives (npm i --no-save onnxruntime-node)
node scripts/run_dictabert.mjs $T $R/models/dicta DictaBERT --male
node scripts/run_dictabert.mjs $T $R/models/phonikud Phonikud --male
node scripts/run_plane.mjs $T $R/models/interscript Plane3 3 --male
node scripts/benchmark_metrics.mjs $T $V Shipped DictaBERT Phonikud Plane3

# Speed: browser harness (npm i --no-save esbuild playwright)
node scripts/speed/build.mjs
NEKUDOT_RESEARCH=$R node scripts/speed/drive.mjs \
  '{"kind":"ort","model":"nakv1.int8_all.onnx","threads":4}' '{"kind":"dicta","threads":4}'
# Speed: real extension
npm run build && node scripts/speed/extension_bench.mjs dist scripts/speed/sample.json
CI=1 npm run test:e2e                            # real Chrome; asserts offscreen + isolation + threads
```

Environment notes:
- Running Chrome as root (containers) needs `--no-sandbox`. `CI=1` does that for the e2e tests.
- `CHROME_PATH` selects an installed Chrome.
- Node's `fetch` ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` is set (needed for `run_nakdan_api.mjs` behind a proxy).
- Timings are machine-dependent: they were taken on 4 cores with no GPU. Compare runs on one machine only.

## Open options (not done)

1. **DictaBERT as opt-in "accurate mode".** Either show v1 instantly and refine
   paragraph by paragraph with DictaBERT, or use DictaBERT for selections only.
   It needs an on-demand 307 MB download plus CC BY 4.0 attribution, and should
   reuse the offscreen document and ORT runtime already in place. WebGPU could
   speed it up a lot, but that is unmeasured.
2. **Distillation:** retrain the BiLSTM on DictaBERT-labelled text. It is the
   only route to Dicta-level accuracy at v2.1 speed with no download. It needs
   GPU training, and the accuracy gain is unknown until measured.
3. **Smaller ORT binary:** a custom minimal onnxruntime-web build with only the
   ops used would shrink the 14.8 MB WASM, and with it the installed size (now 20.4 MB).
