import axios from 'axios';
import { randomUUID } from 'node:crypto';
import * as path from 'path';
import type { EncodeDetail, EncodeLogs, EncodeProfile } from '../../../../api.js';
import type Recorded from '../../../db/entities/Recorded.js';
import type VideoFile from '../../../db/entities/VideoFile.js';
import type IConfigFile from '../../IConfigFile.js';
import type { EncodeOption } from './IEncoderModel.js';
import { EncodeConsole, publicText } from './EncodeConsole.js';

// Only expose recognized encoder flags. The configured command may run an arbitrary script.
function options(cmd: string): string | undefined {
    const flags = cmd.match(
        /(?:^|\s)--?(?:c:[av]|codec|preset|profile(?::v)?|level|pix_fmt|b:[av]|crf|cq|qp|vbr|cbr|qvbr|quality|output-res|audio-codec|tune|r|s|threads|gop-len|ref|bf)(?:=|\s+)[\w.:,+-]+(?=\s|$)/gi,
    );
    return flags
        ?.map(flag => flag.trim())
        .join(' ')
        .slice(0, 2048);
}

export function describePreset(config: IConfigFile, mode: string): EncodeProfile {
    const preset = config.encode.find(item => item.name === mode);
    if (!preset) return { mode };
    const format = preset.suffix
        ?.match(/\.\w+$/)?.[0]
        .slice(1)
        .toUpperCase();
    if (preset.type === 'amatsukaze') {
        return {
            mode,
            format,
            encoder: 'Amatsukaze',
            profileName: preset.amatsukaze?.profile ?? config.amatsukaze?.profile,
        };
    }
    const cmd = typeof preset.cmd === 'string' ? preset.cmd : '';
    const encoder =
        cmd.match(/\b(ffmpeg|NVEncC(?:64)?|QSVEncC(?:64)?|VCEEncC(?:64)?|x26[45]|SVTAV1)\b/i)?.[0] ?? 'コマンド';
    return { mode, format, encoder, options: options(cmd) };
}

