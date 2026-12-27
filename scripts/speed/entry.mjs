/**
 * In-browser speed harness for Nekudot model candidates (each in its best configuration).
 *
 * window.harness.load(cfg) then window.harness.run(key) is driven from drive.mjs, so the
 * driver can sample process CPU time and memory between phases.
 * cfg: {kind: 'ort'|'dicta', model?: string, threads?: number}
 * (The tfjs baseline was measured with the pre-migration code; results in eval/speed_results.jsonl.)
 */
import * as ort from 'onnxruntime-web/wasm';
import {diacritize, ortPredictor} from '../../text_encoding.mjs';

let run = null;     // (text: string) => Promise<unknown>
let texts = null;   // {paragraph, page}

/** Split text at spaces into chunks of at most `limit` chars. */
function chunks(text, limit) {
    const out = []; let cur = '';
    for (const w of text.split(/(?<= )/)) {
        if (cur.length + w.length > limit && cur) { out.push(cur); cur = ''; }
        cur += w;
    }
    if (cur) out.push(cur);
    return out;
}

/** Load runtime + model; returns {loadMs, firstMs}. First inference = first paragraph call. */
async function load(cfg) {
    texts = await (await fetch('/sample.json')).json();
    const t0 = performance.now();
    {
        ort.env.wasm.wasmPaths = '/ort/';
        ort.env.wasm.numThreads = cfg.threads;
        const opts = {executionProviders: ['wasm'], graphOptimizationLevel: 'all'};
        if (cfg.kind === 'ort') {
            const s = await ort.InferenceSession.create(`/m/${cfg.model}`, opts);
            const predict = ortPredictor(ort, s);
            run = (t) => diacritize(predict, t);  // full pipeline: encode + infer + decode
        } else {
            const s = await ort.InferenceSession.create('/m/dicta.onnx', opts);
            const vocab = (await (await fetch('/m/tokenizer.json')).json()).model.vocab;
            const feed = (c) => {
                const ids = [vocab['[CLS]'], ...Array.from(c, ch => vocab[ch] ?? vocab['[UNK]']), vocab['[SEP]']];
                const n = ids.length;
                return {input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, n]),
                    attention_mask: new ort.Tensor('int64', new BigInt64Array(n).fill(1n), [1, n]),
                    token_type_ids: new ort.Tensor('int64', new BigInt64Array(n), [1, n])};
            };
            run = async (t) => { for (const c of chunks(t, 150)) await s.run(feed(c)); };
        }
    }
    const loadMs = performance.now() - t0;
    const t1 = performance.now();
    await run(texts.paragraph);
    return {loadMs: Math.round(loadMs), firstMs: Math.round(performance.now() - t1),
        isolated: crossOriginIsolated, cores: navigator.hardwareConcurrency};
}

/** Run `reps` timed calls on texts[key]; returns the per-call ms list. */
async function bench(key, reps) {
    const ms = [];
    for (let i = 0; i < reps; i++) {
        const t = performance.now(); await run(texts[key]); ms.push(performance.now() - t);
    }
    return {chars: texts[key].length, ms};
}

/** JS-visible memory (requires cross-origin isolation). */
async function memory() {
    try { return (await performance.measureUserAgentSpecificMemory()).bytes; } catch { return null; }
}

window.harness = {load, bench, memory};
window.harnessReady = true;
