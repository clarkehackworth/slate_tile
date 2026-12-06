import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {BUILTIN, layoutSvg, makeLayout} from '../core/layouts.js';
import {COMMANDS, Slate} from '../core/slate.js';

const DIR = new URL('../core/layouts/', import.meta.url);
const FILES = readdirSync(DIR).filter(f => f.endsWith('.json'));
const LAYOUTS = Object.fromEntries(FILES.map(f =>
    [f.slice(0, -5), makeLayout(JSON.parse(readFileSync(new URL(f, DIR), 'utf8')))]));

const SCREEN = {x: 0, y: 30, w: 1920, h: 1050};
const area = r => r.w * r.h;
const overlap = (a, b) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// Layouts that give every window its own tile and leave no gaps.
const EXACT = ['tall', 'tall-right', 'wide', 'column', 'row', 'widescreen-tall', 'widescreen-tall-right'];

test('exact layouts cover the screen with no gaps or overlaps', () => {
    for (const key of EXACT) {
        for (const count of [1, 2, 3]) {
            for (const ratio of [0.5, 0.37]) {
                for (let n = 1; n <= 7; n++) {
                    const rects = LAYOUTS[key].frames(n, SCREEN, {count, ratio});
                    const where = `${key} n=${n} count=${count} ratio=${ratio}`;
                    assert.equal(rects.length, n, where);
                    assert.equal(rects.reduce((sum, r) => sum + area(r), 0), area(SCREEN), where);
                    for (const r of rects) {
                        assert.ok(r.w > 0 && r.h > 0, where);
                        assert.equal(overlap(r, SCREEN), area(r), `${where}: inside screen`);
                    }
                    for (let i = 0; i < n; i++) {
                        for (let j = i + 1; j < n; j++)
                            assert.equal(overlap(rects[i], rects[j]), 0, where);
                    }
                }
            }
        }
    }
});

test('tall puts the main window on the left at the main pane ratio', () => {
    const [main, a, b] = LAYOUTS.tall.frames(3, SCREEN, {count: 1, ratio: 0.6});
    assert.deepEqual({x: main.x, y: main.y, w: main.w, h: main.h}, {x: 0, y: 30, w: 1152, h: 1050});
    assert.deepEqual([a.x, a.y, a.w, a.h], [1152, 30, 768, 525]);
    assert.deepEqual([b.x, b.y, b.w, b.h], [1152, 555, 768, 525]);
});

test('tall-right mirrors tall and fills the secondary pane from the bottom', () => {
    const [main, a, b] = LAYOUTS['tall-right'].frames(3, SCREEN, {count: 1, ratio: 0.6});
    assert.deepEqual([main.x, main.w], [768, 1152]);
    assert.deepEqual([a.x, a.y, b.y], [0, 555, 30]);
});

test('two-pane stacks every extra window in the second pane', () => {
    const rects = LAYOUTS['two-pane'].frames(4, SCREEN, {count: 1, ratio: 0.5});
    assert.deepEqual([rects[0].x, rects[0].w], [0, 960]);
    assert.deepEqual(rects[1], rects[3]);
    assert.equal(rects[1].x, 960);
    assert.equal(LAYOUTS['two-pane-right'].frames(2, SCREEN, {count: 1, ratio: 0.5})[0].x, 960);
});

test('three column layouts place the main column and never overlap', () => {
    const x = key => LAYOUTS[key].frames(5, SCREEN, {count: 1, ratio: 0.5})[0].x;
    assert.deepEqual([x('3column-left'), x('middle-wide'), x('3column-right')], [0, 480, 960]);
    for (const key of ['3column-left', 'middle-wide', '3column-right']) {
        for (let n = 1; n <= 7; n++) {
            const rects = LAYOUTS[key].frames(n, SCREEN, {count: 2, ratio: 0.4});
            assert.equal(rects.length, n);
            for (let i = 0; i < n; i++) {
                for (let j = i + 1; j < n; j++)
                    assert.equal(overlap(rects[i], rects[j]), 0, `${key} n=${n}`);
            }
            // With two main windows, only n=3 leaves the third column empty.
            if (n !== 3)
                assert.equal(rects.reduce((sum, r) => sum + area(r), 0), area(SCREEN), `${key} n=${n}`);
        }
    }
});

