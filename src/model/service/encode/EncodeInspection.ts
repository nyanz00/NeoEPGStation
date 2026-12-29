import axios from 'axios';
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
    public startFailed = false;
    public finalTaskId?: number;
    public readonly console = new EncodeConsole();
    public readonly detail: EncodeDetail;
    private readonly base?: string;
    private readonly preset: EncodeProfile;
    private externalVersion?: number;
    private externalTask?: number;
    private finishedSync = false;
    private syncing?: Promise<void>;
    private nextSync = 0;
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

    public push(text: string): void {
        if (this.lastPush === text) return;
        this.lastPush = text.slice(0, 8192);
        if (this.externalVersion !== undefined && (this.syncing || Date.now() < this.nextSync + 1500)) return;
        this.externalVersion = undefined;
        this.console.write(text);
    }

    private async sync(task: number): Promise<void> {
        const route = 'console/' + task;
        if (this.externalTask === task && this.externalVersion !== undefined) {
            const changes = await this.request(route + '/changes?since=' + this.externalVersion);
            const to = field(changes, 'ToVersion');
            if (
                !field(changes, 'FullSyncRequired') &&
                field(changes, 'FromVersion') === this.externalVersion &&
                Number.isSafeInteger(to) &&
                to >= this.externalVersion
            ) {
                for (const item of field(changes, 'Changes')) {
                    const type = String(field(item, 'Type')).toLowerCase();
                    if (type === 'clear' || type === '2') this.console.clear();
                    else this.console.write(String(field(item, 'Line') ?? ''), type === 'replace' || type === '1');
                }
                this.externalVersion = to;
                return;
            }
        }
        const view = await this.request(route);
        const info = field(view, 'Task');
        const lines = field(view, 'Lines');
        const file = field(info, 'FileName');
        if (
            field(info, 'TaskId') !== task ||
            !this.detail.sourceName ||
            file !== this.detail.sourceName ||
            !Array.isArray(lines) ||
            !lines.every(line => typeof line === 'string') ||
            !Number.isSafeInteger(field(view, 'Version'))
        )
            throw new Error('UnexpectedConsole');
        if (lines.length === 0) return;
        this.console.clear();
        for (const line of lines) this.console.write(line);
        this.externalTask = task;
        this.externalVersion = field(view, 'Version');
    }

    public async getLogs(task: number | undefined, since?: number): Promise<EncodeLogs> {
        if (this.base && task !== undefined && Number.isSafeInteger(task) && !this.finishedSync) {
            if (!this.syncing && (Date.now() >= this.nextSync || (this.detail.finishedAt && !this.warning))) {
                const final = !!this.detail.finishedAt;
                this.syncing = this.sync(task)
                    .then(() => {
                        this.warning = undefined;
                        this.finishedSync = final;
                    })
                    .catch(() => {
                        this.externalVersion = undefined;
                        this.warning = 'Amatsukaze の履歴を取得できないため、受信済みのログを表示しています。';
                        if (this.lastPush && this.externalTask !== undefined) this.console.write(this.lastPush);
                    })
                    .finally(() => {
                        this.nextSync = Date.now() + (this.warning ? 10000 : 700);
                        this.syncing = undefined;
                    });
            }
            await this.syncing;
        }
        return { ...this.console.read(since), warning: this.warning };
    }
}
