// Does the built extension load its model on a given (old) Chrome/Chromium?
//
// Use before lowering minimum_chrome_version: puppeteer (the e2e suite) cannot
// attach to very old builds, Playwright can. Chromium snapshots for any version
// are at commondatastorage.googleapis.com/chromium-browser-snapshots/Linux_x64/
// <branch base position>/chrome-linux.zip (e.g. 1070081 = 109.0.5414.0).
//
// Usage: npm run build && node scripts/dev/probe_old_chrome.cjs /path/to/chrome
// Exit code 0 = model loaded in the offscreen document; 1 = it did not.
//
// Finding (2026-12-19): Chromium 109 loads the extension but rejects
// createDocument({reasons: ['WORKERS']}), so the model never loads there.

const {chromium} = require('playwright');
const {mkdtempSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');

/**
 * Launch `executablePath` with dist/ loaded and ask the service worker to
 * create the offscreen document and load the model.
 * @param {string} executablePath
 * @returns {Promise<void>}
 */
async function probe(executablePath) {
    const ext = join(__dirname, '..', '..', 'dist');
    const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'nekudot-old-')), {
        executablePath,
        headless: false, // plain --headless is the old mode on Chrome < 132: no extensions
        args: ['--headless=new', '--no-sandbox', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    try {
        const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', {timeout: 20000});
        console.log(await sw.evaluate(() => navigator.userAgent.match(/Chrome\/[\d.]+/)[0]));
        console.log('getContexts:', await sw.evaluate(() => typeof chrome.runtime.getContexts));
        const status = await sw.evaluate(() => globalThis.__nekudotEnsureModel());
        console.log('offscreen status:', JSON.stringify(status));
        if (!status || !status.ready) process.exitCode = 1;
    } finally {
        await ctx.close();
    }
}

probe(process.argv[2]).catch((e) => {
    console.error('FAIL', e.message.split('\n')[0]);
    process.exit(1);
});
