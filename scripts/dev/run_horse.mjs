// Run Horse Nikud 1.1 (npm @2008-horse/horse-nikud, non-commercial licence) over a
// Nakdimon-format test set: <set>/expected -> <set>/<name>. Result: 71.9 WOR (eval/MODELS.md).
// Lines longer than the model's 240-position limit are split at spaces; a
// chunk the package refuses is left undotted and counted.
//
// Unlike the other runners this executes the package's own SDK code (dist/),
// so review it before running. Needs `npm i --no-save onnxruntime-node`.
// Usage: node scripts/dev/run_horse.mjs <set> <horse-package-dir> [name=Horse]
//   (<horse-package-dir> = .research/models/horse/package from fetch_research_assets.sh)
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join, dirname, relative} from 'node:path';
import * as ort from 'onnxruntime-node';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const MARKS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
const [set, pkg, name = 'Horse'] = process.argv.slice(2);
const {create, InputRejected} = await import(pathToFileURL(resolve(pkg, 'dist/index.js')).href);
const P = resolve(pkg, 'models') + '/';
const nikud = await create({ort, model: await readFile(P + 'model.onnx'),
    vocab: JSON.parse(await readFile(P + 'vocab.json', 'utf8')),
    sessionOptions: {executionProviders: ['cpu']}});

/** @param {string} dir @returns {Promise<string[]>} */
async function walk(dir) {
    const out = [];
    for (const e of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : 1))
        e.isDirectory() ? out.push(...await walk(join(dir, e.name))) : out.push(join(dir, e.name));
    return out;
}

/** Split a line into <=limit chunks at spaces (keeps the spaces). */
function chunks(line, limit = 200) {
    const out = [];
    let cur = '';
    for (const w of line.split(/(?<= )/)) {
        if (cur && (cur + w).length > limit) { out.push(cur); cur = ''; }
        cur += w;
    }
    if (cur) out.push(cur);
    return out;
}

let refused = 0, total = 0;
const t0 = performance.now();
for (const f of await walk(join(set, 'expected'))) {
    const lines = (await readFile(f, 'utf8')).replace(MARKS, '').split('\n');
    const outLines = [];
    for (const line of lines) {
        let out = '';
        for (const c of chunks(line)) {
            const lead = c.match(/^\s*/)[0], trail = c.slice(lead.length).match(/\s*$/)[0];
            const core = c.slice(lead.length, c.length - trail.length);
            if (!/[\u05D0-\u05EA]/.test(core)) { out += c; continue; }
            total++;
            try { out += lead + await nikud.diacritize(core) + trail; }
            catch (e) { if (!(e instanceof InputRejected)) throw e; refused++; out += c; }
        }
        outLines.push(out);
    }
    const dst = join(set, name, relative(join(set, 'expected'), f));
    await mkdir(dirname(dst), {recursive: true});
    await writeFile(dst, outLines.join('\n'));
}
console.log(`${name}: ${total} chunks, ${refused} refused, ${((performance.now() - t0) / 1000).toFixed(1)}s`);
