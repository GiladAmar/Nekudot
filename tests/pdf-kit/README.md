# PDF test kit

Hebrew PDFs for checking that text copied out of a PDF works in Nekudot.
They are test files only and are not part of the extension.

## How to test (about two minutes)

1. Open a PDF from this folder in Chrome (drag it onto a tab).
2. Select all, copy.
3. Right-click the Nekudot toolbar icon, choose "Open paste page", paste, and run it.
4. Compare with the table. Then try the same from Preview or Adobe Reader: other
   PDF apps copy text differently, and only Chrome's viewer is covered by
   `tests/pdf_text.test.mjs`.

| File | What it is | What to look for |
|---|---|---|
| `hebrew-story.pdf` | One short page, saved as PDF by Chrome | Every word is dotted and the text reads naturally |
| `hebrew-textbook.pdf` | A real 56-page maths text, made with LaTeX | All of it is dotted in under about 10 seconds, and the page does not freeze |

Formulas in the textbook come out jumbled, with numbers and punctuation out of
place. That is how the PDF copies, before Nekudot sees it.

## Where the files come from

- `hebrew-story.pdf`: written for this repository.
- `hebrew-textbook.pdf`: *התחפושות הרבות של אינדוקציה* (version 1.6.3), © 2016–20
  Moti Ben-Ari, from <https://github.com/motib/mathematics> (`induction/he`),
  unmodified, under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
  `hebrew-textbook.txt` is an excerpt of its text, under the same licence.

The `.txt` files hold the text Chrome's viewer copies from the PDFs.
