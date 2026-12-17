const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
require('./ts-cjs-compat.cjs');
const ts = require('typescript');

function loadTypeScriptModule(relativePath, relativeModules = {}) {
    const filename = path.join(__dirname, '..', '..', relativePath);
    const source = fs.readFileSync(filename, 'utf8');
    const output = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
        },
        fileName: filename,
    }).outputText;
    const loaded = { exports: {} };
    Function(
        'exports',
        'module',
        'require',
        '__filename',
        '__dirname',
        output,
    )(
        loaded.exports,
        loaded,
        request => relativeModules[request] ?? require(request),
        filename,
        path.dirname(filename),
    );
    return loaded.exports;
}

const reserves = loadTypeScriptModule('client/src/core/reserves.ts');
const selection = loadTypeScriptModule('client/src/core/selection.ts');
const reserveOptions = loadTypeScriptModule('client/src/core/reserveOptions.ts');
const sessionValues = new Map();
global.sessionStorage = {
    getItem: key => sessionValues.get(key) ?? null,
    setItem: (key, value) => sessionValues.set(key, String(value)),
    removeItem: key => sessionValues.delete(key),
};
const sessionHistory = loadTypeScriptModule('client/src/core/storage/sessionHistory.ts');
const jst = loadTypeScriptModule('client/src/core/jst.ts');
const manualReserve = loadTypeScriptModule('client/src/core/storage/manualReserve.ts', {
    './sessionHistory': sessionHistory,
    '../jst': jst,
});

test('reservation user follows URL history and repairs deleted users', () => {
    assert.deepEqual(reserves.resolveReserveUserFilter(null, null, [1, 2]), { userId: 'master', replaceRoute: false });
    assert.deepEqual(reserves.resolveReserveUserFilter('2', null, [1, 2]), { userId: 2, replaceRoute: false });
    assert.deepEqual(reserves.resolveReserveUserFilter(null, 1, [1, 2]), { userId: 1, replaceRoute: false });
    assert.deepEqual(reserves.resolveReserveUserFilter('2', 1, [1, 2]), { userId: 2, replaceRoute: false });
    assert.deepEqual(reserves.resolveReserveUserFilter(null, 1, [1, 2]), { userId: 1, replaceRoute: false });
    assert.deepEqual(reserves.resolveReserveUserFilter('9', 1, [1, 2]), { userId: 1, replaceRoute: true });
    assert.deepEqual(reserves.resolveReserveUserFilter('9', 9), { userId: 9, replaceRoute: false });
    assert.deepEqual(reserves.resolveReserveUserFilter('9', 9, [2]), { userId: 2, replaceRoute: true });
});

test('list selections retain only items still visible and preserve unchanged state', () => {
    const selected = new Set([10, 20, 30]);
    assert.deepEqual([...selection.reconcileSelection(selected, new Set([20, 30, 40]))], [20, 30]);
    assert.equal(selection.reconcileSelection(selected, new Set([10, 20, 30])), selected);

    const selectedRules = new Set(['rule-1', 'rule-2']);
    assert.deepEqual([...selection.reconcileSelection(selectedRules, new Set(['rule-2', 'rule-3']))], ['rule-2']);
});

test('reservation removal dispatches each reserve state to its API', async () => {
    const calls = [];
    const client = {
        cancelReserve: async id => calls.push(['cancel', id]),
        removeReserveSkip: async id => calls.push(['skip', id]),
        removeReserveOverlap: async id => calls.push(['overlap', id]),
    };
    await reserves.removeReserveByItem(client, { id: 10, isSkip: false, isConflict: false, isOverlap: false });
    await reserves.removeReserveByItem(client, { id: 20, isSkip: true, isConflict: false, isOverlap: false });
    await reserves.removeReserveByItem(client, { id: 30, isSkip: false, isConflict: true, isOverlap: false });
    await reserves.removeReserveByItem(client, { id: 40, isSkip: false, isConflict: false, isOverlap: true });
    await reserves.removeReserveByKind(client, 50, 'conflict');
    await reserves.removeReserveByItem(client, { id: 60, isSkip: true, isConflict: false, isOverlap: true });
    assert.deepEqual(calls, [
        ['cancel', 10],
        ['skip', 20],
        ['cancel', 30],
        ['overlap', 40],
        ['cancel', 50],
        ['skip', 60],
    ]);
});

test('relay cancellation uses the same confirmation as its originating reservation', () => {
    assert.equal(reserves.reserveChangeKind({ ruleId: 2, isEventRelay: true }), 'exclude');
    assert.equal(reserves.reserveChangeKind({ isEventRelay: true }), 'delete');
    assert.equal(reserves.reserveChangeKind({ ruleId: 2, isEventRelay: true, isSkip: true }), 'restoreSkip');
});

test('reservation invalidation refreshes lists, counts, and reserve queries', async () => {
    const keys = [];
    const queryClient = {
        invalidateQueries: async ({ queryKey }) => {
            keys.push(queryKey);
        },
    };
    await reserves.invalidateReserveQueries(queryClient);
    assert.deepEqual(keys, [['reserves'], ['reserve-counts'], ['reserve-lists']]);
});

test('reservation badge labels preserve primary and unique secondary states', () => {
    const reserve = {
        primary: { kind: 'normal' },
        entries: [{ kind: 'normal' }, { kind: 'skip' }, { kind: 'skip' }, { kind: 'overlap' }],
    };
    assert.equal(reserves.reserveKindLabel('normal'), '予約');
    assert.equal(reserves.reserveKindLabel('normal', '予約済み'), '予約済み');
    assert.equal(reserves.reserveSecondaryLabel(reserve), '除外あり・重複あり');
    assert.equal(reserves.reserveSummaryLabel(reserve, '予約済み'), '予約済み＋除外あり・重複あり');
    assert.equal(
        reserves.reserveSummaryLabel({ primary: { kind: 'conflict' }, entries: [{ kind: 'conflict' }] }),
        '競合',
    );
});

