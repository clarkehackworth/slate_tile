// Runs after core/layouts.js and core/slate.js (imports and exports stripped) in
// JavaScriptCore. `native` is the Swift side of the platform; it hands back
// undefined where core wants null, so every nullable call goes through `?? null`.

const slate = new Slate({
    screens: () => native.screens(),
    activeSpace: screen => native.activeSpace(screen),
    currentScreen: () => native.currentScreen(),
    window: id => native.window(id) ?? null,
    focusedWindow: () => native.focusedWindow() ?? null,
    setFrame: (id, rect) => native.setFrame(id, rect),
    restack: ids => native.restack(ids),
    focus: id => native.focus(id),
    moveToScreen: (id, screen) => native.moveToScreen(id, screen),
    warpPointer: point => native.warpPointer(point),
    showMessage: (text, screen, svg) => native.showMessage(text, screen, svg ?? null),
});

// config: the settings file. defs: [[key, layout definition]] in load order, user
// files after built-ins so they replace them.
function configure(config, defs) {
    const available = {};
    for (const [key, def] of defs) {
        try {
            available[key] = makeLayout(def);
        } catch (e) {
            native.log(`skipping layout ${key}: ${e.message}`);
        }
    }
    slate.config = {
        ...DEFAULTS,
        available,
        layouts: config.layouts,
        margin: config.margin,
        resizeStep: config.resizeStep / 100,
        mouseFollowsFocus: config.mouseFollowsFocus,
    };
}

function layoutInfo() {
    return Object.entries(slate.config.available).map(([key, l]) => ({key, name: l.name, svg: layoutSvg(l)}));
}

// --- for the settings window's layout editor ---

// What the editor shows for `def` with n windows on a w by h preview: the
// rects in window order (pane: which layout inside they belong to, as rects
// are tagged in core/layouts.js, or null), or why there are none.
function layoutPreview(def, n, w, h) {
    try {
        const l = makeLayout(def);
        const rects = l.frames(n, {x: 0, y: 0, w, h}, {count: l.count, ratio: l.ratio}) ?? [];
        const named = !!def.name.trim();
        return {
            valid: named,
            error: !named ? 'Give the layout a name.' : def.type === 'floating' ? 'Floating leaves every window where it is.' : '',
            rects: rects.map(r => ({x: r.x, y: r.y, w: r.w, h: r.h, main: !!r.main, pane: r.pane === undefined ? null : `${r.pane}`})),
        };
    } catch (e) {
        return {valid: false, error: e.message, rects: []};
    }
}

// OPTIONS as lists (JSON objects reach Swift unordered), each option with what
// its control needs: kind 'choice' has choices, the first the default; a
// number kind has lo, hi, step and the value used when the file has none.
function layoutOptions() {
    const numbers = {ratio: [0.1, 0.9, 0.05], count: [1, 10, 1], fraction: [0, 1, 0.05], share: [0, 0.5, 0.01]};
    return Object.entries(OPTIONS).map(([type, options]) => ({
        type,
        options: Object.entries(options).map(([key, [label, kind, hint]]) => {
            const choices = typeof kind === 'object' ? Object.entries(kind).map(([value, text]) => ({value, label: text})) : [];
            const k = choices.length ? 'choice' : kind;
            const [lo, hi, step] = numbers[k] ?? [0, 0, 0];
            const fallback = {ratio: makeLayout({name: 'x', type}).ratio, count: 1, share: 0.05}[k] ?? 0;
            return {key, label, kind: k, hint: hint ?? '', choices, lo, hi, step, fallback};
        }),
    }));
}

// The layout of the screen the next command would act on, for the tray menu's checkmark.
function currentLayout() {
    const p = slate.platform;
    const id = p.focusedWindow();
    const w = id !== null && p.window(id);
    const screen = w ? w.screen : p.currentScreen();
    return slate._group(screen, w ? w.space : p.activeSpace(screen)).layoutKey ?? null;
}

// --- for the settings window's Workspaces tab ---

// Every monitor seen, with its layout and one entry (layout key or null) per space.
// counts: number of spaces on each connected monitor, by key; a monitor that
// isn't connected shows the spaces it has settings for.
function monitorInfo(counts) {
    return Object.entries(slate.monitors).map(([key, m]) => {
        const known = Object.keys(m.spaces ?? {}).map(Number).filter(Number.isInteger);
        const n = counts[key] ?? Math.max(0, ...known.map(i => i + 1));
        return {
            key, name: m.name ?? key, layout: m.layout ?? null, sameForAll: m.sameForAll !== false,
            shrinkSingle: !!m.shrinkSingle,
            spaces: Array.from({length: n}, (_, i) => m.spaces?.[i]?.layout ?? null),
        };
    });
}

// space null: the monitor's own layout. layout null: inherit.
function setLayout(key, space, layout) {
    const m = slate.monitors[key];
    if (!m)
        return;
    if (space === null)
        m.layout = layout;
    else
        ((m.spaces ??= {})[space] ??= {layout: null, states: {}}).layout = layout;
}

function setSameForAll(key, same) {
    if (slate.monitors[key])
        slate.monitors[key].sameForAll = same;
}

function setShrinkSingle(key, on) {
    if (slate.monitors[key])
        slate.monitors[key].shrinkSingle = on;
}

function forgetMonitor(key) {
    delete slate.monitors[key];
}
