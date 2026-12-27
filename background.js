// The model runs in an offscreen document (offscreen.js), not here: a service
// worker has no Worker API (so no WASM threads) and Chrome stops it after ~30 s
// idle, which would force a model reload on almost every use. This worker
// routes UI events and relays each content-script request to that document.

const OFFSCREEN_URL = 'offscreen.html';
let creating = null; // in-flight createDocument promise (concurrent callers share it)
let closing = null;  // in-flight closeDocument promise (creation waits for it)
let inflight = 0;    // relays currently using the document (it is never closed under one)
let closeWhenIdle = false; // a close was requested while relays were running
let attached = 0;    // relays connected to the document (it may be busy, not dead)

/**
 * Whether the offscreen inference document currently exists. Defensive: if
 * chrome.runtime.getContexts is missing (it arrived in Chrome 116, the
 * manifest minimum), report "no" and let openOffscreen treat
 * createDocument's "single offscreen document" error as "it already exists".
 * The ping in ensureOffscreen then decides readiness. (Going below 116 is not
 * just this: Chrome 109 also rejects the WORKERS reason; see manifest test.)
 */
async function hasOffscreen() {
    if (!chrome.runtime.getContexts) return false;
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
    });
    return contexts.length > 0;
}

let generation = 0;   // bumped on each createDocument, so a stale "replace" can't close a fresh document

/** Create the offscreen document unless it (or a creation of it) exists. */
async function openOffscreen() {
    if (closing) await closing;
    if (!creating && !(await hasOffscreen()) && !creating) {
        creating = chrome.offscreen.createDocument({
            url: OFFSCREEN_URL,
            reasons: ['WORKERS'],
            justification: 'Runs the on-device niqqud model with multi-threaded WebAssembly.',
        }).then(() => { generation++; }, (e) => {
            // Lost a creation race (e.g. against an earlier service-worker
            // instance): the document exists, which is what we wanted.
            if (!/single offscreen document/i.test(String(e && e.message))) throw e;
        }).finally(() => { creating = null; });
    }
    if (creating) await creating;
}

/**
 * Create the offscreen document if needed, and resolve only once it is ready to
 * take requests. Creating it starts the model load (the document prefetches).
 *
 * The in-flight `creating` promise is checked before and after the async
 * existence check: getContexts can list the document before its script has run,
 * so "exists" alone does not mean "ready". The ping covers any remaining
 * window, such as a document a previous service-worker instance created.
 *
 * A document that exists but never answers (its script failed to load, or it
 * was left half torn down) would otherwise fail every request until the browser
 * restarts, so it is replaced once before giving up. Not while a relay is
 * attached, though: a long model run blocks the document's event loop, so its
 * silence then means busy, not dead.
 */
async function ensureOffscreen() {
    await openOffscreen();
    const seen = generation;
    if (await waitUntilListening()) return;
    // Busy with another relay's run: keep waiting (bounded) rather than fail.
    for (let waited = 0; attached > 0; waited++) {
        if (waited >= 30) throw new Error('offscreen document busy and not answering');
        if (await waitUntilListening()) return;
    }
    if (seen === generation && !closing) {
        console.warn('Nekudot: offscreen document not answering; replacing it');
        closing = chrome.offscreen.closeDocument()
            .catch(() => { /* already gone */ })
            .finally(() => { closing = null; });
    }
    await openOffscreen();
    if (!(await waitUntilListening())) throw new Error('offscreen document did not start');
}

/** Ping the document until its listeners answer; false after ~2 s of silence. */
async function waitUntilListening() {
    for (let i = 0; i < 40; i++) {
        try {
            if (await chrome.runtime.sendMessage({type: 'nekudot-ping'})) return true;
        } catch (e) { /* "Receiving end does not exist": not loaded yet */ }
        await new Promise(r => setTimeout(r, 50));
    }
    return false;
}

/**
 * Close the document now if no relay is using it; otherwise as soon as the last
 * one ends. Never dropped: a dropped idle close would leave the model resident
 * until the next use, since the document re-arms its idle timer only on activity.
 */
function requestClose() {
    if (inflight > 0) {
        closeWhenIdle = true;
        return;
    }
    closeWhenIdle = false;
    closing = chrome.offscreen.closeDocument().catch(() => {}).finally(() => { closing = null; });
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
// observability (e2e tests): the idle-timeout path (deferred while a relay is running).
globalThis.__nekudotIdleClose = () => requestClose();
// observability (e2e tests): close the document, as the idle timeout does.
globalThis.__nekudotCloseOffscreen = async () => {
    requestClose();
    if (closing) await closing;
};

chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    // Idle for a few minutes: close to free memory. Model failed to load:
    // replace the document (a fresh one retries the whole runtime). Either way,
    // only once the requests in flight have finished.
    if (msg.type === 'nekudot-offscreen-idle' || msg.type === 'nekudot-offscreen-broken') requestClose();
});

