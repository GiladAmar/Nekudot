# Nekudot 2.1.0: release checklist

Work through it in order. Automated tests already cover the model, page handling,
failure recovery and the paste page; this list is what they cannot check.

## 1. Before merging

- [ ] CI is green on the pull request.
- [ ] Look through the images in `store_assets/`, as a reader of Hebrew would.
- [ ] Merge the pull request, then `git checkout` the default branch and `git pull`.

## 2. Build

- [ ] `npm ci && make` (gives `dist/` and `dist.zip`, about 8 MB).
- [ ] The version in `dist/manifest.json` is 2.1.0, higher than the one live in the store (2.0.1).

## 3. Test the real build by hand

Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and
pick `dist/`. Turn the store version off meanwhile, so that only one is running.

- [ ] Click the toolbar icon on a Hebrew news site: the first marks appear in about a second.
- [ ] Select one paragraph and click: only that paragraph changes.
- [ ] Right-click the page: "Add nikud", "Add nikud to the whole page" and "Remove nikud" all work, and "Remove nikud" restores the text.
- [ ] The shortcut works: Alt+Shift+N, or ⌥+Shift+N on a Mac.
- [ ] It works inside a text box, such as a Gmail draft.
- [ ] Right-click the toolbar icon: "Open paste page" works, and the "Rate" item opens this extension's review page.
- [ ] **PDF text:** follow `tests/pdf-kit/README.md` with the two PDFs in that folder, then try a Hebrew PDF of your own. Some PDFs store the letters in reverse order; that is a known limit.
- [ ] Turn off Wi-Fi and run it again: it still works.
- [ ] Leave it for 6 minutes, then use it again: it reloads and works.
- [ ] No errors are listed for the extension on `chrome://extensions`.
- [ ] If you can, repeat the first check on a Windows PC or an older laptop (neither has been tested).

## 4. Update the store listing

In the [developer dashboard](https://chrome.google.com/webstore/devconsole), open Nekudot:

- [ ] **Package:** upload `dist.zip`.
- [ ] **Store listing, description:** paste `store_assets/store-description.txt`.
- [ ] **Store listing, screenshots:** replace 1, 4 and 5 with the new files. 2 and 3 have not changed.
- [ ] **Store listing, promo tiles:** no change needed.
- [ ] **Store listing, promo video:** optional, and unchanged. It needs a YouTube link, so `demo.mp4` would have to be uploaded there first.
- [ ] **Privacy practices:** add the justification for the new `offscreen` permission from `store_assets/permission-justifications.txt`, and check that the others still match.
- [ ] **Privacy practices:** data use is unchanged (nothing is collected).
- [ ] Submit for review. If the dashboard offers deferred publishing, use it to choose the moment yourself.

## 5. After it is live

- [ ] Update to the store version (`chrome://extensions`, **Update**) and repeat the first check in part 3.
- [ ] Set the release date in `CHANGELOG.md` and tag it: `git tag v2.1.0 && git push origin v2.1.0`.
- [ ] Watch the reviews and the dashboard's crash and uninstall numbers for a few days.
