// Conversion parity check: run a tfjs layers model (the pre-2.1 format) and its
// ONNX conversion (scripts/tfjs_to_onnx.py) on the same encoded rows, and count
// per-character class disagreements on each head (N, D, S) over non-pad tokens.
// Result when the extension migrated: 0 mismatches on 118,857 chars of tests/new,
// for both fp32 and the shipped fp16 weights (eval/RUNTIME.md).
//
// tfjs is no longer a dependency:
//   npm i --no-save @tensorflow/tfjs-core @tensorflow/tfjs-layers @tensorflow/tfjs-backend-wasm
// and get the old model: git archive 7919e74 model | tar x -C /tmp/old   (-> /tmp/old/model)
// To check fp16 weights, quantize that dir first: git show 7919e74:scripts/quantize_model.mjs.
// Usage: node scripts/dev/parity_tfjs_onnx.mjs <tfjsModelDir> <model.onnx> <set>/expected
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-wasm';
import {loadLayersModel} from '@tensorflow/tfjs-layers';
import * as ort from 'onnxruntime-web';
import {split_to_rows, remove_niqqud, normalize, MAXLEN} from '../../text_encoding.mjs';

/** Load a tfjs layers model (model.json + shards) from disk. */
async function loadModelFromDisk(dir) {
    const json = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8'));
    const groups = json.weightsManifest;
    const data = Buffer.concat(groups.flatMap(g => g.paths.map(p => readFileSync(join(dir, p)))));
    return loadLayersModel(tf.io.fromMemory({modelTopology: json.modelTopology,
        weightSpecs: groups.flatMap(g => g.weights),
        weightData: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)}));
}

const [mdir, onnx, set] = process.argv.slice(2);
await tf.setBackend('wasm');
const model = await loadModelFromDisk(mdir);
const sess = await ort.InferenceSession.create(readFileSync(onnx));
const files = []; (function w(d) { for (const f of readdirSync(d).sort()) { const p = join(d, f); statSync(p).isDirectory() ? w(p) : files.push(p); } })(set);
const text = files.map(f => remove_niqqud(readFileSync(f, 'utf8')).replace(/\s+/g, ' ')).join(' ').replace(/./gms, normalize);
const rows = split_to_rows(text, MAXLEN);
let diff = {N: 0, D: 0, S: 0}, total = 0;
for (let i = 0; i < rows.length; i += 64) {
    const b = rows.slice(i, i + 64);
    const x = tf.tensor2d(b, [b.length, MAXLEN], 'float32');
    const outs = model.predict(x).map(h => tf.argMax(h, -1).dataSync());
    const o = await sess.run({input: new ort.Tensor('int32', Int32Array.from(b.flat()), [b.length, MAXLEN])});
    b.forEach((row, r) => row.forEach((tok, t) => {
        if (!tok) return; total++;
        ['N', 'D', 'S'].forEach((h, k) => { if (outs[k][r * MAXLEN + t] !== o[h].data[r * MAXLEN + t]) diff[h]++; });
    }));
}
console.log(JSON.stringify({rows: rows.length, chars: total, mismatches: diff}));
