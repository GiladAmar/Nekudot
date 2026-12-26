// Pure helpers for the content script — kept DOM-free so they can be unit
// tested in Node.

import {split_precomposed} from './text_encoding.mjs';

// Plain letters, and presentation forms (PDF text; see split_precomposed).
const HEBREW_RE = /[א-ת\uFB1D\uFB1F-\uFB28\uFB2A-\uFB4F]/;

function hasHebrew(text) {
    return HEBREW_RE.test(text);
}

// Text that is already dotted needs no work — this extension dotted it on
// a previous run, or the content came dotted. Judged per word (a Hebrew
// word counts as dotted when it carries at least one mark) so that a
// per-letter ratio can't misfire on short words or dagesh-dense spans:
// learning texts where most words are bare are still processed. Lets a
// re-run on an infinite-scroll page process only the newly loaded content.
// (To force re-dotting, use Remove nikud first.)
function isMostlyDiacritized(text) {
    const words = (split_precomposed(text).match(/[\u05D0-\u05EA\u05B0-\u05C2]+/g) || [])
        .filter(w => (w.match(/[\u05D0-\u05EA]/g) || []).length >= 2);
    if (words.length === 0) return false;
    const dotted = words.filter(w => /[\u05B0-\u05BC\u05C1\u05C2]/.test(w)).length;
    return dotted / words.length >= 0.75;
}

// The part of one text node covered by a Range. Ranges are always ordered
// (unlike Selection anchor/extent), so no direction handling is needed.
// Offsets are clamped: when the range's start/end container is not a text
// node (e.g. Ctrl+A selects from an element), the node is fully covered.
function segmentRange(textLength, isStartContainer, isEndContainer, rangeStartOffset, rangeEndOffset) {
    const start = isStartContainer ? Math.min(rangeStartOffset, textLength) : 0;
    const end = isEndContainer ? Math.min(rangeEndOffset, textLength) : textLength;
    return {start, end: Math.max(start, end)};
}

// Split one node's text into the untouched prefix/suffix and the selected
// middle that should be diacritized. Returns null when the selected part
// contains no Hebrew (nothing to do for this node).
function nodeSegment(text, isStartContainer, isEndContainer, rangeStartOffset, rangeEndOffset) {
    const {start, end} = segmentRange(text.length, isStartContainer, isEndContainer, rangeStartOffset, rangeEndOffset);
    const middle = text.slice(start, end);
    if (!hasHebrew(middle))
        return null;
    return {prefix: text.slice(0, start), middle, suffix: text.slice(end)};
}

// How much of the text between two segments is passed on as context.
const MAX_GAP = 200;

/**
 * The words a segment touches, in full: when formatting splits a word over
 * several nodes (<b>ה</b>ילד), the pieces in the neighbouring nodes are added.
 * Judging a piece alone would re-process it on every run, without its word.
 * @param {{text: string, seg: object|null, sep: string|null}[]} parts
 * @param {number} i
 * @returns {string}
 */
function withWholeWords(parts, i) {
    const {prefix, middle, suffix} = parts[i].seg;
    let text = middle;
    if (!prefix) {
        for (let j = i; j > 0 && parts[j].sep === '' && !/^\s/.test(text); j--) {
            const before = parts[j - 1].text;
            let k = before.length;
            while (k > 0 && !/\s/.test(before[k - 1])) k--;
            text = before.slice(k) + text;
            if (k > 0) break;
        }
    }
    if (!suffix) {
        for (let j = i + 1; j < parts.length && parts[j].sep === '' && !/\s$/.test(text); j++) {
            const after = parts[j].text;
            let k = 0;
            while (k < after.length && !/\s/.test(after[k])) k++;
            text += after.slice(0, k);
            if (k < after.length) break;
        }
    }
    return text;
}

// Build the segment list for a set of text nodes (the selection's nodes, or
// every node in whole-page mode). The already-dotted skip is judged on each
// node's SELECTED text (seg.middle), never on node identity or full text:
// a partially-dotted node can still have its other sentences dotted, and a
// node whose text the page swapped after we dotted it (SPA re-render) is
// re-processed because its new text carries no marks.
//
// `gapBetween(a, b)` says how consecutive nodes relate: '' (nothing between
// them, so a word may run on), ' ' (same line of text, but separate words) or
// null (different blocks). Each segment's `gap` is the text between it and the
// previous segment of the same block, or null when it starts a new one, so the
// model can read a sentence whole although every node is still sent, written
// and undone on its own.
function collectSegments(nodes, range, gapBetween = () => null) {
    const parts = nodes.map((node, i) => ({
        node,
        text: node.textContent,
        seg: range
            ? nodeSegment(node.textContent, node === range.startContainer,
                node === range.endContainer, range.startOffset, range.endOffset)
            : nodeSegment(node.textContent, false, false, 0, 0),
        sep: i > 0 ? gapBetween(nodes[i - 1], node) : null,
    }));
    const pending = new Map();
    const segments = [];
    let alreadyDotted = 0;
    let gap = null; // text since the last segment of this block; null: none yet
    parts.forEach(({node, text, seg, sep}, i) => {
        gap = gap === null || sep === null ? null : gap + sep;
        const skip = !seg || isMostlyDiacritized(withWholeWords(parts, i));
        if (skip) {
            if (seg) alreadyDotted++;
            if (gap !== null) gap = (gap + text).slice(-MAX_GAP);
            return;
        }
        const id = segments.length;
        // `whole` snapshots the node's text at collection time so a result
        // is never applied over text the page changed while the model ran
        pending.set(id, {node, prefix: seg.prefix, suffix: seg.suffix, whole: text});
        segments.push({id, text: seg.middle, gap: gap === null ? null : gap + seg.prefix});
        gap = seg.suffix;
    });
    return {pending, segments, alreadyDotted};
}

export {hasHebrew, isMostlyDiacritized, segmentRange, nodeSegment, collectSegments};
