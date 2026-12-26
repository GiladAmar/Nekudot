import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(join(repoRoot, 'manifest.json'), 'utf8'));

describe('manifest', () => {
    test('is manifest v3 with a service worker', () => {
        assert.equal(manifest.manifest_version, 3);
        assert.equal(manifest.background.service_worker, 'background.js');
    });

    test('content script is injected on demand only, not on every page', () => {
        assert.equal(manifest.content_scripts, undefined,
            'always-on content_scripts waste memory on every tab and run against an empty selection');
    });

    test('model files are not web-accessible (fingerprinting surface)', () => {
        assert.equal(manifest.web_accessible_resources, undefined,
            'only the extension itself fetches model/*; exposing it lets sites detect the extension');
    });

    test('every permission has a Chrome Web Store justification', async () => {
        // The store rejects an update that adds a permission without one.
        const text = await readFile(join(repoRoot, 'store_assets/permission-justifications.txt'), 'utf8');
        for (const perm of manifest.permissions)
            assert.match(text, new RegExp(`^${perm}\\n-+\\n`, 'm'), `no justification for "${perm}"`);
    });

    test('third-party licences ship next to the code and weights they cover', async () => {
        // MIT requires the notice to accompany redistributed copies.
        const pkg = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
        for (const f of ['licenses/LICENSE-Nakdimon.txt', 'licenses/LICENSE-onnxruntime.txt']) {
            assert.match(await readFile(join(repoRoot, f), 'utf8'), /Permission is hereby granted/);
            assert.ok(pkg.scripts.copy.includes(f), `${f} must be copied into dist/`);
        }
    });

    test('permissions stay minimal', () => {
        // offscreen: hosts the model with threaded WASM (no install warning)
        assert.deepEqual([...manifest.permissions].sort(),
            ['activeTab', 'contextMenus', 'offscreen', 'scripting']);
    });

    test('extension pages are cross-origin isolated (SharedArrayBuffer for WASM threads)', () => {
        assert.equal(manifest.cross_origin_embedder_policy?.value, 'require-corp');
        assert.equal(manifest.cross_origin_opener_policy?.value, 'same-origin');
    });

    test('minimum Chrome is 116, not the offscreen API\'s 109', () => {
        // Checked on a real Chromium 109.0.5414 build: createDocument rejects
        // reasons ['WORKERS'] there ("Value must be one of AUDIO_PLAYBACK,
        // BLOBS, ..."), so 109 would install and then never load the model.
        // 116 is the first version known to work (it also has getContexts);
        // lower it only after testing that version for real.
        assert.equal(manifest.minimum_chrome_version, '116');
    });

    test('keyboard command is declared', () => {
        assert.ok(manifest.commands['add-nekudot'].suggested_key.default);
    });

    test('CSP allows WebAssembly for onnxruntime-web', () => {
        assert.match(manifest.content_security_policy.extension_pages,
            /'wasm-unsafe-eval'/);
    });
});