test('fullscreen and floating', () => {
    assert.deepEqual(LAYOUTS.fullscreen.frames(2, SCREEN, {}), [SCREEN, SCREEN]);
    assert.equal(LAYOUTS.floating.frames(2, SCREEN, {}), null);
});

test('every built-in layout has a file, and draws as an icon', () => {
    assert.deepEqual(FILES.map(f => f.slice(0, -5)).sort(), [...BUILTIN].sort());
    for (const layout of Object.values(LAYOUTS))
        assert.match(layoutSvg(layout), /^<svg .*(<rect [^>]+\/>){3}<\/svg>$/);
});

test('layout files can set the starting split, and bad ones are rejected', () => {
    const custom = makeLayout({name: 'Big Tall', type: 'paned', ratio: 0.7, count: 2});
    assert.deepEqual([custom.ratio, custom.count], [0.7, 2]);
    assert.throws(() => makeLayout({name: 'x', type: 'spiral'}), /type/);
    assert.throws(() => makeLayout({type: 'paned'}), /name/);
    assert.throws(() => makeLayout({name: 'x', type: 'paned', axis: 'z'}), /axis/);
    assert.throws(() => makeLayout(null));
});

// A window system that lives in a couple of Maps.
function fake(windowCount = 3, screens = [{id: 0, frame: {x: 0, y: 0, w: 1000, h: 800}}]) {
    const p = {
        windows: new Map(),
        focus_: null,
        messages: [],
        pointer: null,
        screens: () => screens.map(s => ({key: `mon${s.id}`, name: `Monitor ${s.id}`, ...s})),
        activeSpace: () => 0,
        currentScreen: () => 0,
        window: id => p.windows.get(id) ?? null,
        focusedWindow: () => p.focus_,
        setFrame: (id, frame) => (p.windows.get(id).frame = frame),
        focus: id => (p.focus_ = id),
        moveToScreen: (id, screen) => (p.windows.get(id).screen = screen),
        warpPointer: point => (p.pointer = point),
        showMessage: text => p.messages.push(text),
    };
    const slate = new Slate(p, {available: LAYOUTS});
    for (let id = 1; id <= windowCount; id++) {
        p.windows.set(id, {screen: 0, space: 0, tileable: true, frame: {x: 0, y: 0, w: 100, h: 100}});
        slate.add(id);
    }
    p.focus_ = 1;
    slate.reflow();
    return {p, slate, frame: id => p.windows.get(id).frame};
}

test('reflow tiles windows in order', () => {
    const {frame} = fake();
    assert.deepEqual(frame(1), {x: 0, y: 0, w: 500, h: 800});
    assert.deepEqual(frame(2), {x: 500, y: 0, w: 500, h: 400});
    assert.deepEqual(frame(3), {x: 500, y: 400, w: 500, h: 400});
});

test('floating, untileable and other-space windows are left alone', () => {
    const {p, slate, frame} = fake(4);
    slate.command('toggle-float');          // window 1
    p.windows.get(2).tileable = false;
    p.windows.get(3).space = 1;
    for (const id of [1, 2])
        p.windows.get(id).frame = 'untouched';
    slate.reflow();
    assert.equal(frame(1), 'untouched');
    assert.equal(frame(2), 'untouched');
    assert.deepEqual(frame(3), {x: 0, y: 0, w: 1000, h: 800});   // alone on space 1
    assert.deepEqual(frame(4), {x: 0, y: 0, w: 1000, h: 800});   // alone on space 0
});

