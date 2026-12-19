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
// Usage: node scripts/run_benchmark.mjs <test-set-dir> [system-name=Extension] [--model file.onnx] [--page]
// (--model: score another .onnx, e.g. an int8 variant)
// (--page: the extension's whole-page path instead of one call per document:
//  every line of every document is a segment, and the segments go through
//  chunkSegments + one diacritize_batch per chunk, so unrelated text shares
//  rows and batches as it does on a real page)
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join, dirname, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPredictor, MODEL_PATH} from './model_loader.mjs';
import {diacritize_batch, remove_niqqud, chunkSegments} from '../text_encoding.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const mi = argv.indexOf('--model');
const modelPath = mi >= 0 ? argv.splice(mi, 2)[1] : MODEL_PATH;
const pi = argv.indexOf('--page');
const pageMode = pi >= 0 && Boolean(argv.splice(pi, 1));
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

const model = await loadPredictor(modelPath);

const expectedDir = join(testSet, 'expected');
const files = await listFiles(expectedDir);
const t0 = performance.now();
let chars = 0;
const inputs = [];
for (const f of files) inputs.push(remove_niqqud(await readFile(f, 'utf8')));
const outputs = [];
if (pageMode) {
    const segments = inputs.flatMap((text, doc) => text.split('\n').map(line => ({text: line, doc})));
    for (const chunk of chunkSegments(segments)) {
        const dotted = await diacritize_batch(model, chunk.map(c => c.text));
        chunk.forEach((c, k) => { c.out = dotted[k]; });
    }
    inputs.forEach((_, doc) => outputs.push(segments.filter(c => c.doc === doc).map(c => c.out).join('\n')));
} else {
    for (const text of inputs) outputs.push((await diacritize_batch(model, [text]))[0]);
}
for (let i = 0; i < files.length; i++) {
    const f = files[i], undotted = inputs[i], dotted = outputs[i];
    chars += undotted.length;
    // Guard: the extension may only insert marks, never alter letters.
    if (remove_niqqud(dotted) !== undotted) throw new Error(`letters changed in ${f}`);
    const out = join(testSet, name, relative(expectedDir, f));
    await mkdir(dirname(out), {recursive: true});
    await writeFile(out, dotted);
}
const s = (performance.now() - t0) / 1000;
console.log(`${files.length} documents, ${chars} chars in ${s.toFixed(1)}s (${(chars / s).toFixed(0)} chars/s) -> ${join(testSet, name)}`);
