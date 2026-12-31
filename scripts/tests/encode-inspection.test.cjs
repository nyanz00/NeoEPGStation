const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(name, imports = {}) {
    const filename = path.join(__dirname, '../../src/model/service/encode', name + '.ts');
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    });
    const result = {};
    new Function('exports', 'require', outputText)(result, id => imports[id] ?? require(id));
    return result;
}
const consoleModule = load('EncodeConsole');
const { EncodeConsole } = consoleModule;
const { EncodeInspection, describePreset } = load('EncodeInspection', { './EncodeConsole.js': consoleModule });

test('progress replaces a stable line and leaves setup and warnings intact', () => {
    const log = new EncodeConsole();
    log.write('initializing');
    log.write('warning: fallback');
    log.write('frame=1', true);
    const first = log.read();
    log.write('frame=2');
    const next = log.read(first.version);
    assert.equal(first.lines[1].level, 'warning');
    assert.equal(next.reset, false);
    assert.deepEqual(next.lines, [{ id: first.lines[2].id, text: 'frame=2', level: 'info' }]);
    assert.deepEqual(log.read(next.version).lines, []);
    assert.equal(log.read(next.version + 1).reset, true);
    log.clear();
    assert.equal(log.read(next.version).reset, true);
});

test('socket deltas stay incremental when the console evicts old lines', () => {
    const log = new EncodeConsole();
    for (let i = 0; i < 1000; i++) log.write('line ' + i);
    const before = log.read();
    log.write('next');
    assert.equal(log.firstLineId, before.lines[1].id);
    assert.deepEqual(
        log.read(before.version, true).lines.map(line => line.text),
        ['next'],
    );
    log.clear();
    assert.equal(log.read(before.version, true).reset, true);
});

test('line and UTF-8 byte limits invalidate stale cursors', () => {
    for (const [count, text] of [
        [1001, 'start'],
        [80, '新'.repeat(6000)],
    ]) {
        const log = new EncodeConsole();
        const cursor = log.read().version;
        for (let i = 0; i < count; i++) log.write(text);
        const result = log.read(cursor);
        assert.ok(result.reset && result.truncated);
        assert.ok(result.lines.length <= 1000);
        assert.ok(Buffer.byteLength(result.lines.map(line => line.text).join('')) <= 1024 * 1024);
    }
});

test('command and console do not return private paths, tokens or arbitrary command arguments', () => {
    const preset = describePreset(
        { encode: [{ name: 'test', cmd: 'ffmpeg -crf 19 -i C:\\private\\file -password private', suffix: '.mp4' }] },
        'test',
    );
    assert.equal(preset.options, '-crf 19');
    const log = new EncodeConsole();
    for (const line of ['C:\\private\\file', 'token=private', '/private/file', 'https://private:private@example.test/'])
        log.write(line);
    assert.doesNotMatch(JSON.stringify([log.read(), preset]), /private/);
});

function makeTask() {
    const task = new EncodeInspection(
        { encode: [{ name: 'test', type: 'amatsukaze', amatsukaze: { profile: 'HIGH' } }] },
        42,
        { mode: 'test' },
        100,
    );
    task.detail.sourceName = 'test.ts';
    return task;
}

test('Amatsukaze reads one snapshot, then only push deltas until the task is verified again', async () => {
    const task = makeTask();
    const requests = [];
    task.request = async route => {
        requests.push(route);
        return { Task: { TaskId: 19, FileName: 'test.ts' }, Lines: ['start', '10%'], Version: 3 };
    };
    task.setPushTask(19);
    const [first] = await Promise.all([task.getLogs(), task.getLogs()]);
    assert.equal(task.setPushTask(19), false);
    task.push('20%');
    const delta = await task.getLogs(first.version);
    assert.deepEqual(delta.lines, [{ id: first.lines[1].id, text: '20%', level: 'info' }]);
    assert.equal((await task.getLogs()).lines.at(-1).text, '20%');
    assert.deepEqual(requests, ['console/19']);
    task.setPushTask(undefined);
    await task.getLogs(delta.version);
    assert.equal(requests.length, 1);
    task.setPushTask(19);
    assert.ok(task.console.cursor > delta.version);
    task.request = async () => ({
        task: { taskId: 19, fileName: 'wrong.ts' },
        lines: ['foreign'],
        version: 4,
    });
    const fallback = await task.getLogs(delta.version);
    assert.ok(fallback.warning);
    assert.doesNotMatch(JSON.stringify(fallback), /foreign/);
    task.push('error: stopped');
    let retries = 0;
    task.request = async () => {
        retries++;
        return { task: { taskId: 19, fileName: 'test.ts' }, lines: ['recovered'] };
    };
    assert.equal((await task.getLogs(fallback.version)).lines.at(-1).level, 'error');
    assert.equal(retries, 0);
    assert.equal((await task.getLogs()).warning, undefined);
    assert.equal(retries, 1);
});

test('a late history response preserves concurrent pushes and ignores obsolete connections', async () => {
    const task = makeTask();
    let resolve;
    task.request = () =>
        new Promise(done => {
            resolve = done;
        });
    task.setPushTask(19);
    const initial = task.getLogs();
    task.push('middle');
    task.push('end');
    resolve({ task: { taskId: 19, fileName: 'test.ts' }, lines: ['start', 'middle'] });
    assert.deepEqual(
        (await initial).lines.map(line => line.text),
        ['start', 'middle', 'end'],
    );
    task.setPushTask(undefined);
    task.setPushTask(19);
    const reconnect = task.getLogs();
    task.setPushTask(20);
    task.request = async () => ({ task: { taskId: 20, fileName: 'test.ts' }, lines: ['new connection'] });
    resolve({ task: { taskId: 19, fileName: 'test.ts' }, lines: ['stale'] });
    assert.deepEqual(
        (await reconnect).lines.map(line => line.text),
        ['new connection'],
    );
});

test('Amatsukaze profile errors can be retried and only selected fields are published', async () => {
    const task = makeTask();
    task.request = async () => [];
    assert.ok((await task.getProfile()).warning);
    task.request = async () => [{ name: 'HIGH', encoderType: 'NVEnc', nvEncOption: '--codec hevc', secret: 'private' }];
    const profile = await task.getProfile();
    assert.match(JSON.stringify(profile.settings), /--codec hevc/);
    assert.doesNotMatch(JSON.stringify(profile), /private/);
});
