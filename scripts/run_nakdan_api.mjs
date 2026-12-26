// Run Dicta's live Nakdan API over a Nakdan-format test set:
// <set>/expected -> <set>/<name>. Sends the (public) test text to Dicta.
//
// Nakdan answers each word in defective spelling (ktiv haser): the plene
// vav/yod of the input can be missing from its option (מבולבלים ->
// מְבֻלְבָּלִים). The top option is projected back onto the input letters:
// a missing vav after kubutz becomes shuruk on the vav, after holam becomes
// holam on the vav, and a missing vav/yod otherwise stays bare. A word that
// cannot be aligned is left undotted (it then scores as wrong) and counted.
//
// Usage: node scripts/run_nakdan_api.mjs <set> [name=NakdanLive]
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {join, dirname, relative} from 'node:path';

const ENDPOINT = 'https://nakdan-2-0.loadbalancer.dicta.org.il/api';
const [set, name = 'NakdanLive'] = process.argv.slice(2);
const MARKS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
const isHeb = c => c >= '\u05D0' && c <= '\u05EA';
let unaligned = 0, words = 0;

/**
 * Split a dotted word into [letter, marks] clusters (non-letters kept as-is).
 * @param {string} w
 * @returns {Array<[string, string]>}
 */
function clusters(w) {
    const out = [];
    for (const ch of w.replace('\u05C7', '\u05B8')) {
        if (/[\u0591-\u05C7]/.test(ch) && out.length) out.at(-1)[1] += ch;
        else out.push([ch, '']);
    }
    return out;
}

/**
 * Put the vowels of a (possibly defective) dotted option onto the plene input word.
 * @param {string} input undotted word as written
 * @param {string} option Nakdan's top option, '|' prefix marks removed
 * @returns {string|null} dotted input word, or null if letters don't align
 */
function project(input, option) {
    const src = clusters(option);
    const out = [];
    let j = 0;
    for (const ch of input) {
        if (j < src.length && src[j][0] === ch) { out.push([ch, src[j][1]]); j++; continue; }
        if (ch === 'ו' || ch === 'י') {           // mater lectionis absent from the haser form
            const prev = out.at(-1);
            let mark = '';
            if (ch === 'ו' && prev && prev[1].includes('\u05BB')) { prev[1] = prev[1].replace('\u05BB', ''); mark = '\u05BC'; }
            else if (ch === 'ו' && prev && prev[1].includes('\u05B9')) { prev[1] = prev[1].replace('\u05B9', ''); mark = '\u05B9'; }
            out.push([ch, mark]);
            continue;
        }
        if (!isHeb(ch)) { out.push([ch, '']); continue; } // punctuation Nakdan dropped/kept differently
        return null;
    }
    if (j !== src.length) return null;
    return out.map(([c, m]) => c + m).join('');
}

/**
 * Diacritize one request-sized text with the live API.
 * @param {string} text
 * @returns {Promise<string>}
 */
async function nakdan(text) {
    for (let attempt = 0; ; attempt++) {
        try {
            const res = await fetch(ENDPOINT, {
                method: 'POST',
                headers: {'content-type': 'application/json'},
                body: JSON.stringify({task: 'nakdan', genre: 'modern', data: text, addmorph: false, keepqq: false}),
                signal: AbortSignal.timeout(60000),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const raw = await res.json();
            // Nakdan tokens concatenate back to the input; rebuild it word by word
            let out = '';
            for (const w of raw) {
                if (w.sep || !w.options?.length) { out += w.word; continue; }
                words++;
                const dotted = project(w.word, w.options[0].replaceAll('|', ''));
                if (dotted === null) { unaligned++; out += w.word; } else out += dotted;
            }
            if (out.replace(MARKS, '') !== text) throw new Error('response does not reassemble the input');
            return out;
        } catch (e) {
            if (attempt >= 3) throw e;
            await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
        }
    }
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
    for (const line of lines) outLines.push(/[\u05D0-\u05EA]/.test(line) ? await nakdan(line) : line);
    const dst = join(set, name, relative(join(set, 'expected'), f));
    await mkdir(dirname(dst), {recursive: true});
    await writeFile(dst, outLines.join('\n'));
    docs++;
}
console.log(`${name}: ${docs} docs, ${words} words, ${unaligned} unaligned, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
