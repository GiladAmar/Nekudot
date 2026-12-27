// Capture the raw images behind the store screenshots, fully offline: small
// neutral pages from a local server, run through the REAL built extension.
// No live site, so no bot walls, no consent banners and no dated headlines.
//
// Prereqs: `npm run build`. Then, from the repo root:
//   node store_assets/src/capture-offline.mjs
// Writes store_assets/src/raw/*.png (git-ignored); compose.mjs renders the final
// images from them. As root (containers), set CI=1 to run Chrome without its sandbox.
import {readFile, writeFile, mkdtemp, cp, mkdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import puppeteer from 'puppeteer';

const SRC = dirname(fileURLToPath(import.meta.url));
const REPO = join(SRC, '..', '..');
const OUT = join(SRC, 'raw');
await mkdir(OUT, {recursive: true});
await mkdir(join(SRC, 'final', 'icons'), {recursive: true});
await cp(join(SRC, '..', 'icons', 'aleph_512.png'), join(SRC, 'final', 'icons', 'aleph_512.png'));

const HEADLINE = 'מדענים גילו כוכב לכת חדש מחוץ למערכת השמש';
const PASTE_TEXT = 'החתול הקטן ישב על החלון והביט בגשם. הוא חלם על יום שמש חדש, על ציפורים בשמיים ועל חלב חם בצלחת.';

/** The pages to capture, by path. Heebo comes from Google Fonts. */
const PAGES = {
    '/headline': `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@800&display=block" rel="stylesheet">
<style>body{margin:0;background:#fff}
h1{font:800 50px/1.45 'Heebo',sans-serif;color:#0f172a;margin:0;padding:26px 14px;width:616px;box-sizing:border-box}</style>
<h1 id="target">${HEADLINE}</h1></html>`,
};

const server = createServer((req, res) => {
    const html = PAGES[new URL(req.url, 'http://x').pathname];
    res.statusCode = html ? 200 : 404;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(html ?? '');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

// The shipped manifest has only activeTab, which needs a real click.
const extDir = await mkdtemp(join(tmpdir(), 'nekudot-store-'));
await cp(join(REPO, 'dist'), extDir, {recursive: true});
const manifest = JSON.parse(await readFile(join(extDir, 'manifest.json'), 'utf8'));
manifest.host_permissions = [`${origin}/*`];
await writeFile(join(extDir, 'manifest.json'), JSON.stringify(manifest));

const browser = await puppeteer.launch({
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`,
        '--font-render-hinting=none', ...(process.env.CI ? ['--no-sandbox'] : [])],
});
const swTarget = await browser.waitForTarget(
    t => t.type() === 'service_worker' && t.url().includes('background.js'), {timeout: 30000});
const sw = await swTarget.worker();
const MARK = '[\\u05B0-\\u05BC]';

/**
 * Open one of PAGES and wait for its web fonts.
 * @param {string} path
 * @param {{width: number, height: number, deviceScaleFactor: number}} viewport
 * @returns {Promise<import('puppeteer').Page>}
 */
async function open(path, viewport) {
    const page = await browser.newPage();
    await page.setViewport(viewport);
    await page.goto(origin + path, {waitUntil: 'networkidle0', timeout: 30000});
    await page.evaluate(() => document.fonts.ready);
    return page;
}

/**
 * Run the extension's own whole-page action and wait until it has finished.
 * @param {import('puppeteer').Page} page
 */
async function run(page) {
    await sw.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({url});
        await globalThis.__nekudotInvokeWholePage(tab);
    }, page.url());
    await page.waitForFunction((mark, busy) =>
        new RegExp(mark).test(document.body.innerText) && !document.documentElement.hasAttribute(busy),
    {timeout: 60000}, MARK, 'data-nekudot-busy');
    await new Promise(r => setTimeout(r, 300)); // repaint
}

/** Print what the image shows: proofread it, the model is not perfect. */
const report = async (page, selector) =>
    console.log(await page.$eval(selector, el => el.value ?? el.innerText));

{
    const page = await open('/headline', {width: 700, height: 500, deviceScaleFactor: 3});
    const target = await page.$('#target');
    await target.screenshot({path: join(OUT, 'headline-before.png')});
    await run(page);
    await target.screenshot({path: join(OUT, 'headline-after.png')});
    await report(page, '#target');
    await page.close();
}
{
    const page = await browser.newPage();
    await page.setViewport({width: 1100, height: 720, deviceScaleFactor: 2});
    await page.emulateMediaFeatures([{name: 'prefers-color-scheme', value: 'light'}]);
    await page.goto(sw.url().replace('background.js', 'paste.html'));
    await page.type('#input', PASTE_TEXT);
    await page.click('#run');
    await page.waitForFunction((mark) => new RegExp(mark).test(document.getElementById('output').value)
        && !document.getElementById('run').disabled, {timeout: 60000}, MARK);
    await page.evaluate(() => document.activeElement.blur());
    await page.mouse.move(0, 0);
    await page.screenshot({path: join(OUT, 'paste-after.png')});
    await report(page, '#output');
    await page.close();
}

await browser.close();
server.close();
