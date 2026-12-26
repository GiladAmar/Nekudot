// Score diacritization systems on a Nakdimon-format benchmark.
//
// A Node port of the Nakdimon project's metric definitions
// (packages/nakdimon-train/src/nakdimon_train/metrics.py + tokens.py, and
// nakdimon/hebrew.py's order-tolerant `decompose`), so the extension can be
// compared with Dicta, Morfix, Snopi and Nakdimon on identical terms. The port
// is checked against the project's published golden numbers
// (spec/golden/metrics_v2.json) when that file is given.
//
//   DEC  per-decision accuracy: niqqud on letters that take niqqud, dagesh on
//        letters that take dagesh, shin/sin dot on ש — pooled
//   CHA  per-letter accuracy (all of a letter's marks right)
//   WOR  word accuracy over tokens with >1 Hebrew letter
//   VOC  WOR after collapsing vowels to sound classes, dropping shva and
//        non-בכפ dagesh (pronunciation-level)
//   *_oov  WOR/VOC restricted to words absent from the modern training corpus
// Aggregation is a macro average: mean over source folders of the mean over
// that folder's documents.
//
// Usage: node scripts/benchmark_metrics.mjs <test-set-dir> <vocabulary-dir>
//            [--golden metrics_v2.json] [--json out.json] [systems...]
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const RAFE = '\u05BF';
const DAGESH = '\u05BC';
const SHIN = '\u05C1', SIN = '\u05C2';
const CAN_DAGESH = new Set('בגדהוזטיכלמנספצקשתךף');
const CAN_SIN = new Set('ש');
const CAN_NIQQUD = new Set('אבגדהוזחטיכלמנסעפצקרשתךן');
const isHebLetter = c => c >= '\u05D0' && c <= '\u05EA';
const isNiqqud = c => c >= '\u05B0' && c <= '\u05BB';
const FOLD = {'\u05C7': '\u05B8', '\u05BA': '\u05B9'}; // qamats qatan, holam-haser-for-vav
const REMOVE_NIQQUD = /[\u05B0-\u05C7]/g;

/** @typedef {{letter: string, dagesh: string, sin: string, niqqud: string}} Item */

/**
 * Order-tolerant parse of dotted text into one item per character; marks
 * after a Hebrew letter are absorbed (last wins per channel). Channels that
 * apply but are empty hold RAFE, as in the reference implementation.
 * @param {string} text
 * @returns {Item[]}
 */
function decompose(text) {
    const items = [];
    const chars = [...text];
    let i = 0;
    while (i < chars.length) {
        const letter = chars[i++];
        let dagesh = CAN_DAGESH.has(letter) ? RAFE : '';
        let sin = CAN_SIN.has(letter) ? RAFE : '';
        let niqqud = CAN_NIQQUD.has(letter) ? RAFE : '';
        if (isHebLetter(letter)) {
            while (i < chars.length) {
                const m = chars[i];
                if (m === DAGESH) dagesh = m;
                else if (m === SHIN || m === SIN) sin = m;
                else if (m === RAFE || isNiqqud(m)) niqqud = m;
                else break;
                i++;
            }
            // dagesh on a vowel-less vav is the shuruk vowel
            if (letter === 'ו' && dagesh === DAGESH && niqqud === RAFE) {
                dagesh = RAFE;
                niqqud = DAGESH;
            }
        }
        if (FOLD[niqqud]) niqqud = FOLD[niqqud];
        items.push({letter, dagesh, sin, niqqud});
    }
    return items;
}

const itemKey = it => it.letter + it.dagesh + it.sin + it.niqqud;

/**
 * Split items into tokens on whitespace and '-'.
 * @param {Item[]} items
 * @returns {Item[][]}
 */
function tokenize(items) {
    const out = [];
    let cur = [];
    for (const it of items) {
        if (/\s/.test(it.letter) || it.letter === '-') {
            if (cur.length) out.push(cur);
            cur = [];
        } else cur.push(it);
    }
    if (cur.length) out.push(cur);
    return out;
}

