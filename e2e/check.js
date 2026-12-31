// Drives the headless shell started by run.sh through the probe extension.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';

const dir = process.env.SLATE_PROBE;
const state = () => existsSync(`${dir}/state.json`) ? JSON.parse(readFileSync(`${dir}/state.json`, 'utf8')) : null;
const frames = () => Object.fromEntries((state()?.windows ?? [])
    .filter(w => w.title !== 'dialog')
    .map(w => [w.title, [w.x, w.y, w.w, w.h]]));

// Poll until `expected` matches; on timeout, fail with the last thing seen.
async function expectFrames(what, expected) {
    let seen;
    for (let i = 0; i < 40; i++) {
        seen = frames();
        try {
            assert.deepEqual(seen, expected);
            console.log(`ok - ${what}`);
            return;
        } catch {
            await sleep(250);
        }
    }
    console.log("STATE", JSON.stringify(state()));
    assert.deepEqual(seen, expected, what);
}

// Front first; the probe lists windows from the bottom of the stack up.
async function expectStacking(what, expected) {
    let seen;
    for (let i = 0; i < 40; i++) {
        seen = state().windows.map(w => w.title).filter(title => expected.includes(title)).reverse();
        if (seen.join() === expected.join())
            break;
        await sleep(250);
    }
    assert.deepEqual(seen, expected, what);
    console.log(`ok - ${what}`);
}

const setting = key => JSON.parse(execFileSync('gsettings', ['--schemadir',
    `${process.env.XDG_DATA_HOME}/gnome-shell/extensions/slate@slate-tile/schemas`,
    'get', 'org.gnome.shell.extensions.slate', key], {encoding: 'utf8'}).trim().slice(1, -1));

async function command(name) {
    writeFileSync(`${dir}/command`, name);
    while (existsSync(`${dir}/command`))
        await sleep(100);
}

for (let i = 0; i < 80 && !state()?.enabled; i++)
    await sleep(250);
assert.ok(state()?.enabled, 'gnome-shell started and enabled the Slate extension');

