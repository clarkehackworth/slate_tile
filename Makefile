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
# pass SIGN="Apple Development: ..." to keep it.
SIGN ?= -
APP = mac/build/Slate.app
mac:
	cd mac && swift build -c release
	rm -rf $(APP)
	mkdir -p $(APP)/Contents/MacOS $(APP)/Contents/Resources
	cp mac/.build/release/Slate $(APP)/Contents/MacOS/
	cp mac/Info.plist $(APP)/Contents/
	cp -R core mac/glue.js $(APP)/Contents/Resources/
	codesign --force --sign "$(SIGN)" $(APP)

.PHONY: test e2e install mac
