// Run DictaBERT-large-char-menaked (Dicta, CC BY 4.0) over a Nakdimon-format
// test set: <set>/expected -> <set>/<name>, for comparison with the extension.
// Own implementation of the character tokenizer (one token per input
// character, from tokenizer.json) and of the label decoding (config.json
// nikud_classes); only the ONNX graph comes from outside.
//
// Needs, in <model-dir>: dicta-1.0.int8.onnx (github.com/thewh1teagle/
// dicta-onnx releases, model-files-v1.0) and tokenizer.json + config.json from
// huggingface.co/dicta-il/dictabert-large-char-menaked. Not a dependency of
// the extension: `npm i --no-save onnxruntime-node` first.
//
// Usage: node scripts/run_dictabert.mjs <set> <model-dir> [name] [--male]
// --male maps Dicta's plene convention onto the corpus's (see below); qamats
// qatan is always folded to qamats, as the corpus does.
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join, dirname, relative} from 'node:path';
import * as ort from 'onnxruntime-node';

const argv = process.argv.slice(2);
// --male: map Dicta's plene convention onto Nakdimon's. Dicta leaves a mater
// vav bare and keeps the vowel on the previous letter (מְבֻולְבָּל); Nakdimon
// writes shuruk/holam on the vav itself (מְבוּלְבָּל). Same pronunciation.
const male = argv.includes('--male');
const [set, modelDir, name = 'DictaBERT'] = argv.filter(a => a !== '--male');
const DIR = modelDir + '/';
const modelFile = 'dicta-1.0.int8.onnx';
const tok = JSON.parse(await readFile(DIR + 'tokenizer.json', 'utf8'));
const vocab = tok.model.vocab;
const NIKUD = JSON.parse(await readFile(DIR + 'config.json', 'utf8')).nikud_classes;
const SHIN = ['\u05C1', '\u05C2'];
const MARKS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
const ALLOWED = /[\u0590-\u05ff\x00-\x7f\u200c-\u203f\u20a0-\u20bf\u2200-\u22ff\u2150-\u218b\ufb00-\ufb4f]/;
const isHeb = c => c >= '\u05D0' && c <= '\u05EA';

const session = await ort.InferenceSession.create(DIR + modelFile, {executionProviders: ['cpu']});

/** Token id for one input character, mirroring the tokenizer's normalizers. */
function charId(c) {
    let n = c.normalize('NFKC').toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '');
    if (isHeb(c)) n = c; // Hebrew letters are untouched by the normalizers
    if (n.length !== 1 || !ALLOWED.test(n)) return vocab['[UNK]'];
    return vocab[n] ?? vocab['[UNK]'];
}

/** Diacritize one undotted chunk (<= ~1000 chars). */
async function diacritize(text) {
    const chars = [...text];
    const ids = [vocab['[CLS]'], ...chars.map(charId), vocab['[SEP]']];
    const L = ids.length;
    const feeds = {
        input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, L]),
        attention_mask: new ort.Tensor('int64', new BigInt64Array(L).fill(1n), [1, L]),
        token_type_ids: new ort.Tensor('int64', new BigInt64Array(L), [1, L]),
    };
    const out = await session.run(feeds);
    const [nik, shin] = [out.nikud_logits, out.shin_logits];
    const argmax = (t, pos) => {
        const k = t.dims[2], base = pos * k;
        let best = 0;
        for (let j = 1; j < k; j++) if (t.data[base + j] > t.data[base + best]) best = j;
        return best;
    };
    // per-letter marks first, so the --male pass can move a vowel onto a mater vav
    const marks = chars.map((c, i) => {
        if (!isHeb(c)) return {mat: false, m: ''};
        let m = c === 'ש' ? SHIN[argmax(shin, i + 1)] : '';
        const n = NIKUD[argmax(nik, i + 1)];
        return n === '<MAT_LECT>' ? {mat: true, m} : {mat: false, m: m + n};
    });
    if (male) {
        for (let i = 0; i + 1 < chars.length; i++) {
            if (chars[i + 1] !== 'ו' || !marks[i + 1].mat) continue;
            if (marks[i].m.includes('\u05BB')) {          // kubutz + mater vav -> shuruk
                marks[i].m = marks[i].m.replace('\u05BB', '');
                marks[i + 1] = {mat: false, m: '\u05BC'};
            } else if (marks[i].m.includes('\u05B9')) {   // holam + mater vav -> holam male
                marks[i].m = marks[i].m.replace('\u05B9', '');
                marks[i + 1] = {mat: false, m: '\u05B9'};
            }
        }
    }
    // qamats qatan (U+05C7) -> qamats: the corpus folds it, and its parser
    // would otherwise read the mark as an extra character
    const res = chars.map((c, i) => c + marks[i].m.replace('\u05C7', '\u05B8')).join('');
    return res;
}

/** Split a line into chunks of at most `limit` chars at spaces. */
function chunks(line, limit = 1000) {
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
let n = 0;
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
    if (++n % 10 === 0) console.log(`${n} docs, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}
console.log(`${name}: ${n} docs in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
