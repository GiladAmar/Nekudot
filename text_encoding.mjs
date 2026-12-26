const MAXLEN = 90;

const niqqud_array = ['', '', 'ְ', 'ֱ', 'ֲ', 'ֳ', 'ִ', 'ֵ', 'ֶ', 'ַ', 'ָ', 'ֹ', 'ֺ', 'ֻ', 'ּ', 'ַ'];
const dagesh_array = ['', '', 'ּ'];
const sin_array = ['', '', 'ׁ', 'ׂ'];

const HEBREW_LETTERS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט', 'י', 'ך', 'כ', 'ל', 'ם', 'מ', 'ן', 'נ', 'ס', 'ע', 'ף',
    'פ', 'ץ', 'צ', 'ק', 'ר', 'ש', 'ת'];
const VALID_LETTERS = [' ', '!', '"', "'", '(', ')', ',', '-', '.', ':', ';', '?'].concat(HEBREW_LETTERS);
const SPECIAL_TOKENS = ['H', 'O', '5'];
const ALL_TOKENS = [''].concat(SPECIAL_TOKENS).concat(VALID_LETTERS);

function normalize(c) {
    // Any Unicode whitespace separates words; mapping only a hardcoded few
    // left thin/en/em spaces etc. gluing words into giant tokens.
    if (/\s/.test(c)) return ' ';
    if (VALID_LETTERS.includes(c)) return c;
    if (['־', '‒', '–', '—', '―', '−'].includes(c)) return '-';
    if (c === '[') return '(';
    if (c === ']') return ')';
    // Hebrew geresh (ג׳ירפה, צ׳יפס) is the same sign as an ASCII apostrophe;
    // as 'O' the model left those words unvowelled.
    if (['´', '‘', '’', '׳'].includes(c)) return "'";
    if (['“', '”', '״'].includes(c)) return '"';
    if ('0123456789'.includes(c)) return '5';
    if (c === '…') return ',';
    if (['ײ', 'װ', 'ױ'].includes(c)) return 'H';
    return 'O';
}

function split_to_rows(text, maxlen) {
    const space = ALL_TOKENS.indexOf(" ");
    const words = text.split(" ").map(s => Array.from(s).map(c => ALL_TOKENS.indexOf(c)));
    let line = [];
    const rows = [line];

    function next_row() {
        while (line.length < maxlen)
            line.push(0);
        line = [];
        rows.push(line);
    }

    for (const word of words) {
        if (word.length + line.length + 1 > maxlen && line.length > 0)
            next_row();
        // A single word longer than a row must be split across rows,
        // otherwise rows come out ragged and the input tensor is corrupt.
        let offset = 0;
        while (word.length - offset > maxlen - line.length) {
            const take = maxlen - line.length;
            line.push(...word.slice(offset, offset + take));
            offset += take;
            next_row();
        }
        line.push(...word.slice(offset));
        if (line.length === maxlen)
            next_row();
        line.push(space);
    }
    while (line.length < maxlen)
        line.push(0);
    return rows;
}

function can_dagesh(letter) {
    return ('בגדהוזטיכלמנספצקשת' + 'ךף').includes(letter);
}

function can_sin(letter) {
    return letter === 'ש';
}

function can_niqqud(letter) {
    return ('אבגדהוזחטיכלמנסעפצקרשת' + 'ךן').includes(letter);
}

// Strip only MARKS (niqqud, dagesh, shin/sin dots, rafe, meteg,
// cantillation) — NOT the punctuation code points that share the block:
// maqaf \u05BE, paseq \u05C0, sof pasuq \u05C3, nun hafukha \u05C6.
// A wider range silently deleted maqaf from every dotted text
// (\u05D1\u05D9\u05EA\u05BE\u05E1\u05E4\u05E8 became one glued word).
const HEBREW_MARKS_RE = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/;

