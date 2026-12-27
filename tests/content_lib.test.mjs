import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {hasHebrew, isMostlyDiacritized, foreignLanguage, segmentRange, nodeSegment, collectSegments} from '../content_lib.mjs';
import {applyWithRegistry} from '../content_runtime.mjs';

// content_runtime's registry hangs off `window`
global.window = {};

describe('hasHebrew', () => {
    test('detects Hebrew letters', () => {
        assert.ok(hasHebrew('שלום'));
        assert.ok(hasHebrew('abc שלום xyz'));
    });
    test('detects precomposed letters (PDF text)', () => {
        assert.ok(hasHebrew('\uFB2A\uFB31'));
        assert.ok(hasHebrew('\uFB4F') && hasHebrew('\uFB28'), 'ligature and wide letters');
        assert.ok(!hasHebrew('\uFB29'), 'the alternative plus sign is not a letter');
    });
    test('rejects Latin, digits, and niqqud-only text', () => {
        assert.ok(!hasHebrew('hello 123'));
        assert.ok(!hasHebrew('ְָֹ'));
        assert.ok(!hasHebrew(''));
    });
});

describe('isMostlyDiacritized', () => {
    test('undotted Hebrew is not skipped', () => {
        assert.equal(isMostlyDiacritized('שלום עולם, זהו טקסט רגיל'), false);
    });
    test('fully dotted Hebrew is skipped', () => {
        assert.equal(isMostlyDiacritized('שָׁלוֹם עוֹלָם'), true);
    });
    test('marks built into precomposed letters count as marks', () => {
        assert.equal(isMostlyDiacritized('\uFB2A\u05B8ל\uFB4Bם'), true);
        assert.equal(isMostlyDiacritized('\uFB2Aלום לכולם וברוכים הבאים'), false);
    });
    test('lightly dotted learning text is still processed', () => {
        // one dotted word inside a long undotted sentence
        assert.equal(isMostlyDiacritized('שָׁלוֹם is one word inside טקסט ארוך בלי ניקוד בכלל כאן'), false);
    });
    test('judged per word: a dotted short word next to bare words is processed', () => {
        // per-letter ratios misfire here (1 mark / 4 letters); per-word is 1/2
        assert.equal(isMostlyDiacritized('עַל זה'), false);
        assert.equal(isMostlyDiacritized('בְּסֵדֶר גמור לגמרי בלי כלום'), false);
    });
    test('no Hebrew means nothing to skip', () => {
        assert.equal(isMostlyDiacritized('hello world 123'), false);
        assert.equal(isMostlyDiacritized(''), false);
    });
});

describe('collectSegments already-dotted skip', () => {
    const node = (text) => ({textContent: text});

    test('fully dotted nodes are skipped and counted', () => {
        const nodes = [node('שָׁלוֹם עוֹלָם'), node('טקסט חדש בלי ניקוד')];
        const {segments, alreadyDotted} = collectSegments(nodes, null);
        assert.equal(alreadyDotted, 1);
        assert.deepEqual(segments.map(s => s.text), ['טקסט חדש בלי ניקוד']);
    });

    test('the skip is judged on the selected part, not the whole node', () => {
        // A node whose first half was dotted earlier: selecting the still
        // undotted second half must be processed (regression: node-identity
        // and whole-text skips blocked this forever).
        const text = 'מִשְׁפָּט רִאשׁוֹן מְנֻקָּד. משפט שני רגיל.';
        const secondStart = text.indexOf('משפט שני');
        const n = node(text);
        const range = {startContainer: n, endContainer: n,
            startOffset: secondStart, endOffset: text.length};
        const {segments, alreadyDotted} = collectSegments([n], range);
        assert.equal(alreadyDotted, 0);
        assert.deepEqual(segments.map(s => s.text), ['משפט שני רגיל.']);
    });

    test('selecting the already-dotted part of a node is skipped', () => {
        const text = 'מִשְׁפָּט רִאשׁוֹן מְנֻקָּד. משפט שני רגיל.';
        const dottedEnd = text.indexOf('.') + 1;
        const n = node(text);
        const range = {startContainer: n, endContainer: n,
            startOffset: 0, endOffset: dottedEnd};
        const {segments, alreadyDotted} = collectSegments([n], range);
        assert.equal(alreadyDotted, 1);
        assert.equal(segments.length, 0);
    });
});

