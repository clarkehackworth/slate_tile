// Layouts are pure geometry: frames(n, frame, {count, ratio}) returns one rect
// per window, in window order, or null when the layout leaves windows alone.
// Rects are {x, y, w, h}; paned layouts also tag each rect with
//   main: in the main pane
//   axis: 'x' | 'y', the direction `ratio` divides the screen in (only when
//         there are two panes to divide; otherwise a resize means nothing)
//   max: how far `ratio` can go, if not MAX_RATIO
//   span: pane size change per pixel of window size change (default 1)
// which is what Slate.resized() needs to turn a mouse resize into a new ratio.

// How much of a pane's width (or height) at each end counts as its edge.
const EDGE = 0.12;

// The most of the screen a main pane can take. The windows of a fan overlap, so
// they can go further and still leave a sliver of each to click.
export const MAX_RATIO = 0.9;
const MAX_FAN_RATIO = 0.99;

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

// Sheets of paper fanned out: every window is full height and as wide as the
// main one (`ratio` of the screen). The main window lies on top at one side;
// each window after it sits one layer down and one step further out, the steps
// sharing the width the main window leaves. Slate keeps the stacking to match
// and puts whichever window gets focus on top (see `stacked` in slate.js).
// With `peek` the step is fixed instead, at that fraction of a window's width,
// and the windows narrow as more are added so the fan still fills the screen.
// ponytail: `ratio` and resizing mean nothing then; peek only changes in the
// file. Keep it in the layout's state if it should follow shrink/expand-main.
// `axis` 'y' turns the fan on its side: full width, stepping down the screen.
// `taper` makes each window behind shorter than the one in front of it: its
// top lower ('top'), its bottom higher ('bottom') or 'both', by `taperStep` of
// the screen height a layer (the left and right edges in a fan down the
// screen). The steps stop at MAX_TAPER so a deep stack keeps some height.
const MAX_TAPER = 0.3;
// Which way an edge tapers: 'behind' makes each window shorter than the one in
// front (deeper layers cut more, depth i), 'front' the other way (depth n-1-i),
// 'none' not at all. Down the screen these are the left and right edges. The
// old whole-fan `taper`/`taperFront` are read as a fallback.
const edgeDir = (def, edge) =>
    def[edge === 'top' ? 'topTaper' : 'bottomTaper']
    ?? (def.taper === edge || def.taper === 'both' ? 'behind'
        : def.taperFront === edge || def.taperFront === 'both' ? 'front' : 'none');
// ponytail: exponential spread halves each window's peek behind the last;
// 0.5 unless a decay knob is ever wanted.
const PEEK_DECAY = 0.5;
function fan(n, frame, {ratio}, def) {
    const {mainLast, peek, peekType, axis = 'x', topStep, bottomStep, taperStep = 0.05} = def;
    const [pos, dim, crossPos, crossDim] = axis === 'x' ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
    const size = n > 1 ? Math.round(peek ? frame[dim] / (1 + (n - 1) * peek) : frame[dim] * ratio) : frame[dim];
    const rest = frame[dim] - size;
    const depth = edge => {
        const d = edgeDir(def, edge);
        return d === 'behind' ? i => i : d === 'front' ? i => n - 1 - i : null;
    };
    const [topDepth, bottomDepth] = [depth('top'), depth('bottom')];
    const [tStep, bStep] = [topStep ?? taperStep, bottomStep ?? taperStep];
    return Array.from({length: n}, (_, i) => {
        // Linear spreads the windows behind evenly; exponential gives the
        // first the widest peek and each one after it a share smaller by
        // PEEK_DECAY, so the last shows least. Both put the last window at rest.
        const step = i && Math.round(peekType === 'exponential'
            ? rest * (1 - PEEK_DECAY ** i) / (1 - PEEK_DECAY ** (n - 1))
            : rest * i / (n - 1));
        const cut = (d, s) => d ? Math.round(frame[crossDim] * Math.min(d(i) * s, MAX_TAPER)) : 0;
        const [top, bottom] = [cut(topDepth, tStep), cut(bottomDepth, bStep)];
        // Every window grows with the ratio, the ones behind too: span -1
        // undoes the sign resized() gives a non-main window.
        return {...frame, [pos]: frame[pos] + (mainLast ? rest - step : step), [dim]: size,
            [crossPos]: frame[crossPos] + top, [crossDim]: frame[crossDim] - top - bottom,
            main: !i, axis: n > 1 && !peek ? axis : undefined, span: i ? -1 : 1, max: MAX_FAN_RATIO};
    });
}

