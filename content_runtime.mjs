// Shared DOM runtime for the content entry points (selection & whole-page).
import {collectSegments} from './content_lib.mjs';

/**
 * Collect text nodes under root, optionally restricted to a Range, skipping
 * nodes whose text is never rendered (script/style/etc.) — a select-all
 * range can intersect Hebrew-containing JSON-LD, which must not be rewritten.
 *
 * @param {Node} root
 * @param {Range|null} range
 * @returns {Text[]}
 */
function collectTextNodes(root, range = null) {
    const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        {
            acceptNode(node) {
                if (range && !range.intersectsNode(node))
                    return NodeFilter.FILTER_REJECT;
                // script/style: never rendered. option/select/textarea:
                // rewriting their text nodes changes submitted form values.
                if (node.parentElement && node.parentElement.closest('script,style,noscript,template,option,select,textarea'))
                    return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        }
    );

    const nodes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode())
        nodes.push(node);
    return nodes;
}

// Elements that take up room in a line of text without being text.
const REPLACED = 'img,picture,svg,canvas,video,audio,iframe,object,embed,input,math';
// Never rendered, so they do not interrupt the text around them.
const NOT_RENDERED = 'script,style,noscript,template';

/**
 * Build the `gapBetween` function for collectSegments: how two text nodes,
 * consecutive in the document, relate on the rendered page.
 *   ''    the same run of text; a word split by formatting continues
 *   ' '   the same line, but visibly apart (an image, or a clear margin)
 *   null  separate blocks: a paragraph, table cell, list item, line break...
 * @returns {(a: Text, b: Text) => (string|null)}
 */
function makeGapBetween() {
    const styles = new Map(); // element -> its computed style, for this run only
    const styleOf = el => {
        if (!styles.has(el)) styles.set(el, getComputedStyle(el));
        return styles.get(el);
    };
    /** Whether the style sheet adds visible text at one end of `el`. */
    const drawsText = (el, pseudo) => /[^\s"']/.test(
        getComputedStyle(el, pseudo).content.replace(/^(none|normal)$/, ''));
    /** The gap that crossing one edge ('Start', 'End') of `el` adds. */
    const edge = (el, side) => {
        const s = styleOf(el);
        if (s.display === 'contents') return '';
        // Also covers floats, flex items and absolutely positioned elements,
        // which compute to a block-level display.
        if (s.display !== 'inline') return null;
        const room = ['margin', 'border', 'padding'].reduce((sum, box) =>
            sum + (parseFloat(s[`${box}Inline${side}${box === 'border' ? 'Width' : ''}`]) || 0), 0);
        // List items are separate even when laid out in one line, and a divider
        // may exist only in the style sheet (a menu's "·" or "|").
        if (el.tagName === 'LI' || drawsText(el, side === 'Start' ? '::before' : '::after')) return ' ';
        // About the width of a space: a menu's links, not a highlighted word.
        return room > 0.25 * (parseFloat(s.fontSize) || 16) ? ' ' : '';
    };
    return (a, b) => {
        let gap = '';
        /** Add one edge or element; true when it separates the nodes for good. */
        const add = g => {
            if (g === null) return true;
            gap = gap || g;
            return false;
        };
        for (let el = a.parentElement; el && !el.contains(b); el = el.parentElement)
            if (add(edge(el, 'End'))) return null;
        // Everything that starts between the two nodes, in document order.
        const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
            acceptNode: n => n.nodeType === Node.ELEMENT_NODE && n.matches(NOT_RENDERED)
                ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        walker.currentNode = a;
        for (let n = walker.nextNode(); n && n !== b; n = walker.nextNode()) {
            if (n.nodeType !== Node.ELEMENT_NODE) continue;
            if (n.tagName === 'BR' || n.tagName === 'HR') return null;
            if (n.matches(REPLACED)) {
                gap = ' ';
                continue;
            }
            if (add(edge(n, 'Start'))) return null;
            if (!n.contains(b) && add(edge(n, 'End'))) return null;
        }
        return gap;
    };
}

