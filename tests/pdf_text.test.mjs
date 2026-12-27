// Text copied out of the PDFs in tests/pdf-kit with Chrome's own PDF viewer
// (select all, copy). PDF text is messier than web text: broken lines, formulas,
// look-alike letters. Rebuild a .txt by pasting such a copy into it.
import {test, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPredictor} from '../scripts/model_loader.mjs';
import {diacritize, remove_niqqud} from '../text_encoding.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const LETTERS = /[\u05D0-\u05EA]/g;
const MARK = /[\u05B0-\u05BC\u05C1\u05C2]/;
let model;
before(async () => { model = await loadPredictor(); });

for (const name of ['hebrew-story', 'hebrew-textbook']) {
    test(`copied PDF text: ${name}`, async () => {
        const text = readFileSync(join(here, 'pdf-kit', `${name}.txt`), 'utf8');
        const out = await diacritize(model, text);
        // Only marks were added: nothing dropped, reordered or replaced.
        assert.equal(remove_niqqud(out), remove_niqqud(text));
        const words = out.split(/\s+/).filter(w => (w.match(LETTERS) ?? []).length > 3);
        assert.ok(words.length > 30, 'the sample has too few words to mean anything');
        assert.deepEqual(words.filter(w => !MARK.test(w)), []);
    });
}