// Layouts are defined by JSON files (see core/layouts/*.json):
//   {"name": "Tall", "type": "paned", ...options, "count": 1, "ratio": 0.5}
// type is one of the keys below; count and ratio are the starting main pane
// window count and size. makeLayout throws on a definition it can't use.
// A definition can also hold a layout for each of its tiles: see nested().
const TYPES = {
    'paned': (n, f, s, d) => paned(n, f, s, {
        axis: d.axis ?? 'x', main: d.main ?? 'y', sec: d.sec ?? 'y', mainLast: !!d.mainLast, reverseSec: !!d.reverseSec,
    }),
    'two-pane': (n, f, s, d) => twoPane(n, f, s, !!d.mainLast),
    'three-column': (n, f, s, d) => threeColumn(n, f, s, d.mainColumn ?? 'middle'),
    'fan': (n, f, s, d) => fan(n, f, s, d),
    'fullscreen': (n, frame) => Array.from({length: n}, () => ({...frame})),
    'floating': () => null,
};

// What a layout file can set for each type, for a settings window to build a
// form from: option -> [label, kind, hint]. kind is {value: label} choices (the
// first is the default), 'bool' (off unless true), 'ratio' (0.1 to 0.9),
// 'size' (0.1 to 0.99),
// 'count' (1 up), 'fraction' (0 to 1, where 0 leaves the option out), or
// 'share' (0 to 0.5 in hundredths, 0.05 unless set).
const STACK = {y: 'One above the other', x: 'Side by side'};
const EDGE_TAPER = {none: 'No', behind: 'Windows behind', front: 'Windows in front'};
const RATIO = ['Main pane size', 'ratio', 'Share of the screen, to start with'];
const COUNT = ['Main pane windows', 'count', 'To start with'];
const LAST = ['Main pane on the right or bottom', 'bool'];
export const OPTIONS = {
    'paned': {
        axis: ['Panes', {x: 'Side by side', y: 'One above the other'}],
        main: ['Windows in the main pane', STACK],
        sec: ['Windows in the other pane', STACK],
        mainLast: LAST,
        reverseSec: ['Fill the other pane from the far end', 'bool'],
        ratio: RATIO,
        count: COUNT,
    },
    'two-pane': {mainLast: LAST, ratio: RATIO},
    'three-column': {mainColumn: ['Main column', {middle: 'Middle', left: 'Left', right: 'Right'}], ratio: RATIO, count: COUNT},
    'fan': {
        axis: ['Fans out', {x: 'Across the screen', y: 'Down the screen'}],
        mainLast: ['Main window on the right or bottom', 'bool'],
        ratio: ['Window size', 'size', 'Share of the screen, to start with'],
        peekType: ['Peek type', {linear: 'Linear', exponential: 'Exponential'},
            'Windows behind peek out evenly, or each less than the one in front'],
        peek: ['Peek', 'fraction', 'Share of each window behind that shows; 0 to go by the window size'],
        topTaper: ['Top edge tapers', EDGE_TAPER, 'Or the left edge, in a fan down the screen'],
        topStep: ['Top shorter by', 'share', 'Share of the screen height, each layer'],
        bottomTaper: ['Bottom edge tapers', EDGE_TAPER, 'Or the right edge, in a fan down the screen'],
        bottomStep: ['Bottom shorter by', 'share', 'Share of the screen height, each layer'],
    },
    'fullscreen': {},
    'floating': {},
};

export function makeLayout(def) {
    const type = TYPES[def?.type];
    if (typeof def?.name !== 'string' || !type)
        throw new Error(`a layout needs a "name" and a "type" (${Object.keys(TYPES).join(', ')})`);
    if (def.mainColumn && !['left', 'middle', 'right'].includes(def.mainColumn))
        throw new Error('"mainColumn" must be left, middle or right');
    if (def.peek !== undefined && !(def.peek > 0 && def.peek <= 1))
        throw new Error('"peek" must be a number above 0, up to 1');
    for (const k of ['taperStep', 'topStep', 'bottomStep'])
        if (def[k] !== undefined && !(def[k] >= 0 && def[k] <= 1))
            throw new Error(`"${k}" must be a number from 0 to 1`);
    for (const k of ['topTaper', 'bottomTaper'])
        if (def[k] && !['none', 'behind', 'front'].includes(def[k]))
            throw new Error(`"${k}" must be none, behind or front`);
    if (def.peekType && !['linear', 'exponential'].includes(def.peekType))
        throw new Error('"peekType" must be linear or exponential');
    for (const k of ['taper', 'taperFront'])  // the old whole-fan form, still read
        if (def[k] && !['none', 'top', 'bottom', 'both'].includes(def[k]))
            throw new Error(`"${k}" must be none, top, bottom or both`);
    for (const k of ['axis', 'main', 'sec']) {
        if (def[k] && !['x', 'y'].includes(def[k]))
            throw new Error(`"${k}" must be "x" or "y"`);
    }
    const maxRatio = def.type === 'fan' ? MAX_FAN_RATIO : MAX_RATIO;
    const layout = {
        name: def.name,
        maxRatio,
        count: Math.max(1, Math.round(def.count ?? 1)),
        // A fan's ratio is the width of its windows: half would hide most of each.
        ratio: Math.min(maxRatio, Math.max(0.1, def.ratio ?? (def.type === 'fan' ? 0.8 : 0.5))),
        frames: (n, frame, state) => type(n, frame, state, def),
        stacked: def.type === 'fan',  // windows overlap; the first is on top
    };
    return def.panes === undefined ? layout : nested(layout, def);
}

