// Slate core: decides where windows go. It knows nothing about any window
// system; everything it needs comes through the `platform` object:
//
//   screens()            -> [{id, key, name, frame}]   usable area of each screen;
//                           key names the physical monitor so its layouts
//                           come back when it is plugged in again
//   activeSpace(screen)  -> space id        the space showing on that screen
//   currentScreen()      -> screen id       screen to act on when nothing is focused
//   window(id)           -> {screen, space, frame, tileable} | null
//   focusedWindow()      -> id | null
//   setFrame(id, rect), focus(id), moveToScreen(id, screen)
//   restack(ids)         put these overlapping windows in this order, first on top
//   warpPointer({x, y}), showMessage(text, screen, svgIcon)
//
// The platform reports changes with add/remove/focused/dragEnded/resized and
// then calls reflow() (debounced as it sees fit). command() reflows itself.
// During a drag it can ask dropRect() what to highlight.
//
// `monitors` is the state worth saving between sessions:
//   {[screen key]: {name, layout, spaces: {[space]: {layout, states: {[layout]: {count, ratio}}}}}}
//   (a nested layout's state also has panes: {[index]: {count, ratio}} and
//   order, once a pane was added by dragging; see layouts.js)
//   sameForAll: unless false, every space on the monitor uses the monitor's layout.
//   shrinkSingle: if true, a lone window gets the main pane of a two-window layout.
// A space with no layout of its own uses its monitor's, then the first in the cycle.

import {BUILTIN, MAX_RATIO, layoutSvg} from './layouts.js';

export const DEFAULTS = {
    available: {},  // layout key -> makeLayout() result
    layouts: ['tall', 'wide', 'fullscreen', 'column', 'fan', 'column-fans'],  // the ones cycle-layout visits
    margin: 0,
    resizeStep: 0.05,
    mouseFollowsFocus: false,
};

export const COMMANDS = [
    'cycle-layout', 'cycle-layout-backward',
    'shrink-main', 'expand-main', 'increase-main', 'decrease-main',
    'focus-ccw', 'focus-cw', 'focus-main',
    'swap-ccw', 'swap-cw', 'swap-main',
    'focus-screen-ccw', 'focus-screen-cw', 'swap-screen-ccw', 'swap-screen-cw',
    'toggle-float', 'toggle-tiling', 'reflow', 'display-current-layout',
    ...BUILTIN.map(key => `select-${key}-layout`),
];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const inset = (r, d) => ({...r, x: r.x + d, y: r.y + d, w: r.w - 2 * d, h: r.h - 2 * d});
const MIN_HEIGHT = 80;  // a top/bottom drag can't shrink a window past this
const contains = (r, p) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
// How near a pane's edge, in pixels, the mouse has to take hold to drag it: a
// window's resize border reaches a little outside the window.
const GRAB = 16;
const mod = (i, n) => ((i % n) + n) % n;

export class Slate {
    constructor(platform, config = {}) {
        this.platform = platform;
        this.config = {...DEFAULTS, ...config};
        this.enabled = true;
        this.order = [];              // every managed window id, in tiling order
        this.floating = new Set();
        this.paneOf = new Map();      // window id -> its pane in a nested layout
        this.monitors = {};
        this.lastFocused = new Map(); // "screen:space" -> window id
        this.heights = new Map();     // window id -> {top, bottom} px a top/bottom drag cut from its layout frame
    }

    // --- events from the platform ---

    add(id, floating = false) {
        if (!this.order.includes(id))
            this.order.push(id);
        if (floating)
            this.floating.add(id);
    }

    remove(id) {
        this.order = this.order.filter(other => other !== id);
        this.floating.delete(id);
        this.paneOf.delete(id);
        this.heights.delete(id);
    }

    focused(id) {
        const w = this.platform.window(id);
        if (!w)
            return;
        this.lastFocused.set(`${w.screen}:${w.space}`, id);
        // In a stacked layout the focused window is pulled out and put on top;
        // the rest keep their order.
        const stack = this._stack(this._group(w.screen, w.space), id);
        if (stack && stack.indexOf(id) > 0)
            this._arrange(stack, [id, ...stack.filter(other => other !== id)]);
    }