test('focus and swap commands walk the tiling order', () => {
    const {p, slate, frame} = fake();
    slate.command('focus-cw');
    assert.equal(p.focus_, 2);
    slate.command('focus-ccw');
    slate.command('focus-ccw');
    assert.equal(p.focus_, 3);
    slate.command('swap-main');
    assert.deepEqual(slate.order, [3, 2, 1]);
    assert.equal(frame(3).w, 500);
    assert.equal(frame(3).h, 800);
    slate.command('swap-cw');
    assert.deepEqual(slate.order, [2, 3, 1]);
    slate.command('focus-main');
    assert.equal(p.focus_, 2);
});

test('by default a monitor uses one layout on every space', () => {
    const {slate} = fake();
    slate.command('cycle-layout');
    assert.equal(slate.monitors.mon0.layout, 'wide');
    assert.equal(slate._group(0, 1).layoutKey, 'wide');
});

test('layout commands change the layout for that space only', () => {
    const {p, slate, frame} = fake();
    slate.monitors.mon0.sameForAll = false;
    slate.command('cycle-layout');
    assert.deepEqual(p.messages, ['Wide']);
    assert.deepEqual(frame(1), {x: 0, y: 0, w: 1000, h: 400});
    slate.command('cycle-layout-backward');
    slate.command('cycle-layout-backward');
    assert.equal(p.messages.at(-1), 'Column');
    slate.command('select-fullscreen-layout');
    assert.deepEqual(frame(3), {x: 0, y: 0, w: 1000, h: 800});
    slate.command('select-row-layout');     // not in the configured list
    assert.equal(p.messages.at(-1), 'Fullscreen');
    assert.equal(slate._group(0, 1).layoutKey, 'tall');
});

test('layouts are remembered per physical monitor and space', () => {
    const screens = [{id: 0, key: 'dell', frame: {x: 0, y: 0, w: 1000, h: 800}}];
    const {p, slate, frame} = fake(3, screens);
    slate.monitors.dell.sameForAll = false;
    slate.command('cycle-layout');                       // wide on dell, space 0
    assert.equal(slate.monitors.dell.spaces[0].layout, 'wide');
    assert.equal(slate.monitors.dell.name, 'Monitor 0');

    // Saved, restored in a new session, and the monitor comes back as screen 1.
    const saved = JSON.parse(JSON.stringify(slate.monitors));
    const later = new Slate(p, {available: LAYOUTS});
    later.monitors = saved;
    screens.splice(0, 1, {id: 0, key: 'laptop', frame: {x: 0, y: 0, w: 1000, h: 800}},
        {id: 1, key: 'dell', frame: {x: 1000, y: 0, w: 1000, h: 800}});
    for (const id of [1, 2, 3]) {
        p.windows.get(id).screen = 1;
        later.add(id);
    }
    later.reflow();
    assert.deepEqual(frame(1), {x: 1000, y: 0, w: 1000, h: 400});   // wide
    assert.ok(later.monitors.laptop.spaces[0], 'empty screens are recorded too');
    assert.equal(later._group(0, 0).layoutKey, 'tall');             // laptop: default

    // A monitor-wide layout applies to spaces that haven't picked one.
    later.monitors.dell.layout = 'fullscreen';
    assert.equal(later._group(1, 7).layoutKey, 'fullscreen');
    assert.equal(later._group(1, 0).layoutKey, 'wide');
    later.monitors.dell.spaces[0].layout = 'deleted-layout-file';
    assert.equal(later._group(1, 0).layoutKey, 'fullscreen');

    // Same for all workspaces: space choices are ignored and commands set the monitor's.
    later.monitors.dell.spaces[0].layout = 'wide';
    later.monitors.dell.sameForAll = true;
    assert.equal(later._group(1, 0).layoutKey, 'fullscreen');
    p.focus_ = 1;
    later.command('select-tall-layout');
    assert.deepEqual([later.monitors.dell.layout, later.monitors.dell.spaces[0].layout], ['tall', 'wide']);
    assert.equal(later._group(1, 7).layoutKey, 'tall');
});

