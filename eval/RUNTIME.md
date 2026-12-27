# Inference runtime: what Nekudot runs, how, and why

This covers model choice, runtime and extension architecture. Every number was
measured on the same text in the same headless Chromium (4 cores, no GPU).
Raw results are in `eval/speed_results.jsonl`, and the accuracy method is in
`eval/BENCHMARK.md` and `eval/MODELS.md`.

## 1. Before (v2.0.1)

| | |
|---|---|
| Task | Hebrew niqqud: one niqqud, dagesh and sin class per character |
| Model | Nakdimon architecture: Embedding(43→400, mask_zero) → 2× BiLSTM(400, merge=sum) → Dense(400) → heads N(16)/D(3)/S(4); 5.3M params |
| Weights | original Nekudot weights, float16-quantized at build time; 10.6 MB |
| Runtime | TensorFlow.js 4.22, WASM SIMD backend, **single thread** (with WebGL and CPU fallbacks) |
| Where | MV3 **service worker**, model loaded lazily and memoized |
| Pre/post | char → token rows of 90 (`split_to_rows`); argmax → combining marks (`decode_chars`) |

Bottlenecks, in order:
1. **Runtime.** tfjs-wasm runs this BiLSTM at about 1.3k ch/s, while the same
   math on onnxruntime-web runs at 3.1k ch/s single-threaded.
2. **No threads.** A service worker has no `Worker` API, so WASM threads are impossible there.
3. **Lifetime.** Chrome stops an idle service worker after about 30 s. The
   memoized model dies with it, so almost every use pays a cold start.
4. **Weights.** Nakdimon's published v1 weights score +2.4 WOR on the same architecture.


## 2. Candidates, each in its best configuration

Same 400-char paragraph and 5,000-char page. "CPU" is the CPU time of all
browser processes per 1,000 characters, a proxy for battery cost.

| Model / runtime / config | Accuracy (`tests/new` WOR) | Size | Load | Paragraph p50 / p95 | Page p50 | Throughput | CPU per 1k chars | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Shipped**: current weights, tfjs-wasm, 1 thread | 87.12 | 10.6 MB | 119 ms + 600 ms first | 497 / 541 ms | 3.72 s | 1.3k ch/s | 773 ms | 996 MB |
| Nakdimon v1, ORT-wasm fp32, 1 thread | 89.54 | 10.6 MB¹ | 330 ms | 149 / 182 ms | 1.62 s | 3.1k ch/s | 325 ms | 347 MB |
| Nakdimon v1, ORT-wasm fp32, 4 threads | 89.54 | 10.6 MB¹ | 371 ms | 112 / 185 ms | 0.85 s | 5.8k ch/s | 432 ms | 362 MB |
| Nakdimon v1, ORT-wasm **int8**, 1 thread | **89.59** | **5.4 MB** | 274 ms | 90 / 97 ms | 0.92 s | 5.4k ch/s | **185 ms** | 312 MB |
| Nakdimon v1, ORT-wasm **int8**, 2 threads | 89.59 | 5.4 MB | 267 ms | 68 / 81 ms | 0.49 s | 10.1k ch/s | 194 ms | 317 MB |
| **Nakdimon v1, ORT-wasm int8, 4 threads** ✅ | **89.59** | **5.4 MB** | 299 ms | **50 / 110 ms** | **0.27 s** | **17.8k ch/s** | 220 ms | 325 MB |
| DictaBERT int8, ORT-wasm, 1 thread | 93.36 | 307 MB | 2.0 s + 4.3 s first | 4,145 / 4,185 ms | 50 s | 0.10k ch/s | 9,993 ms | 1,160 MB |
| DictaBERT int8, ORT-wasm, 4 threads | 93.36 | 307 MB | 2.2 s + 2.1 s first | 1,253 / 1,506 ms | 15 s | 0.32k ch/s | 12,221 ms | 1,171 MB |

¹ Stored as fp16 and cast to fp32 at load, the same as what shipped before.

On a 5k-char page with 4 threads, Nakdimon v1 int8 does 17.8k ch/s against
DictaBERT's 0.32k ch/s: 55× faster, at 1/55 of the CPU energy and 1/57 of the
download.

### Model choice
**Nakdimon v1 weights, int8.** It is more accurate than what shipped: +2.5 WOR,
+7 WOR on unseen words, and on the 100-sentence set 91.3% vs 89.7% word accuracy
and 61% vs 53% sentence accuracy. It is also 13× faster and half the size.
One regression: homographs on the 100-sentence set drop from 14/22 to 12/22,
including a previously locked test, אוֹכֵל → אוֹכַל. That test now sits in WEAK.

**DictaBERT stays out of the default.** It is the most accurate offline model
(93.4 WOR, 18/22 homographs). But even at its best it takes 1.25 s per paragraph,
15 s per 5k-char page, 12 CPU-seconds per 1k characters, 1.2 GB of RAM and a
307 MB download. Whole-page mode, a core feature, would be unusable. It only
makes sense as an opt-in "accurate mode" for short selections.

