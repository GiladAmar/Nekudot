# Nekudot — build & packaging helpers
#
#   make            # build the extension and produce a clean, upload-ready dist.zip
#   make build      # parcel build + copy assets into dist/
#   make zip        # (re)build, then package dist/ into dist.zip for the Web Store
#   make firefox    # (re)build, then package a Firefox (AMO) zip: dist-firefox.zip
#   make test       # run the unit tests
#   make clean      # remove dist/, the zips, and the parcel cache

SHELL  := /bin/bash
DIST   := dist
ZIP    := dist.zip
FFDIR  := dist-firefox
FFZIP  := dist-firefox.zip

.PHONY: all build zip firefox test clean

all: zip

build:
	npm run build

# Web Store upload zip. Two things the store cares about, both handled here:
#   1. manifest.json must be at the ROOT of the archive (so we zip the *contents*
#      of dist/, not the dist/ folder itself).
#   2. no macOS cruft — __MACOSX, .DS_Store, ._* resource forks — which the store
#      warns on. The `zip` CLI (unlike Finder/ditto) adds no __MACOSX, `-X` drops
#      resource forks, and the -x globs skip any dotfiles.
zip: build
	rm -f $(ZIP)
	find $(DIST) -name '.DS_Store' -delete
	cd $(DIST) && zip -r -X ../$(ZIP) . -x '.*' -x '*/.*' >/dev/null
	@echo "Packaged $(ZIP) (v$$(node -p "require('./manifest.json').version"))"
	@if unzip -l $(ZIP) | grep -qE '__MACOSX|\.DS_Store|/\._'; then \
		echo "  ERROR: cruft found in $(ZIP)"; exit 1; \
	else \
		echo "  clean, manifest.json at archive root"; \
	fi

# Firefox / AMO zip. Same built assets as the Chrome dist, but with a
# Firefox-flavoured manifest (event page instead of a service worker, plus a
# gecko add-on id) generated from the one source manifest.json. We stage a copy
# of dist/ so the Chrome build stays untouched, then apply the same clean-zip
# rules as the Web Store target (manifest.json at the archive root, no macOS
# cruft).
firefox: build
	rm -rf $(FFDIR) $(FFZIP)
	cp -R $(DIST) $(FFDIR)
	node scripts/firefox_build.mjs $(FFDIR)
	find $(FFDIR) -name '.DS_Store' -delete
	cd $(FFDIR) && zip -r -X ../$(FFZIP) . -x '.*' -x '*/.*' >/dev/null
	@echo "Packaged $(FFZIP) (v$$(node -p "require('./manifest.json').version"))"
	@if unzip -l $(FFZIP) | grep -qE '__MACOSX|\.DS_Store|/\._'; then \
		echo "  ERROR: cruft found in $(FFZIP)"; exit 1; \
	else \
		echo "  clean, manifest.json at archive root"; \
	fi

test:
	npm test

clean:
	rm -rf $(DIST) $(FFDIR) $(ZIP) $(FFZIP) .parcel-cache
