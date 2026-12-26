# What's new in Nekudot

## Next version (unreleased)

- **Right nikud for text with links and formatting.** A word split by bold,
  colour or a link (הקטן with a bold ה) was read as separate words, and a sentence with
  a link in it as separate sentences. Both are now read whole.
  With about one link per eight words, wrong words on the test sentences drop
  from 9.6% to 8.7%, the same as for text without links; with bold letters, from
  15.8% to 8.7%.
- **Words with one mark are completed.** A short text with the odd mark (הֲלכה)
  was skipped as already done. It now gets its missing marks, and marks the
  author wrote are always kept.
- **Text inside web components** is processed; it used to be reported as
  "no Hebrew text". Large decorative first letters are read with their word.
- **PDF tabs and Chrome's own pages**, where extensions cannot work, now open the
  paste page. In a PDF, select text and right-click to send it there.
- **Yiddish pages are recognized** and left alone instead of getting wrong
  nikud. Select the text to add it anyway.

## Version 2.1.0 (unreleased)

### Faster

- **Up to 13x faster.** A paragraph now takes about 75 ms instead of 0.5 s, and a
  5,000-character page about 0.35 s instead of 4.4 s. The model moved from
  TensorFlow.js to ONNX Runtime Web, runs multi-threaded in a hidden extension
  page, and stays loaded between uses instead of reloading after 30 s idle.
- **Smaller download** (7.9 MB instead of 10.4 MB), and about 3.5x less CPU per character.

### Better nikud

- **More accurate model** (Nakdimon v1 weights): 89.6% of words fully right on
  the Nakdimon benchmark, up from 87.1%, and +7 points on words the model
  has not seen before.
- **Invisible characters inside words no longer change the vowels.** Soft
  hyphens, direction marks and zero-width joiners on web pages are ignored by
  the model and kept in the text.
- **Words with a geresh (ג׳ירפה, צ׳יפס) now get nikud**, the same as with an apostrophe.
- **Text copied from PDFs works better.** Letters stored with a built-in dot
  (שׁ, בּ as one character), wide letters and the joined alef-lamed (ﭏ) used to be
  skipped and spoil the rest of the word.
- **Marks are written in Unicode's standard order** (vowel, then dagesh, then
  the shin/sin dot), so dotted text you copy compares and searches like the
  same text from anywhere else.

### Reliability

- The paste page stays responsive while a long text is being processed.
- If the hidden model page stops responding, it is replaced automatically
  instead of failing until the browser restarts.
- First use from two tabs at once, and closing the model after a few idle
  minutes while text is still being processed, no longer drop a request.

## Version 2.0.1 (2026-09-07)

### New

- **Two more toolbar-icon menu items**: right-click the Nekudot icon for
  "Rate Nekudot ⭐" (opens the Chrome Web Store review page) and "View source
  on GitHub" (opens the project repository).

### Fixed

- **The extension's homepage link now points to the project repository**
  (github.com/GiladAmar/Nekudot) instead of the author's profile page.

## Version 2.0 (2026-09-07)

### Fixed

- **Select-all no longer crashes.** Pressing Ctrl+A on a full news page
  (e.g. the ynet homepage) and clicking the icon used to fail silently with
  an internal error. It now works — and fast.
- **Failures no longer damage the page.** Previously, if the model failed,
  the literal word "error" could be spliced into the page text. Now a failed
  or interrupted run rolls back anything it had already changed and shows a
  small notification instead.
- **Typing while it works is safe.** Text you type in a text box while nikud
  is being computed is never overwritten, and "Remove nikud" never discards
  edits you made after dotting — edited text has just its marks stripped.
- **Text no longer gets scrambled on complex selections.** Results used to be
  mapped back into the page by counting words, which could shift text between
  elements on pages with mixed content. Each piece of text is now replaced
  exactly in place, character for character.
- **Selections inside embedded frames now work.** Text selected inside an
  iframe (common in news-site widgets) was previously ignored.
- **Hidden page data is no longer touched.** Machine-readable content embedded
  in pages (scripts, styles) can no longer be accidentally rewritten.

### Faster

- **A new inference engine (WebAssembly SIMD).** A full news homepage now
  finishes in a few seconds; the first results appear on screen in about one
  second. Measured on the real ynet homepage: first niqqud at ~0.8s, the
  entire page (~8,700 marks) in ~6s.
- **Results appear as they are computed.** The page fills in progressively
  instead of freezing until everything is done.
- **Non-Hebrew content is skipped entirely.** English text, numbers, links
  and site chrome no longer waste processing time.
- **No first-click delay.** The model warms up in the background when the
  browser starts, so the first use is as fast as every other.
- **The extension is less than half the size** (12 MB instead of 35 MB) —
  faster to install and update, with output verified identical.

### New

- **Right-click menu**: "Add nikud" on a selection, "Add nikud to the whole
  page" anywhere, and "Remove nikud" to take it back.
- **Whole-page mode**: click the icon with nothing selected and the entire
  page gets niqqud.
- **Remove / undo**: "Remove nikud" undoes exactly what Nekudot added, and
  nothing else — text that arrived with its own vowels (a Tanakh, a siddur,
  a learning site) is never stripped, and anything you edited afterwards is
  left alone.
- **Keyboard shortcut**: Alt+Shift+N (⌥+Shift+N on Mac), remappable at
  chrome://extensions/shortcuts. (⌘+Shift+Y was avoided — macOS reserves
  it for Sticky Notes.)
- **Works in text boxes**: select text inside an input field or a comment
  box and it gets niqqud in place. (Rich editors that keep their own copy of
  the document — Google Docs, and some chat composers — may re-render and
  drop it; use the paste page for those.)
- **Paste page**: right-click the toolbar icon → "Open paste page" for a
  simple paste-and-copy page — useful in apps where the page can't be edited
  directly (Google Docs, Word Online).
- **English-first interface**: menu items, buttons and messages are in
  English (with Hebrew alongside where it helps) — the extension is for
  people learning Hebrew, so the controls shouldn't require it.
- **Smart re-runs**: running again on the same page only processes text that
  is new since the last run. On sites that keep loading articles as you
  scroll, scroll down and run again — only the new content is processed,
  in a fraction of the time, and text that already has nikud is left alone.

### Privacy

- **The extension no longer runs on every page you visit.** It now loads only
  when you invoke it (icon, menu, or shortcut) — less memory use and no
  presence on pages you never use it on.
- **Websites can no longer detect that the extension is installed.**
