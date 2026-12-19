// Scratch paths below (S, nodePaths) point at locally downloaded models/packages; adjust before running.
/**
 * Serve the harness cross-origin-isolated (COOP/COEP, needed for WASM threads)
 * and run each configuration in a fresh headless-Chromium page.
 * Usage: node drive.mjs '<cfg query>' ['<cfg query>' ...]
 */
import http from 'node:http';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire('/tmp/claude-0/s/168830946496/scratchpad/runner/');
const {chromium} = require('playwright');

const S = '/tmp/claude-0/s/168830946496/scratchpad';
/** URL prefix -> directory or file on disk. */
const routes = [
    ['/tfwasm/', '/home/user/Nekudot/node_modules/@tensorflow/tfjs-backend-wasm/dist/'],
    ['/ort/', `${S}/runner/node_modules/onnxruntime-web/dist/`],
    ['/m/cur/', '/home/user/Nekudot/model/'],
    ['/m/nakv1/', `${S}/models/nakv1_tfjs/`],
    ['/m/NakdimonV1.onnx', `${S}/dl/nakdimon/spec/fixtures/NakdimonV1.onnx`],
    ['/m/dicta.onnx', `${S}/models/dicta/dicta-1.0.int8.onnx`],
    ['/m/tokenizer.json', `${S}/models/dicta/tokenizer.json`],
    ['/', `${S}/browser/`],
];
const types = {js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm', json: 'application/json', html: 'text/html'};

const server = http.createServer((req, res) => {
    let path = decodeURIComponent(req.url.split('?')[0]);
    if (path === '/') path = '/index.html';
    const [pre, dir] = routes.find(([p]) => path.startsWith(p));
    const file = dir.endsWith('/') ? dir + path.slice(pre.length) : dir;
    if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, {'Content-Type': types[file.split('.').pop()] || 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin'});
    createReadStream(file).pipe(res);
}).listen(8765);

const browser = await chromium.launch();
for (const cfg of process.argv.slice(2)) {
    const page = await browser.newPage();
    page.on('console', m => m.type() === 'error' && console.error('  console:', m.text().slice(0, 200)));
    await page.goto(`http://localhost:8765/?${cfg}`);
    await page.waitForFunction(() => window.__result, null, {timeout: 900_000, polling: 500});
    console.log(JSON.stringify({q: cfg, ...(await page.evaluate(() => window.__result))}));
    await page.close();
}
await browser.close();
server.close();