### Quantisation, measured
int8 is ORT dynamic quantization: LSTM becomes DynamicQuantizeLSTM and MatMul
becomes MatMulInteger, with per-tensor int8 weights. On all 20,474 words of
`tests/new` it scores WOR 89.59 vs 89.54 for fp32, VOC 91.54 vs 91.50, and
WOR_oov 63.42 vs 63.30. Within noise, it is not worse. Quantizing only the
MatMuls (89.53) gives no speed gain, because the LSTM is where the time goes.

**int8 output depends on its batch-mates; accuracy does not.** Dynamic
quantization picks one activation scale per call for the whole batch, so the
marks on a sentence can change with whatever other text is predicted with it:
0.57% of characters change when random rows from other documents are added
to each call. fp32 has no such effect (identical output in every batching).
On `tests/new`, scored by WOR:

| batching | int8 | fp32 |
|---|---:|---:|
| one call per document (the benchmark default) | 89.59 | 89.54 |
| + 40 random batch-mate rows per call, 3 seeds | 89.54 / 89.57 / 89.56 | 89.54 (×3) |
| page path (`run_benchmark.mjs --page`: lines → `chunkSegments`) | 89.55 | — |
| one line per row, no packing | 89.50 | 89.52 |
| all lines of all docs shuffled, packed (unrelated neighbours) | 89.63 / 89.68 | 89.60 / 89.56 |

So the effect is jitter of about ±0.05 WOR around the same mean, and int8 stays
at least as accurate as fp32 at twice the speed. It ships as is. Two things
follow from it:
* The same sentence can get slightly different marks as a selection and as
  part of a whole page. (Packing already did that before int8.)
* Tests must not batch unrelated cases together, or adding a case can flip
  another. `tests/diacritization_accuracy.test.mjs` runs each case alone; the
  broad floor is `tests/testset_accuracy.test.mjs`.

A deterministic option exists if it is ever needed: weight-only int8
(DequantizeLinear on the weights, fp32 compute) gives the same 5.4 MB with
fp32's batch independence, at about fp32 speed (half of int8's).

**Segment packing costs nothing here.** Joining unrelated page segments into
shared 90-char rows (3x fewer rows) scores the same as giving each line its
own rows (table above). The Tashkeel port measured a 3.5-point WER loss from
packing, but that is a transformer that needs an `<EOS>` per row; this BiLSTM's
context saturates within a few words (see the row-window sweep in `README.md`).

### Conversion parity
`scripts/tfjs_to_onnx.py` builds the ONNX graph by hand from the tfjs weights.
It uses no TensorFlow install. Keras masking becomes `sequence_lens`, the gate
order is remapped i,f,c,o → i,o,f,c, and argmax runs inside the graph.
Every class of all three heads matches tfjs on all 118,857 characters of
`tests/new`, for both the fp32 and the shipped-fp16 weights: **0 mismatches**.

## 3. Runtimes considered

| Runtime | Verdict for this model | Evidence |
|---|---|---|
| **ONNX Runtime Web, WASM SIMD + threads** | **Chosen** | Measured 2.3× (fp32) to 4× (int8) faster than tfjs single-threaded, and 13× with int8 and 4 threads. LSTM is a fused native kernel (`DeepCpuLstmOp`). |
| TensorFlow.js | Replaced | Measured above. tfjs threading adds only 1.3×, and tfjs-webgl was benchmarked earlier in this repo at 12–35× slower than its WASM backend. |
| ORT WebGPU / WebNN | Not used | 90 sequential timesteps of small matrix-vector steps per row is latency-bound work, a poor GPU fit. ORT's WebGPU EP has no LSTM kernel, so LSTM would fall back to CPU with extra copies. No GPU here, so not measured. WebNN is not generally available in Chrome. |
| LiteRT.js | Not used | Needs a .tflite conversion, which means a TensorFlow toolchain. Its accelerated paths target CNN-style ops. There is no evidence of an LSTM advantage over ORT's fused kernel, so the migration cost isn't justified. |
| Transformers.js | Not applicable to the BiLSTM | It wraps ORT-web. For DictaBERT it adds only tokenizer conveniences, and DictaBERT needs a custom head decoder anyway (`scripts/run_dictabert.mjs`). |
| Native JS | Ruled out by arithmetic | About 460M MACs per 90-char row, so about 26 GMAC per 5k-char page. ORT does about 15 GMAC/s on one SIMD core; scalar JS manages roughly 1 GMAC/s, which would take about 25 s per page. |
| Bigger lever not taken | Distillation | Halving hidden size to 200 cuts compute about 4×. It needs retraining, and its accuracy would have to be measured. See `eval/MODELS.md`. |

## 4. Extension architecture (after)

```
content script ──port 'nekudot'──▶ service worker (router/relay)
                                      │ ensureOffscreen() ─ chrome.offscreen.createDocument({reasons:['WORKERS']})
                                      └─port 'nekudot-infer'──▶ offscreen.html / offscreen.js
                                                                 onnxruntime-web (unbundled, dist/ort/)
                                                                 model/nekudot.onnx, int8, 5.4 MB
                                                                 min(4, cores) WASM threads
```