// Invisible format characters that sit INSIDE words on real pages: soft
// hyphen, combining grapheme joiner, ALM, zero-width space/non-joiner/joiner,
// LRM/RLM, bidi embeddings/overrides/isolates, word joiner, invisible
// operators, BOM. The model never saw them; as 'O' tokens mid-word they
// changed the vowels of the word and its neighbours. They are hidden from the
// model and kept verbatim in the output.
const IGNORABLE_RE = /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const IGNORABLE_RE_G = new RegExp(IGNORABLE_RE.source, 'g');

// Hebrew presentation forms, common in text copied from PDFs: letters with
// their mark built in (שׁ, בּ, וֹ as one code point), wide justification letters
// (U+FB21-FB28), the alternative ayin and the alef-lamed ligature (U+FB4F).
// Not U+FB1E (a combining mark) or U+FB29 (a plus sign).
const PRECOMPOSED_RE_G = /[\uFB1D\uFB1F-\uFB28\uFB2A-\uFB4F]/g;

/**
 * Turn presentation forms into plain letters plus their mark(s). The output
 * keeps the plain letters: the ligature needs two so each can carry its vowel.
 * @param {string} text
 * @returns {string}
 */
function split_precomposed(text) {
    return text.replace(PRECOMPOSED_RE_G, c => c.normalize('NFKD'));
}

/**
 * Bare text: every mark removed, including those built into precomposed letters.
 * @param {string} text
 * @returns {string}
 */
function remove_niqqud(text) {
    return split_precomposed(text).replace(new RegExp(HEBREW_MARKS_RE.source, 'g'), '');
}

/**
 * Bare text, plus the marks its author wrote on each character.
 * @param {string} text
 * @returns {{bare: string, own: string[]}}  own[i] holds the marks of bare[i]
 */
function separate_niqqud(text) {
    let bare = '', letter = -1;
    const own = [];
    for (const c of split_precomposed(text).split('')) {
        if (HEBREW_MARKS_RE.test(c)) {
            if (letter >= 0) own[letter] += c;
            continue;
        }
        if (!IGNORABLE_RE.test(c)) letter = own.length;
        bare += c;
        own.push('');
    }
    return {bare, own};
}

/**
 * The marks for one letter: the author's, completed by the model's. A writer who
 * marks one letter does it to rule out a misreading, so their mark wins.
 * Returned in canonical (NFC) order: vowel (combining class 10-20), dagesh (21),
 * shin/sin dot (24/25). Any other order renders the same but compares and
 * searches as different text.
 * @param {string} letter
 * @param {string} own
 * @param {{vowel: string, dagesh: string, sin: string}} model
 * @returns {string}
 */
function merge_marks(letter, own, model) {
    const pick = re => (own.match(re) || [''])[0];
    const vowel = pick(/[\u05B0-\u05BB\u05C7]/), dagesh = pick(/\u05BC/), sin = pick(/[\u05C1\u05C2]/);
    // On vav the marks are one vowel together (וֹ, וּ): never mix the two sources.
    if (letter === 'ו' && (vowel || dagesh)) return vowel + dagesh;
    return (vowel || model.vowel) + (dagesh || model.dagesh) + (sin || model.sin);
}

// Insert predicted marks into undotted text. The per-character head classes
// (nq/dg/sn) are aligned to a stream of which this text, minus its ignorable
// characters (IGNORABLE_RE), occupies [offset, offset + that length).
// `own` holds the author's marks per character, which are kept.
// Characters are preserved exactly — only combining marks are inserted — so
// callers may substitute the result for the original text in place.
function decode_chars(undotted_text, own, heads, charToToken, offset) {
    let output = '';
    let k = offset; // position in the model stream (ignorables have none)
    for (let i = 0; i < undotted_text.length; i++) {
        const c = undotted_text[i];
        output += c;
        if (IGNORABLE_RE.test(c)) continue;
        const t = charToToken[k++];
        if (HEBREW_LETTERS.includes(c)) {
            output += merge_marks(c, own[i], {
                vowel: can_niqqud(c) ? niqqud_array[heads.niqqud[t]] : '',
                dagesh: can_dagesh(c) ? dagesh_array[heads.dagesh[t]] : '',
                sin: can_sin(c) ? sin_array[heads.sin[t]] : '',
            });
        }
    }
    return output;
}