test('manual reservation history restores only its original route', () => {
    sessionValues.clear();
    const snapshot = {
        routeSearch: '?programId=100',
        programId: 100,
        state: {
            userId: 1,
            allowEndLack: true,
            parentDirectoryName: 'recorded',
            directory: 'anime',
            recordedFormat: 'm2ts',
            encodes: [
                { mode: 'h264', parentDirectoryName: 'encoded', directory: 'one' },
                { mode: '', parentDirectoryName: '', directory: '' },
                { mode: '', parentDirectoryName: '', directory: '' },
            ],
            deleteOriginal: false,
            updateThumbnail: true,
        },
        timeSpecified: {
            enabled: true,
            name: '番組名',
            channelId: 1,
            startAt: '2026-09-22T20:00',
            endAt: '2026-09-22T20:30',
        },
    };
    sessionValues.set('manualReserveHistory:entry-key', JSON.stringify(snapshot));
    sessionValues.set('manualReserveHistoryKeys', JSON.stringify(['entry-key']));
    const restored = manualReserve.loadManualReserveHistory('entry-key', '?programId=100', 100);
    assert.equal(jst.parseJstDateTimeInput(restored.timeSpecified.startAt), Date.parse(snapshot.timeSpecified.startAt));
    assert.equal(jst.parseJstDateTimeInput(restored.timeSpecified.endAt), Date.parse(snapshot.timeSpecified.endAt));
    manualReserve.saveManualReserveHistory('entry-key', snapshot);
    assert.deepEqual(manualReserve.loadManualReserveHistory('entry-key', '?programId=100', 100), {
        ...snapshot,
        timeZone: 'Asia/Tokyo',
    });
    assert.equal(manualReserve.loadManualReserveHistory('entry-key', '?programId=101', 100), null);
    assert.equal(manualReserve.loadManualReserveHistory('entry-key', '?programId=100', 101), null);
    manualReserve.saveManualReserveHistory('invalid-user', { ...snapshot, state: { ...snapshot.state, userId: 0 } });
    assert.equal(manualReserve.loadManualReserveHistory('invalid-user', '?programId=100', 100), null);
    manualReserve.clearManualReserveHistory('entry-key');
    assert.equal(manualReserve.loadManualReserveHistory('entry-key', '?programId=100', 100), null);
});

test('reservation save options omit empty values and trim directory fields', () => {
    assert.deepEqual(
        reserveOptions.buildReserveSaveOption({
            parentDirectoryName: 'recorded',
            directory: '  anime  ',
            recordedFormat: ' m2ts ',
        }),
        { parentDirectoryName: 'recorded', directory: 'anime', recordedFormat: 'm2ts' },
    );
    assert.equal(
        reserveOptions.buildReserveSaveOption({ parentDirectoryName: '', directory: '  ', recordedFormat: '' }),
        undefined,
    );
});

test('rule encode options preserve numbered gaps and channel compatibility fields', () => {
    const option = reserveOptions.buildReserveEncodeOption(
        [
            { mode: '', channelIds: [], parentDirectoryName: '', directory: '' },
            { mode: 'h264', channelIds: [101, 102], parentDirectoryName: 'encoded', directory: '  second  ' },
            { mode: 'h265', channelIds: [303], parentDirectoryName: '', directory: '' },
        ],
        { deleteOriginal: true, updateThumbnail: false, startDelayMinutes: 7 },
    );
    assert.deepEqual(option, {
        isDeleteOriginalAfterEncode: true,
        updateThumbnail: false,
        startDelayMinutes: 7,
        mode2: 'h264',
        channelIds2: [101, 102],
        encodeParentDirectoryName2: 'encoded',
        directory2: 'second',
        mode3: 'h265',
        channelIds3: [303],
        channelId3: 303,
    });
    assert.equal(Object.hasOwn(option, 'mode1'), false);
});

test('manual encode options omit rule-only channel and delay fields', () => {
    const option = reserveOptions.buildReserveEncodeOption(
        [
            { mode: 'h264', parentDirectoryName: 'encoded', directory: '  manual  ' },
            { mode: '', parentDirectoryName: '', directory: '' },
            { mode: '', parentDirectoryName: '', directory: '' },
        ],
        { deleteOriginal: false, updateThumbnail: true },
    );
    assert.deepEqual(option, {
        isDeleteOriginalAfterEncode: false,
        updateThumbnail: true,
        mode1: 'h264',
        encodeParentDirectoryName1: 'encoded',
        directory1: 'manual',
    });
    assert.equal(Object.hasOwn(option, 'channelIds1'), false);
    assert.equal(Object.hasOwn(option, 'channelId1'), false);
    assert.equal(Object.hasOwn(option, 'startDelayMinutes'), false);
});

test('empty encode slots omit the entire encode option', () => {
    assert.equal(
        reserveOptions.buildReserveEncodeOption(
            [
                { mode: '', parentDirectoryName: '', directory: '' },
                { mode: '', parentDirectoryName: '', directory: '' },
                { mode: '', parentDirectoryName: '', directory: '' },
            ],
            { deleteOriginal: true, updateThumbnail: true, startDelayMinutes: 0 },
        ),
        undefined,
    );
});
