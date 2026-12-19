// Accuracy / quality tests for the actual niqqud the model predicts.
//
// Every other test only checks that letters round-trip and that *some* marks
// appear — never whether the marks are RIGHT. This file targets the reviewer
// complaint from the 2022 store build: "not always 100% spot on with markup
// but it gets it mostly right." The hard cases in Hebrew diacritization are
// heterophonic homographs — identical consonants whose vocalization (and
// meaning) depend on sentence context: ספר is סֵפֶר (book) / סַפָּר (barber) /
// סָפַר (counted) / סִפֵּר (told). A model that ignores context lands on the
// most frequent reading and is wrong on the rest.
//
// Each case isolates ONE target word inside a disambiguating sentence and
// checks the model's vocalization of just that word. Gold is written in
// ktiv male matching the input letters, because the extension only INSERTS
// marks — it never adds or removes letters — so the gold must round-trip to
// the same undotted word (asserted below as a guard against typos in gold).
//
// Cases are split in two:
//   GOOD  — the model gets these right today; asserted exactly, so a future
//           model swap can't silently regress a word it already handles.
//   WEAK  — the model gets these wrong today; run as `todo` so they document
//           the reviewer's observation without failing CI, and flip to a
//           visible pass if a better model ever fixes them.
// Each sentence is diacritized ALONE. The shipped int8 model picks its
// activation scale per call, so a sentence's marks can change with whatever
// else shares the batch; batching the cases together would let adding or
// removing one case flip another. Broad regressions are caught by the corpus
// floor in tests/testset_accuracy.test.mjs, not by these hand-picked words.

import {test, describe, before} from 'node:test';
import assert from 'node:assert/strict';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPredictor} from '../scripts/model_loader.mjs';
import {diacritize_batch, remove_niqqud} from '../text_encoding.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// {text: undotted sentence, i: target word index, gold: correct vocalized
//  target word (ktiv male, round-trips to text.split(' ')[i]), gloss}
//
// GOOD — the model currently vocalizes the target correctly.
const GOOD = [
    {text: 'קראתי ספר מעניין אתמול בלילה', i: 1, gold: 'סֵפֶר', gloss: 'book'},
    {text: 'שמן זית כתית מעולה', i: 0, gold: 'שֶׁמֶן', gloss: 'oil'},
    {text: 'הוא זכר את היום ההוא', i: 1, gold: 'זָכַר', gloss: 'remembered (verb)'},
    {text: 'בוקר טוב לכולם היום', i: 0, gold: 'בּוֹקֶר', gloss: 'morning'},
    {text: 'שתיתי כוס חלב חם בבוקר', i: 2, gold: 'חָלָב', gloss: 'milk'},
    {text: 'הילד הקטן שיחק בגן', i: 0, gold: 'הַיֶּלֶד', gloss: 'the boy'},
    {text: 'זה דבר חשוב מאוד עבורי', i: 1, gold: 'דָּבָר', gloss: 'thing'},
    {text: 'בית גדול עומד על הגבעה', i: 0, gold: 'בַּיִת', gloss: 'house'},
    {text: 'כל העולם במה אחת גדולה', i: 0, gold: 'כָּל', gloss: 'all-of (kamatz katan)'},
];

// WEAK — the model currently picks the wrong reading in this context. These
// are the reviewer's "not spot on" cases, pinned with the CORRECT answer.
const WEAK = [
    {text: 'הלכתי אל הספר כדי להסתפר', i: 2, gold: 'הַסַּפָּר', gloss: 'the barber (model: "the book")'},
    {text: 'הוא ספר את כל הכסף במגירה', i: 1, gold: 'סָפַר', gloss: 'counted (model: "told")'},
    {text: 'החתול הזה מאוד שמן וכבד', i: 3, gold: 'שָׁמֵן', gloss: 'fat (model: "oil")'},
    {text: 'נולד להם תינוק זכר בריא', i: 3, gold: 'זָכָר', gloss: 'male-noun (model: "remembered")'},
    {text: 'יש הרבה אוכל טעים במטבח', i: 2, gold: 'אוֹכֶל', gloss: 'food-noun (model: "eating")'},
    {text: 'הפרה החומה נותנת חלב טרי', i: 0, gold: 'הַפָּרָה', gloss: 'the cow — article dagesh (model: chataf)'},
    // Was GOOD under the original weights; the Nakdimon v1 weights (+2.4 WOR,
    // +7 WOR on unseen words over the 20k-word tests/new benchmark) say אוֹכַל.
    // A deliberate trade, documented in eval/MODELS.md.
    {text: 'אני אוכל תפוח כל בוקר', i: 1, gold: 'אוֹכֵל', gloss: 'eating participle (model: patach)'},
];

// Combining-mark order out of the model is fixed by decode_chars (dagesh,
// then sin, then niqqud); NFC-normalise both sides so a hand-typed gold in a
// different mark order still compares equal on the same visual glyph.
const norm = s => s.normalize('NFC');

let model = null;
async function getModel() {
    if (!model) {
        model = await loadPredictor();
    }
    return model;
}

// Every gold string must be the input word plus marks only — catches a typo
// that added/dropped a letter (which the extension could never produce).
describe('gold labels are well-formed', () => {
    for (const c of [...GOOD, ...WEAK]) {
        test(`${c.gloss}: gold round-trips to the input word`, () => {
            const inputWord = c.text.split(' ')[c.i];
            assert.equal(remove_niqqud(c.gold), inputWord,
                `gold "${c.gold}" must strip to input word "${inputWord}"`);
        });
    }
});

describe('predicted niqqud — context-dependent homographs', () => {
    let outputs = new Map(); // text -> dotted sentence

    before(async () => {
        const m = await getModel();
        for (const c of [...GOOD, ...WEAK])
            outputs.set(c.text, (await diacritize_batch(m, [c.text]))[0]); // one call each: see header
    });

    const targetWord = c => outputs.get(c.text).split(' ')[c.i];

    // Sanity invariant that must hold regardless of correctness: the target
    // survives round-trip (only marks were added to it).
    for (const c of [...GOOD, ...WEAK]) {
        test(`round-trips the target word: ${c.gloss}`, () => {
            assert.equal(remove_niqqud(targetWord(c)), c.text.split(' ')[c.i]);
        });
    }

    // Locked: these must stay correct across model changes.
    for (const c of GOOD) {
        test(`vocalizes correctly: ${c.gloss}`, () => {
            assert.equal(norm(targetWord(c)), norm(c.gold),
                `expected ${c.gold} for "${c.text}"`);
        });
    }

    // Documented weaknesses: not fatal, but visible. Passes (as a todo) the
    // day a model finally gets one right — a regression detector in reverse.
    for (const c of WEAK) {
        test(`known weakness — ${c.gloss}`, {todo: 'model mis-vocalizes this homograph in context'}, () => {
            assert.equal(norm(targetWord(c)), norm(c.gold),
                `expected ${c.gold} for "${c.text}", got ${targetWord(c)}`);
        });
    }

    // Summary only (no floor: any GOOD miss already fails above, and the
    // broad floor lives in tests/testset_accuracy.test.mjs).
    test('homograph summary', () => {
        const all = [...GOOD, ...WEAK];
        const hits = all.filter(c => norm(targetWord(c)) === norm(c.gold));
        console.log(`# homograph accuracy: ${hits.length}/${all.length} (${GOOD.length} locked GOOD)`);
        for (const c of all.filter(c => !hits.includes(c)))
            console.log(`#   miss — ${c.gloss}: want ${c.gold}, got ${targetWord(c)}`);
    });
});
