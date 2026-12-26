// Inference host: an offscreen document, not the service worker.
//
// Why here and not in background.js:
//  * Threads. A service worker has no Worker API, so WASM there is
//    single-threaded. This page is cross-origin isolated (manifest COOP/COEP),
//    so onnxruntime-web gets SharedArrayBuffer and a thread pool. A 5k-char
//    page runs 3.4x faster on 4 threads than on 1.
//  * Lifetime. Chrome stops an idle service worker after ~30 s, so the model
//    would be reloaded on almost every use. This document keeps the session
//    warm and closes itself after IDLE_CLOSE_MS without requests, which frees
//    its memory.
//
// Protocol: background.js relays each content-script request over a port
// named 'nekudot-infer': {type:'diacritize', segments:[{id,text,gap}]} in, then
// {type:'result', id, text}* and {type:'done'} | {type:'fatal', reason} out.
// Unbundled on purpose: the build copies onnxruntime-web's WASM build to
// dist/ort/, where it finds its glue, binary and thread-worker script beside
// itself. (A bundler would inline the 15 MB binary a second time and break the
// worker's self-URL.) This file only runs from dist/.
import * as ort from './ort/ort.wasm.min.mjs';
import {diacritize_batch, chunkSegments, ortPredictor} from './text_encoding.mjs';

const IDLE_CLOSE_MS = 5 * 60 * 1000;

/** Thread count: up to 4 (gains flatten after 4 on this model), never more than the cores. */
const THREADS = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1));

// Without cross-origin isolation there is no SharedArrayBuffer, so ask for 1
// thread outright rather than let ORT warn and fall back.
ort.env.wasm.numThreads = crossOriginIsolated ? THREADS : 1;
// Run the session in a worker. Extension pages share one main thread, so
// inference on this one would freeze the paste page for the whole run.
ort.env.wasm.proxy = true;

/** Load the session and warm it once, so the first real request skips kernel setup. */
async function loadModel() {
    const t0 = performance.now();
    const session = await ort.InferenceSession.create(chrome.runtime.getURL('model/nekudot.onnx'), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
    });
    const predict = ortPredictor(ort, session);
    await diacritize_batch(predict, ['א']);
    status.loadMs = Math.round(performance.now() - t0);
    return predict;
}

/** Observability for e2e tests and debugging (answered via 'nekudot-status'). */
const status = {ready: false, threads: ort.env.wasm.numThreads, isolated: crossOriginIsolated, loadMs: null, error: null};

let modelPromise = null;
/**
 * The model, loading it on first use. A failed load is not cached: the next
 * request retries, so one transient failure (memory pressure, an interrupted
 * read) can't break every later request. The document also asks the service
 * worker to replace it, in case the WASM runtime itself is left unusable.
 */
function getModel() {
    if (!modelPromise) {
        const attempt = loadModel();
        modelPromise = attempt;
        attempt.then(() => {
            status.ready = true;
            status.error = null;
        }, (e) => {
            status.error = String((e && e.message) || e);
            if (modelPromise === attempt) modelPromise = null;
            chrome.runtime.sendMessage({type: 'nekudot-offscreen-broken'}).catch(() => {});
        });
    }
    return modelPromise;
}

// Start loading immediately: this document is only created when inference is about to be needed.
getModel().catch(() => {});

let idleTimer = null;
let active = 0;
/** (Re)arm the idle timer; when it fires with no request in flight, ask the SW to close us. */
function touch() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        if (active === 0) chrome.runtime.sendMessage({type: 'nekudot-offscreen-idle'}).catch(() => {});
    }, IDLE_CLOSE_MS);
}
touch();

/** Post if the port is still open; false once the requester has gone away. */
function post(port, message) {
    try {
        port.postMessage(message);
        return true;
    } catch (e) {
        return false;
    }
}

/** Diacritize segments chunk by chunk, streaming each result back as soon as it exists. */
async function handleRequest(port, segments) {
    active++;
    try {
        let predict;
        try {
            predict = await getModel();
        } catch (e) {
            console.error('Nekudot: model failed to load', e);
            post(port, {type: 'fatal', reason: 'model failed to load'});
            return;
        }
        try {
            for (const chunk of chunkSegments(segments)) {
                const results = await diacritize_batch(predict, chunk.map(s => s.text), chunk.map(s => s.gap));
                for (let j = 0; j < chunk.length; j++)
                    if (!post(port, {type: 'result', id: chunk[j].id, text: results[j]}))
                        return; // requester gone (tab closed/navigated): stop work
            }
            post(port, {type: 'done'});
        } catch (e) {
            console.error('Nekudot: diacritization failed', e);
            post(port, {type: 'fatal', reason: String((e && e.message) || e)});
        }
    } finally {
        active--;
        touch();
    }
}

chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'nekudot-infer') return;
    port.onMessage.addListener((msg) => {
        if (msg && msg.type === 'diacritize' && Array.isArray(msg.segments))
            handleRequest(port, msg.segments);
    });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return false;
    // Readiness probe from the service worker: answering at all means our listeners are registered.
    if (msg.type === 'nekudot-ping') {
        sendResponse(true);
        return false;
    }
    if (msg.type !== 'nekudot-status') return false;
    touch();
    // Resolve once loading has settled, so callers can await readiness.
    getModel().then(() => sendResponse(status), () => sendResponse(status));
    return true; // async response
});
