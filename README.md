Apologies for the shamefully incomplete README.

You can access the published extension at: https://chrome.google.com/webstore/detail/nekudot/lifcgpfijhjloceldomdfbkjghkdnenk

To setup locally install the requirements:

`npm i`

Then create the compiled code:

`npm run build`

Finally install the package by following these instructions:
https://webkul.com/blog/how-to-install-the-unpacked-extension-in-chrome/

Use the dist/ folder as the source.

## Model and runtime

The niqqud model is the Nakdimon v1 BiLSTM (Elazar Gershuni & Yuval Pinter,
github.com/elazarg/nakdimon, MIT), int8-quantized to `model/nekudot.onnx`. It runs
on-device with ONNX Runtime Web (Microsoft, MIT), using multi-threaded WebAssembly
in an offscreen document. `eval/RUNTIME.md` explains how it was chosen and
measured. It also shows how to rebuild the model:
`python -I scripts/tfjs_to_onnx.py NakdimonV1.onnx model/nekudot.onnx --int8`.

Tests: `npm test` runs unit and accuracy tests. `npm run build && CI=1 npm run test:e2e`
runs end-to-end tests in real Chrome; set `CHROME_PATH` to use an installed Chrome.
## Signing key (`dist.pem`)

`dist.pem` is the extension's private signing key. It is not in git (`*.pem` is ignored) and must never be committed. It is kept in the macOS Keychain. After a fresh clone, restore it into the repo root:

```bash
security find-generic-password -s "Nekudot Chrome extension key (dist.pem)" -w | xxd -r -p > dist.pem && echo >> dist.pem
```

The Keychain returns a multi-line value as hex, hence `xxd -r -p`; the `echo` restores the final newline.