function field(obj: any, name: string): any {
    if (!obj || typeof obj !== 'object') return undefined;
    const key = Object.keys(obj).find(k => k.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : obj[key];
}

function profileSettings(profile: unknown): EncodeProfile['settings'] {
    const settings: NonNullable<EncodeProfile['settings']> = [];
    function add(label: string, value: unknown): void {
        if (value !== undefined && value !== null && value !== '') {
            settings.push({
                label,
                value: typeof value === 'boolean' ? (value ? '有効' : '無効') : publicText(String(value)),
            });
        }
    }
    const encoder = field(profile, 'EncoderType');
    add('映像エンコーダー', encoder);
    const key = ['X264', 'X265', 'QSVEnc', 'NVEnc', 'VCEEnc', 'SVTAV1'].find(
        name => name.toLowerCase() === String(encoder).toLowerCase(),
    );
    if (key) add('映像オプション', options(String(field(profile, key + 'Option') ?? '')));
    add('音声エンコード', field(profile, 'EnableAudioEncode'));
    if (field(profile, 'EnableAudioEncode')) add('音声エンコーダー', field(profile, 'AudioEncoderType'));
    add('出力形式', field(profile, 'OutputFormat'));
    add(
        '出力対象',
        new Map([
            [1, '通常'],
            [2, 'CMカット'],
            [6, '本編とCMを分離'],
            [4, 'CMのみ'],
            [8, '前後のCMのみカット'],
        ]).get(field(profile, 'OutputMask')),
    );
    add('2パス', field(profile, 'TwoPass'));
    add('フィルター', path.win32.basename(String(field(profile, 'FilterPath') ?? '')));
    add('チャプター出力', field(profile, 'OutputChapter'));
    add('字幕', field(profile, 'DisableSubs') ? '無効' : field(profile, 'SubMode'));
    return settings;
}

export class EncodeInspection {
    public readonly progressKey = randomUUID();
    public startFailed = false;
    public readonly console = new EncodeConsole();
    public readonly detail: EncodeDetail;
    private readonly base?: string;
    private readonly preset: EncodeProfile;
    private history?: { task: number; request?: Promise<void> };
    private warning?: string;
    private lastPush?: string;
    private profileRequest?: Promise<EncodeProfile>;
    private profileUntil = 0;

    constructor(config: IConfigFile, id: number, option: EncodeOption | null, createdAt: number, startedAt?: number) {
        this.preset = option?.runPreset ?? (option ? describePreset(config, option.mode) : {});
        this.detail = {
            id,
            createdAt,
            startedAt: startedAt || undefined,
            status: 'waiting',
            mode: option?.mode,
            encoder: this.preset.encoder,
            recordedId: option?.recordedId,
            scheduledAt: option?.scheduledAt ?? option?.requestedStartAt,
            parentDir: option?.parentDir,
            directory: option?.directory,
            isSaveSameDirectory: option?.isSaveSameDirectory,
            removeOriginal: option?.removeOriginal,
            updateThumbnail: option ? option.updateThumbnail === true : undefined,
        };
        const mode = config.encode.find(item => item.name === option?.mode);
        if (mode?.type === 'amatsukaze') {
            const am = { ...config.amatsukaze, ...mode.amatsukaze };
            const host = String(am.ip || '127.0.0.1');
            this.base =
                'http://' +
                (host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host) +
                ':' +
                (am.restPort ?? (am.port ?? 32768) + 1) +
                '/api/';
        }
    }

    public setSource(recorded: Recorded | null, video: VideoFile | null): void {
        if (recorded) {
            this.detail.title = recorded.name;
            this.detail.channelId = recorded.channelId;
            this.detail.startAt = Number(recorded.startAt);
            this.detail.endAt = Number(recorded.endAt);
        }
        if (video && video.recordedId === this.detail.recordedId) {
            this.detail.sourceName = path.win32.basename(video.filePath);
            this.detail.sourceType = video.type;
            this.detail.sourceSize = Number(video.size);
        }
    }

    private async request(route: string): Promise<any> {
        const response = await axios.get(this.base + route, {
            timeout: 3000,
            maxRedirects: 0,
            maxContentLength: 4 * 1024 * 1024,
        });
        return response.data;
    }

    public getProfile(): Promise<EncodeProfile> {
        if (!this.base || !this.preset.profileName) return Promise.resolve(this.preset);
        if (!this.profileRequest || Date.now() >= this.profileUntil) {
            this.profileUntil = Date.now() + 15000;
            this.profileRequest = this.request('profiles')
                .then(data => {
                    const profile = data.find((p: unknown) => field(p, 'Name') === this.preset.profileName);
                    if (!profile) throw new Error('ProfileNotFound');
                    return { ...this.preset, settings: profileSettings(profile) };
                })
                .catch(() => {
                    this.profileUntil = 0;
                    return { ...this.preset, warning: 'Amatsukaze の現在のプロファイルを取得できませんでした。' };
                });
        }
        return this.profileRequest;
    }

    public setPushTask(task: number | undefined): boolean {
        if (task === this.history?.task) return false;
        // A reconnect must verify the source and task again, even if the ID is reused.
        this.history = task === undefined ? undefined : { task };
        this.warning = undefined;
        this.console.requestHistory();
        return true;
    }

    public push(text: string): void {
        if (this.lastPush === text) return;
        this.lastPush = text.slice(0, 8192);
        this.console.write(text);
    }

    private async loadHistory(history: { task: number }): Promise<void> {
        const cursor = this.console.cursor;
        const view = await this.request('console/' + history.task);
        if (this.history !== history) return;
        const info = field(view, 'Task');
        const lines = field(view, 'Lines');
        if (
            field(info, 'TaskId') !== history.task ||
            !this.detail.sourceName ||
            field(info, 'FileName') !== this.detail.sourceName ||
            !Array.isArray(lines) ||
            !lines.every(line => typeof line === 'string')
        )
            throw new Error('UnexpectedConsole');
        this.console.backfill(lines, cursor);
    }

    public readPushLogs(since: number): EncodeLogs | undefined {
        // An uninitialized Amatsukaze snapshot needs the normal history/recovery API.
        if (this.history && !this.history.request) return undefined;
        const delta = this.console.read(since, true);
        if (delta.reset || Buffer.byteLength(JSON.stringify(delta)) > 65536) return undefined;
        return { ...delta, warning: this.warning };
    }

    public async getLogs(since?: number): Promise<EncodeLogs> {
        const history = this.history;
        if (this.base && history && Number.isSafeInteger(history.task)) {
            // A fresh request (open/retry) can retry failed history. Normal deltas only read memory.
            if (!history.request || (this.warning && since === undefined)) {
                this.warning = undefined;
                history.request = this.loadHistory(history).catch(() => {
                    if (this.history === history) {
                        this.warning = 'Amatsukaze の履歴を取得できないため、受信済みのログを表示しています。';
                    }
                });
            }
            await history.request;
            if (this.history !== history && this.history) return this.getLogs(since);
        }
        return { ...this.console.read(since), warning: this.warning };
    }
}