/**
 * The text nodes this invocation should operate on: the current selection's
 * nodes when this frame has one, otherwise the whole page.
 * Returns {nodes, range} — range is null in whole-page mode.
 *
 * NOTE: the "usable selection" definition here (and in activeEditable) must
 * stay in sync with the inline frame-probe function in background.js, which
 * cannot import this module.
 */
function scopedTextNodes() {
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 && !selection.getRangeAt(0).collapsed
        ? selection.getRangeAt(0)
        : null;
    if (range) {
        const root = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
            ? range.commonAncestorContainer.parentElement
            : range.commonAncestorContainer;
        return {nodes: root ? collectTextNodes(root, range) : [], range};
    }
    // document.body is null on SVG/XML documents and some subframes
    return {nodes: document.body ? collectTextNodes(document.body) : [], range: null};
}

function showToast(message) {
    const previous = document.getElementById('__nekudot-toast');
    if (previous) previous.remove();
    const toast = document.createElement('div');
    toast.id = '__nekudot-toast';
    toast.textContent = message;
    toast.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;' +
        'background:#333;color:#fff;padding:10px 16px;border-radius:6px;' +
        'font:14px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35)';
    document.documentElement.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
}

// What this extension has written, so "remove nikud" can restore originals
// and so a failed run can roll back. Each record is
//   {original: <text before we ever touched the target>,
//    written:  <what we last wrote>}
// — a restore only happens while the current text still equals `written`;
// anything the page or user changed since is left alone. WeakMap: detached
// nodes must not be pinned for the page's lifetime. Window-scoped because
// content scripts are re-injected per invocation but share the page's
// isolated world.
function getRegistry() {
    if (!window.__nekudotOriginals)
        window.__nekudotOriginals = new WeakMap();
    return window.__nekudotOriginals;
}

/**
 * The single implementation of the registry contract, shared by the DOM
 * node path and the input/textarea path. Writes `newText` to the target
 * (via read/write closures) and maintains its {original, written} record:
 * - a stale target (current text !== the snapshot taken at request time)
 *   is left alone — user/page changes are never clobbered;
 * - text edited since our last write becomes the new `original`, so
 *   Remove nikud gives back the edited text, not a pre-edit state.
 * Returns a rollback function, or null when nothing was applied.
 */
function applyWithRegistry(target, read, write, snapshot, newText) {
    if (read() !== snapshot) return null;
    const registry = getRegistry();
    let record = registry.get(target);
    if (!record) {
        record = {original: snapshot, written: null};
        registry.set(target, record);
    } else if (record.written !== snapshot) {
        record.original = snapshot;
    }
    write(newText);
    const after = read();
    record.written = after;
    return () => {
        if (read() !== after) return;
        write(snapshot);
        if (record.original === snapshot) registry.delete(target);
        else record.written = snapshot;
    };
}

/**
 * Send segments to the background over a port and apply each result to its
 * node as it arrives. `pending` maps segment id -> {node, prefix, suffix}
 * or {apply: fn} for custom targets (e.g. input/textarea values); a custom
 * apply returns a rollback function, or null when it did not apply.
 *
 * If the run fails part-way (a 'fatal' message, or the service worker dying
 * and disconnecting the port), everything already applied in THIS run is
 * rolled back so the page is never left half-processed.
 *
 * Optional callbacks: onDone() after a successful run; onFail(message)
 * after rollback on failure (default: a toast).
 */
