const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
require('./ts-cjs-compat.cjs');
const ts = require('typescript');

function loadTypeScript(relativePath, dependencies = {}) {
    const absolutePath = path.resolve(__dirname, relativePath);
    const compiled = ts.transpileModule(fs.readFileSync(absolutePath, 'utf8'), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
    }).outputText;
    const loaded = new Module(absolutePath, module);
    loaded.filename = absolutePath;
    loaded.paths = Module._nodeModulePaths(path.dirname(absolutePath));
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent?.filename === absolutePath && request in dependencies) return dependencies[request];
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        loaded._compile(compiled, absolutePath);
    } finally {
        Module._load = originalLoad;
    }
    return loaded.exports;
}

const dateTime = loadTypeScript('../../client/src/core/dateTimeInput.ts');
const jst = loadTypeScript('../../client/src/core/jst.ts');
const clientRequire = Module.createRequire(path.resolve(__dirname, '../../client/package.json'));
const dayjs = clientRequire('dayjs');

test('date and time inputs validate Japanese broadcast dates and reject invalid dates', () => {
    assert.equal(dateTime.parseDateText('２０２４／０２／２９'), '2024-02-29');
    assert.equal(dateTime.parseDateText('2023/02/29'), null);
    assert.equal(dateTime.parseDateText('0000/01/01'), null);
    assert.equal(dateTime.parseDateText('2024-02-29'), '2024-02-29');
    const midnight = Date.UTC(2024, 1, 28, 15);
    assert.equal(jst.formatJstDateTimeInput(midnight), '2024-02-29T00:00');
    assert.equal(jst.parseJstDateTimeInput('2024-02-29T00:00'), midnight);
    assert.equal(jst.jstDateTimeToEpoch('2024-02-29', '24:00'), undefined);
    assert.equal(jst.jstDateTimeToEpoch('2025-02-29', '23:59'), undefined);
    assert.equal(dateTime.formatDateTimeText('2024-02-29T23:59'), '2024/02/29 23:59');
    assert.equal(dateTime.parseDateTimeText('2024/02/29 23:59'), '2024-02-29T23:59');
});

function createHookHarness() {
    const states = [];
    const effects = [];
    let cursor = 0;
    let dirty = false;
    const sameDeps = (left, right) =>
        left !== undefined &&
        left.length === right.length &&
        left.every((value, index) => Object.is(value, right[index]));
    const hooks = {
        useState(initial) {
            const index = cursor++;
            if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
            return [
                states[index],
                value => {
                    const next = typeof value === 'function' ? value(states[index]) : value;
                    if (!Object.is(states[index], next)) {
                        states[index] = next;
                        dirty = true;
                    }
                },
            ];
        },
        useEffect(effect, dependencies) {
            const index = cursor++;
            if (!sameDeps(effects[index]?.dependencies, dependencies))
                effects[index] = { effect, dependencies, pending: true };
        },
    };
    return {
        hooks,
        render(component, props) {
            let tree;
            for (let pass = 0; pass < 20; pass++) {
                dirty = false;
                cursor = 0;
                tree = component(props);
                for (const effect of effects) {
                    if (effect?.pending) {
                        effect.pending = false;
                        effect.effect();
                    }
                }
                if (!dirty) return tree;
            }
            assert.fail('React hook harness did not settle after effects');
        },
    };
}

function descendants(node, predicate, result = []) {
    if (node === null || node === undefined) return result;
    if (Array.isArray(node)) {
        for (const child of node) descendants(child, predicate, result);
        return result;
    }
    if (typeof node !== 'object') return result;
    if (predicate(node)) result.push(node);
    descendants(node.props?.children, predicate, result);
    return result;
}