    // A window was dropped at `point`.
    dragEnded(id, point) {
        const drop = this._drop(id, point);
        if (!drop)
            return;
        // Dropped into another place: back to the layout's size for both windows.
        this.heights.delete(id);
        if (drop.swap !== undefined) {
            this.heights.delete(drop.swap);
            return this._swap(id, drop.swap);
        }
        if (drop.index !== undefined)
            return void this.paneOf.set(id, drop.group.layout.addPane(drop.group.state, drop.index, drop.used, this.paneOf.get(id)));
        this.paneOf.set(id, drop.pane);
        this.order = this.order.filter(other => other !== id);
        this.order.splice(this.order.indexOf(drop.before), 0, id);
    }

    // The part of the screen to highlight while a window is dragged over
    // `point`: what dropping it there would give it, or null for nothing.
    dropRect(id, point) {
        const drop = this.enabled ? this._drop(id, point) : null;
        if (!drop)
            return null;
        const {x, y, w, h} = inset(drop.rect, Math.floor(this.config.margin / 2));
        return {x, y, w, h};
    }

    // What dropping a window at `point` does, or null for nothing:
    //   {swap}           trade places with that window, the tile under it
    //   {pane, before}   in a nested layout, join the pane under it, ahead of that window
    //   {pane, index}    or, near an edge of the pane where the outer layout can
    //                    fit another, get a pane of its own there, `used` being
    //                    the panes the other windows are in
    // and `rect`, the area concerned.
    _drop(id, point) {
        const group = this._groupOf(id);
        const own = group?.assignments?.find(a => a.id === id);
        if (!own)   // floating, or not tiled for now
            return null;
        const all = group.assignments;
        const hit = all.find(a => a !== own && contains(a.rect, point));
        const at = hit ?? all.find(a => a.rect.outer && contains(a.rect.outer, point));
        if (!at)
            return null;
        if (at.rect.pane === undefined)
            return {swap: at.id, rect: at.rect};
        const paneOf = a => this.paneOf.get(a.id);
        const [pane, from] = [paneOf(at), paneOf(own)];
        const used = all.filter(a => a !== own).map(paneOf);
        if (used.includes(pane)) {      // else it is alone in its pane already
            const now = Object.fromEntries(all.map(a => [paneOf(a), a.rect.outer]));
            const place = group.layout.newPane(group.state, group.area, now, used, pane, point);
            if (place)
                return {group, pane, index: place.index, used, rect: place.region};
        }
        if (pane !== from)
            return {pane, before: at.id, rect: at.rect.outer};
        return hit ? {swap: hit.id, rect: hit.rect} : null;
    }

    // The user resized a tiled window to `frame`: move the pane boundary by as much
    // as the window grew or shrank. Using the change, not the new size, keeps a
    // window that shares its pane from dragging all its siblings along with it.
    // `from` and `to` are where the mouse button went down and came up, if known.
    resized(id, frame, from, to) {
        const group = this._groupOf(id);
        const a = group?.assignments?.find(other => other.id === id);
        if (!a)
            return;
        if (this._resizedOuter(group, a, frame, from, to))
            return;
        // A top/bottom drag shrinks that one window in place; _group re-applies
        // it until the window is dropped elsewhere or the layout changes. Not
        // when the fan runs down the screen, where up and down is the window's
        // own size (the ratio, below).
        if (a.rect.axis !== 'y')
            this._resizedHeight(id, a, frame);
        if (!a.rect.axis)
            return;
        const dim = a.rect.axis === 'x' ? 'w' : 'h';
        // In a nested layout it is the window's own pane that is resized.
        const nested = a.rect.pane !== undefined;
        const state = nested ? group.layout.paneState(group.state, a.rect.pane) : group.state;
        const delta = (frame[dim] - a.frame[dim]) * (a.rect.span ?? 1) / (nested ? a.rect.area : group.area)[dim];
        state.ratio = clamp(state.ratio + (a.rect.main ? delta : -delta), 0.1, a.rect.max ?? MAX_RATIO);
    }

