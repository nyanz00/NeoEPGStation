const assert = require('node:assert/strict');
const test = require('node:test');
const recordedDropInfoHelpers = import('../../client/src/components/recordedDropInfoHelpers.mjs');

test('drop info flags any positive drop, error, or scrambling count', async () => {
    const { hasRecordedDropError } = await recordedDropInfoHelpers;
    assert.equal(hasRecordedDropError({ dropCnt: 0, errorCnt: 0, scramblingCnt: 0 }), false);
    assert.equal(hasRecordedDropError({ dropCnt: 1, errorCnt: 0, scramblingCnt: 0 }), true);
    assert.equal(hasRecordedDropError({ dropCnt: 0, errorCnt: 1, scramblingCnt: 0 }), true);
    assert.equal(hasRecordedDropError({ dropCnt: 0, errorCnt: 0, scramblingCnt: 1 }), true);
});

test('drop info sums all video files and formats zero and unit boundaries', async () => {
    const { sumRecordedVideoFileSize } = await recordedDropInfoHelpers;
    const ts = require('typescript');
    const source = require('node:fs').readFileSync(require.resolve('../../client/src/core/formatBytes.ts'), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    const { formatBytes } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
    assert.equal(sumRecordedVideoFileSize(undefined), 0);
    assert.equal(sumRecordedVideoFileSize([{ size: 1024 }, { size: 1024 * 1024 }]), 1024 + 1024 * 1024);
    assert.equal(formatBytes(0), '0.0B');
    assert.equal(formatBytes(999), '999.0B');
    assert.equal(formatBytes(1023), '1.0KB');
    assert.equal(formatBytes(1024 ** 2), '1.0MB');
    assert.equal(formatBytes(1000 * 1024 ** 2), '1.0GB');
});
