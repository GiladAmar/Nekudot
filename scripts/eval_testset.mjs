// Evaluate the niqqud model against the hand-labelled 100-sentence test set
// in eval/testset.json and write eval/RESULTS.md + eval/results.json.
//
// Metrics (all over Hebrew letters / Hebrew-containing words only — digits,
// Latin and punctuation cannot receive marks and are excluded):
//   letter acc   letter's full mark set (vowel + dagesh + shin/sin dot) exact
//   DER          diacritic error rate = 1 - letter acc
//   head errors  which part of the mark set was wrong (vowel / dagesh / dot)
//   word acc     every letter of the word exact
//   VOC word acc word *pronounced* the same: vowels collapsed to sound classes
//                (a/e/i/o/u), shva ignored, dagesh only where it changes the
//                consonant (ב כ פ) or the vowel (shuruk). Lenient metric —
//                it forgives orthographic slips a reader would not hear.
//   sentence acc every word exact
// Each sentence is run twice: ISOLATED (one call per sentence, like dotting a
// single selected line) and PACKED (all 100 in one diacritize_batch call, the
// way the extension batches a page). Packed lets neighbours bleed context.
//
// Usage: node scripts/eval_testset.mjs [--quiet]
import {readFile, writeFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-wasm';
import {loadModelFromDisk} from './model_loader.mjs';
import {diacritize_batch, remove_niqqud, can_dagesh, can_sin, can_niqqud} from '../text_encoding.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');

/** @typedef {{letter: string, vowel: string, dagesh: boolean, dot: string}} Cluster */

const VOWELS = new Set([...'\u05B0\u05B1\u05B2\u05B3\u05B4\u05B5\u05B6\u05B7\u05B8\u05B9\u05BA\u05BB']);
const DAGESH = '\u05BC';
const DOTS = new Set(['\u05C1', '\u05C2']);
const IS_HEB_LETTER = c => c >= '\u05D0' && c <= '\u05EA';

const VOWEL_NAMES = {
    '': '∅', '\u05B0': 'shva', '\u05B1': 'h-segol', '\u05B2': 'h-patach', '\u05B3': 'h-kamatz',
    '\u05B4': 'hirik', '\u05B5': 'tsere', '\u05B6': 'segol', '\u05B7': 'patach', '\u05B8': 'kamatz',
    '\u05B9': 'holam', '\u05BA': 'holam', '\u05BB': 'kubutz',
};

// Sound class per vowel for the pronunciation-level metric. Shva and ∅ both
// map to '' — shva na/nach and its absence on the last letter are inaudible
// distinctions for a modern reader. Kamatz → 'a' (kamatz katan is rare and
// shares the glyph, so the gold cannot distinguish it either).
const SOUND = {
    '': '', '\u05B0': '', '\u05B1': 'e', '\u05B2': 'a', '\u05B3': 'o', '\u05B4': 'i',
    '\u05B5': 'e', '\u05B6': 'e', '\u05B7': 'a', '\u05B8': 'a', '\u05B9': 'o', '\u05BA': 'o', '\u05BB': 'u',
};

/**
 * Split a word into Hebrew letter clusters (letter + its combining marks).
 * Non-Hebrew characters are dropped; marks are de-duplicated into a set so
 * the order they were typed (or emitted by two heads) never matters.
 * @param {string} word
 * @returns {Cluster[]}
 */
function clusters(word) {
    const out = [];
    for (const ch of word.normalize('NFC')) {
        if (IS_HEB_LETTER(ch)) out.push({letter: ch, vowel: '', dagesh: false, dot: ''});
        else if (out.length === 0) continue;
        else if (VOWELS.has(ch)) out.at(-1).vowel = ch === '\u05BA' ? '\u05B9' : ch; // holam-for-vav ≡ holam
        else if (ch === DAGESH) out.at(-1).dagesh = true;
        else if (DOTS.has(ch)) out.at(-1).dot = ch;
    }
    return out;
}

const sameCluster = (a, b) => a.vowel === b.vowel && a.dagesh === b.dagesh && a.dot === b.dot;

/**
 * Pronunciation key for a word: consonant identity that is audible plus the
 * vowel sound class. Dagesh only counts on ב/כ/פ (b/v, k/kh, p/f) and on a
 * bare ו (shuruk = 'u').
 * @param {Cluster[]} cs
 * @returns {string}
 */