// Probe every frame for a live selection (in the DOM or inside a focused
// input/textarea), then inject `file` into exactly the frames that have
// one — or into the top frame alone (whole-page mode) when none does.
// The entry files self-select their behavior from the frame's state.
async function invoke(tab, file, selectionText = '') {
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
                // Chrome's PDF viewer: the text is out of reach
                if (document.contentType === 'application/pdf') return 'blocked';
                const shadowOf = el => el.shadowRoot
                    || (el instanceof HTMLElement && chrome.dom && chrome.dom.openOrClosedShadowRoot(el)) || null;
                let s = window.getSelection();
                while (s && s.rangeCount > 0 && s.anchorNode) {
                    if (!s.getRangeAt(0).collapsed) return true;
                    const host = [s.anchorNode, s.anchorNode.childNodes[s.anchorOffset]]
                        .find(n => n && n.nodeType === 1 && shadowOf(n));
                    const inner = host && shadowOf(host).getSelection && shadowOf(host).getSelection();
                    if (!inner || !shadowOf(host).contains(inner.anchorNode)) break;
                    s = inner;
                }
                let el = document.activeElement;
                for (let r; el && (r = shadowOf(el)) && r.activeElement;) el = r.activeElement;
                if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) {
                    try {
                        return el.selectionStart != null && el.selectionStart !== el.selectionEnd;
                    } catch (e) { /* unsupported input type */ }
                }
                return false;
            },
        });
        if (probes.some(p => p && p.frameId === 0 && p.result === 'blocked')) {
            if (file === 'content.js') openPastePage(selectionText, true);
            return;
        }
        const frameIds = probes.filter(p => p && p.result === true).map(p => p.frameId);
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
        if (file === 'content.js' && isBlocked(e)) openPastePage(selectionText, true);
    }
}

/** Whether Chrome refused because extensions may not touch the page at all. */
function isBlocked(e) {
    return /cannot access|cannot be scripted|error page/i.test(String(e && e.message));
}

let pasteText = ''; // text waiting for the paste page that is about to open
/**
 * Open the paste page, where any text can be processed.
 * @param {string} [text]      put in the box and processed right away
 * @param {boolean} [blocked]  explain that the current page is out of reach
 */
function openPastePage(text = '', blocked = false) {
    pasteText = text;
    chrome.tabs.create({url: chrome.runtime.getURL('paste.html') + (blocked ? '#blocked' : '')});
}
// Handed over in a message, not in the URL, which would end up in the history.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !(msg.type === 'nekudot-paste-text')) return false;
    sendResponse(pasteText);
    pasteText = '';
    return false;
});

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
        const [{result: type}] = await chrome.scripting.executeScript({
            target: {tabId: tab.id},
            func: () => document.contentType,
        });
        if (type === 'application/pdf') {
            openPastePage('', true);
            return;
        }
        await chrome.scripting.executeScript({
            target: {tabId: tab.id, allFrames: true},
            files: ['content_page.js'],
        });
    } catch (e) {
        console.warn('Nekudot: cannot run on this page', e);
        if (isBlocked(e)) openPastePage('', true);
    }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'nekudot-remove')
        invoke(tab, 'content_undo.js');
    else if (info.menuItemId === 'nekudot-page')
        invokeWholePage(tab);
    else if (info.menuItemId === 'nekudot-paste-page')
        openPastePage();
    else if (info.menuItemId === 'nekudot-rate')
        chrome.tabs.create({url: REVIEW_URL});
    else if (info.menuItemId === 'nekudot-github')
        chrome.tabs.create({url: REPO_URL});
    else
        invoke(tab, 'content.js', info.selectionText);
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
    inflight++; // counted from the start, so an idle close can't slip in while we connect
    let ended = false;
    let isAttached = false;
    const end = () => {
        if (ended) return;
        ended = true;
        if (isAttached) attached--;
        if (--inflight === 0 && closeWhenIdle) requestClose();
    };
    try {
        await ensureOffscreen();
    } catch (e) {
        console.error('Nekudot: cannot start the model', e);
        post(port, {type: 'fatal', reason: 'model failed to load'});
        end();
        return;
    }
    attached++;
    isAttached = true;
    const worker = chrome.runtime.connect({name: 'nekudot-infer'});
    let finished = false;
    worker.onMessage.addListener((m) => {
        if (m.type === 'done' || m.type === 'fatal') finished = true;
        if (!post(port, m) || finished) {
            worker.disconnect();
            end();
        }
    });
    worker.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; // e.g. the document closed mid-request
        if (!finished) post(port, {type: 'fatal', reason: 'inference stopped unexpectedly'});
        end();
    });
    // requester gone (tab closed/navigated): cancel the inference side too
    port.onDisconnect.addListener(() => {
        try { worker.disconnect(); } catch (e) { /* gone */ }
        end();
    });
    worker.postMessage(msg);
}

chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'nekudot') return;
    port.onMessage.addListener((msg) => {
        if (msg && msg.type === 'diacritize' && Array.isArray(msg.segments))
            relay(port, msg);
    });
});
