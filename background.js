// The model runs in an offscreen document (offscreen.js), not here: a service
// worker has no Worker API (so no WASM threads) and Chrome stops it after ~30 s
// idle, which would force a model reload on almost every use. This worker
// routes UI events and relays each content-script request to that document.

const OFFSCREEN_URL = 'offscreen.html';
let creating = null; // in-flight createDocument promise (concurrent callers share it)

/** Whether the offscreen inference document currently exists. */
async function hasOffscreen() {
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
    });
    return contexts.length > 0;
}

/** Create the offscreen document if needed. Creating it starts the model load (it prefetches). */
async function ensureOffscreen() {
    if (await hasOffscreen()) return;
    if (!creating) {
        creating = chrome.offscreen.createDocument({
            url: OFFSCREEN_URL,
            reasons: ['WORKERS'],
            justification: 'Runs the on-device niqqud model with multi-threaded WebAssembly.',
        }).finally(() => { creating = null; });
    }
    await creating;
}

/** Prefetch: start loading the model while the content script collects text. */
function getModel() {
    ensureOffscreen().catch(e => console.warn('Nekudot: offscreen document unavailable', e));
}

// observability (e2e tests): ensure the model is loaded; resolves to the
// offscreen document's status {ready, threads, isolated, loadMs, error}.
globalThis.__nekudotEnsureModel = async () => {
    await ensureOffscreen();
    return chrome.runtime.sendMessage({type: 'nekudot-status'});
};

// The offscreen document asks to be closed after a few idle minutes (frees its memory).
chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'nekudot-offscreen-idle')
        chrome.offscreen.closeDocument().catch(() => {});
});

// Probe every frame for a live selection (in the DOM or inside a focused
// input/textarea), then inject `file` into exactly the frames that have
// one — or into the top frame alone (whole-page mode) when none does.
// The entry files self-select their behavior from the frame's state.
async function invoke(tab, file) {
    if (!tab || tab.id === undefined) return;
    if (file === 'content.js')
        getModel(); // prefetch: load overlaps with text collection
    try {
        const probes = await chrome.scripting.executeScript({
            target: {tabId: tab.id, allFrames: true},
            // NOTE: executeScript serializes this function, so it cannot
            // import. It must mirror the "usable selection" definition in
            // content_runtime.mjs (scopedTextNodes + activeEditable) — if
            // either changes, change both, or the router will inject
            // content.js into frames whose entry point then does nothing.
            func: () => {
                const s = window.getSelection();
                if (s && s.rangeCount > 0 && !s.getRangeAt(0).collapsed) return true;
                const el = document.activeElement;
                if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
                    try {
                        return el.selectionStart != null && el.selectionStart !== el.selectionEnd;
                    } catch (e) { /* unsupported input type */ }
                }
                return false;
            },
        });
        const frameIds = probes.filter(p => p && p.result).map(p => p.frameId);
        const target = frameIds.length > 0
            ? {tabId: tab.id, frameIds}
            // no selection anywhere: whole-page mode in every reachable frame,
            // matching the explicit whole-page menu (and letting no-selection
            // Remove nikud restore iframe work)
            : {tabId: tab.id, allFrames: true};
        if (file === 'content.js') {
            // Probe and injection are two round trips; the selection can
            // collapse in between (page script, stray click). Tell the entry
            // point whether this was a selection request, so it reports the
            // lost selection instead of silently rewriting the whole frame.
            // Written unconditionally (not only when true) so a value left
            // behind by an earlier run can never be read as current.
            await chrome.scripting.executeScript({
                target,
                func: (selectionOnly) => { window.__nekudotSelectionOnly = selectionOnly; },
                args: [frameIds.length > 0],
            });
        }
        await chrome.scripting.executeScript({target, files: [file]});
    } catch (e) {
        console.warn('Nekudot: cannot run on this page', e);
    }
}

chrome.action.onClicked.addListener(tab => invoke(tab, 'content.js'));

// observability (e2e tests): drive the real routing rather than a copy
globalThis.__nekudotInvoke = invoke;
globalThis.__nekudotInvokeWholePage = (tab) => invokeWholePage(tab);

chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
        // English-first labels: the audience is Hebrew learners.
        chrome.contextMenus.create({
            id: 'nekudot-selection',
            title: 'Add nikud (הוסף ניקוד)',
            contexts: ['selection'],
        });
        chrome.contextMenus.create({
            id: 'nekudot-page',
            title: 'Add nikud to the whole page',
            contexts: ['page'],
        });
        chrome.contextMenus.create({
            id: 'nekudot-remove',
            title: 'Remove nikud (הסר ניקוד)',
            contexts: ['selection', 'page'],
        });
        chrome.contextMenus.create({
            id: 'nekudot-paste-page',
            title: 'Open paste page (works in Google Docs etc.)',
            contexts: ['action'],
        });
        chrome.contextMenus.create({
            id: 'nekudot-rate',
            title: 'Rate Nekudot ⭐ (write a review)',
            contexts: ['action'],
        });
        chrome.contextMenus.create({
            id: 'nekudot-github',
            title: 'View source on GitHub',
            contexts: ['action'],
        });
    });
});

// Links opened from the toolbar-icon menu.
const REVIEW_URL = 'https://chromewebstore.google.com/detail/nekudot/lifcgpfijhjloceldomdfbkjghkdnenk/reviews';
const REPO_URL = 'https://github.com/GiladAmar/Nekudot';

// Explicit whole-page request: no selection probe — a stray surviving
// selection anywhere in the tab must not narrow the scope the user asked for.
async function invokeWholePage(tab) {
    if (!tab || tab.id === undefined) return;
    getModel(); // prefetch
    try {
        await chrome.scripting.executeScript({
            target: {tabId: tab.id, allFrames: true},
            files: ['content_page.js'],
        });
    } catch (e) {
        console.warn('Nekudot: cannot run on this page', e);
    }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'nekudot-remove')
        invoke(tab, 'content_undo.js');
    else if (info.menuItemId === 'nekudot-page')
        invokeWholePage(tab);
    else if (info.menuItemId === 'nekudot-paste-page')
        chrome.tabs.create({url: chrome.runtime.getURL('paste.html')});
    else if (info.menuItemId === 'nekudot-rate')
        chrome.tabs.create({url: REVIEW_URL});
    else if (info.menuItemId === 'nekudot-github')
        chrome.tabs.create({url: REPO_URL});
    else
        invoke(tab, 'content.js');
});

chrome.commands.onCommand.addListener(async (command, tab) => {
    if (command !== 'add-nekudot') return;
    // the tab argument only exists on newer Chrome; fall back to a query
    if (!tab)
        [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    invoke(tab, 'content.js');
});

/** Post if the port is still open; false once it has gone away. */
function post(port, message) {
    try {
        port.postMessage(message);
        return true;
    } catch (e) {
        return false; // port gone (tab navigated or closed) — stop quietly
    }
}

/** Relay one request: content script <-> offscreen inference document. */
async function relay(port, msg) {
    try {
        await ensureOffscreen();
    } catch (e) {
        console.error('Nekudot: cannot start the model', e);
        post(port, {type: 'fatal', reason: 'model failed to load'});
        return;
    }
    const worker = chrome.runtime.connect({name: 'nekudot-infer'});
    let finished = false;
    worker.onMessage.addListener((m) => {
        if (m.type === 'done' || m.type === 'fatal') finished = true;
        if (!post(port, m) || finished) worker.disconnect();
    });
    worker.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; // e.g. the document closed mid-request
        if (!finished) post(port, {type: 'fatal', reason: 'inference stopped unexpectedly'});
    });
    // requester gone (tab closed/navigated): cancel the inference side too
    port.onDisconnect.addListener(() => { try { worker.disconnect(); } catch (e) { /* gone */ } });
    worker.postMessage(msg);
}

chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'nekudot') return;
    port.onMessage.addListener((msg) => {
        if (msg && msg.type === 'diacritize' && Array.isArray(msg.segments))
            relay(port, msg);
    });
});
