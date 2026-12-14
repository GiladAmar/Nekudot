// Turn a staged copy of the Chrome dist/ into a Firefox-ready package.
//
//   node scripts/firefox_build.mjs <staged-dir>   # e.g. dist-firefox
//
// The source manifest.json and the parcel-built assets are shared with the
// Chrome build; only the Firefox-specific deltas are applied here, in the
// staging directory, so the Chrome dist/ is never touched:
//
//   1. Manifest: service worker -> event page, gecko add-on id + data-collection
//      declaration, and a shorter name (AMO caps "name" at 45 chars).
//   2. Store links: the shipped "rate / review" links point at the Chrome Web
//      Store. Rewrite them (and the visible "Chrome Web Store" wording) to the
//      Firefox Add-ons (AMO) listing.
//
// NOTE: AMO_SLUG must match the URL slug of the actual AMO listing once it is
// created. "nekudot" is the natural guess; if AMO assigns a different slug at
// submission, change it here and re-run `make firefox`.
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const dir = process.argv[2];
if (!dir) {
    console.error('usage: node scripts/firefox_build.mjs <staged-dir>');
    process.exit(1);
}

const AMO_SLUG = 'nekudot';
const CHROME_REVIEW_URL =
    'https://chromewebstore.google.com/detail/nekudot/lifcgpfijhjloceldomdfbkjghkdnenk/reviews';
const AMO_REVIEW_URL =
    `https://addons.mozilla.org/firefox/addon/${AMO_SLUG}/reviews/`;

// --- 1. manifest ---------------------------------------------------------
const manifestPath = join(dir, 'manifest.json');
const m = JSON.parse(readFileSync(manifestPath, 'utf8'));

// service worker -> event page (Firefox MV3 has no background.service_worker).
// The parcel-built background.js is self-contained, so it loads as a classic
// background script — no "type":"module" needed.
delete m.background.service_worker;
m.background.scripts = ['background.js'];

// AMO hard-caps "name" at 45 chars (Chrome allows more). Keep the keywords.
if (m.name.length > 45) m.name = 'Nekudot — Hebrew Nikud on any page';

// Firefox needs a stable add-on id. The real feature floor is low (MV3 event
// pages 109+, scripting.executeScript(func) 101+, wasm CSP 102+), but
// data_collection_permissions — expected on all new AMO submissions — only
// landed in Firefox 140 (Android 142), so the floor is set at 142 to keep that
// declaration honoured on both. Nekudot runs entirely on-device and sends
// nothing, so it declares "none".
m.browser_specific_settings = {
    gecko: {
        id: 'nekudot@giladamar',
        strict_min_version: '142.0',
        data_collection_permissions: {required: ['none']},
    },
};

writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');

// --- 2. store links ------------------------------------------------------
// Rewrite the shipped review links (and wording) from Chrome Web Store to AMO.
// Operates on the built files as text: parcel keeps string literals verbatim,
// so the exact URL and phrase survive into the bundle.
function rewrite(file, replacements) {
    const path = join(dir, file);
    let text = readFileSync(path, 'utf8');
    let changed = 0;
    for (const [from, to] of replacements) {
        const before = text;
        text = text.split(from).join(to);
        if (text !== before) changed++;
    }
    writeFileSync(path, text);
    return changed;
}

const links = [[CHROME_REVIEW_URL, AMO_REVIEW_URL]];
const bg = rewrite('background.js', links);
const paste = rewrite('paste.html',
    [...links, ['Chrome Web Store', 'Firefox Add-ons']]);

// Guard against silent drift: if the source stops shipping these strings (or
// they get minified differently), fail loudly rather than publish stale links.
if (bg === 0) throw new Error('background.js: Chrome review URL not found');
if (paste < 2) throw new Error('paste.html: expected URL + wording rewrites');

console.log(`Firefox build ready in ${dir}/ (manifest + store links rewritten)`);