// Only rows containing a Hebrew letter can receive marks; the rest of a
// select-all-sized input (nav chrome, URLs, Latin text) is skipped entirely.
const HEBREW_TOKEN_MIN = ALL_TOKENS.indexOf(HEBREW_LETTERS[0]);

// Upper bound on rows per predict call, so one giant segment doesn't hold
// the whole intermediate activation set alive at once.
const ROWS_PER_PREDICT = 512;

/**
 * A predictor runs the model on a batch of encoded rows.
 * @callback Predictor
 * @param {Int32Array} ids  token ids, row-major, length batch * MAXLEN
 * @param {number} batch    number of rows
 * @returns {Promise<{niqqud: Int32Array, dagesh: Int32Array, sin: Int32Array}>}
 *          per-token argmax classes, each of length batch * MAXLEN
 */

/**
 * Build a Predictor over an onnxruntime-web session of model/nekudot.onnx
 * (int32 input "input" [batch, time]; int32 class outputs N, D, S).
 * `ort` is passed in so this module stays runtime-agnostic and dependency-free.
 * @param {object} ort       the onnxruntime-web module
 * @param {object} session   an ort.InferenceSession
 * @returns {Predictor}
 */
function ortPredictor(ort, session) {
    return async (ids, batch) => {
        const input = new ort.Tensor('int32', ids, [batch, MAXLEN]);
        const out = await session.run({input});
        const heads = {niqqud: out.N.data, dagesh: out.D.data, sin: out.S.data};
        input.dispose?.();
        for (const t of Object.values(out)) t.dispose?.();
        return heads;
    };
}

/**
 * Run the model over encoded rows; return per-token argmax classes for the
 * three heads (length rows.length * MAXLEN each). Rows without Hebrew keep
 * class 0 (no marks) and are never predicted.
 * @param {Predictor} predict
 * @param {number[][]} rows  token-id rows of length MAXLEN
 */
async function run_model(predict, rows) {
    const heads = {
        niqqud: new Int32Array(rows.length * MAXLEN),
        dagesh: new Int32Array(rows.length * MAXLEN),
        sin: new Int32Array(rows.length * MAXLEN),
    };

    const kept = [];
    for (let i = 0; i < rows.length; i++)
        if (rows[i].some(t => t >= HEBREW_TOKEN_MIN))
            kept.push(i);

    for (let start = 0; start < kept.length; start += ROWS_PER_PREDICT) {
        const indices = kept.slice(start, start + ROWS_PER_PREDICT);
        const ids = new Int32Array(indices.length * MAXLEN);
        indices.forEach((r, j) => ids.set(rows[r], j * MAXLEN));
        const {niqqud, dagesh, sin} = await predict(ids, indices.length);
        for (let j = 0; j < indices.length; j++) {
            const dst = indices[j] * MAXLEN;
            const src = j * MAXLEN;
            heads.niqqud.set(niqqud.subarray(src, src + MAXLEN), dst);
            heads.dagesh.set(dagesh.subarray(src, src + MAXLEN), dst);
            heads.sin.set(sin.subarray(src, src + MAXLEN), dst);
        }
    }
    return heads;
}

// Diacritize several text segments with one shared row stream. Segments are
// joined with single spaces (or with their gap, see below) before row-splitting, so many short segments
// (one per DOM text node on a news page) share rows instead of each padding
// its own — on a real homepage this cuts predicted rows roughly 3x.
// The non-padding tokens of the joined stream are exactly `joined + ' '`
// (split_to_rows re-emits every consumed delimiter), so segment i's
// characters follow those of the segments and separators before it in the
// filtered stream. Returns one dotted string per input segment, in order.
/**
 * @param {Predictor} predict
 * @param {string[]} texts
 * @param {(string|null|undefined)[]} [gaps]  gaps[i] is the text between
 *        texts[i - 1] and texts[i] when they belong to one block of text ('' when
 *        a word runs on from one into the other). The model reads it as context;
 *        it is not part of the results. Without one, the texts are unrelated.
 * @returns {Promise<string[]>}
 */