function requestDiacritics(segments, pending, {onDone, onFail} = {}) {
    if (segments.length === 0) return;

    const rollbacks = [];
    let finished = false;
    // Progress signal on the document element: content scripts run in an
    // isolated world, so a plain variable is invisible outside it, while the
    // DOM is shared. Removed again when the run ends, leaving no trace.
    document.documentElement.setAttribute('data-nekudot-busy', '');

    function applyToNode(entry, text) {
        const node = entry.node;
        if (!node.isConnected) return;
        const rollback = applyWithRegistry(
            node,
            () => node.textContent,
            v => {
                node.textContent = v;
                // Inside a contenteditable, tell the editor its content
                // changed. Simple editors pick this up; editors that keep
                // their own document model (Lexical, Quill, ProseMirror)
                // may still re-render from that model and drop the marks.
                const host = node.parentElement && node.parentElement.closest('[contenteditable]');
                if (host)
                    host.dispatchEvent(new Event('input', {bubbles: true}));
            },
            entry.whole,
            entry.prefix + text + entry.suffix,
        );
        if (rollback) rollbacks.push(rollback);
    }

    const port = chrome.runtime.connect({name: 'nekudot'});

    function fail(message) {
        finished = true;
        document.documentElement.removeAttribute('data-nekudot-busy');
        for (const rollback of rollbacks.reverse()) rollback();
        if (onFail) onFail(message);
        else showToast(message);
        try { port.disconnect(); } catch (e) { /* already gone */ }
    }

    port.onMessage.addListener((msg) => {
        if (finished) return;
        if (msg.type === 'result') {
            const entry = pending.get(msg.id);
            if (entry) {
                if (entry.apply) {
                    const rollback = entry.apply(msg.text);
                    if (rollback) rollbacks.push(rollback);
                } else {
                    applyToNode(entry, msg.text);
                }
            }
            pending.delete(msg.id);
        } else if (msg.type === 'done') {
            finished = true;
            document.documentElement.removeAttribute('data-nekudot-busy');
            port.disconnect();
            if (onDone) onDone();
        } else if (msg.type === 'fatal') {
            console.error('Nekudot failed:', msg.reason);
            fail('Nekudot: adding nikud failed — the page was restored');
        }
    });
    // Service worker death (reload, crash, OOM) closes the port without a
    // 'done'/'fatal'; without this the run would end silently half-applied.
    port.onDisconnect.addListener(() => {
        if (!finished) fail('Nekudot: interrupted — the page was restored');
    });
    port.postMessage({type: 'diacritize', segments});
}

// The focused input/textarea. By default it must hold a text selection
// (adding nikud targets the selection); pass requireSelection=false for
// operations on the whole field, e.g. Remove nikud after the selection
// collapsed. (selectionStart throws for some input types, e.g. number.)
function activeEditable(requireSelection = true) {
    const el = document.activeElement;
    if (!el || (el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT'))
        return null;
    try {
        if (el.selectionStart == null)
            return null;
        if (!requireSelection || el.selectionStart !== el.selectionEnd)
            return el;
    } catch (e) { /* unsupported input type */ }
    return null;
}

// Write an input/textarea value the way frameworks can observe: through the
// native value setter (bypassing React/Vue's wrapped accessor) followed by a
// bubbling 'input' event. A bare `el.value = ...` leaves framework state
// holding the old string, so the next re-render reverts the field or the
// form submits the un-diacritized value.
function setEditableValue(el, value) {
    const proto = el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', {bubbles: true}));
}

// The whole-page flow, shared by the explicit menu entry (content_page.js)
// and content.js's no-selection fallback.
function runWholePage() {
    // document.body is null on SVG/XML documents and some subframes
    const nodes = document.body ? collectTextNodes(document.body) : [];
    const {pending, segments, alreadyDotted} = collectSegments(nodes, null, makeGapBetween());
    if (segments.length === 0) {
        // injected into all frames: only the top frame reports, so a
        // Hebrew-free iframe doesn't toast over a page that was processed
        if (window === window.top)
            showToast(alreadyDotted > 0
                ? 'Nekudot: this page already has nikud'
                : 'Nekudot: no Hebrew text found on this page');
        return;
    }
    requestDiacritics(segments, pending);
}

export {
    collectTextNodes, makeGapBetween, scopedTextNodes, showToast, requestDiacritics,
    getRegistry, applyWithRegistry, activeEditable, setEditableValue, runWholePage,
};