// "panes": [def, def, ...] puts a layout inside each tile of this one: the
// outer layout is worked out for one window per pane, and each of its rects
// becomes the screen of that pane's own layout. `assign` says which pane each
// window is in (Slate remembers, so a window stays put and can be dragged to
// another pane); a window it has no pane for goes to the emptiest, which deals
// a fresh set out in turn (1st to pane 0, 2nd to pane 1, ...). A pane with no
// windows isn't made: the outer layout is worked out for the ones that have.
// Rects are tagged with their `pane` and whether it is `stacked`, so Slate
// reorders a fan on its own.
// Each pane has a {count, ratio} of its own, kept in the outer one's state as
// state.panes[index] and starting as the file gives them; paneState() finds
// it for a rect's `pane`, making it if need be. A mouse resize changes the
// pane's ratio (rects keep their pane's `axis` tag, with `area` the pane's
// rect to measure against); `outer` is the pane's own rect from the outer
// layout, so dragging an edge that lies on the boundary between panes moves
// that boundary instead.
// ponytail: `outer` is the outermost layout's; a boundary between panes of a
// pane nested deeper can't be dragged.
// ponytail: the keys (shrink/expand-main, increase/decrease-main) and only
// they change the outer layout; a pane's count has no command.
function nested(outer, def) {
    if (!Array.isArray(def.panes) || def.panes.length < 2)
        throw new Error('"panes" must list at least two layouts');
    const panes = def.panes.map(pane => {
        if (pane?.type === 'floating')
            throw new Error('a pane cannot be floating');
        return makeLayout({name: def.name, ...pane});
    });
    // Panes added by dragging (see addPane) are numbered on from the file's own
    // and are plain ones of the outer layout: a column, in a layout of columns.
    const layoutOf = p => panes[p] ?? outer;
    // The panes in the order the outer layout takes them, with any the file has
    // gained since that was saved.
    const orderOf = state => [...new Set([...state.order ?? [], ...panes.keys()])];
    return {
        ...outer,
        stacked: panes.some(pane => pane.stacked),
        frames(n, frame, state, assign, shrinkSingle) {
            const order = orderOf(state);
            const at = Array.from({length: n}, (_, i) => order.includes(assign?.[i]) ? assign[i] : undefined);
            const sizes = Object.fromEntries(order.map(p => [p, at.filter(q => q === p).length]));
            at.forEach((p, i) => {
                if (p === undefined)
                    sizes[at[i] = order.reduce((a, b) => sizes[b] < sizes[a] ? b : a)]++;
            });
            const used = order.filter(p => sizes[p]);
            // Shrink single: all windows in one pane still leave room for
            // another, as if it held a window too.
            if (shrinkSingle && used.length === 1)
                used.splice(order.indexOf(used[0]) ? 0 : 1, 0, order.find(p => p !== used[0]));
            const regions = outer.frames(used.length, frame, state);
            if (!regions)
                return null;
            const inner = {};
            const area = {};
            used.forEach((p, j) => {
                if (!sizes[p])
                    return;
                const {x, y, w, h} = regions[j];
                area[p] = {x, y, w, h};
                inner[p] = layoutOf(p).frames(sizes[p], area[p], state.panes?.[p] ?? {count: layoutOf(p).count, ratio: layoutOf(p).ratio});
            });
            return at.map(p => {
                const r = inner[p].shift();
                return {...r, stacked: r.stacked ?? layoutOf(p).stacked, area: r.area ?? area[p],
                    pane: r.pane === undefined ? p : `${p}.${r.pane}`, outer: regions[used.indexOf(p)]};
            });
        },
        paneState(state, path) {
            const [p, ...rest] = `${path}`.split('.');
            const def = layoutOf(p);
            const own = (state.panes ??= {})[p] ??= {count: def.count, ratio: def.ratio};
            return rest.length ? def.paneState(own, rest.join('.')) : own;
        },
        // Where a new pane would go for a window dropped at `point`, near an
        // edge of pane `ref`: {index in state.order, region}, or null if no
        // new pane would come out on that side. `now` has the region of each
        // pane on screen, `used` those that still hold a window after the
        // drop. Every place in the order is tried, since which one is to the
        // left of `ref`, say, is up to the outer layout.
        newPane(state, frame, now, used, ref, point) {
            const order = orderOf(state);
            const kept = order.filter(p => used.includes(p));
            const before = (a, b, [pos, dim]) => a[pos] + a[dim] <= b[pos];
            const r = now[ref];
            const sides = [['x', 'w'], ['y', 'h']].flatMap(axis => {
                const at = (point[axis[0]] - r[axis[0]]) / r[axis[1]];
                return [{axis, far: false, at}, {axis, far: true, at: 1 - at}];
            }).filter(side => side.at < EDGE).sort((a, b) => a.at - b.at);
            for (const {axis, far} of sides) {
                // Is a beyond b, on the side dropped on?
                const beyond = (a, b) => far ? before(b, a, axis) : before(a, b, axis);
                let best = null;
                for (let i = 0; i <= kept.length; i++) {
                    const list = [...kept.slice(0, i), null, ...kept.slice(i)];
                    const regions = outer.frames(list.length, frame, state);
                    const region = regions[i];
                    // Beyond `ref`, on top of nothing, and not past a pane
                    // that was already beyond `ref`.
                    const fits = list.every((p, j) => p === null ||
                        (['x', 'y'].some((pos, k) => {
                            const a = [pos, 'wh'[k]];
                            return before(region, regions[j], a) || before(regions[j], region, a);
                        }) &&
                        (p === ref ? beyond(region, regions[j]) : !(beyond(now[p], r) && beyond(region, regions[j])))));
                    const distance = Math.hypot(region.x + region.w / 2 - point.x, region.y + region.h / 2 - point.y);
                    if (fits && !(best?.distance <= distance))
                        best = {index: i ? order.indexOf(kept[i - 1]) + 1 : order.indexOf(kept[0]), region, distance};
                }
                if (best)
                    return best;
            }
            return null;
        },
        // Puts a pane at `index` in the order and returns its number, for Slate
        // to put a window in: one of the file's own if any is not in `used`
        // (`prefer`, if it can be), else a new one.
        addPane(state, index, used, prefer) {
            const order = state.order = orderOf(state);
            const free = panes.map((_, i) => i).filter(p => !used.includes(p));
            const id = free.includes(prefer) ? prefer : free[0] ?? Math.max(...order) + 1;
            const old = order.indexOf(id);
            order.splice(index, 0, id);
            if (old >= 0)
                order.splice(old < index ? old : old + 1, 1);
            return id;
        },
        // Drops the added panes that aren't in `held`; the file's own stay.
        forgetPanes(state, held) {
            for (const p of state.order?.filter(q => q >= panes.length && !held.has(q)) ?? []) {
                state.order.splice(state.order.indexOf(p), 1);
                delete state.panes?.[p];
            }
        },
    };
}