    // In a nested layout, a window edge dragged on the boundary between the
    // outer layout's panes moves that boundary. True if it did.
    // Goes by the mouse when it can: taking hold of a window behind in a fan
    // brings it to the front, so its edge may be on the boundary no longer.
    _resizedOuter(group, a, frame, from, to) {
        const o = a.rect.outer;
        if (!o?.axis)
            return false;
        const [pos, dim] = o.axis === 'x' ? ['x', 'w'] : ['y', 'h'];
        const end = r => r[pos] + r[dim];
        // The window's tile touches the boundary on that side, the boundary
        // isn't the screen edge, and that edge of the window moved.
        const lo = a.rect[pos] === o[pos] && o[pos] > group.area[pos] && frame[pos] !== a.frame[pos];
        const hi = end(a.rect) === end(o) && end(o) < end(group.area) && end(frame) !== end(a.frame);
        const near = at => !!from && !!to && frame[dim] !== a.frame[dim] &&
            at > group.area[pos] && at < end(group.area) && Math.abs(from[pos] - at) <= GRAB;
        const [nearLo, nearHi] = [near(o[pos]), near(end(o))];
        if (!lo && !hi && !nearLo && !nearHi)
            return false;
        const grown = nearLo ? from[pos] - to[pos] : nearHi ? to[pos] - from[pos] : frame[dim] - a.frame[dim];
        const delta = grown * (o.span ?? 1) / group.area[dim];
        group.state.ratio = clamp(group.state.ratio + (o.main ? delta : -delta), 0.1, group.layout.maxRatio);
        return true;
    }

    // Remember how far a top/bottom drag pushed this window's edges in from its
    // layout frame (`a.base`). reflow puts it back there each time until the
    // layout frame itself changes. Never collapses it below a usable height.
    _resizedHeight(id, a, frame) {
        const dead = v => Math.abs(v) < 3 ? 0 : v;  // window managers nudge by a pixel
        let top = Math.max(0, dead(Math.round(frame.y - a.base.y)));
        let bottom = Math.max(0, dead(Math.round((a.base.y + a.base.h) - (frame.y + frame.h))));
        top = Math.min(top, a.base.h - MIN_HEIGHT);
        bottom = Math.min(bottom, a.base.h - MIN_HEIGHT - top);
        if (top <= 0 && bottom <= 0)
            this.heights.delete(id);
        else
            this.heights.set(id, {top: Math.max(0, top), bottom: Math.max(0, bottom)});
    }

    reflow() {
        if (!this.enabled)
            return;
        // Every screen's visible space gets an entry in `monitors`, windows or not,
        // so settings can offer a layout for it.
        for (const s of this.platform.screens())
            this._group(s.id, this.platform.activeSpace(s.id));
        const groups = new Map();
        for (const id of this.order) {
            const w = this.platform.window(id);
            if (w)
                groups.set(`${w.screen}:${w.space}`, w);
        }
        for (const {screen, space} of groups.values()) {
            const group = this._group(screen, space);
            // Panes made by dragging go once their last window does. One that is
            // only minimized, say, still holds its pane.
            group.layout?.forgetPanes?.(group.state, new Set(this.order.filter(id => {
                const w = this.platform.window(id);
                return w && w.screen === screen && w.space === space && !this.floating.has(id);
            }).map(id => this.paneOf.get(id))));
            for (const {id, frame} of group.assignments ?? [])
                this.platform.setFrame(id, frame);
            if (group.stacked && group.ids.length > 1)
                this.platform.restack(group.ids);
        }
    }

    // --- commands ---

