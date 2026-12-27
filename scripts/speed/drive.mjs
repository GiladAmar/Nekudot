/**
 * Drive the speed harness: one fresh headless Chromium per configuration, served
 * cross-origin isolated (COOP/COEP) so WASM threads are available.
 * Measures load, first inference, warm p50/p95, CPU-seconds (all browser processes,
 * via CDP SystemInfo) and the renderer's peak RSS (/proc VmHWM).
 * Build first: node scripts/speed/build.mjs. sample.json holds the undotted {paragraph, page} text.
 * Usage: NEKUDOT_RESEARCH=.research node scripts/speed/drive.mjs '<cfg json>' ...   e.g. '{"kind":"ort","model":"nakv1.int8_all.onnx","threads":4}'
 */
import http from 'node:http';
import {createReadStream, existsSync, statSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve, sep} from 'node:path';
const {chromium} = createRequire(import.meta.url)('playwright'); // npm i --no-save playwright (or a global install)

// S: research assets from scripts/dev/fetch_research_assets.sh (models/, onnx/).
const S = process.env.NEKUDOT_RESEARCH || '.research';
const REPO = new URL('../..', import.meta.url).pathname;
const routes = [
    ['/ort/', `${REPO}node_modules/onnxruntime-web/dist/`],
    ['/m/dicta.onnx', `${S}/models/dicta/dicta-1.0.int8.onnx`],
    ['/m/tokenizer.json', `${S}/models/dicta/tokenizer.json`],
    ['/m/', `${S}/onnx/`],
    ['/', `${REPO}scripts/speed/`],
];
const types = {js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm', json: 'application/json', html: 'text/html'};
http.createServer((req, res) => {
    let path;
    try { path = decodeURIComponent(req.url.split('?')[0]); } catch { res.writeHead(400); return res.end(); }
    if (path === '/') path = '/index.html';
    const [pre, dir] = routes.find(([p]) => path.startsWith(p));
    // Resolve, then refuse anything that escapes the route's directory (`..`, encoded or not).
    const file = dir.endsWith('/') ? resolve(dir, '.' + sep + path.slice(pre.length)) : resolve(dir);
    if (dir.endsWith('/') && !file.startsWith(resolve(dir) + sep)) { res.writeHead(403); return res.end(); }
    if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, {'Content-Type': types[file.split('.').pop()] || 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store'});
    createReadStream(file).pipe(res);
}).listen(8765, '127.0.0.1'); // loopback only: never serve this machine's files to the network

/** Percentile of a numeric list (nearest-rank). */
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p / 100 * s.length) - 1)]; };

for (const arg of process.argv.slice(2)) {
    const cfg = JSON.parse(arg);
    const browser = await chromium.launch();
    const cdp = await browser.newBrowserCDPSession();
    /** Total CPU seconds across browser processes, and the renderer pids. */
    const procs = async () => {
        const {processInfo} = await cdp.send('SystemInfo.getProcessInfo');
        return {cpu: processInfo.reduce((a, p) => a + p.cpuTime, 0), renderers: processInfo.filter(p => p.type === 'renderer').map(p => p.id)};
    };
    const page = await browser.newPage();
    page.on('console', m => m.type() === 'error' && console.error('  console:', m.text().slice(0, 200)));
    page.on('pageerror', e => console.error('  pageerror:', e.message.slice(0, 300)));
    await page.goto('http://localhost:8765/');
    await page.waitForFunction(() => window.harnessReady);
    const p0 = await procs();
    const t0 = Date.now();
    const loaded = await page.evaluate(c => window.harness.load(c), cfg);
    const coldWallMs = Date.now() - t0;
    const out = {cfg, ...loaded, coldWallMs};
    const slow = cfg.kind === 'dicta';
    for (const [key, reps] of [['paragraph', slow ? 6 : 30], ['page', slow ? 3 : 8]]) {
        const a = await procs();
        const {chars, ms} = await page.evaluate(([k, r]) => window.harness.bench(k, r), [key, reps]);
        const b = await procs();
        const total = ms.reduce((x, y) => x + y, 0);
        out[key] = {chars, p50: Math.round(pct(ms, 50)), p95: Math.round(pct(ms, 95)),
            cps: Math.round(chars * ms.length / total * 1000),
            cpuMsPer1kChars: Math.round((b.cpu - a.cpu) * 1000 / (chars * ms.length / 1000))};
    }
    out.jsMemMB = Math.round((await page.evaluate(() => window.harness.memory())) / 1e6);
    const {renderers} = await procs();
    out.peakRssMB = Math.max(...renderers.map(pid => {
        try { return Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024; } catch { return 0; }
    })) | 0;
    console.log(JSON.stringify(out));
    await browser.close();
}
process.exit(0);
