// Full end-to-end test: launches real Chrome with the built extension,
// opens locally served snapshots of real news homepages, simulates Ctrl+A,
// invokes the extension exactly like the toolbar click does, then inspects
// the FINAL page HTML: every Hebrew-bearing element type must have received
// niqqud. Reports the offscreen inference status (threads, isolation) and timing.
//
// Prereqs: `npm run build` (dist/) and `npm run fixtures` (page snapshots).
// Run with: npm run test:e2e
import {test, describe, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, cp, rename} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import os, {tmpdir} from 'node:os';
import {join, dirname, basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import puppeteer from 'puppeteer';
import {FIXTURES as ALL_FIXTURES} from '../scripts/fixtures_list.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(repoRoot, 'dist');
const FIXTURES = ALL_FIXTURES.map(f => f.name)
    .filter(f => existsSync(join(repoRoot, 'tests', 'fixtures', f)));

// The first real (non-static-regression) fixture — a full live page snapshot.
const LIVE = FIXTURES.find(f => f !== 'regression-page.html') || FIXTURES[0];

const MARKS = '\\u05B0-\\u05BC\\u05C1\\u05C2';

// Source modules a test page may import, to check layout rules in real Chrome.
const MODULES = ['content_runtime.mjs', 'content_lib.mjs', 'text_encoding.mjs'];

const missing = FIXTURES.length === 0 ? 'fixtures missing — run `npm run fixtures`'
    : !existsSync(join(DIST, 'manifest.json')) ? 'dist missing — run `npm run build`'
    : false;

// A skipped suite exits 0, so on CI a blocked fixture fetch would look
// identical to a passing run. Never let that happen silently.
if (missing && process.env.CI)
    throw new Error(`e2e cannot run on CI: ${missing}`);

describe('extension end-to-end in Chrome', {skip: missing}, () => {
    let browser, server, sw, origin, extDir;

    // -- shared Chrome-driving helpers -------------------------------------

    // `dir` serves the same fixture under a distinct URL (the server keys on the
    // basename), so two tabs of one fixture can be told apart by tabs.query.
    async function openFixture(fixture, dir = '') {
        const page = await browser.newPage();
        await page.setRequestInterception(true);
        page.on('request', req =>
            req.url().startsWith(origin) ? req.continue() : req.abort());
        await page.goto(`${origin}/${dir}${fixture}`, {waitUntil: 'domcontentloaded', timeout: 30000});
        return page;
    }

    const selectAll = (page) => page.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.body);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    });

    // exactly what chrome.action.onClicked -> invoke() does
    // Drives the extension's REAL invoke() — frame probe, frameIds narrowing
    // and the selection-only handshake included — rather than a copy of it,
    // so routing regressions surface here.
    const invokeOn = (page, file = 'content.js') => sw.evaluate(async (url, file) => {
        const [tab] = await chrome.tabs.query({url});
        if (!tab) throw new Error(`no tab matched ${url} (closed, or host permission missing)`);
        await globalThis.__nekudotInvoke(tab, file);
    }, page.url(), file);

    // Count over the same node set the violation report walks — innerText
    // only reflects RENDERED text, so results landing in display:none
    // subtrees wouldn't move the count and the stability loop could exit
    // before they arrived.
    const markCount = (page) => page.evaluate((MARKS) => {
        const re = new RegExp(`[${MARKS}]`, 'g');
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let n = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.parentElement && node.parentElement.closest('script,style,noscript,template'))
                continue;
            n += (node.textContent.match(re) || []).length;
        }
        return n;
    }, MARKS);

    // Clear the run marker so a previous run can't be mistaken for this one.
    const armRun = (page) => page.evaluate(() =>
        document.documentElement.removeAttribute('data-nekudot-busy'));

    // Wait for the content script to signal the run finished, rather than
    // guessing from when the DOM stops changing — a slow chunk looked exactly
    // like completion and cut measurements short on the biggest pages.
    async function waitForStable(page, baseline, t0) {
        let last = baseline, first = 0, sawBusy = false, idle = 0;
        const deadline = Date.now() + 180000;
        while (Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 250));
            const [busy, n] = await Promise.all([
                page.evaluate(() => document.documentElement.hasAttribute('data-nekudot-busy')),
                markCount(page),
            ]);
            if (n > baseline && first === 0) first = performance.now() - t0;
            last = n;
            if (busy) { sawBusy = true; idle = 0; continue; }
            // Finished: either we watched it run, or it completed between
            // polls and left new marks behind.
            if (sawBusy || n > baseline) break;
            // Nothing yet. A cold service worker reloads the model first, so
            // give it room before concluding no run started at all.
            if (++idle > 240) break; // 60s
        }
        return {count: last, firstMs: first, totalMs: performance.now() - t0};
    }

    // -----------------------------------------------------------------------

    before(async () => {
        // Serve fixtures by name; block everything else so the snapshots'
        // external references don't hit the network.
        server = createServer(async (req, res) => {
            const name = basename(new URL(req.url, 'http://x/').pathname);
            if (MODULES.includes(name)) {
                res.setHeader('content-type', 'text/javascript; charset=utf-8');
                return res.end(await readFile(join(repoRoot, name)));
            }
            if (!FIXTURES.includes(name)) {
                res.statusCode = 404;
                return res.end('not found');
            }
            res.setHeader('content-type', 'text/html; charset=utf-8');
            res.end(await readFile(join(repoRoot, 'tests', 'fixtures', name)));
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        origin = `http://127.0.0.1:${server.address().port}`;

        // The shipped extension has only activeTab (granted by a real user
        // gesture, which automation cannot produce), so the test copy gets
        // host_permissions for the local origin instead.
        extDir = await mkdtemp(join(tmpdir(), 'nekudot-e2e-'));
        await cp(DIST, extDir, {recursive: true});
        const manifest = JSON.parse(await readFile(join(extDir, 'manifest.json'), 'utf8'));
        manifest.host_permissions = [`${origin}/*`];
        await writeFile(join(extDir, 'manifest.json'), JSON.stringify(manifest));

        // OLD_CHROME=1: for Chrome < 132, where plain --headless is the old
        // headless mode that cannot load extensions; ask for the new one.
        // (Puppeteer 25 could not attach to a Chromium 109 build at all; a
        // Playwright probe could, which is how the WORKERS-reason limit in
        // tests/manifest.test.mjs was found.)
        const oldChrome = Boolean(process.env.OLD_CHROME);
        browser = await puppeteer.launch({
            headless: !oldChrome,
            // optional: point at an installed Chrome/Chromium instead of puppeteer's download
            ...(process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {}),
            args: [
                `--disable-extensions-except=${extDir}`,
                `--load-extension=${extDir}`,
                ...(process.env.CI ? ['--no-sandbox'] : []),
                ...(oldChrome ? ['--headless=new'] : []),
            ],
        });

        const swTarget = await browser.waitForTarget(
            t => t.type() === 'service_worker' && t.url().includes('background.js'),
            {timeout: 30000});
        sw = await swTarget.worker();
    });

    after(async () => {
        if (browser) await browser.close();
        if (server) server.close();
    });

    test('offscreen document loads the model with multi-threaded WASM', async () => {
        const status = await sw.evaluate(() => globalThis.__nekudotEnsureModel());
        console.log(`# offscreen inference: ${JSON.stringify(status)}`);
        assert.equal(status.ready, true, `model must load and warm up (${status.error})`);
        assert.equal(status.isolated, true,
            'extension pages must be cross-origin isolated (manifest COOP/COEP), or WASM runs single-threaded');
        assert.ok(status.threads >= Math.min(2, os.cpus().length), `expected a thread pool, got ${status.threads}`);
    });

    // Regression: getContexts can list the offscreen document before its script
    // has registered listeners, so a request racing the document's creation (first
    // use after install or after the idle close) found no receiver and failed with
    // "inference stopped unexpectedly". Two tabs at once also raced createDocument.
    test('first use while the offscreen document is still being created (two tabs at once)', async () => {
        const pages = [await openFixture(LIVE, 'a/'), await openFixture(LIVE, 'b/')];
        for (const page of pages) {
            await selectAll(page);
            await armRun(page);
        }
        await sw.evaluate(() => globalThis.__nekudotCloseOffscreen());
        const t0 = performance.now();
        // no awaiting in between: both requests hit the creation window
        await Promise.all(pages.map(page => invokeOn(page)));
        const results = await Promise.all(pages.map(page => waitForStable(page, 0, t0)));
        for (const [i, {count}] of results.entries())
            assert.ok(count > 500, `tab ${i} must be fully dotted when its request races document creation (got ${count})`);
        console.log(`# cold race: ${results.map(r => r.count).join(' + ')} marks, ` +
            `${(Math.max(...results.map(r => r.totalMs)) / 1000).toFixed(1)}s including model load`);
        await Promise.all(pages.map(page => page.close()));
    });

    // Regression: a document that exists but never answers (its script failed to
    // load, or it was half torn down) failed every request until a browser restart.
    // A page with no listeners stands in for it in the single offscreen slot.
    test('an offscreen document that never answers is replaced', async () => {
        await sw.evaluate(async () => {
            await globalThis.__nekudotCloseOffscreen();
            await chrome.offscreen.createDocument({
                url: 'paste.html', reasons: ['WORKERS'], justification: 'e2e: stand-in for a dead document',
            });
        });
        const page = await openFixture(LIVE, 'dead/');
        await selectAll(page);
        await armRun(page);
        const t0 = performance.now();
        await invokeOn(page);
        const {count} = await waitForStable(page, 0, t0);
        assert.ok(count > 500, `a silent document must be replaced, not fail the request (got ${count})`);
        const status = await sw.evaluate(() => globalThis.__nekudotEnsureModel());
        assert.ok(status && status.ready, 'the replacement document has the model loaded');
        await page.close();
    });

    // background.js copes without chrome.runtime.getContexts (defensive: the
    // manifest minimum, 116, has it). Remove it so the fallback runs for real:
    // every request then tries createDocument and must treat "only a single
    // offscreen document" as "it exists".
    test('works without chrome.runtime.getContexts (fallback path)', async () => {
        const removed = await sw.evaluate(async () => {
            globalThis.__savedGetContexts = chrome.runtime.getContexts;
            Object.defineProperty(chrome.runtime, 'getContexts', {value: undefined, configurable: true, writable: true});
            await globalThis.__nekudotCloseOffscreen();
            return chrome.runtime.getContexts === undefined;
        });
        assert.ok(removed, 'test setup: getContexts must really be gone');
        try {
            for (const dir of ['old1/', 'old2/']) { // 1st creates the document, 2nd finds it existing
                const page = await openFixture(LIVE, dir);
                await selectAll(page);
                await armRun(page);
                const t0 = performance.now();
                await invokeOn(page);
                const {count} = await waitForStable(page, 0, t0);
                assert.ok(count > 500, `run in ${dir} must be fully dotted without getContexts (got ${count})`);
                await page.close();
            }
        } finally {
            await sw.evaluate(() => Object.defineProperty(chrome.runtime, 'getContexts',
                {value: globalThis.__savedGetContexts, configurable: true, writable: true}));
        }
    });

    // Regression: the offscreen document's idle message used to close it
    // unconditionally, killing a request that was mid-run (rollback + error toast).
    test('an idle close requested mid-run is deferred, not applied', async () => {
        const page = await openFixture(LIVE);
        // ~30x the fixture's text: many 4000-char chunks, so the run streams
        // results for a while and "mid-run" is a wide, observable window.
        await page.evaluate(() => {
            const html = document.body.innerHTML;
            document.body.innerHTML = Array(30).fill(html).join('');
        });
        await selectAll(page);
        await armRun(page);
        await sw.evaluate(() => globalThis.__nekudotEnsureModel());
        const t0 = performance.now();
        await invokeOn(page);
        // Wait until results are streaming in while the run is still busy...
        let midRun = false;
        for (let i = 0; i < 400 && !midRun; i++) {
            midRun = await page.evaluate(() => document.documentElement.hasAttribute('data-nekudot-busy')) &&
                (await markCount(page)) > 0;
            if (!midRun) await new Promise(r => setTimeout(r, 10));
        }
        assert.ok(midRun, 'test setup: never observed the run mid-flight');
        // ...then fire the idle-timeout close path.
        await sw.evaluate(() => globalThis.__nekudotIdleClose());
        const {count} = await waitForStable(page, 0, t0);
        assert.ok(count > 10000, `the run must complete despite the idle close (got ${count} marks)`);
        await page.close();
    });

    for (const fixture of FIXTURES) {
        test(`Ctrl+A + invoke diacritizes every Hebrew element type: ${fixture}`, async () => {
            const page = await openFixture(fixture);
            await selectAll(page);
            const baseline = await markCount(page);
            // pages can ship marks inside their own script JSON (a vocalized
            // quote in an article payload) — assert we don't ADD any there
            const scriptMarks = () => page.evaluate((MARKS) =>
                [...document.querySelectorAll('script,style')].reduce((n, el) =>
                    n + (el.textContent.match(new RegExp(`[${MARKS}]`, 'g')) || []).length, 0), MARKS);
            const scriptMarksBefore = await scriptMarks();

            await armRun(page);
            const t0 = performance.now();
            await invokeOn(page);
            const {count, firstMs, totalMs} = await waitForStable(page, baseline, t0);
            assert.ok(count > baseline, 'no niqqud appeared within the deadline');
            console.log(`# ${fixture}: first marks after ${(firstMs / 1000).toFixed(1)}s, ` +
                `${count - baseline} marks added after ~${(totalMs / 1000).toFixed(1)}s`);

            // Inspect the final HTML: group Hebrew text nodes by element type.
            const report = await page.evaluate((MARKS) => {
                const CAN_NIQQUD = /[אבגדהוזחטיכלמנסעפצקרשתךן]/g;
                const MARK = new RegExp(`[${MARKS}]`);
                const perTag = {};
                const violations = [];
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    const text = node.textContent;
                    const capable = (text.match(CAN_NIQQUD) || []).length;
                    if (capable === 0) continue;
                    // Same exclusions the extension applies: unrendered text,
                    // and form controls whose text IS their submitted value.
                    if (node.parentElement && node.parentElement.closest(
                        'script,style,noscript,template,option,select,textarea'))
                        continue; // intentionally untouched
                    const tag = node.parentElement ? node.parentElement.tagName.toLowerCase() : '?';
                    const entry = perTag[tag] ??= {nodes: 0, dotted: 0, capableChars: 0};
                    entry.nodes++;
                    entry.capableChars += capable;
                    if (MARK.test(text)) entry.dotted++;
                    else if (capable >= 2)
                        violations.push({tag, text: text.slice(0, 60)});
                }
                return {perTag, violations};
            }, MARKS);

            const tags = Object.entries(report.perTag)
                .sort((a, b) => b[1].nodes - a[1].nodes);
            for (const [tag, s] of tags)
                console.log(`# ${fixture} <${tag}>: ${s.dotted}/${s.nodes} nodes dotted (${s.capableChars} capable chars)`);

            // Ratio floor rather than exact zero: fixtures are re-downloaded
            // every run, and a stray short Hebrew node the model legitimately
            // leaves bare must not fail the build. A real regression moves
            // this far below 1.
            const totalNodes = tags.reduce((n, [, s]) => n + s.nodes, 0);
            const dottedNodes = tags.reduce((n, [, s]) => n + s.dotted, 0);
            const ratio = dottedNodes / totalNodes;
            assert.ok(ratio >= 0.99,
                `only ${dottedNodes}/${totalNodes} (${(ratio * 100).toFixed(1)}%) Hebrew nodes dotted; ` +
                `examples left undotted: ${JSON.stringify(report.violations.slice(0, 5))}`);

            // script/style content must stay untouched
            assert.equal(await scriptMarks(), scriptMarksBefore,
                'script/style content must never be diacritized');

            // Save the dotted page for inspection.
            const out = join(process.env.E2E_SNAPSHOT_DIR || tmpdir(), `nekudot-e2e-${fixture}`);
            await writeFile(out, await page.content());
            console.log(`# dotted page saved to ${out}`);
            await page.close();
        });
    }

    test('infinite-scroll re-run: only newly loaded content is processed', async () => {
        const fixture = LIVE;
        const page = await openFixture(fixture);

        // First full run.
        await selectAll(page);
        await armRun(page);
        const t0 = performance.now();
        await invokeOn(page);
        const first = await waitForStable(page, 0, t0);
        assert.ok(first.count > 0);

        // Re-run with nothing new: everything is already dotted, so the
        // mark count must not change.
        await selectAll(page);
        await armRun(page);
        await invokeOn(page);
        await new Promise(r => setTimeout(r, 4000));
        const afterRerun = await markCount(page);
        assert.equal(afterRerun, first.count,
            're-running on an already-dotted page must not re-process anything');

        // Simulate content loaded by scrolling, then Ctrl+A again.
        await page.evaluate(() => {
            const div = document.createElement('div');
            div.id = 'scrolled-in';
            div.textContent = 'תוכן חדש שנטען בגלילה: הממשלה אישרה היום תוכנית חדשה ' +
                'לשיפור התחבורה הציבורית בערים הגדולות ברחבי הארץ';
            document.body.appendChild(div);
        });
        await selectAll(page);
        await armRun(page);
        const t1 = performance.now();
        await invokeOn(page);
        const incremental = await waitForStable(page, afterRerun, t1);

        const newDivMarks = await page.evaluate((MARKS) =>
            (document.getElementById('scrolled-in').textContent
                .match(new RegExp(`[${MARKS}]`, 'g')) || []).length, MARKS);
        assert.ok(newDivMarks > 10, 'the scrolled-in content must receive niqqud');
        assert.equal(incremental.count - first.count, newDivMarks,
            'a re-run must add marks only inside the newly loaded content');
        // Timing is only observable when the full run spans several 250 ms polls;
        // with the threaded model a full fixture run often finishes inside one
        // poll. The mark-count equality above is the real "no reprocessing" check.
        if (first.totalMs > 1500)
            assert.ok(incremental.totalMs < first.totalMs / 2,
                `incremental run (${incremental.totalMs.toFixed(0)}ms) should be far faster ` +
                `than the full run (${first.totalMs.toFixed(0)}ms)`);
        console.log(`# incremental re-run: full page ${(first.totalMs / 1000).toFixed(1)}s, ` +
            `new-content-only ${(incremental.totalMs / 1000).toFixed(1)}s (+${newDivMarks} marks)`);
        await page.close();
    });

    test('whole-page menu ignores a surviving selection', async () => {
        // Regression: the "Add nikud to the whole page" menu item used to
        // route through the selection probe, so any leftover selection
        // silently narrowed the scope to just that selection.
        const fixture = LIVE;
        const page = await openFixture(fixture);

        // Leave a small selection active, then invoke the whole-page entry
        // exactly like the menu handler does.
        await page.evaluate(() => {
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode()) && !/[א-ת]{4}/.test(node.textContent));
            const range = document.createRange();
            range.selectNodeContents(node);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        });
        await armRun(page);
        const t0 = performance.now();
        await sw.evaluate(async (url) => {
            const [tab] = await chrome.tabs.query({url});
            if (!tab) throw new Error(`no tab matched ${url} (closed, or host permission missing)`);
            await globalThis.__nekudotInvokeWholePage(tab);
        }, page.url());
        const {count} = await waitForStable(page, 0, t0);
        assert.ok(count > 500,
            `whole-page mode must dot far more than the selection (got ${count} marks)`);
        await page.close();
    });

    test('whole-page still works after a selection-scoped run in the same frame', async () => {
        // Regression: the background marks selection-bearing frames so a
        // vanished selection isn't escalated to a whole-page rewrite. If that
        // marker outlives its run, every later whole-page invocation in the
        // frame dies with "the selection was lost".
        const fixture = LIVE;
        const page = await openFixture(fixture);

        // A selection-scoped run (Remove nikud on a selection).
        await page.evaluate(() => {
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode()) && !/[א-ת]{4}/.test(node.textContent));
            const range = document.createRange();
            range.selectNodeContents(node);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        });
        await invokeOn(page, 'content_undo.js');
        await new Promise(r => setTimeout(r, 1000));

        // Selection collapses, then a whole-page run in the same frame.
        await page.evaluate(() => window.getSelection().removeAllRanges());
        await armRun(page);
        const t0 = performance.now();
        await invokeOn(page);
        const {count} = await waitForStable(page, 0, t0);
        assert.ok(count > 500,
            `whole-page run after a selection-scoped run must still dot the page (got ${count} marks)`);
        await page.close();
    });

    test('partially-dotted node: the rest of the node can still be dotted', async () => {
        // Regression for the registry-skip bug: dotting one sentence of a
        // node must not block dotting the rest of that same node later.
        const fixture = LIVE;
        const page = await openFixture(fixture);
        const nodeText = 'משפט ראשון לגמרי רגיל. משפט שני נפרד לחלוטין.';
        await page.evaluate((nodeText) => {
            const div = document.createElement('div');
            div.id = 'two-sentences';
            div.textContent = nodeText;
            document.body.appendChild(div);
        }, nodeText);

        const firstLen = 'משפט ראשון לגמרי רגיל.'.length;
        const selectPart = (from, to) => page.evaluate(({from, to}) => {
            const textNode = document.getElementById('two-sentences').firstChild;
            const range = document.createRange();
            range.setStart(textNode, from);
            range.setEnd(textNode, to);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        }, {from, to});
        const divMarks = () => page.evaluate((MARKS) =>
            (document.getElementById('two-sentences').textContent
                .match(new RegExp(`[${MARKS}]`, 'g')) || []).length, MARKS);

        // Dot only the first sentence, polling the div directly.
        await selectPart(0, firstLen);
        await invokeOn(page);
        let deadline = Date.now() + 60000;
        while (Date.now() < deadline && (await divMarks()) === 0)
            await new Promise(r => setTimeout(r, 300));
        const afterFirstSentence = await divMarks();
        assert.ok(afterFirstSentence > 0, 'first sentence must get niqqud');

        // Now select the second (still undotted) sentence of the SAME node.
        const div = await page.evaluate(() =>
            document.getElementById('two-sentences').textContent);
        const secondStart = div.indexOf('משפט שני');
        assert.ok(secondStart > 0);
        await selectPart(secondStart, div.length);
        await invokeOn(page);
        deadline = Date.now() + 60000;
        while (Date.now() < deadline && (await divMarks()) <= afterFirstSentence)
            await new Promise(r => setTimeout(r, 300));
        const afterSecondSentence = await divMarks();
        assert.ok(afterSecondSentence > afterFirstSentence,
            'the undotted rest of a partially-dotted node must still be processed');
        await page.close();
    });

    test('a page node made only of presentation forms (PDF text) is dotted', async () => {
        // The content script's own Hebrew check decides what reaches the model,
        // so the model-level tests alone cannot show that such text works.
        const page = await openFixture(LIVE, 'pdf/');
        const original = '\uFB2A\uFB31\uFB4A \uFB4F'; // shin, bet, tav with built-in dots; alef-lamed
        await page.evaluate((text) => {
            document.body.innerHTML = '<p id="pdf"></p>';
            document.getElementById('pdf').textContent = text;
        }, original);
        await armRun(page);
        await invokeOn(page);
        const read = () => page.evaluate(() => document.getElementById('pdf').textContent);
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && (await read()) === original)
            await new Promise(r => setTimeout(r, 100));
        const out = await read();
        assert.match(out, /[\u05B0-\u05BB]/, 'must receive vowels');
        assert.equal(out.replace(/[\u05B0-\u05C2]/g, ''), 'שבת אל');
        // Remove nikud gives the page back its original characters
        await invokeOn(page, 'content_undo.js');
        assert.equal(await read(), original);
        await page.close();
    });

    // -- text split over several nodes, frames and text boxes ----------------

    let blankSeq = 0;
    /** A tab whose body is just `html`. */
    async function openHtml(html) {
        const page = await openFixture(`regression-page.html?html=${++blankSeq}`);
        await page.evaluate(h => { document.body.innerHTML = h; }, html);
        return page;
    }
    /** Run content.js on the tab and wait for it to finish. */
    async function runOn(page) {
        const before = await markCount(page);
        await armRun(page);
        await invokeOn(page);
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-nekudot-busy'));
        // the run may not have started yet when nothing is marked
        if (await markCount(page) === before) await new Promise(r => setTimeout(r, 1500));
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-nekudot-busy'));
    }
    const SENTENCE = 'הילד הקטן קרא ספר מעניין בגן';
    const bodyText = page => page.evaluate(() => document.body.textContent);

    test('formatting inside a word or sentence does not change the marks', async () => {
        const plain = await openHtml(`<p>${SENTENCE}</p>`);
        await runOn(plain);
        const expected = await bodyText(plain);
        assert.match(expected, new RegExp(`[${MARKS}]`));
        await plain.close();

        for (const html of [
            '<p style="font-size:16px"><span style="float:right;font-size:48px">ה</span>ילד הקטן קרא ספר מעניין בגן</p>', // a drop cap
            '<p>הילד <b>ה</b>קטן קרא ספר מעניין בגן</p>',                            // a bold first letter
            '<p>הילד ה<!-- react --><!-- -->קטן קרא ספר מעניין בגן</p>',             // comments between text nodes
            '<p>הילד <a href="#"><i>הקטן</i></a> קרא ספר מעניין בגן</p>',              // a link in the sentence
            '<p><span>הילד</span> <mark style="padding:0 2px">ה</mark>קטן קרא ספר מעניין בגן</p>', // search highlight
        ]) {
            const page = await openHtml(html);
            const original = await page.evaluate(() => document.body.innerHTML);
            await runOn(page);
            assert.equal(await bodyText(page), expected, html);
            // Running again must not touch the pieces: each is part of a marked word.
            await runOn(page);
            assert.equal(await bodyText(page), expected, `second run: ${html}`);
            await invokeOn(page, 'content_undo.js');
            assert.equal(await page.evaluate(() => document.body.innerHTML), original, `undo: ${html}`);
            await page.close();
        }
    });

    test('only text that runs on is joined, judged by the real layout', async () => {
        const page = await openHtml('');
        /** The gaps makeGapBetween reports between the text nodes of `html`. */
        const gaps = html => page.evaluate(async (h) => {
            const {makeGapBetween, collectTextNodes} = await import('/content_runtime.mjs');
            document.body.innerHTML = h;
            const nodes = collectTextNodes(document.body), gap = makeGapBetween();
            return nodes.slice(1).map((n, i) => gap(nodes[i], n));
        }, html);
        const cases = [
            ['<b>א</b>ב', ['']],
            ['<a><i>א</i></a><b>ב</b>', ['']],
            ['א<wbr>ב', ['']],
            ['א<script>1</script>ב', ['']],
            ['<span style="display:contents">א</span>ב', ['']],
            ['א<img>ב', [' ']],
            ['<a style="margin-inline-end:12px">א</a><a>ב</a>', [' ']],
            ['<a style="padding:0 8px">א</a><a style="padding:0 8px">ב</a>', [' ']],
            ['<ul><li style="display:inline">א</li><li style="display:inline">ב</li></ul>', [' ']],
            ['<style>.d::after{content:"·"}</style><a class="d">א</a><a>ב</a>', [' ']],
            ['<style>.e::after{content:""}</style><a class="e">א</a><a>ב</a>', ['']],
            ['א<br>ב', [null]],
            ['<p>א</p><p>ב</p>', [null]],
            ['א<div></div>ב', [null]],
            ['<table><tr><td>א</td><td>ב</td></tr></table>', [null]],
            ['<div style="display:flex"><span>א</span><span>ב</span></div>', [null]],
            ['<span style="float:right">א</span>ב', [null]],
            ['<p style="font-size:16px"><span style="float:right;font-size:48px">א</span>ב</p>', ['']],
            ['<p style="font-size:16px"><span style="float:right">א</span>ב</p>', [null]],
            ['<span style="position:absolute">א</span>ב', [null]],
            ['<button>א</button><button>ב</button>', [null]],
            ['<ruby>א<rt>ב</rt></ruby>', [null]],
        ];
        for (const [html, expected] of cases)
            assert.deepEqual(await gaps(html), expected, html);
        await page.close();
    });

    test('text in an embedded frame and in an editable area is processed and restored', async () => {
        const page = await openHtml(`<div id="ed" contenteditable>${SENTENCE}</div>`);
        await page.evaluate(async (src, text) => {
            const frame = document.createElement('iframe');
            const loaded = new Promise(r => { frame.onload = r; });
            frame.src = src;
            document.body.append(frame);
            await loaded;
            frame.contentDocument.body.innerHTML = `<p>${text}</p>`;
        }, `${origin}/regression-page.html?frame`, SENTENCE);
        const read = () => page.evaluate(() => [
            document.getElementById('ed').textContent,
            document.querySelector('iframe').contentDocument.body.textContent]);
        await runOn(page);
        const marked = new RegExp(`[${MARKS}]`);
        await page.waitForFunction(m => new RegExp(m).test(
            document.querySelector('iframe').contentDocument.body.textContent), {timeout: 15000}, `[${MARKS}]`);
        for (const text of await read()) assert.match(text, marked);
        await invokeOn(page, 'content_undo.js');
        assert.deepEqual(await read(), [SENTENCE, SENTENCE]);
        await page.close();
    });

    test('selected text in a text box is processed, and the page hears about it', async () => {
        const page = await openHtml(`<p>${SENTENCE}</p><textarea id="box">${SENTENCE}</textarea>`);
        await page.evaluate(() => {
            const box = document.getElementById('box');
            box.addEventListener('input', () => { box.dataset.heard = box.value; });
            box.focus();
            box.setSelectionRange(0, box.value.indexOf(' ')); // the first word only
        });
        await armRun(page);
        await invokeOn(page);
        await page.waitForFunction(() => document.getElementById('box').dataset.heard, {timeout: 15000});
        const {value, heard, outside} = await page.evaluate(() => {
            const box = document.getElementById('box');
            return {value: box.value, heard: box.dataset.heard, outside: document.querySelector('p').textContent};
        });
        assert.equal(heard, value);
        assert.match(value.split(' ')[0], new RegExp(`[${MARKS}]`));
        assert.equal(value.slice(value.indexOf(' ')), SENTENCE.slice(SENTENCE.indexOf(' ')), 'the rest is untouched');
        assert.equal(outside, SENTENCE);
        await invokeOn(page, 'content_undo.js');
        assert.equal(await page.evaluate(() => document.getElementById('box').value), SENTENCE);
        await page.close();
    });

    test('text inside web components is processed and restored, closed ones too', async () => {
        const page = await openHtml('<p id="out">הילד הקטן קרא ספר מעניין בגן</p><x-open></x-open><x-closed></x-closed>');
        await page.evaluate(text => {
            window.roots = ['open', 'closed'].map(mode => {
                const root = document.querySelector(`x-${mode}`).attachShadow({mode});
                root.innerHTML = `<p>${text}</p><input value="${text}">`;
                return root;
            });
        }, SENTENCE);
        const read = () => page.evaluate(() => window.roots.map(r => r.querySelector('p').textContent));
        const marked = new RegExp(`[${MARKS}]`);
        await runOn(page);
        for (const text of await read()) assert.match(text, marked);
        await invokeOn(page, 'content_undo.js');
        assert.deepEqual(await read(), [SENTENCE, SENTENCE]);

        // A selection inside the component stays inside it.
        await page.evaluate(() => {
            const p = window.roots[0].querySelector('p'), range = document.createRange();
            range.selectNodeContents(p);
            const selection = window.roots[0].getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        });
        await runOn(page);
        const [open, closed] = await read();
        assert.match(open, marked);
        assert.equal(closed, SENTENCE);
        assert.equal(await page.evaluate(() => document.getElementById('out').textContent), SENTENCE);

        // So does a selection in a text box in it, and Remove finds the box again.
        await page.evaluate(() => { getSelection().removeAllRanges(); window.roots[1].querySelector('input').select(); });
        await runOn(page);
        const box = () => page.evaluate(() => window.roots[1].querySelector('input').value);
        await page.waitForFunction(t => window.roots[1].querySelector('input').value !== t, {timeout: 10000}, SENTENCE);
        assert.match(await box(), marked);
        await page.evaluate(() => { window.roots[1].querySelector('input').blur(); getSelection().removeAllRanges(); });
        await invokeOn(page, 'content_undo.js');
        assert.equal(await box(), SENTENCE);
        await page.close();
    });

    test('a word with one mark gets the others, and running again changes nothing', async () => {
        const page = await openHtml('<p><a href="#">הֲלכה</a></p>');
        await runOn(page);
        const once = await bodyText(page);
        const count = t => (t.match(new RegExp(`[${MARKS}]`, 'g')) || []).length;
        assert.ok(count(once) > count('הֲלכה'), once);
        await runOn(page);
        assert.equal(await bodyText(page), once);
        await invokeOn(page, 'content_undo.js');
        assert.equal(await bodyText(page), 'הֲלכה');
        await page.close();
    });

    test('text the page changes during a run is never overwritten', async () => {
        const page = await openHtml(`<p>${SENTENCE}</p>`.repeat(400));
        await page.evaluate(() => {
            // Edit the last paragraph as soon as the run begins, and drop another.
            new MutationObserver((_, observer) => {
                observer.disconnect();
                const all = document.querySelectorAll('p');
                all[399].textContent = 'edited';
                all[398].remove();
            }).observe(document.documentElement, {attributes: true, attributeFilter: ['data-nekudot-busy']});
        });
        await runOn(page);
        const {last, first, count} = await page.evaluate(() => {
            const all = [...document.querySelectorAll('p')].map(p => p.textContent);
            return {last: all.at(-1), first: all[0], count: all.length};
        });
        assert.equal(last, 'edited');
        assert.equal(count, 399);
        assert.match(first, new RegExp(`[${MARKS}]`));
        await page.close();
    });

    test('a page in another language is left alone, unless its text is selected', async () => {
        const page = await openHtml('<p>די קינדער האָט געזאָגט און דער טאטע איז געקומען מיט דעם וואגן פון שטאט</p>');
        await invokeOn(page);
        await page.waitForFunction(() => /Yiddish/.test(document.getElementById('__nekudot-toast')?.textContent), {timeout: 10000});
        assert.equal(await page.evaluate(() => document.querySelector('p').textContent), 'די קינדער האָט געזאָגט און דער טאטע איז געקומען מיט דעם וואגן פון שטאט');
        await selectAll(page);
        await runOn(page);
        assert.match(await page.evaluate(() => document.querySelector('p').textContent), new RegExp(`[${MARKS}]`));
        await page.close();
    });

    test('where extensions cannot run, the paste page opens and says why', async () => {
        const tab = await browser.newPage();
        await tab.goto('chrome://version/');
        for (const [text, expected] of [['', ''], [SENTENCE, SENTENCE]]) {
            await tab.bringToFront();
            const opened = browser.waitForTarget(
                // the tab itself has the same URL, and no page yet
                t => t.type() === 'page' && t.url().includes('paste.html'), {timeout: 10000});
            await sw.evaluate(async (selected) => {
                const [active] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
                await globalThis.__nekudotInvoke(active, 'content.js', selected);
            }, text);
            const paste = await (await opened).page();
            await paste.waitForFunction(v => document.getElementById('input')?.value === v
                && !document.getElementById('notice').hidden, {timeout: 10000}, expected);
            // handed-over text is processed right away
            if (text) await paste.waitForFunction(m => new RegExp(m).test(document.getElementById('output').value),
                {timeout: 15000}, `[${MARKS}]`);
            await paste.close();
        }
        // Remove has nothing to undo there, so it opens nothing.
        await tab.bringToFront();
        await sw.evaluate(async () => {
            const [active] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
            await globalThis.__nekudotInvoke(active, 'content_undo.js');
        });
        assert.ok(!browser.targets().some(t => t.url().includes('paste.html')));
        await tab.close();
    });

    test('a model that fails to load reports an error, and the next use recovers', async () => {
        // Inference runs in ORT's proxy worker, so a load failure has to cross
        // worker, offscreen document and service worker; losing it on the way
        // would leave the page waiting forever.
        const model = join(extDir, 'model', 'nekudot.onnx');
        const page = await browser.newPage();
        /** Run the paste page once; resolves when it finishes, rejects if it hangs. */
        const run = async () => {
            await page.evaluate((text) => {
                document.getElementById('input').value = text;
                document.getElementById('run').click();
            }, 'שלום לכולם');
            await page.waitForFunction(() => !document.getElementById('run').disabled, {timeout: 30000});
            return page.evaluate(() => ({
                status: document.getElementById('status').textContent,
                output: document.getElementById('output').value,
            }));
        };
        try {
            await page.goto(sw.url().replace('background.js', 'paste.html'));
            await sw.evaluate(() => globalThis.__nekudotCloseOffscreen());
            await rename(model, `${model}.away`);
            try {
                const failed = await run();
                assert.match(failed.status, /^Failed: /, 'the failure must be shown');
                assert.equal(failed.output, '');
            } finally {
                await rename(`${model}.away`, model);
            }
            const recovered = await run();
            assert.equal(recovered.status, '');
            assert.match(recovered.output, /[\u05B0-\u05BC]/, 'the failed load must not be remembered');
        } finally {
            await page.close();
        }
    });

    test('the paste page stays responsive while a long text is processed', async () => {
        // Regression: extension pages share one main thread, so inference on the
        // offscreen document's own thread froze the paste page for the whole run.
        // A 50 ms heartbeat on the page measures the longest stall.
        await sw.evaluate(() => globalThis.__nekudotEnsureModel()); // model load is not what we time
        const page = await browser.newPage();
        try {
            await page.goto(sw.url().replace('background.js', 'paste.html'));
            const {totalMs, stallMs, output} = await page.evaluate(async (text) => {
                let last = performance.now(), stallMs = 0;
                const beat = () => {
                    const now = performance.now();
                    stallMs = Math.max(stallMs, now - last);
                    last = now;
                };
                const timer = setInterval(beat, 50);
                document.getElementById('input').value = text;
                const run = document.getElementById('run');
                const t0 = performance.now();
                run.click();
                while (run.disabled && performance.now() - t0 < 60000)
                    await new Promise(r => setTimeout(r, 50));
                beat();
                clearInterval(timer);
                return {totalMs: performance.now() - t0, stallMs, output: document.getElementById('output').value};
            }, 'הילד הלך לבית הספר בבוקר. '.repeat(1000));
            console.log(`# paste page: ${Math.round(totalMs)}ms run, longest stall ${Math.round(stallMs)}ms`);
            assert.match(output, /[\u05B0-\u05BC]/, 'the pasted text must be diacritized');
            assert.ok(totalMs > 500, `test setup: run too short to judge (${totalMs}ms)`);
            assert.ok(stallMs < totalMs / 3, `page froze for ${stallMs}ms of a ${totalMs}ms run`);
        } finally {
            await page.close();
        }
    });
});