async function diacritize_batch(predict, texts, gaps = []) {
    const sources = texts.map(separate_niqqud);
    const undotted = sources.map(s => s.bare);
    // What the model sees: no ignorable characters (decode_chars skips them).
    const seen = t => t.replace(IGNORABLE_RE_G, '');
    const visible = undotted.map(seen);
    const between = texts.map((_, i) => i === 0 ? '' : gaps[i] == null ? ' ' : seen(remove_niqqud(gaps[i])));
    const joined = visible.map((t, i) => (between[i] + t).replace(/./gms, normalize)).join('');
    const rows = split_to_rows(joined, MAXLEN);
    const heads = await run_model(predict, rows);

    // Map each character of `joined` to its slot in the padded row stream.
    // One Int32Array rather than flattening the rows into a JS array and
    // building three more: the accumulators here scale with the whole
    // request, so they are the memory that matters on a huge paste.
    const charToToken = new Int32Array(joined.length + 1); // +1 trailing space
    let c = 0;
    for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const base = r * MAXLEN;
        for (let i = 0; i < MAXLEN; i++)
            if (row[i] > 0) charToToken[c++] = base + i;
    }
    if (c !== charToToken.length)
        throw new Error(`token/character misalignment: ${c} tokens for ${charToToken.length} characters`);

    const out = [];
    let offset = 0;
    for (let i = 0; i < undotted.length; i++) {
        offset += between[i].length;
        out.push(decode_chars(undotted[i], sources[i].own, heads, charToToken, offset));
        offset += visible[i].length;
    }
    return out;
}

/** @param {Predictor} predict  @param {string} text */
async function diacritize(predict, text) {
    return (await diacritize_batch(predict, [text]))[0];
}

// Group segments into per-predict batches by CHARACTER count, not segment
// count: a single huge segment (the paste page sends a whole textarea as
// one) would otherwise slip past a per-segment cap and rebuild the memory
// blowup this all exists to fix. A chunk always holds at least one segment,
// so an oversized segment still goes through alone rather than being lost.
// Segments of one block of text stay together, so the model reads them whole.
const CHARS_PER_CHUNK = 4000;

/** Whether the text can be cut before `next` without cutting a word. */
function cutsBetweenWords(previous, next) {
    return /\s$/.test(previous.text) || /\s/.test(next.gap) || /^\s/.test(next.text);
}

/**
 * Group consecutive segments that belong to one block of text (see `gap` in
 * content_lib.mjs). A block longer than maxChars is cut between words.
 * @template {{text: string, gap?: string|null}} T
 * @param {T[]} segments
 * @param {number} maxChars
 * @returns {{segments: T[], chars: number}[]}
 */
function groupRuns(segments, maxChars) {
    const runs = [];
    let run = null;
    for (const segment of segments) {
        const continues = run && segment.gap != null
            && !(run.chars >= maxChars && cutsBetweenWords(run.segments.at(-1), segment));
        if (!continues) runs.push(run = {segments: [], chars: 0});
        run.segments.push(segment);
        run.chars += segment.text.length;
    }
    return runs;
}

function chunkSegments(segments, charsPerChunk = CHARS_PER_CHUNK) {
    const chunks = [];
    let chunk = [], chars = 0;
    for (const run of groupRuns(segments, charsPerChunk)) {
        if (chunk.length > 0 && chars + run.chars > charsPerChunk) {
            chunks.push(chunk);
            chunk = [];
            chars = 0;
        }
        chunk.push(...run.segments);
        chars += run.chars;
    }
    if (chunk.length > 0) chunks.push(chunk);
    return chunks;
}

export {
    MAXLEN, niqqud_array, dagesh_array, sin_array,
    HEBREW_LETTERS, VALID_LETTERS, SPECIAL_TOKENS, ALL_TOKENS,
    normalize, split_to_rows, can_dagesh, can_sin, can_niqqud,
    remove_niqqud, split_precomposed, HEBREW_MARKS_RE, IGNORABLE_RE, diacritize, diacritize_batch, ortPredictor,
    chunkSegments, CHARS_PER_CHUNK,
};
