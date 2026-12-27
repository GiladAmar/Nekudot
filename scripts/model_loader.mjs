// Load the extension's ONNX model in Node (tests, benchmarks, evaluation).
// Uses onnxruntime-web, the same runtime and WASM binary the extension ships,
// so Node results are the extension's results, not a native-runtime proxy.
import {readFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as ort from 'onnxruntime-web';
import {ortPredictor} from '../text_encoding.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Default model path: the file the extension ships. */
const MODEL_PATH = join(repoRoot, 'model', 'nekudot.onnx');

/**
 * Create an onnxruntime-web session for a Nekudot ONNX model.
 * @param {string} [path]  .onnx file (default: model/nekudot.onnx)
 * @param {{threads?: number}} [opts]  WASM threads (default 1: deterministic, test-friendly)
 * @returns {Promise<object>} ort.InferenceSession
 */
async function loadSession(path = MODEL_PATH, {threads = 1} = {}) {
    ort.env.wasm.numThreads = threads;
    return ort.InferenceSession.create(await readFile(path), {graphOptimizationLevel: 'all'});
}

/**
 * Load a model and wrap it as a text_encoding Predictor.
 * @param {string} [path]
 * @param {{threads?: number}} [opts]
 * @returns {Promise<import('../text_encoding.mjs').Predictor>}
 */
async function loadPredictor(path = MODEL_PATH, opts = {}) {
    return ortPredictor(ort, await loadSession(path, opts));
}

export {loadSession, loadPredictor, MODEL_PATH};