test('main pane ratio and count', () => {
    const {slate, frame} = fake();
    slate.command('expand-main');
    assert.equal(frame(1).w, 550);
    slate.command('shrink-main');
    slate.command('shrink-main');
    assert.equal(frame(1).w, 450);
    slate.command('increase-main');
    assert.deepEqual(frame(2), {x: 0, y: 400, w: 450, h: 400});
    slate.command('decrease-main');
    slate.command('decrease-main');
    assert.equal(frame(2).x, 450);
});

test('margins leave an even gap everywhere', () => {
    const {slate, frame} = fake(2);
    slate.config.margin = 10;
    slate.reflow();
    assert.deepEqual(frame(1), {x: 10, y: 10, w: 485, h: 780});
    assert.deepEqual(frame(2), {x: 505, y: 10, w: 485, h: 780});
});

test('dropping a window on another tile swaps them', () => {
    const {slate} = fake();
    slate.dragEnded(1, {x: 700, y: 600});
    assert.deepEqual(slate.order, [3, 2, 1]);
    slate.dragEnded(3, {x: 100, y: 100});   // dropped on itself
    assert.deepEqual(slate.order, [3, 2, 1]);
});

test('resizing a tiled window sets the main pane ratio', () => {
    const {slate, frame} = fake();
    slate.resized(1, {x: 0, y: 0, w: 700, h: 800});
    slate.reflow();
    assert.equal(frame(1).w, 700);
    slate.resized(2, {x: 600, y: 0, w: 400, h: 400});
    slate.reflow();
    assert.equal(frame(1).w, 600);
});

test('resizing one of several windows in a pane moves the boundary only as far as dragged', () => {
    const {slate, frame} = fake(4);
    slate.command('select-column-layout');      // 500 | 167 | 167 | 166
    const before = frame(1).w;
    slate.resized(2, {...frame(2), w: frame(2).w - 60});
    slate.reflow();
    assert.equal(frame(1).w, before + 60);
});

test('resizing a window alone on the screen leaves the ratio alone', () => {
    const {slate, p, frame} = fake(1);
    slate.resized(1, {x: 0, y: 0, w: 300, h: 800});
    p.windows.set(2, {screen: 0, space: 0, tileable: true, frame: {}});
    slate.add(2);
    slate.reflow();
    assert.equal(frame(1).w, 500);
});

test('screen commands move focus and windows between screens', () => {
    const screens = [{id: 0, frame: {x: 0, y: 0, w: 1000, h: 800}}, {id: 1, frame: {x: 1000, y: 0, w: 800, h: 600}}];
    const {p, slate, frame} = fake(3, screens);
    slate.command('focus-screen-cw');       // nothing there yet
    assert.deepEqual(p.pointer, {x: 1400, y: 300});
    slate.command('swap-screen-cw');
    assert.deepEqual(frame(1), {x: 1000, y: 0, w: 800, h: 600});
    assert.deepEqual(frame(2), {x: 0, y: 0, w: 500, h: 800});
    p.focus_ = 2;
    slate.command('focus-screen-ccw');
    assert.equal(p.focus_, 1);
});

test('toggle-tiling stops reflow', () => {
    const {p, slate, frame} = fake();
    slate.command('toggle-tiling');
    p.windows.get(1).frame = 'untouched';
    slate.reflow();
    assert.equal(frame(1), 'untouched');
    assert.deepEqual(p.messages, ['Tiling off']);
});

test('removing a window closes the gap', () => {
    const {p, slate, frame} = fake();
    p.windows.delete(2);
    slate.remove(2);
    slate.reflow();
    assert.deepEqual(frame(3), {x: 500, y: 0, w: 500, h: 800});
});

test('every command has a keybinding in the GNOME schema, and vice versa', () => {
    const xml = readFileSync(new URL('../gnome/schemas/org.gnome.shell.extensions.slate.gschema.xml', import.meta.url), 'utf8');
    const bindings = [...xml.matchAll(/<key name="([^"]+)" type="as">/g)]
        .map(m => m[1])
        .filter(name => !['layouts', 'float-classes', 'app-workspace-exclude'].includes(name));
    assert.deepEqual(bindings.sort(), [...COMMANDS].sort());
});
