// Diacritize a Nakdimon-format benchmark with the extension's model.
//
// The Nakdimon project (github.com/elazarg/nakdimon) publishes held-out test
// sets laid out as `<test-set>/expected/<source>/<doc>.txt` (gold, dotted),
// with each competing system's output in a sibling folder
// (`<test-set>/Dicta/...`, `<test-set>/Nakdimon/...`). This script strips the
// gold, runs it through the exact pipeline the extension uses
// (diacritize_batch, one document per call), and writes `<test-set>/<name>/`
// so the project's own metrics code can score it next to the other systems.
//
// Usage: node scripts/run_benchmark.mjs <test-set-dir> [system-name=Extension] [--model dir]
// (--model: e.g. dist/model to score the float16-quantized build users get)
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join, dirname, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-wasm';
import {loadModelFromDisk} from './model_loader.mjs';
import {diacritize_batch, remove_niqqud} from '../text_encoding.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const mi = argv.indexOf('--model');
const modelDir = mi >= 0 ? argv.splice(mi, 2)[1] : join(repoRoot, 'model');
const [testSet, name = 'Extension'] = argv;
if (!testSet) {
    console.error('usage: node scripts/run_benchmark.mjs <test-set-dir> [system-name]');
    process.exit(2);
}

/**
 * Recursively list every file under `dir`, sorted for deterministic output.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function listFiles(dir) {
    const out = [];
    for (const e of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
        const p = join(dir, e.name);
        if (e.isDirectory()) out.push(...await listFiles(p));
        else out.push(p);
    }
    return out;
}

if (!await tf.setBackend('wasm')) throw new Error('wasm backend unavailable');
await tf.ready();
const model = await loadModelFromDisk(modelDir);

const expectedDir = join(testSet, 'expected');
const files = await listFiles(expectedDir);
const t0 = performance.now();
let chars = 0;
for (const f of files) {
    const undotted = remove_niqqud(await readFile(f, 'utf8'));
    chars += undotted.length;
    const [dotted] = await diacritize_batch(tf, model, [undotted]);
    // Guard: the extension may only insert marks, never alter letters.
    if (remove_niqqud(dotted) !== undotted) throw new Error(`letters changed in ${f}`);
    const out = join(testSet, name, relative(expectedDir, f));
    await mkdir(dirname(out), {recursive: true});
    await writeFile(out, dotted);
}
const s = (performance.now() - t0) / 1000;
console.log(`${files.length} documents, ${chars} chars in ${s.toFixed(1)}s (${(chars / s).toFixed(0)} chars/s) -> ${join(testSet, name)}`);
