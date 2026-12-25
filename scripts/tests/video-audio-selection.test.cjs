const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const Selection = require('../../dist/db/entities/VideoAudioSelection.js').default;
const { AddVideoAudioSelection1793200000000: Migration } = require('../../dist/db/migrations/sqlite/1793200000000-AddVideoAudioSelection.js');
const VideoFileDB = require('../../dist/model/db/VideoFileDB.js').default;
const VideoApiModel = require('../../dist/model/api/video/VideoApiModel.js').default;

test('audio preferences survive reopening, are scoped to viewer and file, and follow parent deletion', async t => {
    const db = await new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Selection] }).initialize();
    t.after(() => db.destroy());
    const runner = db.createQueryRunner();
    for (const table of ['video_file', 'tv_user']) {
        await runner.query(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY)`);
        await runner.query(`INSERT INTO ${table} VALUES (1), (2)`);
    }
    const migration = new Migration();
    await migration.up(runner);
    let streams = [0, 1, 2].map(index => ({ type: 'audio', index, isDefault: index === 0 }));
    const open = () => Object.assign(Object.create(VideoApiModel.prototype), {
        videoFileDB: Object.assign(new VideoFileDB({ getConnection: async () => db }), { findId: async () => ({ type: 'encoded' }) }),
        videoAnalysis: { get: async () => ({ streams }) },
    });
    const writer = open();
    const read = async (file, user) => (await open().getAudioTracks(file, user)).selectedAudioIndex;
    assert.equal(await read(1, 1), undefined);
    await writer.saveAudioSelection(1, 1, 1);
    await writer.saveAudioSelection(1, 2, 2);
    await writer.saveAudioSelection(2, 1, 1);
    await writer.saveAudioSelection(1, 1, 0);
    await migration.up(runner);
    assert.equal(await read(1, 1), 0);
    assert.equal(await read(1, 2), 2);
    assert.equal(await read(2, 1), 1);
    assert.equal(await read(2, 2), undefined);
    assert.equal(await read(1, 0), undefined);
    await assert.rejects(writer.saveAudioSelection(1, 0, 1));
    await assert.rejects(writer.saveAudioSelection(1, 1, 3));
    assert.equal(await read(1, 1), 0);
    streams = streams.slice(0, 2);
    assert.equal(await read(1, 2), undefined);
    await runner.query('DELETE FROM tv_user WHERE id = 1');
    assert.equal(await db.getRepository(Selection).count(), 1);
    await runner.query('DELETE FROM video_file WHERE id = 1');
    assert.equal(await db.getRepository(Selection).count(), 0);
    await migration.down(runner);
    await runner.release();
});
