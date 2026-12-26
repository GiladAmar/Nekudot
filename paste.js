// The paste page: diacritize arbitrary pasted text. Works where DOM
// rewriting can't (canvas-rendered apps like Google Docs, Word Online).
// Uses the shared port-protocol client from content_runtime with a custom
// apply target, so there is exactly one implementation of the protocol.
import {requestDiacritics} from './content_runtime.mjs';
import {foreignLanguage} from './content_lib.mjs';

const input = document.getElementById('input');
const output = document.getElementById('output');
const run = document.getElementById('run');
const copy = document.getElementById('copy');
const status = document.getElementById('status');

run.addEventListener('click', () => {
    const text = input.value;
    if (!text.trim()) return;

    run.disabled = true;
    status.textContent = 'Adding nikud...';
    output.value = '';
    copy.disabled = true;

    const pending = new Map();
    pending.set(0, {
        apply(dotted) {
            output.value = dotted;
            return () => { output.value = ''; };
        }
    });
    requestDiacritics([{id: 0, text}], pending, {
        onDone() {
            const foreign = foreignLanguage([text]);
            status.textContent = foreign ? `This looks like ${foreign}, so the nikud is probably wrong.` : '';
            run.disabled = false;
            copy.disabled = !output.value;
        },
        onFail(message) {
            status.textContent = message.replace(/^Nekudot: /, 'Failed: ');
            run.disabled = false;
        },
    });
});

copy.addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(output.value);
        status.textContent = 'Copied!';
        setTimeout(() => { status.textContent = ''; }, 2000);
    } catch (e) {
        // rejects when the document isn't focused or permission is denied
        status.textContent = 'Could not copy — select the text and copy manually';
    }
});

// Opened because the current page is out of reach, perhaps with its selected text.
document.getElementById('notice').hidden = location.hash !== '#blocked';
chrome.runtime.sendMessage({type: 'nekudot-paste-text'}).then(text => {
    if (!text || input.value) return;
    input.value = text;
    run.click();
}).catch(() => { /* nothing was handed over */ });
