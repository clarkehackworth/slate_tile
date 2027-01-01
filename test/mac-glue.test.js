// The mac app runs core/ in JavaScriptCore with imports and exports stripped,
// then mac/glue.js. Do the same here against a fake `native` so a change to
// core that breaks that loading shows up without a Mac.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('core and glue load as one script and tile', () => {
    // Same stripping as Platform.init in mac/Sources/Slate/Platform.swift.
    const core = ['core/layouts.js', 'core/slate.js'].map(read).join('\n')
        .replace(/^import .*$/gm, '').replace(/^export /gm, '');
    const frames = {};
    const screen = {id: 1, key: 'k', name: 'Screen', frame: {x: 0, y: 0, w: 1000, h: 500}};
    const native = {
        log: msg => assert.fail(msg),
        screens: () => [screen],
        activeSpace: () => 0,
        currentScreen: () => 1,
        window: id => frames[id] && {screen: 1, space: 0, frame: frames[id], tileable: true},
        focusedWindow: () => undefined,
        setFrame: (id, r) => (frames[id] = r),
        focus() {}, restack() {}, moveToScreen() {}, warpPointer() {}, showMessage() {},
    };
    const ctx = vm.createContext({native});
    vm.runInContext(`${core}\n${read('mac/glue.js')}`, ctx);

    const defs = readdirSync(new URL('../core/layouts', import.meta.url)).sort()
        .map(f => [f.slice(0, -5), JSON.parse(read(`core/layouts/${f}`))]);
    vm.runInContext(`configure(${JSON.stringify({layouts: ['tall'], margin: 0, resizeStep: 5, mouseFollowsFocus: false})},
        ${JSON.stringify(defs)})`, ctx);
    frames[7] = frames[8] = {x: 0, y: 0, w: 10, h: 10};
    vm.runInContext('slate.add(7); slate.add(8); slate.reflow()', ctx);

    assert.deepEqual({...frames[7]}, {x: 0, y: 0, w: 500, h: 500});
    assert.deepEqual({...frames[8]}, {x: 500, y: 0, w: 500, h: 500});
    assert.equal(vm.runInContext('currentLayout()', ctx), 'tall');
    assert.ok(vm.runInContext('layoutInfo()', ctx).some(l => l.key === 'tall' && l.svg.startsWith('<svg')));

    // Workspaces tab: per-space layouts take over once the monitor stops using one layout.
    vm.runInContext(`configure(${JSON.stringify({layouts: ['tall', 'wide'], margin: 0, resizeStep: 5, mouseFollowsFocus: false})},
        ${JSON.stringify(defs)})`, ctx);
    vm.runInContext("setLayout('k', 0, 'wide'); slate.reflow()", ctx);
    assert.deepEqual({...frames[8]}, {x: 500, y: 0, w: 500, h: 500});
    vm.runInContext("setSameForAll('k', false); slate.reflow()", ctx);
    assert.deepEqual({...frames[8]}, {x: 0, y: 250, w: 1000, h: 250});
    assert.equal(JSON.stringify(vm.runInContext('monitorInfo({k: 2})', ctx)),
        JSON.stringify([{key: 'k', name: 'Screen', layout: null, sameForAll: false, shrinkSingle: false, spaces: ['wide', null]}]));

    // Layout editor: options as ordered lists, a preview, and a free file name.
    const options = JSON.parse(vm.runInContext('JSON.stringify(layoutOptions())', ctx));
    assert.deepEqual(options.map(t => t.type), ['paned', 'two-pane', 'three-column', 'fan', 'fullscreen', 'floating']);
    const fan = Object.fromEntries(options[3].options.map(o => [o.key, o]));
    assert.deepEqual(fan.axis.choices.map(c => c.value), ['x', 'y']);
    assert.deepEqual([fan.ratio.kind, fan.ratio.lo, fan.ratio.hi, fan.ratio.fallback], ['size', 0.1, 0.99, 0.8]);
    assert.deepEqual([fan.topStep.kind, fan.topStep.step, fan.topStep.fallback, fan.mainLast.kind], ['share', 0.01, 0.05, 'bool']);
    assert.deepEqual(fan.topTaper.choices.map(c => c.value), ['none', 'behind', 'front']);
    const preview = def => JSON.parse(vm.runInContext(`JSON.stringify(layoutPreview(${JSON.stringify(def)}, 3, 400, 250))`, ctx));
    const dual = preview({name: 'Dual', type: 'two-pane', panes: [{type: 'fan'}, {type: 'paned', panes: [{type: 'paned'}, {type: 'paned'}]}]});
    assert.deepEqual([dual.valid, dual.error, dual.rects.map(r => r.pane)], [true, '', ['0', '1.0', '0']]);
    assert.deepEqual(dual.rects[0], {x: 0, y: 0, w: 160, h: 250, main: true, pane: '0'});
    assert.equal(preview({name: 'Tall', type: 'paned'}).rects[0].pane, null);
    assert.deepEqual(preview({name: ' ', type: 'paned'}).valid, false);
    assert.match(preview({name: 'x', type: 'paned', panes: [{type: 'fan'}]}).error, /panes/);
    assert.deepEqual(preview({name: 'x', type: 'floating'}).rects, []);
    assert.equal(vm.runInContext("fileKey('Dual Fan!', ['dual-fan', 'dual-fan-2'])", ctx), 'dual-fan-3');
    vm.runInContext("forgetMonitor('k')", ctx);
    assert.equal(vm.runInContext('monitorInfo({}).length', ctx), 0);
});
