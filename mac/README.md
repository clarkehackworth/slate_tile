# Slate for macOS: build notes

**Status: working.** It is built and tested on macOS. GitHub Actions
(`.github/workflows/mac.yml`) builds it on every push to main and keeps
`Slate.dmg` as an artifact; releases attach that DMG, and the app updates itself from them. The JavaScript side (`glue.js` plus `core/`) is tested too:
`node --test` from the repo root runs `test/mac-glue.test.js`, and `swift test`
in `mac/` covers the updater.

## Build and run

    make mac                      # from the repo root; needs Xcode command line tools
    open mac/build/Slate.app

macOS ties Accessibility access to the code signature. With the default ad-hoc
signature it asks again after every build; `make mac SIGN="Developer ID Application: …"`
avoids that. For quick iteration, `cd mac && swift run` works too: it finds
`core/` and `glue.js` beside the sources, and Accessibility access goes to the
terminal app.

## Layout

| File | Role |
|---|---|
| `Sources/Slate/Platform.swift` | The `platform` object for `core/slate.js`: Accessibility API, spaces, focus, events, layout-file watching, app-space restore |
| `Sources/Slate/main.swift` | Menu bar icon and menu, Accessibility prompt, starts Platform |
| `Sources/Slate/Settings.swift` | Config model (`~/.config/slate/settings.json`) and the SwiftUI settings window |
| `Sources/Slate/LayoutEditor.swift` | The layout editor sheet (New Layout / Edit on the Layouts tab): a form built from `layoutOptions()` and a preview from `layoutPreview()` in `glue.js`. |
| `Sources/Slate/Hotkeys.swift` | Carbon global hotkeys, GNOME-style accelerator strings, shortcut recorder helpers |
| `glue.js` | Runs in JavaScriptCore after `core/` (imports/exports stripped): builds the Slate, plus helpers the Swift side calls |

## Fragile spots, in order of risk

These lean on private or timing-dependent macOS behavior, so check them first after a macOS update.

1. **The JS bridge.** The `@convention(block)` closures
   handed to JavaScriptCore through `unsafeBitCast` in `Platform.native()` and the
   `dlsym`'d private function types can only fail at run time. On launch, `native.*` calls must reach Swift and
   return proper values (arrays/objects, `null` rather than `undefined` where
   `glue.js` doesn't already coerce). Watch Console.app for `Slate JS:` errors.
   Windows getting tiled at all is the quick test.
2. **Restoring app spaces** (Settings › Windows › Remember app spaces). It
   first tries `CGSMoveWindowsToManagedSpace`, which macOS 14.5+ reportedly
   ignores unless the Dock calls it. The fallback in `throwWindow` fakes
   dragging the window by its title bar while pressing Control-<number>. It
   depends on timing (0.1 s / 0.5 s delays), needs the "Switch to Desktop n"
   shortcuts enabled, only reaches desktops 1–9, and may tear off a tab in
   apps with tabs in the title bar.
3. **Focus on macOS 14+.** `focus()` uses yabai's approach
   (`_SLPSSetFrontProcessWithOptions` + `SLPSPostEventRecordTo` with a
   hand-built event record). Check that the shortcuts for focusing the
   next/previous window really move keyboard focus, not just raise the window.

Also worth a look:
- Space numbering comes from `CGSCopyManagedDisplaySpaces`. Check it with
  "Displays have separate Spaces" both on and off, and with a full-screen app
  open. A full-screen app takes a position, so it shifts the numbering of the
  desktops after it.
- Drag-to-swap and mouse-resize rely on a global left-mouse-up monitor plus
  move/resize notifications seen while the button is down.
- `NSImage(data:)` with the layout SVGs: if it returns nil, layout icons just
  don't show (menu, settings, popup).
- The per-reflow cache (`cached {}` in Platform) assumes nothing outside Slate
  moves windows within one JS call.

Shortcuts taken deliberately are marked with `ponytail:` comments in the code.