function soundKey(cs) {
    return cs.map(c => {
        let k = c.letter + c.dot;
        if ('בכפ'.includes(c.letter) && c.dagesh) k += '•';
        if (c.letter === 'ו' && c.dagesh && !c.vowel) return k + 'u';
        return k + SOUND[c.vowel];
    }).join('');
}

/**
 * Compare one predicted word against the gold alternatives (a|b); returns
 * the comparison with the alternative that has the fewest letter errors.
 * @param {string} pred
 * @param {string[]} golds
 */
function scoreWord(pred, golds) {
    const pc = clusters(pred);
    let best = null;
    for (const g of golds) {
        const gc = clusters(g);
        if (gc.length !== pc.length) throw new Error(`letter count mismatch: ${pred} vs ${g}`);
        const letterErrors = [];
        for (let i = 0; i < gc.length; i++)
            if (!sameCluster(gc[i], pc[i])) letterErrors.push({gold: gc[i], pred: pc[i]});
        const res = {gold: g, letters: gc.length, letterErrors, voc: soundKey(gc) === soundKey(pc)};
        if (!best || res.letterErrors.length < best.letterErrors.length) best = res;
    }
    return best;
}

/**
 * Expand a gold token "pre a|b post" into its full alternatives, so leading
 * or trailing punctuation (quotes, comma, full stop) applies to every one.
 * @param {string} tok
 * @returns {string[]}
 */