const isHebrewToken = t => t.filter(it => isHebLetter(it.letter)).length > 1;
const tokenText = t => t.map(it => (it.letter + it.niqqud + it.dagesh + it.sin).replaceAll(RAFE, '')).join('');

/** Coarse vowel class for VOC (reference `_vocalize_niqqud`). */
function vocNiqqud(c) {
    if ('\u05B8\u05B7\u05B2'.includes(c) && c) return '\u05B7';
    if (c === '\u05B9' || c === '\u05B3') return '\u05B9';
    if (c === DAGESH || c === '\u05BB') return '\u05BB';
    if ('\u05B5\u05B6\u05B1'.includes(c) && c) return '\u05B6';
    if (c === '\u05B0') return '';
    return c.replaceAll(RAFE, '');
}

const vocKey = t => t.map(it => it.letter
    + ('בכפ'.includes(it.letter) ? it.dagesh.replaceAll(RAFE, '') : '')
    + it.sin.replaceAll(RAFE, '') + vocNiqqud(it.niqqud)).join('');

/** Strip leading/trailing chars that are neither Hebrew letters nor marks. */
function innerHebrew(word) {
    const ok = c => isHebLetter(c) || c === RAFE || c === SHIN || c === SIN || (c >= '\u05B0' && c <= '\u05BC');
    const cs = [...word];
    let a = 0, b = cs.length - 1;
    while (a < cs.length && !ok(cs[a])) a++;
    while (b >= a && !ok(cs[b])) b--;
    return cs.slice(a, b + 1).join('');
}

/**
 * Undotted-word vocabulary of a corpus directory (reference
 * MajorityVocabulary keys: every stripped word plus every single letter).
 * @param {string} dir
 * @returns {Promise<Set<string>>}
 */
async function buildVocabulary(dir) {
    const vocab = new Set();
    for (const f of await walk(dir)) {
        const text = (await readFile(f, 'utf8')).split(/\s+/).filter(Boolean).map(w => w + ' ').join('');
        for (const tok of tokenize(decompose(text))) {
            const word = innerHebrew(tokenText(tok));
            if (!word) continue;
            vocab.add(word.replace(REMOVE_NIQQUD, ''));
            for (const it of tok) if (isHebLetter(it.letter)) vocab.add(it.letter);
        }
    }
    return vocab;
}

/**
 * Recursively list files under dir in sorted order.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function walk(dir) {
    const out = [];
    const entries = (await readdir(dir, {withFileTypes: true})).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
        if (e.isDirectory()) out.push(...await walk(join(dir, e.name)));
        else out.push(join(dir, e.name));
    }
    return out;
}

const readDoc = async p => (await readFile(p, 'utf8')).trim().split(/\s+/).join(' ');

/**
 * Accuracy of zipped pairs (truncated to the shorter stream, as reference).
 * @param {Array<[unknown, unknown]>[]} groups
 */
function meanEqual(...groups) {
    let total = 0, acc = 0;
    for (const pairs of groups) {
        total += pairs.length;
        for (const [x, y] of pairs) if (x === y) acc++;
    }
    return total ? acc / total : 0;
}

const zip = (a, b) => a.slice(0, Math.min(a.length, b.length)).map((x, i) => [x, b[i]]);

/**
 * All metrics for one (actual, expected) document pair.
 * @param {string} actual
 * @param {string} expected
 * @param {Set<string>} vocab
 */
