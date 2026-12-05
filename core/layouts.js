// Layouts are pure geometry: frames(n, frame, {count, ratio}) returns one rect
// per window, in window order, or null when the layout leaves windows alone.
// Rects are {x, y, w, h}; paned layouts also tag each rect with
//   main: in the main pane
//   axis: 'x' | 'y', the direction `ratio` divides the screen in (only when
//         there are two panes to divide; otherwise a resize means nothing)
//   span: pane size change per pixel of window size change (default 1)
// which is what Slate.resized() needs to turn a mouse resize into a new ratio.

const cut = (r, axis, at) => axis === 'x'
    ? [{...r, w: at}, {...r, x: r.x + at, w: r.w - at}]
    : [{...r, h: at}, {...r, y: r.y + at, h: r.h - at}];

// Divide r into n pieces along axis. Edges are rounded, not sizes, so the
// pieces always cover r exactly.
const stack = (r, n, axis) => Array.from({length: n}, (_, i) => {
    const size = axis === 'x' ? r.w : r.h;
    const a = Math.round(size * i / n);
    const b = Math.round(size * (i + 1) / n);
    return axis === 'x' ? {...r, x: r.x + a, w: b - a} : {...r, y: r.y + a, h: b - a};
});

// o.axis: direction the main/secondary split runs in
// o.main, o.sec: direction windows stack in within each pane
// o.mainLast: main pane on the right/bottom
// o.reverseSec: secondary pane fills from the far end
function paned(n, frame, {count, ratio}, o) {
    const m = Math.min(n, count);
    const s = n - m;
    const size = o.axis === 'x' ? frame.w : frame.h;
    const mainSize = s ? Math.round(size * ratio) : size;
    const [a, b] = cut(frame, o.axis, o.mainLast ? size - mainSize : mainSize);
    const [mainRect, secRect] = o.mainLast ? [b, a] : [a, b];
    const tag = (rects, main) => rects.map(r => ({...r, main, axis: s ? o.axis : undefined}));
    const secs = stack(secRect, s, o.sec);
    if (o.reverseSec)
        secs.reverse();
    return [...tag(stack(mainRect, m, o.main), true), ...tag(secs, false)];
}

// One main window; every other window shares the second pane.
function twoPane(n, frame, {ratio}, mainLast) {
    const axis = frame.w >= frame.h ? 'x' : 'y';
    const rects = paned(Math.min(n, 2), frame, {count: 1, ratio}, {axis, main: 'y', sec: 'y', mainLast});
    return Array.from({length: n}, (_, i) => rects[Math.min(i, 1)]);
}

// Three columns; the side columns split whatever the main column leaves.
// With no tertiary windows the third column stays empty, as in Amethyst.
function threeColumn(n, frame, {count, ratio}, mainColumn) {
    const m = Math.min(n, count);
    const t = (n - m) >> 1;
    const s = n - m - t;
    const mainW = s ? Math.round(frame.w * ratio) : frame.w;
    const sideW = Math.round((frame.w - mainW) / 2);
    const order = {left: ['main', 'sec', 'ter'], middle: ['sec', 'main', 'ter'], right: ['sec', 'ter', 'main']}[mainColumn];
    const widths = {main: mainW, sec: sideW, ter: frame.w - mainW - sideW};
    const columns = {};
    let x = frame.x;
    for (const pane of order) {
        columns[pane] = {...frame, x, w: widths[pane]};
        x += widths[pane];
    }
    // Both side columns move together, so a side window's change counts twice.
    const tag = (rects, main) => rects.map(r => ({...r, main, axis: s ? 'x' : undefined, span: main ? 1 : 2}));
    return [
        ...tag(stack(columns.main, m, 'y'), true),
        ...tag(stack(columns.sec, s, 'y'), false),
        ...tag(stack(columns.ter, t, 'y'), false),
    ];
}

// Layouts are defined by JSON files (see core/layouts/*.json):
//   {"name": "Tall", "type": "paned", ...options, "count": 1, "ratio": 0.5}
// type is one of the keys below; count and ratio are the starting main pane
// window count and size. makeLayout throws on a definition it can't use.
const TYPES = {
    'paned': (n, f, s, d) => paned(n, f, s, {
        axis: d.axis ?? 'x', main: d.main ?? 'y', sec: d.sec ?? 'y', mainLast: !!d.mainLast, reverseSec: !!d.reverseSec,
    }),
    'two-pane': (n, f, s, d) => twoPane(n, f, s, !!d.mainLast),
    'three-column': (n, f, s, d) => threeColumn(n, f, s, d.mainColumn ?? 'middle'),
    'fullscreen': (n, frame) => Array.from({length: n}, () => ({...frame})),
    'floating': () => null,
};

export function makeLayout(def) {
    const type = TYPES[def?.type];
    if (typeof def?.name !== 'string' || !type)
        throw new Error(`a layout needs a "name" and a "type" (${Object.keys(TYPES).join(', ')})`);
    if (def.mainColumn && !['left', 'middle', 'right'].includes(def.mainColumn))
        throw new Error('"mainColumn" must be left, middle or right');
    for (const k of ['axis', 'main', 'sec']) {
        if (def[k] && !['x', 'y'].includes(def[k]))
            throw new Error(`"${k}" must be "x" or "y"`);
    }
    return {
        name: def.name,
        count: Math.max(1, Math.round(def.count ?? 1)),
        ratio: Math.min(0.9, Math.max(0.1, def.ratio ?? 0.5)),
        frames: (n, frame, state) => type(n, frame, state, def),
    };
}

// The layouts that ship in core/layouts/ and so have keybindings.
export const BUILTIN = ['tall', 'tall-right', 'wide', 'column', 'row', 'widescreen-tall', 'widescreen-tall-right',
    'two-pane', 'two-pane-right', '3column-left', 'middle-wide', '3column-right', 'fullscreen', 'floating'];

// An SVG picture of the layout holding three windows, main pane highlighted.
export function layoutSvg(layout) {
    const W = 64, H = 44;
    const rects = layout.frames(3, {x: 0, y: 0, w: W, h: H}, {count: layout.count, ratio: layout.ratio}) ??
        [{x: 4, y: 4, w: 34, h: 24}, {x: 16, y: 12, w: 34, h: 24, main: true}, {x: 28, y: 18, w: 32, h: 22}];
    const body = rects.map(r =>
        `<rect x="${r.x + 1.5}" y="${r.y + 1.5}" width="${r.w - 3}" height="${r.h - 3}" rx="2" ` +
        `fill="${r.main ? '#3584e4' : '#9a9996'}" stroke="#ffffff" stroke-opacity=".6"/>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>`;
}
