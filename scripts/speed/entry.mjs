/**
 * In-browser speed harness for Hebrew diacritization models.
 *
 * Query params:
 *   cfg=tfjs   &model=cur|nakv1 &threads=N   extension pipeline (tfjs-wasm)
 *   cfg=ortnak &threads=N                    NakdimonV1.onnx on onnxruntime-web
 *   cfg=dicta  &threads=N &chunk=C &batch=0|1 DictaBERT int8 on onnxruntime-web
 * Results are written to window.__result for the Playwright driver.
 */
import * as tf from '@tensorflow/tfjs-core';
import {setWasmPaths, setThreadsCount} from '@tensorflow/tfjs-backend-wasm';
import {loadLayersModel} from '@tensorflow/tfjs-layers';
import * as ort from 'onnxruntime-web/wasm';
import {diacritize, split_to_rows, remove_niqqud, MAXLEN} from '/home/user/Nekudot/text_encoding.mjs';

const q = new URLSearchParams(location.search);
const cfg = q.get('cfg');
const threads = Number(q.get('threads') || 1);

/** Median of a numeric list. */
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Time `fn` once to warm up, then `reps` times; return median ms. */
async function timeIt(fn, reps = 3) {
    await fn();
    const ts = [];
    for (let i = 0; i < reps; i++) { const t = performance.now(); await fn(); ts.push(performance.now() - t); }
    return median(ts);
}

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

async function main() {
    const texts = await (await fetch('/sample.json')).json(); // {paragraph, page}
    const res = {cfg, threads, isolated: crossOriginIsolated, hw: navigator.hardwareConcurrency};
    let run; // (text) => Promise<void>
    const t0 = performance.now();

    if (cfg === 'tfjs') {
        setWasmPaths('/tfwasm/');
        if (threads > 1) setThreadsCount(threads);
        else tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false);
        await tf.setBackend('wasm'); await tf.ready();
        const model = await loadLayersModel(`/m/${q.get('model') || 'cur'}/model.json`);
        run = (t) => diacritize(tf, model, t);
        await run('א');
        res.backendThreads = tf.backend().getThreadsCount?.() ?? 1;
    } else {
        ort.env.wasm.wasmPaths = '/ort/';
        ort.env.wasm.numThreads = threads;
        ort.env.wasm.simd = true;
        const opts = {executionProviders: ['wasm'], graphOptimizationLevel: 'all'};
        if (cfg === 'ortnak') {
            const s = await ort.InferenceSession.create('/m/NakdimonV1.onnx', opts);
            // Same rows as the extension (90-char rows), so the work is identical.
            run = async (t) => {
                const rows = split_to_rows(remove_niqqud(t), MAXLEN);
                const ids = Int32Array.from(rows.flat());
                await s.run({input: new ort.Tensor('int32', ids, [rows.length, MAXLEN])});
            };
        } else {
            const s = await ort.InferenceSession.create('/m/dicta.onnx', opts);
            const vocab = (await (await fetch('/m/tokenizer.json')).json()).model.vocab;
            const C = Number(q.get('chunk') || 500), batch = q.get('batch') === '1';
            const ids = (c) => [vocab['[CLS]'], ...Array.from(c, ch => vocab[ch] ?? vocab['[UNK]']), vocab['[SEP]']];
            const feeds = (rows) => {
                const n = Math.max(...rows.map(r => r.length)), b = rows.length;
                const a = new BigInt64Array(b * n), m = new BigInt64Array(b * n);
                rows.forEach((r, i) => r.forEach((v, j) => { a[i * n + j] = BigInt(v); m[i * n + j] = 1n; }));
                return {input_ids: new ort.Tensor('int64', a, [b, n]), attention_mask: new ort.Tensor('int64', m, [b, n]),
                    token_type_ids: new ort.Tensor('int64', new BigInt64Array(b * n), [b, n])};
            };
            run = async (t) => {
                const rows = chunks(t, C).map(ids);
                if (batch) await s.run(feeds(rows));
                else for (const r of rows) await s.run(feeds([r]));
            };
        }
        await run('שלום');
    }
    res.loadMs = Math.round(performance.now() - t0);
    for (const [k, t] of Object.entries(texts)) {
        const ms = await timeIt(() => run(t));
        res[k] = {chars: t.length, ms: Math.round(ms), cps: Math.round(t.length / ms * 1000)};
    }
    window.__result = res;
}
main().catch(e => { window.__result = {error: String(e.stack || e)}; });