function loadDialog() {
    const harness = createHookHarness();
    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const jsxRuntime = { jsx, jsxs: jsx, Fragment: 'Fragment' };
    const muiNames = [
        'Box',
        'Button',
        'Dialog',
        'DialogActions',
        'DialogContent',
        'DialogTitle',
        'Stack',
        'Typography',
    ];
    const material = Object.fromEntries(muiNames.map(name => [name, name]));
    const dialog = loadTypeScript('../../client/src/components/DateTimePickerDialog.tsx', {
        '@mui/icons-material/CalendarMonthOutlined': { __esModule: true, default: 'CalendarMonthOutlined' },
        '@mui/icons-material/AccessTimeOutlined': { __esModule: true, default: 'AccessTimeOutlined' },
        '@mui/material': material,
        'react/jsx-runtime': jsxRuntime,
        react: harness.hooks,
        dayjs: { __esModule: true, default: dayjs },
        'dayjs/locale/ja': {},
        'dayjs/plugin/utc': { __esModule: true, default: clientRequire('dayjs/plugin/utc') },
        'dayjs/plugin/updateLocale': { __esModule: true, default: clientRequire('dayjs/plugin/updateLocale') },
        '@mui/x-date-pickers/DateCalendar': { DateCalendar: 'DateCalendar' },
        '@mui/x-date-pickers/LocalizationProvider': { LocalizationProvider: 'LocalizationProvider' },
        '@mui/x-date-pickers/TimeClock': { TimeClock: 'TimeClock' },
        '@mui/x-date-pickers/AdapterDayjs': {
            AdapterDayjs: class {
                date = value => (value === null ? null : dayjs.utc(value));
            },
        },
        '@mui/x-date-pickers/locales': {
            jaJP: { components: { MuiLocalizationProvider: { defaultProps: { localeText: {} } } } },
        },
        '../core/jst': jst,
        './programDialogStyles': { programDialogPaper: () => ({}) },
    });
    return { component: dialog.DateTimePickerDialog, harness };
}

test('picker cancellation discards draft changes; selection and clear commit explicitly', () => {
    const commits = [];
    const closes = [];
    const { component, harness } = loadDialog();
    const props = {
        open: true,
        mode: 'datetime',
        value: '2024-02-29T23:59',
        label: '日時',
        onClose: () => closes.push(true),
        onCommit: value => commits.push(value),
    };
    let tree = harness.render(component, props);
    const timeClock = descendants(tree, node => node.type === 'TimeClock')[0];
    timeClock.props.onChange(dayjs.utc('2024-02-29T01:05'));
    tree = harness.render(component, props);
    descendants(tree, node => node.type === 'Button' && node.props.children === 'キャンセル')[0].props.onClick();
    assert.deepEqual(commits, []);
    assert.deepEqual(closes, [true]);

    props.open = false;
    harness.render(component, props);
    props.open = true;
    tree = harness.render(component, props);
    descendants(tree, node => node.type === 'DateCalendar')[0].props.onChange(dayjs.utc('2024-04-30T00:00'));
    tree = harness.render(component, props);
    descendants(tree, node => node.type === 'TimeClock')[0].props.onChange(dayjs.utc('2024-04-30T01:05'));
    tree = harness.render(component, props);
    descendants(tree, node => node.type === 'Button' && node.props.children === '選択')[0].props.onClick();
    assert.deepEqual(commits, ['2024-04-30T01:05']);

    descendants(tree, node => node.type === 'Button' && node.props.children === 'クリア')[0].props.onClick();
    assert.deepEqual(commits, ['2024-04-30T01:05', '']);
});

test('calendar and clock preserve Japanese wall times including hours skipped by device DST', () => {
    const { component, harness } = loadDialog();
    for (const [mode, value] of [
        ['date', '2026-03-08'],
        ['time', '02:30'],
        ['datetime', '2026-03-08T02:30'],
    ]) {
        const commits = [];
        const tree = harness.render(component, {
            open: true,
            mode,
            value,
            label: '日時',
            onClose() {},
            onCommit: next => commits.push(next),
        });
        descendants(tree, node => node.type === 'Button' && node.props.children === '選択')[0].props.onClick();
        assert.deepEqual(commits, [value]);
    }
});