* **Inference runs in an offscreen document.** The manifest sets COOP
  `same-origin` and COEP `require-corp`, so extension pages are cross-origin
  isolated. That gives `SharedArrayBuffer`, which lets ORT run a thread pool.
* **Lifecycle.** Creating the document is the prefetch: it starts loading the
  model while the content script collects text. The session is created once,
  warmed once and reused. After 5 idle minutes the document asks the service
  worker to close it, which frees its memory. The next use pays about 0.3 s to reload.
* **UI.** Inference never touches a page's main thread. The session runs in ORT's
  proxy worker (`ort.env.wasm.proxy`): extension pages share one main thread, and
  without it a 5k-char paste froze the paste page for 0.7 s (now about 55 ms, no
  slower overall). Results stream back
  per chunk, as before.
* **Cancellation.** If the tab closes or navigates, the content port
  disconnects, the relay disconnects the inference port, and the remaining work stops.
* **Caching.** Weights are packaged with the extension (no network fetch ever)
  and read once per document lifetime.
* **Fallbacks.**
  * Not cross-origin isolated: the page asks for 1 thread and runs about 4× faster
    than before (int8, 1 thread), instead of 13×.
  * WebGPU and WebNN are not used, so nothing depends on their availability.
  * If the model fails to load, the content script gets `fatal`, which rolls
    back the page and shows a notice, as before.
* **Compatibility.** `minimum_chrome_version` is 116. Offscreen documents exist
  from 109, but a real Chromium 109.0.5414 build rejects
  `createDocument({reasons: ['WORKERS']})` (that reason came later), so the model
  would never load there. 116 is the first version known to work, and it has
  `chrome.runtime.getContexts`. background.js still copes without
  `getContexts` (e2e-tested by removing it). To try a lower minimum, run
  `scripts/dev/probe_old_chrome.cjs` against that Chromium build first.
* **Threads: min(4, cores).** ORT's own default and the Tashkeel port use half
  the logical cores. Here all cores (up to 4) are used, because inference runs
  in the offscreen document's own process, never on the page's main thread,
  and only for a short burst (a 5k-char page takes 0.27 s at 4 threads vs
  0.49 s at 2, for about 13% more CPU in total). On a 2-core machine both
  cores are busy for that burst, which is what the user is waiting for.
* **Permissions.** `offscreen` is added. It shows no install warning.

## 5. Before → after, in the real extension

Built `dist/`, loaded unpacked into Chromium, whole-page mode on a local page,
timed until the last mark landed (`scripts/speed/extension_bench.mjs`, 7 reps).

| | v2.0.1 (tfjs, service worker) | after (ORT int8, offscreen, 4 threads) | |
|---|---:|---:|---:|
| First use, 5k-char page (includes model load) | 4.36 s | 0.72 s | **6.1×** |
| Warm paragraph, 400 chars: p50 / p95 | 500 / 524 ms | 76 / 98 ms | **6.6×** |
| Warm page, 5k chars: p50 / p95 | 4.41 / 4.75 s | 0.34 / 0.36 s | **13×** |
| After about 30 s idle | full cold start again, because the service worker was stopped | warm, as long as within 5 min | |
| Web Store download (zip) | 10.4 MB | 7.9 MB | −24% |
| Installed size | 12.5 MB | 20.4 MB | +63%: the ORT WASM binary is 14.8 MB |
| Accuracy, `tests/new` WOR | 87.12 | 89.59 | +2.5 |

The "after ~30 s idle" row was not timed: an attached DevTools session keeps the
service worker alive. It follows from Chrome's service-worker lifetime rules.

## 6. Reproduce

Full instructions, including downloading every asset, are in `eval/README.md`. In short:

```
scripts/dev/fetch_research_assets.sh                               # datasets + models -> .research/
python -I scripts/tfjs_to_onnx.py .research/nakdimon/spec/fixtures/NakdimonV1.onnx model/nekudot.onnx --int8   # byte-identical to the committed model
npm test                                                           # 101 unit tests on the shipped model, same runtime
npm run build && CI=1 npm run test:e2e                             # real Chrome, offscreen, threads asserted
node scripts/run_benchmark.mjs <tests/new> Name && node scripts/benchmark_metrics.mjs <tests/new> <vocab> Name
node scripts/speed/extension_bench.mjs dist scripts/speed/sample.json   # real-extension latency
```

## 7. Decision and further options, not done

Shipped: Nakdimon v1 int8. It is more accurate and much faster than v2.0.1 at
no extra cost. DictaBERT, the accuracy ceiling, was deliberately left out of
this release because of its speed, download size and memory use.

1. **Smaller ORT binary.** A custom minimal ORT-web build with only the ~12 ops
   used would shrink the 14.8 MB WASM to a few MB. It needs an emsdk build of ORT.
2. **Distil** the BiLSTM from DictaBERT labels. This is the only route to Dicta-level
   accuracy at BiLSTM speed.
3. **DictaBERT opt-in "accurate mode"**, downloaded on demand. Either refine
   v1's instant result paragraph by paragraph, or apply it to selections only.
