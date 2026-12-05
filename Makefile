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

.PHONY: test e2e install