    command(name) {
        const p = this.platform;
        const focused = p.focusedWindow();
        const at = (focused !== null && p.window(focused)) || {screen: p.currentScreen()};
        const group = this._group(at.screen, at.space ?? p.activeSpace(at.screen));
        const {ids, state} = group;
        // Layout commands change the whole monitor when its spaces share a layout.
        const space = group.monitor && group.monitor.sameForAll !== false ? group.monitor : group.space;
        const i = ids.indexOf(focused);
        const dir = /(ccw|backward)$/.test(name) ? -1 : 1;
        const select = name.match(/^select-(.+)-layout$/)?.[1];
        const keys = this._layoutKeys();

        if (!state)  // unknown screen, or no layouts at all
            return;
        if (select) {
            if (!keys.includes(select))
                return;
            space.layout = select;
            this.heights.clear();   // a new layout sizes its windows afresh
            this._showLayout(at.screen, select);
        } else if (name.startsWith('cycle-layout')) {
            const index = keys.indexOf(group.layoutKey);
            space.layout = keys[index < 0 ? 0 : mod(index + dir, keys.length)];
            this.heights.clear();
            this._showLayout(at.screen, space.layout);
        } else if (name === 'display-current-layout') {
            this._showLayout(at.screen, group.layoutKey);
        } else if (name === 'shrink-main' || name === 'expand-main') {
            const step = name === 'expand-main' ? this.config.resizeStep : -this.config.resizeStep;
            state.ratio = clamp(state.ratio + step, 0.1, group.layout.maxRatio);
        } else if (name === 'increase-main' || name === 'decrease-main') {
            state.count = Math.max(1, state.count + (name === 'increase-main' ? 1 : -1));
        } else if (name === 'focus-cw' || name === 'focus-ccw') {
            if (ids.length) {
                // Stacked, focusing a window brings it to the top, which pages
                // backward by itself; forward, the top window has to go to the
                // bottom or the top two would just trade places for ever.
                // A stack is paged through on its own: in a nested layout
                // that is the focused window's pane, not the whole screen.
                const stack = this._stack(group, focused);
                const ring = stack ?? ids;
                const j = ring.indexOf(focused);
                if (stack && j === 0 && dir > 0)
                    this._arrange(stack, [...stack.slice(1), stack[0]]);
                this._focus(j < 0 ? ids[0] : ring[mod(j + dir, ring.length)]);
            }
        } else if (name === 'focus-main') {
            // The first window of each pane; a layout that isn't nested has
            // one. From one of them, go on to the next pane's.
            const seen = new Set();
            const mains = (group.assignments ?? []).filter(a => !seen.has(a.rect.pane) && seen.add(a.rect.pane)).map(a => a.id);
            const t = mains.indexOf(focused);
            if (ids.length)
                this._focus(mains[t + 1] ?? ids[0]);
        } else if (name === 'swap-cw' || name === 'swap-ccw') {
            if (i >= 0)
                this._swap(focused, ids[mod(i + dir, ids.length)]);
        } else if (name === 'swap-main') {
            if (i > 0)
                this._swap(focused, ids[0]);
        } else if (name.startsWith('focus-screen') || name.startsWith('swap-screen')) {
            const screens = p.screens().sort((a, b) => a.frame.x - b.frame.x || a.frame.y - b.frame.y);
            const here = screens.findIndex(s => s.id === at.screen);
            const target = screens[mod(here + dir, screens.length)];
            if (target.id === at.screen)
                return;
            if (name.startsWith('swap-screen')) {
                if (focused !== null)
                    p.moveToScreen(focused, target.id);
            } else {
                const there = this._group(target.id, p.activeSpace(target.id));
                const last = this.lastFocused.get(there.key);
                const id = there.ids.includes(last) ? last : there.ids[0];
                if (id === undefined)
                    p.warpPointer({x: target.frame.x + target.frame.w / 2, y: target.frame.y + target.frame.h / 2});
                else
                    this._focus(id);
            }
        } else if (name === 'toggle-float') {
            if (focused === null)
                return;
            if (!this.floating.delete(focused))
                this.floating.add(focused);
        } else if (name === 'toggle-tiling') {
            this.enabled = !this.enabled;
            p.showMessage(this.enabled ? 'Tiling on' : 'Tiling off', at.screen);
        } else if (name !== 'reflow') {
            return;
        }
        this.reflow();
    }

    // --- internals ---

    _layoutKeys() {
        const keys = this.config.layouts.filter(key => key in this.config.available);
        return keys.length ? keys : Object.keys(this.config.available).slice(0, 1);
    }

