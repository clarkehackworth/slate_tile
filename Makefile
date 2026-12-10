UUID = slate@slate-tile
DEST = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

test:
	node --test

# Runs the extension in a throwaway headless GNOME Shell.
e2e:
	e2e/run.sh

# Copies rather than symlinks so gnome/core (a symlink to ../core) is resolved.
install:
	rm -rf $(DEST)
	mkdir -p $(DEST)
	cp -rL gnome/. $(DEST)
	glib-compile-schemas $(DEST)/schemas

# Builds mac/build/Slate.app (on a Mac). macOS ties Accessibility access to the
# signature, so with the default ad-hoc one (-) it asks again after every build;
# pass SIGN="Developer ID Application: ..." to keep it (and to distribute).
SIGN ?= -
# Secure timestamp is required for notarization; ad-hoc signing can't use one.
TS = $(if $(filter -,$(SIGN)),,--timestamp)
# `make notarize` credentials: a stored profile (xcrun notarytool store-credentials slate ...)
# or, in CI, NOTARY_ARGS="--apple-id .. --team-id .. --password .."
NOTARY_ARGS ?= --keychain-profile slate
APP = mac/build/Slate.app
mac:
	cd mac && swift build -c release
	rm -rf $(APP)
	mkdir -p $(APP)/Contents/MacOS $(APP)/Contents/Resources
	cp mac/.build/release/Slate $(APP)/Contents/MacOS/
	cp mac/Info.plist $(APP)/Contents/
	cp -R core mac/glue.js $(APP)/Contents/Resources/
	rm -rf mac/build/Slate.iconset && mkdir mac/build/Slate.iconset
	for s in 16 32 128 256 512; do \
	  sips -z $$s $$s mac/icon.png --out mac/build/Slate.iconset/icon_$${s}x$${s}.png >/dev/null; \
	  sips -z $$((s*2)) $$((s*2)) mac/icon.png --out mac/build/Slate.iconset/icon_$${s}x$${s}@2x.png >/dev/null; \
	done
	iconutil -c icns mac/build/Slate.iconset -o $(APP)/Contents/Resources/Slate.icns
	codesign --force --options runtime $(TS) --sign "$(SIGN)" $(APP)

# Needs SIGN to be a Developer ID identity. Notarizes and staples the app, then
# the drag-to-Applications disk image mac/build/Slate.dmg.
notarize: mac
	ditto -c -k --keepParent $(APP) mac/build/Slate.zip
	xcrun notarytool submit mac/build/Slate.zip $(NOTARY_ARGS) --wait
	xcrun stapler staple $(APP)
	$(MAKE) dmg
	xcrun notarytool submit $(DMG) $(NOTARY_ARGS) --wait
	xcrun stapler staple $(DMG)

# Plain hdiutil: the window shows Slate.app next to an Applications alias.
# ponytail: no custom icon positions/background, add create-dmg if wanted.
DMG = mac/build/Slate.dmg
dmg:
	rm -rf mac/build/dmg $(DMG)
	mkdir mac/build/dmg
	cp -R $(APP) mac/build/dmg/
	ln -s /Applications mac/build/dmg/Applications
	hdiutil create -volname "Slate Tile" -srcfolder mac/build/dmg -ov -format UDZO $(DMG)
	codesign --force $(TS) --sign "$(SIGN)" $(DMG)

.PHONY: test e2e install mac notarize dmg
