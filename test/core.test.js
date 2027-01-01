import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {BUILTIN, OPTIONS, fileKey, layoutSvg, makeLayout} from '../core/layouts.js';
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

test('fan gives every window the main width, each one step further out', () => {
    const xw = key => LAYOUTS[key].frames(3, SCREEN, {count: 1, ratio: 0.8}).map(r => [r.x, r.y, r.w, r.h]);
    assert.deepEqual(xw('fan'), [[384, 30, 1536, 1050], [192, 51, 1536, 1029], [0, 72, 1536, 1008]]);
    assert.deepEqual(xw('fan-left'), [[0, 30, 1536, 1050], [192, 51, 1536, 1029], [384, 72, 1536, 1008]]);
    assert.deepEqual(xw('fan-top'), [[0, 30, 1920, 840], [38, 135, 1844, 840], [77, 240, 1766, 840]]);
    assert.deepEqual(xw('fan-bottom'), [[0, 240, 1920, 840], [38, 135, 1844, 840], [77, 30, 1766, 840]]);
    assert.equal(LAYOUTS['fan-top'].frames(2, SCREEN, {count: 1, ratio: 0.8})[1].axis, 'y');
    assert.deepEqual(LAYOUTS.fan.frames(1, SCREEN, {count: 1, ratio: 0.8}), [{...SCREEN, main: true, axis: undefined, span: 1, max: 0.99}]);
    assert.equal(LAYOUTS.fan.ratio, 0.95);
    // Left out of the file, a fan's ratio is 0.8 (any other layout's 0.5), in a pane too.
    assert.equal(makeLayout({name: 'x', type: 'fan'}).ratio, 0.8);
    assert.deepEqual(makeLayout({name: 'x', type: 'two-pane', panes: [{type: 'fan', mainLast: true}, {type: 'fan'}]})
        .frames(4, SCREEN, {count: 1, ratio: 0.5}).map(r => [r.x, r.w]), [[192, 768], [960, 768], [0, 768], [1152, 768]]);
    // Exponential peek: the first window behind peeks out most, each one after
    // it less (linear would step 0, 192, 384). The last still sits at the edge.
    assert.deepEqual(makeLayout({name: 'x', type: 'fan', peekType: 'exponential'})
        .frames(3, SCREEN, {count: 1, ratio: 0.8}).map(r => r.x), [0, 256, 384]);
    assert.throws(() => makeLayout({name: 'x', type: 'fan', peekType: 'curvy'}), /peekType/);
    // The main window is drawn last in the icon, on top.
    assert.match(layoutSvg(LAYOUTS.fan), /#9a9996.*#9a9996.*#3584e4/);
});

test('fan with taper makes each window behind shorter', () => {
    const yh = (def, n = 3) => makeLayout({name: 'x', type: 'fan', ...def}).frames(n, SCREEN, {count: 1, ratio: 0.8}).map(r => [r.y, r.h]);
    assert.deepEqual(yh({topTaper: 'none'}), [[30, 1050], [30, 1050], [30, 1050]]);
    assert.deepEqual(yh({topTaper: 'behind', topStep: 0.1}), [[30, 1050], [135, 945], [240, 840]]);
    assert.deepEqual(yh({bottomTaper: 'behind', bottomStep: 0.1}), [[30, 1050], [30, 945], [30, 840]]);
    assert.deepEqual(yh({topTaper: 'behind', bottomTaper: 'behind'}), [[30, 1050], [83, 944], [135, 840]]);   // 0.05 a layer unless set
    assert.deepEqual(yh({topTaper: 'behind', bottomTaper: 'behind', topStep: 0, bottomStep: 0}), [[30, 1050], [30, 1050], [30, 1050]]);
    // Each edge moves in by its own step; a deep stack stops at 0.3 of the height.
    assert.deepEqual(yh({topTaper: 'behind', bottomTaper: 'behind', topStep: 0.1, bottomStep: 0}), [[30, 1050], [135, 945], [240, 840]]);
    assert.deepEqual(yh({topTaper: 'behind', bottomTaper: 'behind', topStep: 0.2, bottomStep: 0.2}, 4).slice(2), [[345, 420], [345, 420]]);
    // Windows in front get shorter instead: the frontmost is cut most, the back full.
    assert.deepEqual(yh({topTaper: 'front', topStep: 0.1}), [[240, 840], [135, 945], [30, 1050]]);
    // Down the screen it is the left and right edges that move in.
    assert.deepEqual(makeLayout({name: 'x', type: 'fan', axis: 'y', topTaper: 'behind', topStep: 0.1})
        .frames(2, SCREEN, {count: 1, ratio: 0.8}).map(r => [r.x, r.w, r.h]), [[0, 1920, 840], [192, 1728, 840]]);
    // The old whole-fan taper/taperStep are still read when the per-edge keys are absent.
    assert.deepEqual(yh({taper: 'top', taperStep: 0.1}), yh({topTaper: 'behind', topStep: 0.1}));
    assert.deepEqual(yh({taperFront: 'top', taperStep: 0.1}), yh({topTaper: 'front', topStep: 0.1}));
    assert.throws(() => makeLayout({name: 'x', type: 'fan', topTaper: 'x'}), /topTaper/);
    assert.throws(() => makeLayout({name: 'x', type: 'fan', taper: 'left'}), /taper/);
    assert.throws(() => makeLayout({name: 'x', type: 'fan', topStep: 2}), /topStep/);
});

test('fan with peek shows a fixed share of each window and still fills the screen', () => {
    const peek = makeLayout({name: 'Fan Peek', type: 'fan', mainLast: true, peek: 0.1});
    for (const [n, w] of [[1, 1920], [2, 1745], [3, 1600], [6, 1280]]) {
        const rects = peek.frames(n, SCREEN, {count: 1, ratio: 0.5});
        assert.ok(rects.every(r => r.w === w && r.axis === undefined), `n=${n}`);
        assert.equal(rects[0].x + w, 1920, `n=${n}: main window against the right edge`);
        assert.equal(rects.at(-1).x, 0, `n=${n}: last window against the left edge`);
    }
    assert.deepEqual(peek.frames(3, SCREEN, {count: 1, ratio: 0.5}).map(r => r.x), [320, 160, 0]);
    assert.throws(() => makeLayout({name: 'x', type: 'fan', peek: 0}), /peek/);
    assert.throws(() => makeLayout({name: 'x', type: 'fan', peek: '10%'}), /peek/);
});

test('panes: a layout inside each tile, windows dealt to the panes in turn', () => {
    const def = {name: 'Double Fan', type: 'paned', panes: [{type: 'fan', peek: 0.25}, {type: 'fan', peek: 0.25, mainLast: true}]};
    const double = makeLayout(def);
    const at = n => double.frames(n, SCREEN, {count: 1, ratio: 0.5}).map(r => [r.x, r.w, r.pane]);
    assert.deepEqual(at(1), [[0, 1920, 0]]);                       // no empty pane
    assert.deepEqual(at(2), [[0, 960, 0], [960, 960, 1]]);
    // Shrink single: windows all in one pane still leave the other's room.
    const one = (p, shrink) => double.frames(2, SCREEN, {count: 1, ratio: 0.5}, [p, p], shrink).map(r => [r.x, r.w, r.pane]);
    assert.deepEqual(one(1, false).map(r => r[1]), [1536, 1536]);
    assert.deepEqual(one(1, true).map(r => [r[1], r[2]]), [[768, 1], [768, 1]]);
    assert.ok(one(1, true).every(r => r[0] >= 960));
    assert.ok(one(0, true).every(r => r[0] + r[1] <= 960));
    // 5 windows: 3 fan out from the left edge, 2 from the right edge.
    assert.deepEqual(at(5), [[0, 640, 0], [1152, 768, 1], [160, 640, 0], [960, 768, 1], [320, 640, 0]]);
    assert.ok(double.stacked);
    assert.ok(double.frames(3, SCREEN, {count: 1, ratio: 0.5}).every(r => r.stacked && r.axis === undefined));   // peek: no ratio
    assert.match(layoutSvg(double), /^<svg/);
    // The outer ratio moves the boundary between the panes.
    assert.deepEqual(double.frames(2, SCREEN, {count: 1, ratio: 0.75}).map(r => r.w), [1440, 480]);
    // Panes nest, and a pane that isn't a fan isn't stacked.
    const deep = makeLayout({name: 'x', type: 'paned', panes: [{type: 'paned'}, def]});
    assert.deepEqual(deep.frames(5, SCREEN, {count: 1, ratio: 0.5}).map(r => [r.pane, r.stacked]),
        [[0, false], ['1.0', true], [0, false], ['1.1', true], [0, false]]);
    assert.throws(() => makeLayout({...def, panes: [{type: 'fan'}]}), /panes/);
    assert.throws(() => makeLayout({...def, panes: [{type: 'fan'}, {type: 'floating'}]}), /floating/);
    assert.throws(() => makeLayout({...def, panes: [{type: 'fan'}, {type: 'spiral'}]}), /type/);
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

test('OPTIONS lists every type, and every choice in it makes a layout', () => {
    const types = makeLayoutError().match(/\((.*)\)/)[1].split(', ');
    assert.deepEqual(Object.keys(OPTIONS), types);
    for (const [type, options] of Object.entries(OPTIONS)) {
        for (const [key, [label, kind]] of Object.entries(options)) {
            assert.ok(label);
            const values = typeof kind === 'object' ? Object.keys(kind) : {bool: [true], ratio: [0.3], size: [0.99], count: [2], fraction: [0.2], share: [0, 0.1]}[kind];
            for (const value of values)
                assert.ok(makeLayout({name: 'x', type, [key]: value}).frames(3, SCREEN, {count: 1, ratio: 0.5}), `${type} ${key}`);
        }
    }
});

test('fileKey never names an existing layout', () => {
    assert.equal(fileKey('  Big Tall! ', []), 'big-tall');
    assert.equal(fileKey('Tall', ['tall', 'tall-2']), 'tall-3');
    assert.equal(fileKey('???', ['layout']), 'layout-2');
});

function makeLayoutError() {
    try {
        makeLayout({name: 'x'});
    } catch (e) {
        return e.message;
    }
}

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
        restack: ids => (p.stacking = [...ids]),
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

test('fan: the focused window is pulled to the top, the rest keep their order', () => {
    const {p, slate, frame} = fake(4);
    slate.config.layouts = ['fan'];
    slate._group(0, 0).state.ratio = 0.8;
    slate.add(9);                           // a window in another space stays where it is in the order
    p.windows.set(9, {screen: 0, space: 1, tileable: true, frame: {}});
    slate.order = [1, 9, 2, 3, 4];
    slate.reflow();
    assert.deepEqual([1, 2, 3, 4].map(id => frame(id).x), [200, 133, 67, 0]);
    assert.deepEqual(p.stacking, [1, 2, 3, 4]);

    const click = id => {
        p.focus_ = id;
        slate.focused(id);
        slate.reflow();
    };
    click(3);
    assert.deepEqual(slate.order, [3, 9, 1, 2, 4]);
    assert.deepEqual(p.stacking, [3, 1, 2, 4]);
    assert.deepEqual([3, 1, 2, 4].map(id => frame(id)), [200, 133, 67, 0].map((x, i) => ({x, y: 16 * i, w: 800, h: 800 - 16 * i})));
    click(3);                               // already on top
    assert.deepEqual(slate.order, [3, 9, 1, 2, 4]);

    // focus-cw and focus-ccw page through the whole stack, and undo each other.
    const page = name => {
        slate.command(name);
        slate.focused(p.focus_);            // what the platform reports back
        slate.reflow();
        return slate.order.filter(id => id !== 9);
    };
    assert.deepEqual(page('focus-cw'), [1, 2, 4, 3]);
    assert.deepEqual(page('focus-cw'), [2, 4, 3, 1]);
    assert.deepEqual(page('focus-ccw'), [1, 2, 4, 3]);
    assert.equal(p.focus_, 1);

    // Resizing any window changes the width they all share.
    slate.resized(2, {...frame(2), w: 700});
    assert.equal(slate._group(0, 0).state.ratio.toFixed(2), '0.70');
    slate.resized(1, {...frame(1), w: 800});   // from the 700 it is now due
    assert.equal(slate._group(0, 0).state.ratio.toFixed(2), '0.80');

    // Other layouts neither reorder on focus nor restack.
    slate.config.layouts = ['tall'];
    p.stacking = null;
    click(4);
    assert.deepEqual(slate.order.filter(id => id !== 9), [1, 2, 4, 3]);
    assert.equal(p.stacking, null);
});

test('a top/bottom drag shrinks that window and sticks until a re-tile', () => {
    const {slate, frame} = fake();
    assert.deepEqual(frame(1), {x: 0, y: 0, w: 500, h: 800});   // full height, left
    // Drag the bottom edge up: only window 1 shrinks, and it holds across a reflow.
    slate.resized(1, {x: 0, y: 0, w: 500, h: 600});
    slate.reflow();
    assert.deepEqual(frame(1), {x: 0, y: 0, w: 500, h: 600});
    assert.deepEqual(frame(2), {x: 500, y: 0, w: 500, h: 400});  // its pane neighbour is untouched
    // A corner drag changes the width (the split) too but keeps the height.
    slate.resized(1, {x: 0, y: 150, w: 400, h: 450});
    slate.reflow();
    assert.deepEqual(frame(1), {x: 0, y: 150, w: 400, h: 450});   // narrower and still short
    // A width-only change keeps it; the cut doesn't depend on the width.
    slate.command('expand-main');
    assert.equal(frame(1).h, 450);
    // A re-tile that gives it a new height drops the override.
    slate.config.layouts = ['row'];
    slate.command('select-row-layout');
    assert.equal(frame(1).y, 0);
    assert.ok(frame(1).h < 800 && frame(1).h !== 450);
});

test('fan: a top/bottom resize sticks to the window through a restack, until a drop', () => {
    const {p, slate, frame} = fake(3);
    slate.config.available = {...LAYOUTS, plain: makeLayout({name: 'Plain', type: 'fan'})};  // no taper: heights stay exact
    slate.config.layouts = ['plain'];
    slate._group(0, 0).state.ratio = 0.8;
    slate.reflow();
    assert.deepEqual(frame(1), {x: 0, y: 0, w: 800, h: 800});   // main, on top, full height
    slate.resized(1, {x: 0, y: 0, w: 800, h: 600});             // drag the bottom up
    slate.reflow();
    assert.equal(frame(1).h, 600);
    const click = id => { p.focus_ = id; slate.focused(id); slate.reflow(); };
    click(2);
    assert.equal(frame(1).h, 600);        // window 1 went to a back layer but kept its height
    click(1);
    assert.equal(frame(1).h, 600);        // and again when it comes back to the top
    slate.dragEnded(1, {x: 950, y: 400}); // drop it onto another window's place
    slate.reflow();
    assert.equal(frame(1).h, 800);        // back to the layout size
});

test('panes: each fan is reordered and paged through on its own', () => {
    const {p, slate} = fake(6);
    slate.config.available = {...LAYOUTS, double: makeLayout({name: 'Double Fan', type: 'paned',
        panes: [{type: 'fan', peek: 0.25}, {type: 'fan', peek: 0.25, mainLast: true}]})};
    slate.config.layouts = ['double'];
    const act = fn => {
        fn();
        slate.focused(p.focus_);            // what the platform reports back
        slate.reflow();
        return slate.order;
    };
    // Left fan 1 3 5, right fan 2 4 6. Clicking 6 tops the right fan only.
    assert.deepEqual(act(() => (p.focus_ = 6)), [1, 6, 3, 2, 5, 4]);
    assert.deepEqual(p.stacking, [1, 6, 3, 2, 5, 4]);
    assert.deepEqual(act(() => slate.command('focus-cw')), [1, 2, 3, 4, 5, 6]);
    assert.equal(p.focus_, 2);
    assert.deepEqual(act(() => slate.command('focus-ccw')), [1, 6, 3, 2, 5, 4]);
    // focus-main goes to the left fan's top window, then on to the right one's.
    act(() => slate.command('focus-main'));
    assert.equal(p.focus_, 1);
    act(() => slate.command('focus-main'));
    assert.equal(p.focus_, 6);
    assert.deepEqual(act(() => slate.command('focus-main')), [1, 6, 3, 2, 5, 4]);
    assert.equal(p.focus_, 1);
    // With peek a fan has no ratio for a resize to change.
    slate.resized(1, {x: 0, y: 0, w: 100, h: 800});
    assert.deepEqual(slate._group(0, 0).state, {count: 1, ratio: 0.5});
});

test('panes: a window dropped on another pane joins it, and windows stay in their pane', () => {
    const {p, slate, frame} = fake(4);
    slate.config.available = {...LAYOUTS, cols: makeLayout({name: 'Cols', type: 'paned', panes: [0, 1].map(() => ({type: 'paned', axis: 'y', main: 'y', sec: 'y'}))})};
    slate.config.layouts = ['cols'];
    slate.reflow();
    const panes = () => [1, 2, 3, 4, 5].map(id => slate.paneOf.get(id));
    assert.deepEqual(panes(), [0, 1, 0, 1, undefined]);
    // 1 is dropped on 4 (right column, bottom half): it lands there, above 4, and nothing comes back.
    slate.dragEnded(1, {x: 750, y: 600});
    slate.reflow();
    assert.deepEqual(panes(), [1, 1, 0, 1, undefined]);
    assert.deepEqual(slate.order, [2, 3, 1, 4]);
    assert.deepEqual(frame(3), {x: 0, y: 0, w: 500, h: 800});
    assert.deepEqual([2, 1, 4].map(id => frame(id).y), [0, 400, 600]);
    // Within a pane a drop still swaps.
    slate.dragEnded(4, {x: 750, y: 100});
    slate.reflow();
    assert.deepEqual([4, 1, 2].map(id => frame(id).y), [0, 400, 600]);
    // A new window goes to the emptiest pane; closing one moves nobody across.
    p.windows.set(5, {screen: 0, space: 0, tileable: true, frame: {}});
    slate.add(5);
    slate.reflow();
    assert.deepEqual(panes(), [1, 1, 0, 1, 0]);
    slate.remove(3);
    slate.remove(5);
    p.windows.delete(3);
    p.windows.delete(5);
    slate.reflow();
    assert.deepEqual(panes().slice(0, 4), [1, 1, undefined, 1]);
    assert.deepEqual(frame(4), {x: 0, y: 0, w: 1000, h: 400});   // the empty column isn't made
    // swap-main trades panes as well as places.
    p.windows.set(6, {screen: 0, space: 0, tileable: true, frame: {}});
    slate.add(6);
    slate.reflow();
    assert.deepEqual([slate.paneOf.get(6), frame(6).x], [0, 0]);
    p.focus_ = 6;
    slate.command('swap-main');
    assert.deepEqual([slate.paneOf.get(6), slate.paneOf.get(4), frame(4).x], [1, 0, 0]);
});

test('panes: resizing a window changes the ratio of its own pane', () => {
    const {p, slate, frame} = fake(4);
    slate.config.available = {...LAYOUTS, dual: makeLayout({name: 'Dual', type: 'two-pane',
        panes: [{type: 'fan', mainLast: true}, {type: 'fan'}]})};
    slate.config.layouts = ['dual'];
    slate.reflow();
    // Two columns of 500; each fan's windows are 0.8 of that. 1 3 left, 2 4 right.
    assert.deepEqual([1, 2, 3, 4].map(id => [frame(id).x, frame(id).w]), [[100, 400], [500, 400], [0, 400], [600, 400]]);
    slate.resized(1, {...frame(1), x: 200, w: 300});    // the left fan's main window, 100 narrower
    slate.reflow();
    assert.deepEqual([1, 2, 3, 4].map(id => [frame(id).x, frame(id).w]), [[200, 300], [500, 400], [0, 300], [600, 400]]);
    slate.resized(4, {...frame(4), w: 450});            // a window behind in the right fan
    slate.reflow();
    assert.deepEqual([2, 4].map(id => frame(id).w), [450, 450]);
    const state = slate._group(0, 0).state;
    assert.deepEqual([state.ratio, state.panes[0].ratio.toFixed(2), state.panes[1].ratio.toFixed(2)], [0.5, '0.60', '0.90']);
    // The keys still move the split between the columns, and the fans follow.
    slate.command('expand-main');
    assert.deepEqual([frame(1).w, frame(2).w], [330, 405]);
    assert.deepEqual(JSON.parse(JSON.stringify(slate.monitors)).mon0.spaces[0].states.dual.panes[0].ratio.toFixed(2), '0.60');
    // An edge on the boundary between the panes moves that boundary.
    slate.command('shrink-main');                       // back to 500 | 500
    assert.equal(frame(2).x, 500);
    slate.resized(2, {...frame(2), x: 400, w: frame(2).w + 100});
    slate.reflow();
    assert.equal(slate._group(0, 0).state.ratio.toFixed(2), '0.40');
    assert.equal(frame(2).x, 400);
    slate.resized(1, {...frame(1), w: frame(1).w + 50});   // the left fan's edge on the boundary
    slate.reflow();
    assert.equal(slate._group(0, 0).state.ratio.toFixed(2), '0.45');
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
    assert.equal(p.messages.at(-1), 'Column Fans');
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

test('panes: dropping on a pane edge makes a new pane of the outer layout there', () => {
    const {slate, frame} = fake(4);
    const col = {type: 'paned', axis: 'y'};
    slate.config.available = {...LAYOUTS, cols: makeLayout({name: 'Cols', type: 'paned', axis: 'x', main: 'x', sec: 'x', count: 1, panes: [col, col]})};
    slate.command('select-column-layout');
    slate.monitors.mon0.layout = 'cols';
    slate.reflow();                                     // 1,3 | 2,4 : 500 wide each; dropped beside 2,4 makes 3 a column of its own
    slate.dragEnded(3, {x: 505, y: 600});               // left edge of the right pane
    slate.reflow();
    assert.deepEqual([1, 2, 3, 4].map(id => frame(id).x), [0, 750, 500, 750]);
    slate.dragEnded(1, {x: 995, y: 100});               // right edge of the screen
    slate.reflow();
    assert.deepEqual([1, 2, 3, 4].map(id => frame(id).x), [750, 500, 0, 500]);
    assert.equal(frame(1).w, 250);
});

// A nested layout of `n` fans in `outer`, holding `count` windows dealt out in turn.
function fans(outer, n, count) {
    const f = fake(count);
    f.slate.config.available = {nest: makeLayout({name: 'Nest', ...outer, panes: Array(n).fill({type: 'fan', taper: 'top', taperStep: 0.3})})};
    f.slate.config.layouts = ['nest'];
    f.slate.reflow();
    const outerOf = id => f.slate._group(0, 0).assignments.find(a => a.id === id).rect.outer;
    // Drops the window and returns the region of the pane it ends up in, having
    // checked that a new pane is where the highlight said.
    const drop = (id, x, y) => {
        const rect = f.slate.dropRect(id, {x, y});
        const before = f.slate._group(0, 0).state.order?.length ?? n;
        f.slate.dragEnded(id, {x, y});
        const made = (f.slate._group(0, 0).state.order?.length ?? n) > before;
        f.slate.reflow();
        const o = outerOf(id);
        if (made)
            assert.deepEqual(rect, {x: o.x, y: o.y, w: o.w, h: o.h});
        return {made, x: o.x, y: o.y, w: o.w, h: o.h};
    };
    return {...f, drop};
}

test('panes: a new pane lands on the side of the pane it was dropped on', () => {
    // Main pane on the right (500-1000): its right edge has no room beyond the main pane but the main place itself.
    let f = fans({type: 'paned', mainLast: true, main: 'x', sec: 'x'}, 2, 4);
    assert.deepEqual(f.drop(3, 995, 400), {made: true, x: 500, y: 0, w: 500, h: 800});
    f = fans({type: 'paned', mainLast: true, main: 'x', sec: 'x'}, 2, 4);
    assert.equal(f.drop(3, 5, 400).x, 0);
    // Tall: the side panes are one above the other, so their top and bottom are edges...
    f = fans({type: 'paned'}, 3, 6);                                // 1 4 | 2 5 over 3 6
    assert.deepEqual(f.drop(4, 750, 395), {made: true, x: 500, y: 267, w: 500, h: 266});
    f = fans({type: 'paned'}, 3, 6);
    assert.deepEqual(f.drop(4, 750, 795), {made: true, x: 500, y: 533, w: 500, h: 267});
    // ...and their left isn't: the window joins the pane.
    f = fans({type: 'paned'}, 3, 6);
    assert.deepEqual(f.drop(4, 505, 200), {made: false, x: 500, y: 0, w: 500, h: 400});
    // Three columns, main in the middle: the left edge of it is the left column.
    f = fans({type: 'three-column'}, 3, 6);
    assert.equal(f.drop(5, 255, 400).x, 0);
    // One pane in use, on a tall screen: columns still split sideways.
    f = fans({type: 'paned', main: 'x', sec: 'x'}, 2, 2);
    f.p.screens = () => [{id: 0, key: 'mon0', name: 'm', frame: {x: 0, y: 0, w: 600, h: 1000}}];
    f.slate.paneOf.set(2, 0);
    f.slate.reflow();
    assert.deepEqual(f.drop(2, 595, 500), {made: false, x: 300, y: 0, w: 300, h: 1000});
    // Panes that overlap leave no room for another.
    f = fans({type: 'fan'}, 2, 4);
    assert.equal(f.drop(3, 995, 400).made, false);
});

test('panes: anywhere in the middle of a pane joins it, window there or not', () => {
    const f = fans({type: 'paned', main: 'x', sec: 'x'}, 2, 4);     // 1 3 | 2 4, each fan 0.8 wide, 4 cut at the top
    const gap = {x: 930, y: 100};                                   // right of 2 and above 4
    assert.ok(!f.slate._group(0, 0).assignments.some(a => a.rect.x <= gap.x && gap.x < a.rect.x + a.rect.w && a.rect.y <= gap.y));
    assert.deepEqual(f.slate.dropRect(1, gap), {x: 500, y: 0, w: 500, h: 800});
    assert.equal(f.drop(1, gap.x, gap.y).made, false);
    assert.deepEqual([1, 2, 3, 4].map(id => f.slate.paneOf.get(id)), [1, 1, 0, 1]);
    // In its own pane there is nothing to join, and a floating window is left out of it.
    assert.equal(f.slate.dropRect(1, gap), null);
    f.slate.floating.add(1);
    assert.equal(f.slate.dropRect(1, {x: 5, y: 400}), null);
    f.slate.dragEnded(1, {x: 5, y: 400});
    assert.equal(f.slate._group(0, 0).state.order, undefined);
});

test('panes: a pane made by dragging goes with its last window, not a minimized one', () => {
    const f = fans({type: 'paned', main: 'x', sec: 'x'}, 2, 4);
    const state = () => f.slate._group(0, 0).state;
    f.drop(3, 995, 400);
    assert.deepEqual(state().order, [0, 1, 2]);
    f.p.windows.get(3).tileable = false;
    f.slate.reflow();
    assert.deepEqual(state().order, [0, 1, 2]);
    f.p.windows.get(3).tileable = true;
    f.slate.reflow();
    assert.equal(f.slate.paneOf.get(3), 2);
    f.drop(3, 250, 400);                                            // back into the first
    assert.deepEqual([state().order, state().panes], [[0, 1], undefined]);
    // The file's own panes stay when empty, for the next window.
    f.drop(1, 750, 400);
    f.drop(3, 750, 400);
    assert.deepEqual(state().order, [0, 1]);
});

test('dropRect shows the tile to trade places with, inside the margin', () => {
    const {slate} = fake(2);
    slate.config.margin = 10;
    slate.reflow();
    assert.deepEqual(slate.dropRect(1, {x: 700, y: 300}), {x: 505, y: 10, w: 485, h: 780});
    assert.equal(slate.dropRect(1, {x: 100, y: 300}), null);
    slate.enabled = false;
    assert.equal(slate.dropRect(1, {x: 700, y: 300}), null);
});

test('panes: pulling the column edge of a window behind in a fan resizes the column, not the fan', () => {
    const setup = () => {
        const {slate, frame} = fake(4);
        const fan = {type: 'fan', mainLast: true};
        slate.config.available = {cols: makeLayout({name: 'Cols', type: 'paned', main: 'x', sec: 'x', panes: [fan, fan]})};
        slate.config.layouts = ['cols'];
        slate.reflow();                                 // 1 3 | 2 4; 4 behind at 500, 2 in front at 600
        assert.deepEqual([frame(4).x, frame(2).x], [500, 600]);
        slate.focused(4);                               // the press brings it to the front
        slate.reflow();
        assert.equal(frame(4).x, 600);
        return {slate, frame, state: slate._group(0, 0).state};
    };
    let {slate, frame, state} = setup();
    slate.resized(4, {...frame(4), x: 500, w: 500}, {x: 495, y: 400}, {x: 395, y: 400});
    assert.equal(state.ratio.toFixed(2), '0.40');
    assert.equal(state.panes, undefined);
    // Taken by its edge inside the column, it is still the fan that changes.
    ({slate, frame, state} = setup());
    slate.resized(4, {...frame(4), x: 550, w: 450}, {x: 598, y: 400}, {x: 548, y: 400});
    assert.equal(state.ratio, 0.5);
    assert.equal(state.panes[1].ratio.toFixed(2), '0.90');
    // The edge of the screen is no boundary.
    ({slate, frame, state} = setup());
    slate.resized(4, {...frame(4), w: 350}, {x: 998, y: 400}, {x: 948, y: 400});
    assert.equal(state.ratio, 0.5);
});

test('the windows of a fan can go up to 0.99 of the screen, a main pane to 0.9', () => {
    assert.deepEqual(['fan', 'paned'].map(type => makeLayout({name: 'x', type, ratio: 1}).ratio), [0.99, 0.9]);
    const {slate, frame} = fake(4);
    slate.config.available = {...LAYOUTS, cols: makeLayout({name: 'Cols', type: 'paned', panes: [{type: 'fan'}, {type: 'fan'}]})};
    slate.config.layouts = ['fan', 'tall', 'cols'];
    const ratio = () => slate._group(0, 0).state.ratio;
    for (const [layout, max] of [['fan', 0.99], ['tall', 0.9], ['cols', 0.9]]) {
        slate.monitors.mon0.layout = layout;
        for (let i = 0; i < 12; i++)
            slate.command('expand-main');
        assert.equal(ratio(), max, layout);
    }
    slate.resized(1, {...frame(1), w: frame(1).w + 300}, {x: 700, y: 400}, {x: 1000, y: 400});
    assert.equal(slate._group(0, 0).state.panes[0].ratio, 0.99);
});

test("panes: dragging out columns uses the file's empty panes first, then plain columns", () => {
    const f = fans({type: 'paned', main: 'x', sec: 'x'}, 3, 6);     // 1 4 | 2 5 | 3 6
    const {slate} = f;
    const rect = id => slate._group(0, 0).assignments.find(a => a.id === id).rect;
    for (const id of [3, 6])
        f.drop(id, 250, 400);                                       // empties the third fan
    assert.deepEqual(f.drop(6, 995, 400), {made: false, x: 750, y: 0, w: 250, h: 800});
    assert.deepEqual([rect(6).pane, rect(6).stacked], [2, true]);
    // All three in use: a fourth is a column, which its window fills.
    assert.deepEqual(f.drop(3, 995, 400), {made: true, x: 833, y: 0, w: 167, h: 800});
    assert.deepEqual([rect(3).pane, rect(3).stacked, rect(3).w, rect(3).h], [3, false, 167, 800]);
    assert.equal(f.drop(4, 910, 400).made, false);                  // another window joins it, side by side
    assert.deepEqual([rect(4).x, rect(3).x, rect(3).h], [833, 917, 800]);
    // A window alone in its pane takes the pane along.
    f.drop(6, 5, 400);
    assert.deepEqual([rect(6).pane, rect(6).outer.x, slate._group(0, 0).state.order], [2, 0, [2, 0, 1, 3]]);
    // Fewer or more panes in the file than when the order was saved.
    slate._group(0, 0).state.order = [4, 1, 0];
    slate.reflow();
    assert.deepEqual(slate._group(0, 0).assignments.length, 6);
});
