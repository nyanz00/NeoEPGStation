const assert = require('node:assert/strict');
const test = require('node:test');
const { onAirWaves, visibleOnAirSchedules } = require('../../client/src/core/channels.ts');

test('live channel lists apply tuner support even when informational channels are shown', () => {
    const schedules = [
        { channel: { name: 'CS局', channelType: 'CS' } },
        { channel: { name: 'BS局', channelType: 'BS' } },
        { channel: { name: 'NHKデータ1', channelType: 'GR' } },
        { channel: { name: '地上波局', channelType: 'GR' } },
    ];
    const broadcast = { CS: false, GR: true, BS: true };
    const [, satellite, data, terrestrial] = schedules;
    assert.deepEqual(visibleOnAirSchedules(schedules, broadcast, false), [satellite, terrestrial]);
    const includingData = visibleOnAirSchedules(schedules, broadcast, true);
    assert.deepEqual(includingData, [satellite, data, terrestrial]);
    assert.deepEqual(onAirWaves(includingData), ['GR', 'BS']);
    assert.deepEqual(visibleOnAirSchedules(schedules, undefined, true), schedules);
});