function docMetrics(actual, expected, vocab) {
    const A = decompose(actual), E = decompose(expected);
    const items = zip(A, E);
    const dec = meanEqual(
        items.filter(([x]) => CAN_NIQQUD.has(x.letter)).map(([x, y]) => [x.niqqud, y.niqqud]),
        items.filter(([x]) => CAN_DAGESH.has(x.letter)).map(([x, y]) => [x.dagesh, y.dagesh]),
        items.filter(([x]) => CAN_SIN.has(x.letter)).map(([x, y]) => [x.sin, y.sin]),
    );
    const cha = meanEqual(items
        .filter(([x]) => CAN_DAGESH.has(x.letter) || CAN_SIN.has(x.letter) || CAN_NIQQUD.has(x.letter))
        .map(([x, y]) => [itemKey(x), itemKey(y)]));
    const toks = zip(tokenize(A), tokenize(E)).filter(([x]) => isHebrewToken(x));
    const oov = ([x]) => !vocab.has(innerHebrew(tokenText(x).replace(REMOVE_NIQQUD, '')));
    const wordPair = ([x, y]) => [x.map(itemKey).join(''), y.map(itemKey).join('')];
    const vocPair = ([x, y]) => [vocKey(x), vocKey(y)];
    return {
        dec, cha,
        wor: meanEqual(toks.map(wordPair)),
        voc: meanEqual(toks.map(vocPair)),
        wor_oov: meanEqual(toks.filter(oov).map(wordPair)),
        voc_oov: meanEqual(toks.filter(oov).map(vocPair)),
        aligned: A.length === E.length,
        words: toks.length,
        oovWords: toks.filter(oov).length,
    };
}

const KEYS = ['dec', 'cha', 'wor', 'voc', 'wor_oov', 'voc_oov'];
const mean = rows => Object.fromEntries(KEYS.map(k => [k, rows.reduce((s, r) => s + r[k], 0) / rows.length]));

/**
 * Macro-averaged metrics for a system, plus per-folder means.
 * @param {string} testSet
 * @param {string} system
 * @param {Set<string>} vocab
 */
async function scoreSystem(testSet, system, vocab) {
    const expectedDir = join(testSet, 'expected');
    const folders = (await readdir(expectedDir, {withFileTypes: true})).filter(e => e.isDirectory()).map(e => e.name).sort();
    const perFolder = {};
    let misaligned = 0, words = 0, oovWords = 0;
    for (const folder of folders) {
        const rows = [];
        for (const f of await walk(join(expectedDir, folder))) {
            const m = docMetrics(await readDoc(f.replace('expected', system)), await readDoc(f), vocab);
            if (!m.aligned) misaligned++;
            words += m.words;
            oovWords += m.oovWords;
            rows.push(m);
        }
        perFolder[folder] = mean(rows);
    }
    return {macro: mean(Object.values(perFolder)), perFolder, misaligned, words, oovWords};
}

// ---------------------------------------------------------------- main
const args = process.argv.slice(2);
const opt = name => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : null;
};
const goldenPath = opt('--golden');
const jsonOut = opt('--json');
const [testSet, vocabDir, ...requested] = args;
const systems = requested.length ? requested
    : (await readdir(testSet, {withFileTypes: true})).filter(e => e.isDirectory() && e.name !== 'expected').map(e => e.name).sort();

const vocab = await buildVocabulary(vocabDir);
console.log(`vocabulary: ${vocab.size} entries`);
const golden = goldenPath ? JSON.parse(await readFile(goldenPath, 'utf8')).systems : {};

const pct = x => (x * 100).toFixed(2).padStart(6);
const results = {};
console.log(`${'system'.padEnd(16)}   DEC     CHA     WOR     VOC   WOR_oov VOC_oov  words  oov  misaligned`);
for (const s of systems) {
    const r = await scoreSystem(testSet, s, vocab);
    results[s] = r;
    const m = r.macro;
    let line = `${s.padEnd(16)} ${KEYS.map(k => pct(m[k])).join('  ')}  ${String(r.words).padStart(5)} ${String(r.oovWords).padStart(5)}  ${r.misaligned}`;
    if (golden[s]) {
        const dev = Math.max(...KEYS.map(k => Math.abs(golden[s][k] - m[k])));
        line += `   |Δ golden| max ${(dev * 100).toFixed(4)}pp`;
    }
    console.log(line);
}
if (jsonOut) await writeFile(jsonOut, JSON.stringify(results, null, 2) + '\n');