function alternatives(tok) {
    const m = tok.match(/^(["'(]*)(.*?)([.,!?:;"')]*)$/u);
    return m[2].split('|').map(core => m[1] + core + m[3]);
}

/**
 * Gold sanity: alternatives strip to the same letters, and every mark is one
 * the model is able to emit on that letter (else the case is unwinnable).
 * @param {{id: string, gold: string}} s
 */
function validateGold(s) {
    for (const tok of s.gold.split(' ')) {
        const alts = alternatives(tok);
        const base = remove_niqqud(alts[0]);
        for (const a of alts) {
            if (remove_niqqud(a) !== base) throw new Error(`${s.id}: alternative "${a}" ≠ "${alts[0]}"`);
            for (const c of clusters(a)) {
                if (c.dagesh && !can_dagesh(c.letter) && c.letter !== 'ו')
                    throw new Error(`${s.id}: dagesh on ${c.letter} in "${a}" is not producible`);
                if (c.dot && !can_sin(c.letter)) throw new Error(`${s.id}: dot on ${c.letter} in "${a}"`);
                if (c.vowel && !can_niqqud(c.letter))
                    throw new Error(`${s.id}: vowel on ${c.letter} in "${a}" is not producible`);
            }
        }
        if (/[\u0591-\u05C7]/.test(base)) throw new Error(`${s.id}: stray mark in ${tok}`);
    }
}

/** Undotted model input: first alternative of every token, marks stripped. */
const inputOf = s => remove_niqqud(s.gold.split(' ').map(t => alternatives(t)[0]).join(' '));

/**
 * Score every sentence's prediction and aggregate.
 * @param {object[]} sentences
 * @param {string[]} preds  dotted model output, aligned with sentences
 */
function evaluate(sentences, preds) {
    const per = sentences.map((s, k) => {
        const goldToks = s.gold.split(' ');
        const predToks = preds[k].split(' ');
        if (goldToks.length !== predToks.length) throw new Error(`${s.id}: token count mismatch`);
        const words = [];
        goldToks.forEach((g, i) => {
            const alts = alternatives(g);
            if (clusters(alts[0]).length === 0) return; // no Hebrew letters
            words.push({i, pred: predToks[i], ...scoreWord(predToks[i], alts)});
        });
        return {id: s.id, cat: s.cat, targets: s.targets || [], note: s.note, pred: preds[k], gold: s.gold, words};
    });

    const agg = rows => {
        const words = rows.flatMap(r => r.words);
        const letters = words.reduce((n, w) => n + w.letters, 0);
        const errs = words.flatMap(w => w.letterErrors);
        return {
            sentences: rows.length,
            words: words.length,
            letters,
            letterAcc: 1 - errs.length / letters,
            vowelErr: errs.filter(e => e.gold.vowel !== e.pred.vowel).length / letters,
            dageshErr: errs.filter(e => e.gold.dagesh !== e.pred.dagesh).length / letters,
            dotErr: errs.filter(e => e.gold.dot !== e.pred.dot).length / letters,
            wordAcc: words.filter(w => w.letterErrors.length === 0).length / words.length,
            vocAcc: words.filter(w => w.voc).length / words.length,
            sentAcc: rows.filter(r => r.words.every(w => w.letterErrors.length === 0)).length / rows.length,
        };
    };

    const byCat = {};
    for (const cat of [...new Set(per.map(r => r.cat))]) byCat[cat] = agg(per.filter(r => r.cat === cat));

    const targets = per.flatMap(r => r.words.filter(w => r.targets.includes(w.i)).map(w => ({...w, id: r.id, note: r.note})));

    // Vowel confusions (gold → predicted), the actionable error profile.
    const conf = new Map();
    for (const e of per.flatMap(r => r.words.flatMap(w => w.letterErrors)))
        if (e.gold.vowel !== e.pred.vowel) {
            const key = `${VOWEL_NAMES[e.gold.vowel]} → ${VOWEL_NAMES[e.pred.vowel]}`;
            conf.set(key, (conf.get(key) || 0) + 1);
        }

    // Where wrong words go wrong. The ב/כ/ל prefix vowel encodes the article
    // the spelling hides (בַּבַּיִת "in the house" vs בְּבַיִת "in a house"),
    // so it needs syntax, not just morphology.
    const wrong = per.flatMap(r => r.words.filter(w => w.letterErrors.length));
    const firstLetterOnly = w => {
        const gc = clusters(w.gold), pc = clusters(w.pred);
        return gc.every((c, i) => i === 0 || sameCluster(c, pc[i])) && !sameCluster(gc[0], pc[0]);
    };
    const taxonomy = {
        wrongWords: wrong.length,
        prefixArticleOnly: wrong.filter(w => 'בכל'.includes(clusters(w.gold)[0].letter) && firstLetterOnly(w)).length,
        dageshOnly: wrong.filter(w => w.letterErrors.every(e => e.gold.vowel === e.pred.vowel && e.gold.dot === e.pred.dot)).length,
        inaudibleOnly: wrong.filter(w => w.voc).length,
    };

    return {
        overall: agg(per), byCat, per, taxonomy,
        homograph: {n: targets.length, correct: targets.filter(t => !t.letterErrors.length).length, targets},
        confusions: [...conf.entries()].sort((a, b) => b[1] - a[1]),
    };
}

const pct = x => (x * 100).toFixed(1) + '%';

/**
 * Render the markdown report.
 * @param {object} iso  evaluation of isolated runs
 * @param {object} packed  evaluation of the packed run
 * @param {{isoMs: number, packedMs: number}} timing
 */
function report(iso, packed, timing) {
    const L = [];
    const row = (name, a) => `| ${name} | ${a.sentences} | ${a.words} | ${pct(a.letterAcc)} | ${pct(a.wordAcc)} | ${pct(a.vocAcc)} | ${pct(a.sentAcc)} |`;
    L.push('# Niqqud model evaluation — 100-sentence test set', '');
    L.push('Generated by `node scripts/eval_testset.mjs`. Gold labels: `eval/testset.json`.', '');
    L.push('## Headline (isolated: one call per sentence)', '');
    const o = iso.overall;
    L.push(`| metric | value |`, `|---|---|`);
    L.push(`| letter accuracy (all marks exact) | ${pct(o.letterAcc)} (DER ${pct(1 - o.letterAcc)}) |`);
    L.push(`| — vowel errors / letter | ${pct(o.vowelErr)} |`);
    L.push(`| — dagesh errors / letter | ${pct(o.dageshErr)} |`);
    L.push(`| — shin/sin dot errors / letter | ${pct(o.dotErr)} |`);
    L.push(`| word accuracy (exact) | ${pct(o.wordAcc)} |`);
    L.push(`| word accuracy (pronunciation, VOC) | ${pct(o.vocAcc)} |`);
    L.push(`| sentence accuracy (exact) | ${pct(o.sentAcc)} |`);
    L.push(`| homograph targets correct | ${iso.homograph.correct}/${iso.homograph.n} |`);
    L.push(`| letters / words / sentences | ${o.letters} / ${o.words} / ${o.sentences} |`);
    L.push(`| wall time, isolated / packed (wasm, CPU) | ${(timing.isoMs / 1000).toFixed(1)}s / ${(timing.packedMs / 1000).toFixed(1)}s |`, '');
    const p = packed.overall;
    L.push(`Packed (all 100 in one batch, as the extension does for a page): letter ${pct(p.letterAcc)}, word ${pct(p.wordAcc)}, VOC ${pct(p.vocAcc)}, sentence ${pct(p.sentAcc)}.`, '');
    L.push('## By category (isolated)', '');
    L.push('| category | sent | words | letter acc | word acc | VOC word acc | sent acc |', '|---|---|---|---|---|---|---|');
    for (const [cat, a] of Object.entries(iso.byCat)) L.push(row(cat, a));
    L.push(row('**all**', o), '');
    L.push('## Homograph targets', '');
    L.push('| id | sense | gold | predicted | ok |', '|---|---|---|---|---|');
    for (const t of iso.homograph.targets)
        L.push(`| ${t.id} | ${t.note} | ${t.gold} | ${t.pred.replace(/[.,!?"]/g, '')} | ${t.letterErrors.length ? '✗' : '✓'}${!t.letterErrors.length || !t.voc ? '' : ' (VOC ✓)'} |`);
    const t = iso.taxonomy;
    L.push('', '## Error taxonomy (wrong words)', '');
    L.push('| kind | words | share |', '|---|---|---|');
    L.push(`| all wrong words | ${t.wrongWords} | 100% |`);
    L.push(`| only the ב/כ/ל prefix vowel wrong (hidden article) | ${t.prefixArticleOnly} | ${pct(t.prefixArticleOnly / t.wrongWords)} |`);
    L.push(`| only dagesh wrong | ${t.dageshOnly} | ${pct(t.dageshOnly / t.wrongWords)} |`);
    L.push(`| inaudible difference (VOC ✓) | ${t.inaudibleOnly} | ${pct(t.inaudibleOnly / t.wrongWords)} |`);
    L.push('', '## Vowel confusions (gold → predicted)', '');
    L.push('| confusion | count |', '|---|---|');
    for (const [k, n] of iso.confusions.slice(0, 15)) L.push(`| ${k} | ${n} |`);
    L.push('', '## Every wrong word (isolated)', '');
    L.push('VOC ✓ = sounds the same, only an orthographic/inaudible mark differs.', '');
    L.push('| id | gold | predicted | VOC |', '|---|---|---|---|');
    for (const r of iso.per)
        for (const w of r.words.filter(w => w.letterErrors.length))
            L.push(`| ${r.id} | ${w.gold} | ${w.pred.replace(/[.,!?":]/g, '')} | ${w.voc ? '✓' : '✗'} |`);
    return L.join('\n') + '\n';
}

// ---------------------------------------------------------------- main
const data = JSON.parse(await readFile(join(repoRoot, 'eval', 'testset.json'), 'utf8'));
const sentences = data.sentences;
sentences.forEach(validateGold);
const inputs = sentences.map(inputOf);

if (!await tf.setBackend('wasm')) throw new Error('wasm backend unavailable');
await tf.ready();
const model = await loadModelFromDisk(join(repoRoot, 'model'));
await diacritize_batch(tf, model, ['שלום']); // warm-up, excluded from timing

let t0 = performance.now();
const isoPreds = [];
for (const s of inputs) isoPreds.push((await diacritize_batch(tf, model, [s]))[0]);
const isoMs = performance.now() - t0;

t0 = performance.now();
const packedPreds = await diacritize_batch(tf, model, inputs);
const packedMs = performance.now() - t0;

const iso = evaluate(sentences, isoPreds);
const packed = evaluate(sentences, packedPreds);

await writeFile(join(repoRoot, 'eval', 'RESULTS.md'), report(iso, packed, {isoMs, packedMs}));
await writeFile(join(repoRoot, 'eval', 'results.json'), JSON.stringify({
    overall: iso.overall, byCat: iso.byCat, packed: packed.overall, taxonomy: iso.taxonomy,
    homograph: {n: iso.homograph.n, correct: iso.homograph.correct},
    predictions: iso.per.map(r => ({id: r.id, input: inputs[sentences.findIndex(s => s.id === r.id)], pred: r.pred, gold: r.gold})),
}, null, 2) + '\n');

if (!quiet) {
    const o = iso.overall;
    console.log(`letter ${pct(o.letterAcc)} | word ${pct(o.wordAcc)} | VOC ${pct(o.vocAcc)} | sentence ${pct(o.sentAcc)} | homographs ${iso.homograph.correct}/${iso.homograph.n}`);
    for (const [cat, a] of Object.entries(iso.byCat))
        console.log(`  ${cat.padEnd(11)} letter ${pct(a.letterAcc)}  word ${pct(a.wordAcc)}  VOC ${pct(a.vocAcc)}`);
    console.log('wrote eval/RESULTS.md, eval/results.json');
}