describe('segmentRange', () => {
    test('middle node is fully covered', () => {
        assert.deepEqual(segmentRange(10, false, false, 3, 7), {start: 0, end: 10});
    });
    test('start container starts at the range offset', () => {
        assert.deepEqual(segmentRange(10, true, false, 3, 7), {start: 3, end: 10});
    });
    test('end container ends at the range offset', () => {
        assert.deepEqual(segmentRange(10, false, true, 3, 7), {start: 0, end: 7});
    });
    test('single node covered by both ends', () => {
        assert.deepEqual(segmentRange(10, true, true, 3, 7), {start: 3, end: 7});
    });
    test('element-container offsets (Ctrl+A) are clamped to the text length', () => {
        // With select-all the range containers are elements and offsets are
        // child indices, which can exceed a short text node's length.
        assert.deepEqual(segmentRange(4, true, true, 0, 57), {start: 0, end: 4});
    });
    test('end never precedes start', () => {
        assert.deepEqual(segmentRange(10, true, true, 8, 2), {start: 8, end: 8});
    });
});

describe('nodeSegment', () => {
    test('splits prefix / middle / suffix', () => {
        const seg = nodeSegment('אבג שלום דהו', true, true, 4, 8);
        assert.deepEqual(seg, {prefix: 'אבג ', middle: 'שלום', suffix: ' דהו'});
    });
    test('returns null when the selected part has no Hebrew', () => {
        assert.equal(nodeSegment('שלום hello', true, true, 5, 10), null);
        assert.equal(nodeSegment('plain latin text', false, false, 0, 0), null);
    });
    test('whole node when it is not a boundary container', () => {
        const seg = nodeSegment('שלום', false, false, 99, 99);
        assert.deepEqual(seg, {prefix: '', middle: 'שלום', suffix: ''});
    });
    test('reassembly is lossless', () => {
        const text = 'לפני שלום אחרי';
        const seg = nodeSegment(text, true, true, 5, 9);
        assert.equal(seg.prefix + seg.middle + seg.suffix, text);
    });
});

describe('applyWithRegistry', () => {
    function target(initial) {
        const t = {value: initial};
        return {t, read: () => t.value, write: v => { t.value = v; }};
    }

    test('applies, records, and rolls back', () => {
        const {t, read, write} = target('שלום');
        const rollback = applyWithRegistry(t, read, write, 'שלום', 'שָׁלוֹם');
        assert.equal(t.value, 'שָׁלוֹם');
        rollback();
        assert.equal(t.value, 'שלום');
    });

    test('stale snapshot applies nothing', () => {
        const {t, read, write} = target('changed meanwhile');
        const rollback = applyWithRegistry(t, read, write, 'original snapshot', 'dotted');
        assert.equal(rollback, null);
        assert.equal(t.value, 'changed meanwhile');
    });

    test('edits between runs become the new original (undo keeps user edits)', () => {
        const {t, read, write} = target('אבג');
        applyWithRegistry(t, read, write, 'אבג', 'אָבָג');
        // user edits after the first run
        t.value = 'אָבָג ועוד';
        // second run over the edited text
        applyWithRegistry(t, read, write, 'אָבָג ועוד', 'אָבָג וְעוֹד');
        // Remove nikud must give back the EDITED text, not the pre-edit state
        const record = global.window.__nekudotOriginals.get(t);
        assert.equal(record.original, 'אָבָג ועוד');
        assert.equal(record.written, 'אָבָג וְעוֹד');
    });

    test('rollback of a re-run restores the pre-run text without deleting the record', () => {
        const {t, read, write} = target('אבג');
        applyWithRegistry(t, read, write, 'אבג', 'first');
        const rollback = applyWithRegistry(t, read, write, 'first', 'second');
        rollback();
        assert.equal(t.value, 'first');
        const record = global.window.__nekudotOriginals.get(t);
        assert.equal(record.written, 'first');
        assert.equal(record.original, 'אבג');
    });

    test('rollback is a no-op when the target changed after the write', () => {
        const {t, read, write} = target('אבג');
        const rollback = applyWithRegistry(t, read, write, 'אבג', 'dotted');
        t.value = 'user typed over it';
        rollback();
        assert.equal(t.value, 'user typed over it');
    });
});

