// Run an Interscript "plane" niqqud model (e.g. heb-vocalized-plane-3.0,
// BSD-3-Clause) over a Nakdimon-format test set: <set>/expected -> <set>/<name>.
//
// Reimplements the published decode (secryst/plane.py): ByT5 byte ids
// (byte + 3), a label "plane" initialised to MASK (= number of classes),
// K greedy refinement passes where pass k conditions on pass k-1's argmax,
// then one class per character by majority vote over its UTF-8 bytes.
// Only the ONNX graph and classes.json come from outside.
//
// Output is normalised to the benchmark corpus convention: meteg (U+05BD)
// and rafe (U+05BF) are dropped and qamats qatan (U+05C7) folds to qamats;
// the corpus's parser would otherwise read them as extra characters.
//
// Needs `npm i --no-save onnxruntime-node`.
// --male: like run_dictabert.mjs, move a vowel from a consonant onto the bare
// mater vav that follows it (מְבֻולְבָּל -> מְבוּלְבָּל); same pronunciation.
// Usage: node scripts/run_plane.mjs <set> <model-dir> [name=Plane] [k=3] [--male]
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join, dirname, relative} from 'node:path';
import * as ort from 'onnxruntime-node';

const argv = process.argv.slice(2);
const male = argv.includes('--male');
const [set, modelDir, name = 'Plane', kArg = '3'] = argv.filter(a => a !== '--male');
const K = Number(kArg);
const classes = JSON.parse(await readFile(join(modelDir, 'classes.json'), 'utf8'));
const MASK = classes.length;
const onnxFile = (await readdir(modelDir)).find(f => f.endsWith('.onnx'));
const session = await ort.InferenceSession.create(join(modelDir, onnxFile), {executionProviders: ['cpu']});
const MARKS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
const enc = new TextEncoder();

/**
 * Diacritize one undotted chunk.
 * @param {string} text
 * @returns {Promise<string>}
 */
async function diacritize(text) {
    const bytes = enc.encode(text);
    const n = bytes.length;
    const ids = BigInt64Array.from(bytes, b => BigInt(b + 3));
    let plane = new BigInt64Array(n).fill(BigInt(MASK));
    for (let pass = 0; pass < K; pass++) {
        const out = await session.run({
            input_ids: new ort.Tensor('int64', ids, [1, n]),
            plane_ids: new ort.Tensor('int64', plane, [1, n]),
        });
        const logits = out.class_logits;
        const C = logits.dims[2];
        const next = new BigInt64Array(n);
        for (let i = 0; i < n; i++) {
            let best = 0;
            for (let c = 1; c < C; c++) if (logits.data[i * C + c] > logits.data[i * C + best]) best = c;
            next[i] = BigInt(best);
        }
        plane = next;
    }
    // one class per character: majority vote over its bytes (first wins ties)
    const chars = [...text];
    const marks = [];
    let pos = 0;
    for (const ch of chars) {
        const len = enc.encode(ch).length;
        const votes = Array.from(plane.slice(pos, pos + len), Number);
        pos += len;
        const counts = new Map();
        for (const v of votes) counts.set(v, (counts.get(v) || 0) + 1);
        const cid = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        let mark = cid < classes.length ? classes[cid] : '';
        if (!(ch >= '\u05D0' && ch <= '\u05EA')) mark = '';
        marks.push(mark.replace(/[\u05BD\u05BF]/g, '').replace('\u05C7', '\u05B8'));
    }
    if (male) {
        for (let i = 0; i + 1 < chars.length; i++) {
            if (chars[i + 1] !== 'ו' || marks[i + 1] !== '') continue;
            if (marks[i].includes('\u05BB')) { marks[i] = marks[i].replace('\u05BB', ''); marks[i + 1] = '\u05BC'; }
            else if (marks[i].includes('\u05B9')) { marks[i] = marks[i].replace('\u05B9', ''); marks[i + 1] = '\u05B9'; }
        }
    }
    const res = chars.map((c, i) => c + marks[i]).join('');
    return res;
}

/** Split a line into chunks of at most `limit` chars at spaces (~1400 bytes for Hebrew at 600). */
function chunks(line, limit = 600) {
    const out = [];
    let cur = '';
    for (const w of line.split(/(?<= )/)) {
        if (cur && (cur + w).length > limit) { out.push(cur); cur = ''; }
        cur += w;
    }
    if (cur) out.push(cur);
    return out;
}

/** @param {string} dir @returns {Promise<string[]>} */
async function walk(dir) {
    const out = [];
    for (const e of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : 1))
        e.isDirectory() ? out.push(...await walk(join(dir, e.name))) : out.push(join(dir, e.name));
    return out;
}

const t0 = performance.now();
let docs = 0;
for (const f of await walk(join(set, 'expected'))) {
    const lines = (await readFile(f, 'utf8')).replace(MARKS, '').split('\n');
    const outLines = [];
    for (const line of lines) {
        let o = '';
        for (const c of chunks(line)) o += /[\u05D0-\u05EA]/.test(c) ? await diacritize(c) : c;
        outLines.push(o);
    }
    const dst = join(set, name, relative(join(set, 'expected'), f));
    await mkdir(dirname(dst), {recursive: true});
    await writeFile(dst, outLines.join('\n'));
    docs++;
}
console.log(`${name}: ${docs} docs in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
