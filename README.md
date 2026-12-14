Apologies for the shamefully incomplete README.

You can access the published extension at: https://chrome.google.com/webstore/detail/nekudot/lifcgpfijhjloceldomdfbkjghkdnenk

To setup locally install the requirements:

`npm i`

Then create the compiled code:

`npm run build`

Finally install the package by following these instructions:
https://webkul.com/blog/how-to-install-the-unpacked-extension-in-chrome/

Use the dist/ folder as the source.
## Signing key (`dist.pem`)

`dist.pem` is the extension's private signing key. It is not in git (`*.pem` is ignored) and must never be committed. It is kept in the macOS Keychain. After a fresh clone, restore it into the repo root:

```bash
security find-generic-password -s "Nekudot Chrome extension key (dist.pem)" -w | xxd -r -p > dist.pem && echo >> dist.pem
```

The Keychain returns a multi-line value as hex, hence `xxd -r -p`; the `echo` restores the final newline.
