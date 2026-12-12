// Layout files, shared by the extension and its preferences window.
import GLib from 'gi://GLib';

import {makeLayout} from './core/layouts.js';

export const userLayoutDir = () => GLib.build_filenamev([GLib.get_user_config_dir(), 'slate', 'layouts']);
export const builtinLayoutDir = extensionDir => `${extensionDir}/core/layouts`;

// key (file name without .json) -> layout, each tagged with the file it came
// from and the definition in it. Files in the user directory replace built-ins of the same name.
export function loadLayouts(extensionDir) {
    const layouts = {};
    for (const dir of [builtinLayoutDir(extensionDir), userLayoutDir()]) {
        let d;
        try {
            d = GLib.Dir.open(dir, 0);
        } catch {
            continue;
        }
        const names = [];
        for (let name; (name = d.read_name());)
            names.push(name);
        d.close();
        for (const name of names.filter(n => n.endsWith('.json')).sort()) {
            const file = `${dir}/${name}`;
            try {
                const [, bytes] = GLib.file_get_contents(file);
                const def = JSON.parse(new TextDecoder().decode(bytes));
                layouts[name.slice(0, -5)] = {...makeLayout(def), file, def};
            } catch (e) {
                console.warn(`Slate: skipping layout ${file}: ${e.message}`);
            }
        }
    }
    return layouts;
}