describe('collectSegments gaps (text split over several nodes)', () => {
    /** Segments for texts whose neighbours relate as `seps` says. */
    const collect = (texts, seps) => {
        const nodes = texts.map(textContent => ({textContent}));
        return collectSegments(nodes, null, (a, b) => seps[nodes.indexOf(b) - 1]);
    };
    const gaps = r => r.segments.map(s => s.gap);

    test('by default every node stands alone', () => {
        const nodes = ['הילד', 'הקטן'].map(textContent => ({textContent}));
        assert.deepEqual(gaps(collectSegments(nodes, null)), [null, null]);
    });
    test('pieces of a word, separate words and separate blocks', () => {
        assert.deepEqual(gaps(collect(['ה', 'קטן', 'הילד', 'הקטן'], ['', ' ', null])), [null, '', ' ', null]);
    });
    test('text without Hebrew in between becomes part of the gap', () => {
        assert.deepEqual(gaps(collect(['הילד', ' ', '(news)', ' ', 'הקטן'], ['', '', '', ''])), [null, ' (news) ']);
    });
    test('a block boundary anywhere in between ends the block', () => {
        assert.deepEqual(gaps(collect(['הילד', '12', 'הקטן'], ['', null])), [null, null]);
        assert.deepEqual(gaps(collect(['הילד', '12', 'הקטן'], [null, ''])), [null, null]);
    });
    test('a very long gap is shortened from the front', () => {
        const [, gap] = gaps(collect(['הילד', 'x'.repeat(5000) + 'end', 'הקטן'], ['', '']));
        assert.ok(gap.length <= 200 && gap.endsWith('end'));
    });
    test('a piece of an already marked word is not processed again', () => {
        const whole = collect(['הַ', 'קָּטָן'], ['']);
        assert.equal(whole.segments.length, 0);
        assert.equal(whole.alreadyDotted, 2);
        // a word marked only in one piece is still to be completed...
        assert.equal(collect(['הַ', 'קטן'], ['']).segments.at(-1).text, 'קטן');
        // ...unless that is how this extension left it
        const nodes = ['הַ', 'קטן'].map(textContent => ({textContent}));
        assert.equal(collectSegments(nodes, null, () => '', () => true).segments.length, 0);
    });
});

describe('text with only the odd mark', () => {
    test('vowelled words are done; words with one helping mark are not', () => {
        for (const word of ['שָׁלוֹם', 'טוֹב', 'גַּם', 'הוּא', 'הַיְּלָדִים', 'יְרוּשָׁלַיִם']) assert.equal(isMostlyDiacritized(word), true, word);
        for (const word of ['הֲלכה', 'שׁלום', 'בּית ספר', 'מִצוות גדולות']) assert.equal(isMostlyDiacritized(word), false, word);
    });
    test('for text this extension wrote, one mark per word is enough', () => {
        assert.equal(isMostlyDiacritized('הֲלכה', true), true);
    });
});

describe('foreignLanguage', () => {
    test('names a language the model does not know', () => {
        assert.match(foreignLanguage(['די קינדער האָט געזאָגט און דער טאטע איז געקומען מיט דעם וואגן פון שטאט']), /Yiddish/);
    });
    test('leaves the real thing alone, foreign names included', () => {
        assert.equal(foreignLanguage(['הילד הקטן קרא ספר מעניין בגן']), null);
        assert.equal(foreignLanguage(['טקסט רגיל בעברית שאין בו שום מילה זרה, רק ספרים וילדים בגן']), null);
        assert.equal(foreignLanguage([]), null);
    });
});