const env = {...process.env, WAYLAND_DISPLAY: process.env.SLATE_DISPLAY, GDK_BACKEND: 'wayland'};
const client = spawn('gjs', ['-m', 'e2e/windows.js', '3'], {env, stdio: 'inherit'});
try {
    // 1280x800 monitor; the top bar takes the first 32px in the default theme.
    let dialog;
    for (let i = 0; i < 60 && !dialog; i++) {
        await sleep(250);
        dialog = state().windows.find(w => w.title === 'dialog');
    }
    assert.deepEqual([dialog?.w, dialog?.h], [250, 150], 'dialog opened and was not tiled');
    console.log('ok - dialogs float');
    const top = state().windows.find(w => w.title === 'w1').y;
    const h = 800 - top;
    const half = Math.round(h / 2);

    await expectFrames('new windows are tiled tall', {
        w1: [0, top, 640, h], w2: [640, top, 640, half], w3: [640, top + half, 640, h - half],
    });
    await command('cycle-layout');
    await expectFrames('cycle-layout switches to wide', {
        w1: [0, top, 1280, half], w2: [0, top + half, 640, h - half], w3: [640, top + half, 640, h - half],
    });
    await command('select-tall-layout');
    await command('expand-main');
    await expectFrames('expand-main widens the main pane', {
        w1: [0, top, 704, h], w2: [704, top, 576, half], w3: [704, top + half, 576, h - half],
    });
    await command('select-fullscreen-layout');
    await expectFrames('fullscreen layout', {w1: [0, top, 1280, h], w2: [0, top, 1280, h], w3: [0, top, 1280, h]});
    await command('display-current-layout');
    await command('focus-cw');
    await command('select-column-layout');
    await expectFrames('column layout', {w1: [0, top, 640, h], w2: [640, top, 320, h], w3: [960, top, 320, h]});
    await command('cycle-layout');
    await expectFrames('layout from a file in ~/.config/slate/layouts', {
        w1: [0, top, 960, h], w2: [960, top, 320, half], w3: [960, top + half, 320, h - half],
    });
    // Fan: w1 on top at the right, w2 and w3 behind it, each a step further left.
    const fan = Math.round(1280 * 0.8);
    // Each window behind is 0.02 of the height shorter at the top and the bottom.
    const cut = i => Math.round(h * 0.02 * i);
    const fanAt = (x, i) => [x, top + cut(i), fan, h - 2 * cut(i)];
    await command('select-tall-layout');
    await command('focus-main');
    await command('select-fan-right-layout');
    await expectFrames('fan-right overlaps the windows', {w1: fanAt(256, 0), w2: fanAt(128, 1), w3: fanAt(0, 2)});
    await expectStacking('fan-right stacks them in order', ['w1', 'w2', 'w3']);
    await command('activate w3');
    await expectFrames('a focused window is pulled to the top of the fan', {w3: fanAt(256, 0), w1: fanAt(128, 1), w2: fanAt(0, 2)});
    await expectStacking('and the others keep their order behind it', ['w3', 'w1', 'w2']);
    await command('focus-cw');
    await expectFrames('focus-cw sends the top window to the bottom', {w1: fanAt(256, 0), w2: fanAt(128, 1), w3: fanAt(0, 2)});
    await expectStacking('and restacks', ['w1', 'w2', 'w3']);
    // Nested columns: w1 over w3, and w2. Dragging shows where the window would go.
    await command('select-nest-layout');
    const nest = {w1: [0, top, 640, half], w2: [640, top, 640, h], w3: [0, top + half, 640, h - half]};
    await expectFrames('nested columns', nest);
    const highlight = async (what, expected) => {
        for (let i = 0; i < 20 && JSON.stringify(state().highlight) !== JSON.stringify(expected); i++)
            await sleep(250);
        assert.deepEqual(state().highlight, expected, what);
        console.log(`ok - ${what}`);
    };
    await command('drag w3 1270 400');
    await highlight('dragging to a pane edge highlights the new pane', [[960, top, 320, h]]);
    await command('drop');
    await expectFrames('dropping there makes it', {w1: [0, top, 640, h], w2: [640, top, 320, h], w3: [960, top, 320, h]});
    await highlight('and the highlight is gone', []);
    await command('drag w3 320 400');
    await highlight('dragging to the middle of a pane highlights the pane', [[0, top, 640, h]]);
    await command('drop');
    await expectFrames('dropping there joins it, and the emptied pane goes', {
        w3: [0, top, 640, half], w1: [0, top + half, 640, h - half], w2: nest.w2,
    });
    await command('select-fan-right-layout');
    await command('cycle-layout-backward');   // back to big-tall
    await sleep(500);
    const monitors = Object.values(setting('monitors'));
    assert.equal(monitors.length, 1);
    assert.equal(monitors[0].layout, 'big-tall', 'layout choice saved for the monitor');
    console.log(`ok - layouts saved for monitor ${monitors[0].name}`);
    assert.equal(setting('app-workspaces')['slate.test.windows']?.workspace, 0);
    console.log('ok - app workspace remembered');
} finally {
    client.kill();
}
await expectFrames('closing the windows empties the screen', {});

await command('menu');
await sleep(600);
assert.deepEqual(state().menu, ['Tiling', '-', 'Tall', 'Wide', 'Fullscreen', 'Column', 'Big Tall', 'Fan Right', 'Nest', '-', 'Re-tile', 'Settings…']);
console.log('ok - panel menu lists the layouts');

const errors = readFileSync(`${dir}/shell.log`, 'utf8').split('\n').filter(line => /JS ERROR|probe command/.test(line));
assert.deepEqual(errors, [], 'no JavaScript errors in the shell log');
console.log('ok - no JavaScript errors in the shell');
