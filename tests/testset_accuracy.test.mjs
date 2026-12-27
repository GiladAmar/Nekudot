// Regression floor on the hand-labelled 100-sentence corpus (eval/testset.json,
// 563 Hebrew words), scored exactly as `npm run eval` scores it.
//
// The hand-picked homograph cases in diacritization_accuracy.test.mjs lock
// individual words; this catches a broad accuracy drop that misses all of
// them, e.g. a broken conversion, a tokenizer change or a bad quantization.
// It runs both ways the extension calls the model:
//   isolated   one call per sentence (a selection)
//   page path  chunkSegments + one diacritize_batch per chunk (a whole page)
//
// Floors sit about 10 words (1.8 pt) under today's scores: one word is 0.18 pt,
// so ordinary batch-to-batch jitter of int8 cannot trip them, a real
// regression will.

import {test, describe, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPredictor} from '../scripts/model_loader.mjs';
import {diacritize_batch, chunkSegments} from '../text_encoding.mjs';
import {validateGold, inputOf, evaluate} from '../scripts/testset_scoring.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Today's scores (eval/RESULTS.md), minus the margin described above. */
const FLOORS = {
    isolated: {wordAcc: 0.895, letterAcc: 0.960},  // today 91.3% / 96.9%
    page: {wordAcc: 0.890, letterAcc: 0.958},      // today 90.8% / 96.7%
};

describe('100-sentence corpus accuracy floor', () => {
    /** @type {{isolated: object, page: object}} */
    const results = {};

    before(async () => {
        const {sentences} = JSON.parse(await readFile(join(repoRoot, 'eval', 'testset.json'), 'utf8'));
        sentences.forEach(validateGold);
        const inputs = sentences.map(inputOf);
        const model = await loadPredictor();

        const iso = [];
        for (const text of inputs) iso.push((await diacritize_batch(model, [text]))[0]);
        results.isolated = evaluate(sentences, iso).overall;

        const page = [];
        for (const chunk of chunkSegments(inputs.map(text => ({text}))))
            page.push(...await diacritize_batch(model, chunk.map(c => c.text)));
        results.page = evaluate(sentences, page).overall;
    });

    for (const mode of /** @type {const} */ (['isolated', 'page'])) {
        test(`${mode}: word and letter accuracy stay above the floor`, () => {
            const r = results[mode], f = FLOORS[mode];
            console.log(`# ${mode}: word ${(r.wordAcc * 100).toFixed(1)}%, letter ${(r.letterAcc * 100).toFixed(1)}% (${r.words} words)`);
            assert.ok(r.wordAcc >= f.wordAcc, `${mode} word accuracy ${(r.wordAcc * 100).toFixed(1)}% < floor ${f.wordAcc * 100}%`);
            assert.ok(r.letterAcc >= f.letterAcc, `${mode} letter accuracy ${(r.letterAcc * 100).toFixed(1)}% < floor ${f.letterAcc * 100}%`);
        });
    }
});
