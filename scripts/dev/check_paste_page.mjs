// Smoke test: the paste page (an extension page, cross-origin isolated by the
// manifest's COOP/COEP) still diacritizes through the service-worker relay.
// Usage: npm run build && CHROME_PATH=... node scripts/dev/check_paste_page.mjs
// (running as root, e.g. in a container, needs the --no-sandbox below)
import puppeteer from 'puppeteer';
const dist = new URL('../../dist', import.meta.url).pathname;
const b = await puppeteer.launch({headless: true, ...(process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {}),
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--no-sandbox']});
const sw = await b.waitForTarget(t => t.type() === 'service_worker');
const id = new URL(sw.url()).host;
const p = await b.newPage();
await p.goto(`chrome-extension://${id}/paste.html`);
await p.type('#input', 'שלום עולם, זהו מבחן של דף ההדבקה');
await p.click('#run');
await p.waitForFunction(() => document.querySelector('#output').value.length > 0, {timeout: 30000});
console.log(await p.$eval('#output', e => e.value), '| isolated:', await p.evaluate(() => crossOriginIsolated));
await b.close();
