const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('reflect-metadata');

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const hasFfmpeg = spawnSync(ffmpeg, ['-version'], { stdio: 'ignore' }).status === 0;

function dialogueTimes(ass) {
    return [...ass.matchAll(/^Dialogue:.*?,(\d+:\d{2}:\d{2}\.\d{2}),/gm)].map((match) => match[1]);
}

test('compiled VideoUtil extracts subtitle dialogue only within the requested time range', { skip: !hasFfmpeg }, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-video-subtitle-range-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    const assPath = path.join(directory, 'subtitles.ass');
    const videoPath = path.join(directory, 'subtitles.mkv');
    const ass = [
        '[Script Info]',
        'ScriptType: v4.00+',
        'PlayResX: 640',
        'PlayResY: 360',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        'Style: Default,Arial,36,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,1,1,0,2,10,10,10,1',
        '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
        'Dialogue: 0,0:00:20.00,0:00:21.00,Default,,0,0,0,,before',
        'Dialogue: 0,0:03:29.00,0:03:30.00,Default,,0,0,0,,last-in-first-window',
        'Dialogue: 0,0:03:31.25,0:03:32.00,Default,,0,0,0,,first-after-resume',
        'Dialogue: 0,0:04:10.00,0:04:11.00,Default,,0,0,0,,middle',
        'Dialogue: 0,0:07:00.00,0:07:01.00,Default,,0,0,0,,at-resume-window-end',
        'Dialogue: 0,0:07:30.00,0:07:31.00,Default,,0,0,0,,after-resume-window',
    ].join('\n');
    fs.writeFileSync(assPath, ass);

    const mux = spawnSync(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=16x16:r=1:d=460',
        '-i', assPath, '-map', '0:v:0', '-map', '1:s:0', '-c:v', 'mpeg4', '-c:s', 'ass', '-y', videoPath,
    ], { encoding: 'utf8' });
    assert.equal(mux.status, 0, `FFmpeg fixture creation failed: ${mux.stderr}`);

    const { default: VideoUtil } = await import('../../dist/model/api/video/VideoUtil.js');
    const videoUtil = new VideoUtil({ getConfig: () => ({ ffmpeg, temporaryDir: path.join(directory, 'temp') }) }, {});
    const full = await videoUtil.getSubtitleText(videoPath, 0);
    const firstWindow = await videoUtil.getSubtitleText(videoPath, 0, { startAt: 0, duration: 210 });
    const resumedWindow = await videoUtil.getSubtitleText(videoPath, 0, { startAt: 210, duration: 210 });
    const emptyWindow = await videoUtil.getSubtitleText(videoPath, 0, { startAt: 100, duration: 5 });
    const lateWindow = await videoUtil.getSubtitleText(videoPath, 0, { startAt: 415, duration: 12 });

    assert.deepEqual(dialogueTimes(full), ['0:00:20.00', '0:03:29.00', '0:03:31.25', '0:04:10.00', '0:07:00.00', '0:07:30.00']);
    assert.deepEqual(dialogueTimes(firstWindow), ['0:00:20.00', '0:03:29.00']);
    assert.deepEqual(dialogueTimes(emptyWindow), []);
    assert.deepEqual(dialogueTimes(resumedWindow), ['0:03:31.25', '0:04:10.00']);
    assert.deepEqual(dialogueTimes(lateWindow), ['0:07:00.00']);
});