// The file name (less .json) for a new layout called `name`: never one in
// `taken`, so it can't silently replace a built-in or another of the user's.
export function fileKey(name, taken) {
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'layout';
    let key = slug;
    for (let i = 2; taken.includes(key); i++)
        key = `${slug}-${i}`;
    return key;
}

// The layouts that ship in core/layouts/ and so have keybindings.
export const BUILTIN = ['tall', 'tall-right', 'wide', 'column', 'row', 'widescreen-tall', 'widescreen-tall-right',
    'two-pane', 'two-pane-right', '3column-left', 'middle-wide', '3column-right', 'fan', 'fan-left', 'fan-top', 'fan-bottom', 'column-fans', 'fullscreen', 'floating'];

// An SVG picture of the layout holding three windows, main pane highlighted.
export function layoutSvg(layout) {
    const W = 64, H = 44;
    const rects = layout.frames(3, {x: 0, y: 0, w: W, h: H}, {count: layout.count, ratio: layout.ratio}) ??
        [{x: 28, y: 18, w: 32, h: 22}, {x: 16, y: 12, w: 34, h: 24, main: true}, {x: 4, y: 4, w: 34, h: 24}];
    // Last to first, so that where windows overlap the earlier one is on top.
    const body = rects.reverse().map(r =>
        `<rect x="${r.x + 1.5}" y="${r.y + 1.5}" width="${r.w - 3}" height="${r.h - 3}" rx="2" ` +
        `fill="${r.main ? '#3584e4' : '#9a9996'}" stroke="#ffffff" stroke-opacity=".6"/>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>`;
}
