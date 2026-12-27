// The built package holds exactly the files the extension needs. Whatever is in
// dist/ is downloaded by every user, so anything extra (a source map, a second
// model, a test file, an unused icon) must be a deliberate addition here.
//
// Prereq: `npm run build`. Run with: npm run test:e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, existsSync} from 'node:fs';
import {join, dirname, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const EXPECTED = [
    'background.js',
    'content.js',
    'content_page.js',
    'content_undo.js',
    'images/aleph_128.png',
    'images/aleph_16.png',
    'images/aleph_32.png',
    'images/aleph_48.png',
    'manifest.json',
    'model/LICENSE-Nakdimon.txt',
    'model/nekudot.onnx',
    'offscreen.html',
    'offscreen.js',
    'ort/LICENSE-onnxruntime.txt',
    'ort/ort-wasm-simd-threaded.mjs',
    'ort/ort-wasm-simd-threaded.wasm',
    'ort/ort.wasm.min.mjs',
    'paste.html',
    'paste.js',
    'text_encoding.mjs',
];

/**
 * Every file under a directory, as sorted '/'-separated relative paths.
 * @param {string} dir
 * @returns {string[]}
 */
function filesIn(dir) {
    return readdirSync(dir, {recursive: true, withFileTypes: true})
        .filter(entry => !entry.isDirectory() && entry.name !== '.DS_Store') // `make zip` drops .DS_Store
        .map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
        // Parcel puts a content hash in the name: paste.41da58e5.js
        .map(file => file.replace(/^paste\.[0-9a-f]+\.js$/, 'paste.js'))
        .sort();
}

test('the package contains the needed files and nothing else', {
    skip: !existsSync(DIST) && !process.env.CI && 'dist missing — run `npm run build`',
}, () => {
    assert.deepEqual(filesIn(DIST), [...EXPECTED].sort());
});