    // Everything about one screen+space: its tiled windows, layout, and where they go.
    _group(screen, spaceId) {
        const key = `${screen}:${spaceId}`;
        const s = this.platform.screens().find(other => other.id === screen);
        if (!s)
            return {key, ids: [], assignments: null};
        const monitor = this.monitors[s.key] ??= {layout: null, spaces: {}};
        monitor.name = s.name;
        const space = (monitor.spaces ??= {})[spaceId] ??= {layout: null, states: {}};
        const available = this.config.available;
        const choices = monitor.sameForAll !== false ? [monitor.layout] : [space.layout, monitor.layout];
        const layoutKey = choices.find(k => k in available) ?? this._layoutKeys()[0];
        const layout = available[layoutKey];
        const state = layout && ((space.states ??= {})[layoutKey] ??= {count: layout.count, ratio: layout.ratio});

        const ids = this.order.filter(id => {
            const w = this.platform.window(id);
            return w && w.tileable && !this.floating.has(id) && w.screen === screen && w.space === spaceId;
        });

        const half = Math.floor(this.config.margin / 2);
        const area = inset(s.frame, half);
        const shrink = monitor.shrinkSingle && ids.length === 1 ? 2 : ids.length;
        const rects = layout?.frames(shrink, area, state, ids.map(id => this.paneOf.get(id)), !!monitor.shrinkSingle)?.slice(0, ids.length);
        const assignments = rects?.map((rect, n) => {
            // Where a nested layout put the window is where it stays.
            // ponytail: only the outermost pane is remembered; a nested
            // layout inside a pane deals its windows out afresh each time.
            if (rect.pane !== undefined)
                this.paneOf.set(ids[n], +`${rect.pane}`.split('.')[0]);
            const id = ids[n];
            const {x, y, w, h} = inset(rect, half);
            const base = {x, y, w, h};
            // A top/bottom drag sticks to the window, re-applied over whatever
            // layout frame it has now (so it survives a fan restack on focus),
            // clamped to fit. dragEnded and a layout change clear it.
            const cut = this.heights.get(id);
            const top = cut ? Math.max(0, Math.min(cut.top, base.h - MIN_HEIGHT)) : 0;
            const bottom = cut ? Math.max(0, Math.min(cut.bottom, base.h - MIN_HEIGHT - top)) : 0;
            const frame = cut ? {...base, y: base.y + top, h: base.h - top - bottom} : base;
            return {id, rect, base, frame};
        });
        return {key, monitor, space, state, layout, layoutKey, stacked: !!layout?.stacked, ids, area, assignments};
    }

    // The windows stacked with `id`, top first, or null if it isn't in a stack.
    _stack(group, id) {
        const a = group.assignments?.find(other => other.id === id);
        if (!a || !(a.rect.stacked ?? group.stacked))
            return null;
        return group.assignments.filter(other => other.rect.pane === a.rect.pane).map(other => other.id);
    }

    _groupOf(id) {
        const w = this.platform.window(id);
        return w && this._group(w.screen, w.space);
    }

    _swap(a, b) {
        const i = this.order.indexOf(a);
        const j = this.order.indexOf(b);
        if (i < 0 || j < 0)
            return;
        [this.order[i], this.order[j]] = [b, a];
        // Trading places means trading panes too.
        const [pa, pb] = [this.paneOf.get(a), this.paneOf.get(b)];
        for (const [id, pane] of [[a, pb], [b, pa]]) {
            if (pane === undefined)
                this.paneOf.delete(id);
            else
                this.paneOf.set(id, pane);
        }
    }

    // Reorders one group's windows (`ids`, in tiling order) to `next` without
    // disturbing where other groups' windows sit in `order`.
    _arrange(ids, next) {
        const slots = ids.map(id => this.order.indexOf(id));
        slots.forEach((slot, n) => (this.order[slot] = next[n]));
    }

    _focus(id) {
        this.platform.focus(id);
        // Don't wait for the platform to report the focus back: a stacked layout
        // moves this window to the main slot now, in the reflow that follows.
        this.focused(id);
        const frame = this.platform.window(id)?.frame;
        if (this.config.mouseFollowsFocus && frame)
            this.platform.warpPointer({x: frame.x + frame.w / 2, y: frame.y + frame.h / 2});
    }

    // The layout of the screen the next command would act on, for the tray menu's checkmark.
    currentLayout() {
        const p = this.platform;
        const id = p.focusedWindow();
        const w = id !== null && p.window(id);
        const screen = w ? w.screen : p.currentScreen();
        return this._group(screen, w ? w.space : p.activeSpace(screen)).layoutKey ?? null;
    }

    _showLayout(screen, layoutKey) {
        const layout = this.config.available[layoutKey];
        this.platform.showMessage(layout.name, screen, layoutSvg(layout));
    }
}
