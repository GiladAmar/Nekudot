// Real-extension latency benchmark: loads a BUILT extension (dist dir) in Chrome,
// diacritizes a local page through the extension's real whole-page path, and
// reports time-to-last-mark: cold (first use, includes model load) and warm p50/p95.
//
// Usage: CHROME_PATH=... node scripts/speed/extension_bench.mjs <distDir> <sample.json> [reps=7]
//   sample.json: {"paragraph": "...", "page": "..."} of undotted Hebrew text.
// Note: an attached DevTools session keeps the service worker alive, so the old
// build's ~30 s idle teardown (and the reload it forces) is NOT exercised here.
import {readFile, writeFile, mkdtemp, cp} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import puppeteer from 'puppeteer';

const [dist, samplePath, repsArg] = process.argv.slice(2);
const reps = Number(repsArg || 7);
const sample = JSON.parse(await readFile(samplePath, 'utf8'));
const MARKS = /[\u05B0-\u05BC\u05C1\u05C2]/g;

/** HTML page: the text split into ~400-char paragraphs, like an article. */
const html = (text) => '<!doctype html><meta charset="utf-8"><body dir="rtl">' +
    text.match(/.{1,400}(\s|$)/gs).map(p => `<p>${p}</p>`).join('') + '</body>';
const server = createServer((req, res) => {
    const key = new URL(req.url, 'http://x').pathname.slice(1);
    if (!sample[key]) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(html(sample[key]));
}).listen(0, '127.0.0.1');
await new Promise(r => server.on('listening', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const extDir = await mkdtemp(join(tmpdir(), 'nekudot-bench-'));
await cp(dist, extDir, {recursive: true});
const manifest = JSON.parse(await readFile(join(extDir, 'manifest.json'), 'utf8'));
manifest.host_permissions = [`${origin}/*`];
await writeFile(join(extDir, 'manifest.json'), JSON.stringify(manifest));

const browser = await puppeteer.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {}),
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, '--no-sandbox'],
});
const sw = await (await browser.waitForTarget(t => t.type() === 'service_worker', {timeout: 30000})).worker();

/** Open a fresh copy of the page, invoke whole-page mode, return ms until the last mark landed. */
async function once(key) {
    const page = await browser.newPage();
    await page.goto(`${origin}/${key}`);
    const count = () => page.evaluate(() => (document.body.innerText.match(/[\u05B0-\u05BC\u05C1\u05C2]/g) || []).length);
    const t0 = performance.now();
    await sw.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({url});
        await globalThis.__nekudotInvokeWholePage(tab);
    }, page.url());
    let last = 0, lastChange = t0;
    // done = marks unchanged for 1.5 s after the first one appeared
    while ((last === 0 || performance.now() - lastChange < 1500) && performance.now() - t0 < 120000) {
        const c = await count();
        if (c !== last) { last = c; lastChange = performance.now(); }
        await new Promise(r => setTimeout(r, 20));
    }
    await page.close();
    if (!last) throw new Error('no marks appeared');
    return lastChange - t0;
}

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.ceil(p / 100 * s.length) - 1)]); };
const out = {dist, coldPageMs: Math.round(await once('page'))};
for (const key of ['paragraph', 'page']) {
    const ms = [];
    for (let i = 0; i < reps; i++) ms.push(await once(key));
    out[key] = {chars: sample[key].length, p50: pct(ms, 50), p95: pct(ms, 95)};
}
console.log(JSON.stringify(out));
await browser.close();
server.close();
