import { ChildProcess, execFile } from 'child_process';
import { spawnManaged as spawn, killManaged } from '../../../util/ManagedProcess.js';
import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as os from 'os';
import * as path from 'path';
import { PassThrough, Readable } from 'stream';
import * as apid from '../../../../api.js';
import ProcessUtil from '../../../util/ProcessUtil.js';
import { findMpegTsByteOffset } from '../../../util/MpegTsTimeUtil.js';
import IChannelDB from '../../db/IChannelDB.js';
import IProgramDB from '../../db/IProgramDB.js';
import IRecordedDB from '../../db/IRecordedDB.js';
import IVideoFileDB from '../../db/IVideoFileDB.js';
import IConfiguration from '../../IConfiguration.js';
import ILogger from '../../ILogger.js';
import ILoggerModel from '../../ILoggerModel.js';
import { LiveHLSStreamModelProvider, LiveStreamModelProvider } from '../../service/stream/base/ILiveStreamBaseModel.js';
import {
    RecordedHLSStreamModelProvider,
    RecordedStreamModelProvider,
} from '../../service/stream/base/IRecordedStreamBaseModel.js';
import IStreamManageModel from '../../service/stream/manager/IStreamManageModel.js';
import WatchStreamProfileUtil, { RecordedTsInputInfo } from '../../service/stream/WatchStreamProfileUtil.js';
import { getEncodedVodHlsTiming } from '../../service/stream/EncodedVodHlsTiming.js';
import IVideoAnalysisModel from '../../video/IVideoAnalysisModel.js';
import IApiUtil from '../IApiUtil.js';
import IPlayList from '../IPlayList.js';
import IVideoUtil from '../video/IVideoUtil.js';
import IStreamApiModel, { SegmentStreamResponse, StreamResponse } from './IStreamApiModel.js';
import { recordedUseClient } from '../../RecordedUseClient.js';
import { streamResourceSampler, StreamResourceSamplerHandle } from '../../../util/StreamResourceSampler.js';

interface StreamConfig {
    cmd?: string;
    preprocessor?: ProcessUtil.Cmds;
}

type SharedLiveStreamType = 'm2ts' | 'm2tsll';

interface VodRequest {
    id: string;
    order: number;
    source: number;
    accepted: boolean;
}

interface SharedLiveStreamSlot {
    promise: Promise<SharedLiveStreamEntry>;
    entry: SharedLiveStreamEntry | null;
}

interface SharedLiveStreamEntry {
    key: string;
    slot: SharedLiveStreamSlot;
    streamId: apid.StreamId;
    source: Readable;
    subscribers: Set<PassThrough>;
    recentChunks: Buffer[];
    recentSize: number;
    stopTimer: NodeJS.Timeout | null;
    closed: boolean;
}

interface RecordedStreamConfig {
    cmd: string;
    preprocessor?: ProcessUtil.Cmds;
}

interface RecordedVODHLSVideoInfo {
    width?: number;
    audioCount?: number;
    duration: number;
    filePath: string;
    size: number;
    videoCodecName?: string;
    videoPixelFormat?: string;
    frameRate?: number;
    startTime?: number;
    tsInputInfo?: RecordedTsInputInfo;
}

interface SubtitleBurnInStyle {
    sizePercent: number;
    opacityPercent: number;
    outlineSizePercent: number;
    outlineOpacityPercent: number;
}

const transformAssAlpha = (value: string, percent: number): string => {
    const match = /^(?:&H)?([0-9a-f]{2})?([0-9a-f]{6})&?$/i.exec(value.trim());
    if (match === null) return value;
    // The setting is absolute opacity; ASS alpha runs from opaque (00) to transparent (FF).
    const nextOpacity = Math.round((255 * percent) / 100);
    const nextAlpha = Math.max(0, Math.min(255, 255 - nextOpacity));
    return `&H${nextAlpha.toString(16).padStart(2, '0').toUpperCase()}${match[2].toUpperCase()}`;
};

const scaleAssNumber = (value: string, percent: number): string => {
    const number = Number(value);
    if (Number.isFinite(number) === false) return value;
    return ((number * percent) / 100)
        .toFixed(2)
        .replace(/\.00$/, '')
        .replace(/(\.\d)0$/, '$1');
};

const splitAssFields = (value: string, count: number): string[] => {
    const fields: string[] = [];
    let rest = value;
    for (let index = 1; index < count; index++) {
        const separator = rest.indexOf(',');
        if (separator < 0) break;
        fields.push(rest.substring(0, separator));
        rest = rest.substring(separator + 1);
    }
    fields.push(rest);
    return fields;
};

const transformAssInlineStyle = (text: string, style: SubtitleBurnInStyle): string => {
    let transformed = text;
    if (style.sizePercent !== 100) {
        transformed = transformed.replace(/\\(fsc[xy])(-?\d+(?:\.\d+)?)/gi, (_match, name: string, value: string) => {
            return `\\${name.toLowerCase()}${scaleAssNumber(value, style.sizePercent)}`;
        });
    }
    if (style.outlineSizePercent !== 100) {
        transformed = transformed.replace(/\\([xy]?bord)(-?\d+(?:\.\d+)?)/gi, (_match, name: string, value: string) => {
            return `\\${name.toLowerCase()}${scaleAssNumber(value, style.outlineSizePercent)}`;
        });
    }
    transformed = transformed.replace(
        /\\(alpha|[1-4]a)&H([0-9a-f]{2})&?/gi,
        (_match, component: string, alpha: string) => {
            const normalizedComponent = component.toLowerCase();
            const source = `&H${alpha}FFFFFF`;
            if (normalizedComponent === 'alpha') {
                const textAlpha = transformAssAlpha(source, style.opacityPercent).substring(2, 4);
                const outlineAlpha = transformAssAlpha(source, style.outlineOpacityPercent).substring(2, 4);
                return `\\1a&H${textAlpha}&\\2a&H${textAlpha}&\\3a&H${outlineAlpha}&\\4a&H${alpha}&`;
            }
            if (normalizedComponent === '4a') return _match;
            const opacity =
                normalizedComponent === '1a' || normalizedComponent === '2a'
                    ? style.opacityPercent
                    : style.outlineOpacityPercent;
            const nextAlpha = transformAssAlpha(source, opacity).substring(2, 4);
            return `\\${normalizedComponent}&H${nextAlpha}&`;
        },
    );
    return transformed.replace(/\\([1-4]?c)&H([0-9a-f]{8})&?/gi, (_match, component: string, color: string) => {
        const normalizedComponent = component.toLowerCase();
        if (normalizedComponent === '4c') return _match;
        const opacity = normalizedComponent === '3c' ? style.outlineOpacityPercent : style.opacityPercent;
        return `\\${normalizedComponent}&H${transformAssAlpha(`&H${color}`, opacity).substring(2)}&`;
    });
};

export const transformAssSubtitleForStreaming = (content: string, style: SubtitleBurnInStyle): string => {
    let section = '';
    let format: string[] = [];
    return content
        .split(/(\r?\n)/)
        .map(line => {
            if (/^\r?\n$/.test(line)) return line;
            const sectionMatch = /^\s*\[([^\]]+)]/.exec(line);
            if (sectionMatch !== null) {
                section = sectionMatch[1].trim().toLowerCase();
                format = [];
                return line;
            }
            const formatMatch = /^\s*Format\s*:\s*(.*)$/i.exec(line);
            if (formatMatch !== null) {
                format = formatMatch[1].split(',').map(value => value.trim().toLowerCase());
                return line;
            }
            if (section.includes('styles')) {
                const styleMatch = /^(\s*Style\s*:\s*)(.*)$/i.exec(line);
                if (styleMatch === null || format.length === 0) return line;
                const fields = splitAssFields(styleMatch[2], format.length);
                if (fields.length !== format.length) return line;
                const updateNumber = (name: string, percent: number): void => {
                    const index = format.indexOf(name);
                    if (index >= 0) fields[index] = scaleAssNumber(fields[index], percent);
                };
                const updateAlpha = (name: string, percent: number): void => {
                    const index = format.indexOf(name);
                    if (index >= 0) fields[index] = transformAssAlpha(fields[index], percent);
                };
                if (format.includes('scalex') && format.includes('scaley')) {
                    updateNumber('scalex', style.sizePercent);
                    updateNumber('scaley', style.sizePercent);
                } else {
                    updateNumber('fontsize', style.sizePercent);
                }
                updateNumber('outline', style.outlineSizePercent);
                updateAlpha('primarycolour', style.opacityPercent);
                updateAlpha('secondarycolour', style.opacityPercent);
                updateAlpha('outlinecolour', style.outlineOpacityPercent);
                return `${styleMatch[1]}${fields.join(',')}`;
            }
            if (section === 'events') {
                const dialogueMatch = /^(\s*(?:Dialogue|Comment)\s*:\s*)(.*)$/i.exec(line);
                if (dialogueMatch === null || format.length === 0) return line;
                const fields = splitAssFields(dialogueMatch[2], format.length);
                const textIndex = format.indexOf('text');
                if (fields.length !== format.length || textIndex < 0) return line;
                fields[textIndex] = transformAssInlineStyle(fields[textIndex], style);
                return `${dialogueMatch[1]}${fields.join(',')}`;
            }
            return line;
        })
        .join('');
};

interface RecordedVODHLSVideoInfoCacheEntry {
    expiresAt: number;
    promise: Promise<RecordedVODHLSVideoInfo>;
}

const VOD_HLS_SEEK_REBASE_MAX_GAP = 2;
const RECORDED_VOD_HLS_TS_PREROLL_SEGMENTS = 1;

export const shouldRebaseRecordedVodHlsSession = (
    startSequence: number,
    highestReadySequence: number,
    requestedSequence: number,
    requestedSegmentExists: boolean,
): boolean => {
    if (requestedSequence < startSequence) return true;
    if (requestedSegmentExists) return false;

    // Keep the next couple of normal HLS read-ahead requests on the current
    // process, but rebase a seek that skips over not-yet-generated segments.
    return requestedSequence > Math.max(startSequence, highestReadySequence) + VOD_HLS_SEEK_REBASE_MAX_GAP;
};

interface RecordedVodHlsMuxSessionOption {
    videoFileId?: number;
    encoder?: apid.RecordedStreanOption['encoder'];
    qualityName?: string;
    isHevc?: boolean;
    profileKey: string;
    config: ReturnType<IConfiguration['getConfig']>;
    videoInfo: RecordedVODHLSVideoInfo;
    segmentDuration: number;
    segmentCount: number;
    startByte: number;
    startPosition: number;
    startSequence: number;
    preprocessor: ProcessUtil.Cmds;
    audioSelector?: ProcessUtil.Cmds;
    command: string;
    fallbackCommand?: string;
    preserveTimestamps?: boolean;
    log: ILogger;
    temporaryDir: string;
}

class RecordedVodHlsMuxSession {
    public lastAccess: number = Date.now();
    public readonly profileKey: string;
    public readonly startSequence: number;
    private static readonly SEGMENT_WAIT_TIMEOUT = 60 * 1000;
    private static readonly FAST_INPUT_FALLBACK_TIMEOUT = 15 * 1000;
    private readonly directoryPromise: Promise<string>;
    private processes: ChildProcess[] = [];
    private fileStream: fs.ReadStream | null = null;
    private isCompleted = false;
    private isStopping = false;
    private startPromise: Promise<void> | null = null;
    private cleanupPromise: Promise<void> | null = null;
    private stopPromise: Promise<void> | null = null;
    private highestReadySequence: number;
    private fallbackPromise: Promise<boolean> | null = null;
    private fallbackStarted = false;
    private processGeneration = 0;
    private attemptFailure: Error | null = null;
    private failure: Error | null = null;
    private reportedGeneration = -1;
    private resources: StreamResourceSamplerHandle | null = null;

    constructor(private readonly option: RecordedVodHlsMuxSessionOption) {
        this.profileKey = option.profileKey;
        this.startSequence = option.startSequence;
        this.highestReadySequence = option.startSequence - 1;
        this.directoryPromise = fs.promises
            .mkdir(option.temporaryDir, { recursive: true })
            .then(() => fs.promises.mkdtemp(path.join(option.temporaryDir, `epgstation-vodhls-${process.pid}-`)));
    }
    public isUsable(): boolean {
        return !this.isStopping && this.failure === null;
    }
    public async getSegment(sequence: number): Promise<Buffer> {
        this.touch();
        if (sequence < this.startSequence || sequence >= this.option.segmentCount) throw new Error('OutOfRange');
        await this.start();
        const segmentPath = await this.waitSegmentFile(sequence);
        const buffer = await fs.promises.readFile(segmentPath);
        this.highestReadySequence = Math.max(this.highestReadySequence, sequence);
        return buffer;
    }
    public async shouldRebase(sequence: number): Promise<boolean> {
        if (!this.isUsable()) return true;
        const dir = await this.directoryPromise;
        return shouldRebaseRecordedVodHlsSession(
            this.startSequence,
            this.highestReadySequence,
            sequence,
            fs.existsSync(path.join(dir, `segment-${sequence}.ts`)),
        );
    }
    public prefetch(_sequence: number): void {
        this.touch();
        void this.start().catch((error: Error) => this.failAttempt(error, this.processGeneration));
    }
    public async prepareUntil(sequence: number): Promise<void> {
        this.touch();
        await this.start();
        const target = Math.min(Math.max(sequence, this.startSequence), this.option.segmentCount - 1);
        await this.waitSegmentFile(target);
        this.highestReadySequence = Math.max(this.highestReadySequence, target);
    }
    public keep(): void {
        this.touch();
    }
    public cleanup(waitForStart = true): Promise<void> {
        if (this.cleanupPromise !== null) return this.cleanupPromise;
        this.isStopping = true;
        this.processGeneration++;
        this.fileStream?.destroy();
        this.resources?.dispose();
        this.resources = null;
        this.cleanupPromise = (async () => {
            if (waitForStart) await this.startPromise?.catch(() => {});
            await this.stopPipeline();
            const dir = await this.directoryPromise.catch(() => null);
            if (dir !== null) await fs.promises.rm(dir, { force: true, recursive: true });
        })();
        return this.cleanupPromise;
    }
    private touch(): void {
        this.lastAccess = Date.now();
    }
    private async start(): Promise<void> {
        if (this.isStopping) throw new Error('RecordedVodHlsSessionStopped');
        if (this.failure !== null) throw this.failure;
        if (this.startPromise === null) {
            this.startPromise = this.startMuxer(this.option.command).catch(error => {
                this.failAttempt(error, this.processGeneration);
            });
        }
        await this.startPromise;
    }
    private reportFailure(error: Error): void {
        if (this.reportedGeneration === this.processGeneration || this.isStopping) return;
        this.reportedGeneration = this.processGeneration;
        this.option.log.stream.warn(
            'recorded VOD HLS diagnostics: ' +
                JSON.stringify({
                    route: 'ts',
                    videoFileId: this.option.videoFileId,
                    startSequence: this.startSequence,
                    startPosition: this.option.startPosition,
                    fallback: this.fallbackStarted,
                    encoder: this.option.encoder ?? this.option.config.watch?.encoder,
                    quality: this.option.qualityName,
                    hevc: this.option.isHevc,
                    reason: error.message,
                    samples: this.resources?.snapshot() ?? [],
                }),
        );
    }
    private failAttempt(error: Error, generation: number): void {
        if (this.isStopping || generation !== this.processGeneration || this.attemptFailure !== null) return;
        this.attemptFailure = error;
        this.isCompleted = true;
        this.reportFailure(error);
        // Invalidate callbacks before stopping siblings, so expected shutdown exits do not recurse.
        this.processGeneration++;
        this.stopPromise = this.stopPipeline();
        void this.stopPromise.catch(stopError => {
            this.failure = stopError instanceof Error ? stopError : new Error('RecordedVodHlsStopFailed');
            this.option.log.stream.warn(this.failure.message);
        });
        if (this.fallbackStarted || this.option.fallbackCommand === undefined) this.failure = error;
    }
    private stopPipeline(): Promise<void> {
        if (this.stopPromise !== null) return this.stopPromise;
        const source = this.fileStream;
        this.fileStream = null;
        source?.unpipe();
        source?.destroy();
        const children = this.processes;
        // Keep the list until termination is confirmed, including on failure.
        this.stopPromise = Promise.all(children.map(child => stopStreamProcess(child))).then(() => {
            if (this.processes === children) this.processes = [];
        });
        return this.stopPromise;
    }
    private async startMuxer(command: string): Promise<void> {
        const generation = ++this.processGeneration;
        const dir = await this.directoryPromise;
        if (this.isStopping) throw new Error('RecordedVodHlsSessionStopped');
        const muxArgs = [
            '-hide_banner',
            '-loglevel',
            'warning',
            ...(this.option.preserveTimestamps === true ? ['-copyts'] : []),
            '-fflags',
            '+genpts',
            '-f',
            'mpegts',
            // Explicitly allow enough input to identify both audio tracks after a seek.
            '-analyzeduration',
            '10000000',
            '-probesize',
            '32000000',
            '-i',
            'pipe:0',
            '-map',
            '0',
            '-c',
            'copy',
            '-hls_time',
            this.option.segmentDuration.toFixed(6),
            '-hls_list_size',
            '0',
            '-hls_playlist_type',
            'vod',
            '-hls_segment_type',
            'mpegts',
            '-hls_flags',
            'independent_segments',
            '-start_number',
            String(this.startSequence),
            '-hls_segment_filename',
            path.join(dir, 'segment-%d.ts'),
            '-y',
            path.join(dir, 'playlist.m3u8'),
        ];
        const create = (name: string, bin: string, args?: string[]): ChildProcess => {
            const child =
                args === undefined
                    ? spawn(bin, { shell: true, windowsHide: true })
                    : spawn(bin, args, { windowsHide: true });
            this.processes.push(child);
            let stderr = '';
            child.stderr?.on('data', (chunk: Buffer) => {
                stderr = (stderr + chunk.toString()).slice(-32768);
            });
            child.once('error', error => this.failAttempt(error, generation));
            child.once('exit', (code, signal) => {
                if (this.isStopping || generation !== this.processGeneration) return;
                const message = `recorded VOD HLS TS ${name} exited: code=${String(code)}, signal=${String(signal)}`;
                if (code !== 0) {
                    this.option.log.stream.warn(message + (stderr.trim() ? '\n' + stderr.trim() : ''));
                    this.failAttempt(new Error(`RecordedVodHls${name}Failed`), generation);
                } else if (name === 'muxer') {
                    this.isCompleted = true;
                }
                // Keep late encoder errors visible even if its stdout reached EOF first.
                if (this.processes.every(child => child.exitCode === 0)) {
                    this.resources?.dispose();
                    this.resources = null;
                }
            });
            return child;
        };
        try {
            this.fileStream = fs.createReadStream(this.option.videoInfo.filePath, { start: this.option.startByte });
            const pre = create('preprocessor', this.option.preprocessor.bin, this.option.preprocessor.args);
            const encoder = create('encoder', command);
            const muxer = create('muxer', this.option.config.ffmpeg, muxArgs);
            this.resources ??=
                streamResourceSampler?.subscribe(() =>
                    this.processes
                        .filter(child => child.exitCode === null && child.signalCode === null)
                        .flatMap(child => (child.pid === undefined ? [] : [child.pid])),
                ) ?? null;
            for (const pipe of [this.fileStream, pre.stdin, pre.stdout, encoder.stdin, encoder.stdout, muxer.stdin]) {
                (pipe as NodeJS.EventEmitter | null)?.on('error', (error: Error) =>
                    this.failAttempt(error, generation),
                );
            }
            if (!pre.stdin || !pre.stdout || !encoder.stdin || !encoder.stdout || !muxer.stdin)
                throw new Error('SegmentStreamIsNull');
            const selector = this.option.audioSelector;
            if (selector !== undefined) {
                const select = create('audio selector', selector.bin, selector.args);
                if (!select.stdin || !select.stdout) throw new Error('SegmentStreamIsNull');
                select.stdin.on('error', error => this.failAttempt(error, generation));
                select.stdout.on('error', error => this.failAttempt(error, generation));
                this.fileStream.pipe(select.stdin);
                select.stdout.pipe(pre.stdin);
            } else {
                this.fileStream.pipe(pre.stdin);
            }
            pre.stdout.pipe(encoder.stdin);
            encoder.stdout.pipe(muxer.stdin);
        } catch (error) {
            this.failAttempt(error instanceof Error ? error : new Error('RecordedVodHlsStartFailed'), generation);
        }
    }
    private async waitSegmentFile(sequence: number): Promise<string> {
        const dir = await this.directoryPromise;
        const segmentPath = path.join(dir, `segment-${sequence}.ts`);
        let startedAt = Date.now();
        while (Date.now() - startedAt < RecordedVodHlsMuxSession.SEGMENT_WAIT_TIMEOUT) {
            if (this.isStopping) throw new Error('RecordedVodHlsSessionStopped');
            if (this.failure !== null) {
                await this.stopPromise;
                throw this.failure;
            }
            if (this.attemptFailure === null && fs.existsSync(segmentPath) && (await this.isFileStable(segmentPath)))
                return segmentPath;
            if (
                this.attemptFailure !== null ||
                (this.isCompleted && !fs.existsSync(segmentPath)) ||
                (!this.fallbackStarted &&
                    this.option.fallbackCommand !== undefined &&
                    Date.now() - startedAt >= RecordedVodHlsMuxSession.FAST_INPUT_FALLBACK_TIMEOUT)
            ) {
                if (await this.startFallback()) {
                    startedAt = Date.now();
                    continue;
                }
                const error = this.attemptFailure ?? new Error('SegmentIsNotFound');
                this.failure = error;
                this.reportFailure(error);
                await (this.stopPromise ?? this.stopPipeline());
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        const error = new Error('SegmentWaitTimeout');
        this.failAttempt(error, this.processGeneration);
        this.failure = error;
        await this.stopPromise;
        throw error;
    }
    private async startFallback(): Promise<boolean> {
        if (this.fallbackPromise !== null) return this.fallbackPromise;
        if (
            this.fallbackStarted ||
            this.option.fallbackCommand === undefined ||
            this.isStopping ||
            this.failure !== null
        )
            return false;
        this.fallbackPromise = (async () => {
            this.fallbackStarted = true;
            this.option.log.stream.warn('recorded VOD HLS fast TS input failed; retry with legacy analysis');
            this.processGeneration++;
            await (this.stopPromise ?? this.stopPipeline());
            this.stopPromise = null;
            if (this.isStopping) return false;
            const dir = await this.directoryPromise;
            const files = await fs.promises.readdir(dir);
            await Promise.all(files.map(file => fs.promises.rm(path.join(dir, file), { force: true })));
            if (this.isStopping) return false;
            this.isCompleted = false;
            this.attemptFailure = null;
            await this.startMuxer(this.option.fallbackCommand!);
            return true;
        })();
        try {
            return await this.fallbackPromise;
        } finally {
            this.fallbackPromise = null;
        }
    }
    private async isFileStable(filePath: string): Promise<boolean> {
        try {
            const first = await fs.promises.stat(filePath);
            if (first.size <= 0) return false;
            await new Promise(resolve => setTimeout(resolve, 150));
            const second = await fs.promises.stat(filePath);
            return first.size === second.size && second.size > 0;
        } catch {
            return false;
        }
    }
}

interface EncodedVodHlsMuxSessionOption {
    profileKey: string;
    config: ReturnType<IConfiguration['getConfig']>;
    videoInfo: RecordedVODHLSVideoInfo;
    segmentDuration: number;
    segmentCount: number;
    startPosition: number;
    startSequence: number;
    qualityName?: string;
    encoder?: apid.RecordedStreanOption['encoder'];
    client?: apid.RecordedStreanOption['client'];
    isHevc?: boolean;
    audioIndex?: number;
    subtitleIndex?: number;
    subtitlePath?: string;
    subtitleStyle: SubtitleBurnInStyle;
    log: ILogger;
    temporaryDir: string;
}

class EncodedVodHlsMuxSession {
    public lastAccess: number = Date.now();
    public readonly profileKey: string;
    public readonly startSequence: number;

    private static readonly SEGMENT_WAIT_TIMEOUT = 60 * 1000;
    private static readonly STDERR_TAIL_MAX_BYTES = 256 * 1024;
    private static readonly STDERR_TAIL_MAX_LINES = 400;

    private readonly option: EncodedVodHlsMuxSessionOption;
    private readonly directoryPromise: Promise<string>;
    private processes: ChildProcess[] = [];
    private probeProcess: ChildProcess | null = null;
    private failure: Error | null = null;
    private subtitleProcess: ChildProcess | null = null;
    private isCompleted: boolean = false;
    private isStopping: boolean = false;
    private startPromise: Promise<void> | null = null;
    private highestReadySequence: number;
    private resources: StreamResourceSamplerHandle | null = null;

    public isUsable(): boolean {
        return !this.isStopping && this.failure === null;
    }

    constructor(option: EncodedVodHlsMuxSessionOption) {
        this.option = option;
        this.profileKey = option.profileKey;
        this.startSequence = option.startSequence;
        this.highestReadySequence = option.startSequence - 1;
        this.directoryPromise = fs.promises
            .mkdir(option.temporaryDir, { recursive: true })
            .then(() =>
                fs.promises.mkdtemp(path.join(option.temporaryDir, `epgstation-encoded-vodhls-${process.pid}-`)),
            );
    }

    public async getSegment(sequence: number): Promise<Buffer> {
        this.touch();
        if (sequence < this.option.startSequence || sequence >= this.option.segmentCount) {
            throw new Error('OutOfRange');
        }

        await this.start();
        const segmentPath = await this.waitSegmentFile(sequence);
        const buffer = await fs.promises.readFile(segmentPath);
        this.highestReadySequence = Math.max(this.highestReadySequence, sequence);

        return buffer;
    }

    public async shouldRebase(sequence: number): Promise<boolean> {
        if (!this.isUsable()) return true;
        const dir = await this.directoryPromise;
        const segmentPath = path.join(dir, `segment-${sequence.toString(10)}.ts`);

        return shouldRebaseRecordedVodHlsSession(
            this.option.startSequence,
            this.highestReadySequence,
            sequence,
            fs.existsSync(segmentPath),
        );
    }

    public prefetch(): void {
        this.touch();
        this.start().catch((err: Error) => {
            this.option.log.stream.warn(`start encoded VOD HLS mux session failed: ${err.message}`);
        });
    }

    public async prepareUntil(sequence: number): Promise<void> {
        this.touch();
        const target = Math.min(Math.max(sequence, this.option.startSequence), this.option.segmentCount - 1);
        await this.start();
        await this.waitSegmentFile(target);
        this.highestReadySequence = Math.max(this.highestReadySequence, target);
    }

    public keep(): void {
        this.touch();
    }

    public async cleanup(): Promise<void> {
        this.isStopping = true;
        this.resources?.dispose();
        this.resources = null;
        if (this.probeProcess !== null) await stopStreamProcess(this.probeProcess);
        if (this.subtitleProcess !== null) {
            const subtitleProcess = this.subtitleProcess;
            await stopStreamProcess(subtitleProcess);
            if (this.subtitleProcess === subtitleProcess) this.subtitleProcess = null;
        }
        await this.startPromise?.catch(() => {});
        await Promise.all(this.processes.map(process => stopStreamProcess(process)));
        this.processes = [];

        const dir = await this.directoryPromise.catch(() => null);
        if (dir !== null) {
            await fs.promises.rm(dir, { force: true, recursive: true }).catch(() => {});
        }
    }

    private touch(): void {
        this.lastAccess = Date.now();
    }

    private async start(): Promise<void> {
        if (this.isStopping) throw new Error('EncodedVodHlsSessionStopped');
        if (this.startPromise !== null) {
            return this.startPromise;
        }

        this.startPromise = this.startMuxer().catch(error => {
            this.fail(error);
            throw error;
        });

        return this.startPromise;
    }

    private async startMuxer(): Promise<void> {
        const dir = await this.directoryPromise;
        if (this.isStopping) throw new Error('EncodedVodHlsSessionStopped');
        const segmentPath = path.join(dir, 'segment-%d.ts');
        const playlistPath = path.join(dir, 'playlist.m3u8');
        const subtitlePath = await this.prepareSubtitleSource(dir);
        if (this.isStopping) throw new Error('EncodedVodHlsSessionStopped');
        const commandOption = {
            input: this.option.videoInfo.filePath,
            playlistPath: playlistPath,
            segmentDuration: this.option.segmentDuration,
            segmentPath: segmentPath,
            start: this.option.startPosition,
            startSequence: this.option.startSequence,
            qualityName: this.option.qualityName,
            encoder: this.option.encoder,
            isHevc: this.option.isHevc,
            audioIndex: this.option.audioIndex,
            subtitlePath: subtitlePath,
            inputVideoCodec: this.option.videoInfo.videoCodecName,
            inputWidth: this.option.videoInfo.width,
            inputPixelFormat: this.option.videoInfo.videoPixelFormat,
            frameRate: this.option.videoInfo.frameRate,
            duration: Math.max(0.001, this.option.videoInfo.duration - this.option.startPosition),
            client: this.option.client,
        };
        if (
            subtitlePath === undefined &&
            WatchStreamProfileUtil.usesEncodedVodHlsNVEnc(this.option.config, this.option.encoder)
        ) {
            const timing = getEncodedVodHlsTiming(this.option.videoInfo.frameRate);
            const seekPosition = await this.findInputKeyframe();
            if (this.isStopping) throw new Error('EncodedVodHlsSessionStopped');
            const prerollFrames = Math.max(
                0,
                Math.round((this.option.startPosition - seekPosition) * timing.frameRate),
            );
            const keyFile = path.join(dir, 'keyframes.txt');
            const remainingSegments = this.option.segmentCount - this.option.startSequence;
            const keys = Array.from(
                { length: remainingSegments + 1 },
                (_, index) => prerollFrames + index * timing.segmentFrames,
            );
            await fs.promises.writeFile(keyFile, `${keys.join('\n')}\n`, 'utf8');
            if (this.isStopping) throw new Error('EncodedVodHlsSessionStopped');
            const encodeCommand = WatchStreamProfileUtil.buildEncodedVodHlsNVEncCommand(
                this.option.config,
                commandOption,
                seekPosition,
                keyFile,
            );
            const muxCommand = WatchStreamProfileUtil.buildEncodedVodHlsCopyMuxCommand(
                this.option.config,
                commandOption,
                prerollFrames / timing.frameRate,
            );
            const mux = this.spawnProcess(muxCommand, true, dir);
            const encode = this.spawnProcess(encodeCommand, false, dir);
            encode.stdout!.pipe(mux.stdin!);
            mux.stdin!.on('error', err => {
                if (!this.isStopping && !this.isCompleted) this.fail(err);
            });
            return;
        }
        const command = WatchStreamProfileUtil.buildEncodedVodHlsContinuousCommand(this.option.config, commandOption);
        this.spawnProcess(command, true, dir);
    }

    private spawnProcess(command: ProcessUtil.Cmds, isMuxer: boolean, directory: string): ChildProcess {
        this.option.log.stream.debug(
            `create recorded VOD HLS encoded continuous process: ${command.bin} ${command.args.join(' ')}`,
        );

        const process = spawn(command.bin, command.args, {
            windowsHide: true,
            // Subtitle paths are relative to the per-session directory.
            cwd: directory,
        });
        this.processes.push(process);
        this.resources ??=
            streamResourceSampler?.subscribe(() =>
                this.processes
                    .filter(child => child.exitCode === null && child.signalCode === null)
                    .flatMap(child => (child.pid === undefined ? [] : [child.pid])),
            ) ?? null;
        let stderrTail = '';
        process.stderr?.on('data', data => {
            stderrTail = this.appendStderrTail(stderrTail, Buffer.from(data).toString('utf8'));
        });
        process.on('exit', code => {
            const unexpected = !this.isStopping && code !== 0 && (isMuxer || !this.isCompleted);
            if (isMuxer) this.isCompleted = true;
            if (unexpected && stderrTail.length > 0) {
                this.option.log.stream.warn(`encoded VOD HLS process failed: ${stderrTail}`);
            }
            if (unexpected) this.fail(new Error('EncodedVodHlsProcessFailed'));
            if (isMuxer)
                void Promise.all(
                    this.processes.filter(child => child !== process).map(child => stopStreamProcess(child)),
                )
                    .then(() => {
                        this.resources?.dispose();
                        this.resources = null;
                    })
                    .catch(error => this.fail(error));
        });
        process.on('error', err => this.fail(err));
        return process;
    }

    private fail(error: Error): void {
        if (this.isStopping || this.failure !== null) return;
        this.option.log.stream.warn(
            'recorded VOD HLS diagnostics: ' +
                JSON.stringify({
                    route: 'encoded',
                    startSequence: this.startSequence,
                    startPosition: this.option.startPosition,
                    encoder: this.option.encoder ?? this.option.config.watch?.encoder,
                    quality: this.option.qualityName,
                    reason: error.message,
                    samples: this.resources?.snapshot() ?? [],
                }),
        );
        this.resources?.dispose();
        this.resources = null;
        this.failure = error;
        this.isCompleted = true;
        void Promise.all(this.processes.map(process => stopStreamProcess(process))).catch(stopError =>
            this.option.log.stream.warn(String(stopError)),
        );
    }

    private async findInputKeyframe(): Promise<number> {
        if (this.option.startPosition <= 0) return 0;
        const sourceStart = this.option.videoInfo.startTime ?? 0;
        try {
            const output = await new Promise<string>((resolve, reject) => {
                const process = spawn(
                    this.option.config.ffprobe,
                    [
                        '-v',
                        'error',
                        '-select_streams',
                        'v:0',
                        '-read_intervals',
                        `0%+#1,${(this.option.startPosition + sourceStart).toFixed(6)}%+#1`,
                        '-show_packets',
                        '-show_entries',
                        'packet=pts_time,flags',
                        '-of',
                        'json',
                        this.option.videoInfo.filePath,
                    ],
                    { windowsHide: true },
                );
                this.probeProcess = process;
                let output = '';
                const timeout = setTimeout(() => {
                    reject(new Error('InputKeyframeProbeTimeout'));
                    void stopStreamProcess(process);
                }, 10000);
                const finish = (): void => {
                    clearTimeout(timeout);
                    if (this.probeProcess === process) this.probeProcess = null;
                };
                process.stdout.on('data', data => {
                    if (output.length < 65536) output += Buffer.from(data).toString('utf8');
                });
                process.stderr.resume();
                process.on('error', err => {
                    finish();
                    reject(err);
                });
                process.on('exit', code => {
                    finish();
                    if (code === 0) resolve(output);
                    else reject(new Error('InputKeyframeProbeFailed'));
                });
            });
            const value = JSON.parse(output) as { packets?: { pts_time?: string; flags?: string }[] };
            const firstPacket = value.packets?.[0];
            const packet = value.packets?.[1];
            // NVEncC adds --seek to the first VIDEO packet PTS, which can
            // differ from the container start (e.g. MP4 AAC encoder padding).
            const firstPosition = Number(firstPacket?.pts_time);
            const position = Number(packet?.pts_time) - firstPosition;
            if (
                firstPacket?.flags?.includes('K') &&
                Number.isFinite(firstPosition) &&
                packet?.flags?.includes('K') &&
                Number.isFinite(position) &&
                position >= 0 &&
                position <= this.option.startPosition
            )
                return position;
            throw new Error('InputKeyframeIsInvalid');
        } catch (err) {
            if (this.isStopping) throw new Error('EncodedVodHlsSessionStopped');
            // A missing index must make seeking slower, not skip the requested scene.
            this.option.log.stream.warn(`input keyframe probe failed; decoding preroll from start: ${String(err)}`);
            return 0;
        }
    }

    private appendStderrTail(current: string, chunk: string): string {
        let tail = current + chunk;
        const lines = tail.split(/\r\n|\n|\r/);
        if (lines.length > EncodedVodHlsMuxSession.STDERR_TAIL_MAX_LINES) {
            tail = lines.slice(-EncodedVodHlsMuxSession.STDERR_TAIL_MAX_LINES).join('\n');
        }
        const bytes = Buffer.from(tail, 'utf8');
        if (bytes.length > EncodedVodHlsMuxSession.STDERR_TAIL_MAX_BYTES) {
            tail = bytes.subarray(bytes.length - EncodedVodHlsMuxSession.STDERR_TAIL_MAX_BYTES).toString('utf8');
        }

        return tail;
    }

    private async prepareSubtitleSource(dir: string): Promise<string | undefined> {
        const outputName =
            typeof this.option.subtitlePath === 'undefined'
                ? await this.extractSubtitle(dir)
                : await (async () => {
                      const name = 'subtitle.ass';
                      await fs.promises.copyFile(this.option.subtitlePath!, path.join(dir, name));
                      return name;
                  })();
        if (typeof outputName === 'undefined') return undefined;
        const outputPath = path.join(dir, outputName);
        const content = await fs.promises.readFile(outputPath, 'utf8');
        const transformed = transformAssSubtitleForStreaming(content, this.option.subtitleStyle);
        if (transformed !== content) await fs.promises.writeFile(outputPath, transformed, 'utf8');
        this.option.log.stream.info(
            `recorded VOD HLS subtitle style: size=${this.option.subtitleStyle.sizePercent.toString(10)}%, ` +
                `opacity=${this.option.subtitleStyle.opacityPercent.toString(10)}%, ` +
                `outlineSize=${this.option.subtitleStyle.outlineSizePercent.toString(10)}%, ` +
                `outlineOpacity=${this.option.subtitleStyle.outlineOpacityPercent.toString(10)}%, ` +
                `transformed=${transformed !== content}`,
        );
        return outputName;
    }

    private async extractSubtitle(dir: string): Promise<string | undefined> {
        if (typeof this.option.subtitleIndex === 'undefined' || this.option.subtitleIndex < 0) {
            return undefined;
        }

        const outputName = 'subtitle.ass';
        const outputPath = path.join(dir, outputName);
        const args = [
            '-hide_banner',
            '-loglevel',
            'warning',
            '-y',
            '-i',
            this.option.videoInfo.filePath,
            '-map',
            `0:s:${this.option.subtitleIndex.toString(10)}`,
            '-c:s',
            'ass',
            outputPath,
        ];

        this.option.log.stream.debug(
            `extract recorded VOD HLS subtitle: ${this.option.config.ffmpeg} ${args.join(' ')}`,
        );

        await new Promise<void>((resolve, reject) => {
            const process = spawn(this.option.config.ffmpeg, args, {
                windowsHide: true,
            });
            this.subtitleProcess = process;
            const stderr: Buffer[] = [];
            process.stderr?.on('data', data => {
                stderr.push(Buffer.from(data));
            });
            process.on('error', reject);
            process.on('exit', code => {
                if (this.subtitleProcess === process) this.subtitleProcess = null;
                if (code === 0) {
                    resolve();

                    return;
                }

                reject(new Error(`SubtitleExtractFailed: ${Buffer.concat(stderr).toString('utf8')}`));
            });
            if (this.isStopping) void stopStreamProcess(process);
        });

        const stat = await fs.promises.stat(outputPath);
        if (stat.size <= 0) {
            throw new Error('SubtitleExtractedFileIsEmpty');
        }
        this.option.log.stream.info(
            `extracted recorded VOD HLS subtitle: ${outputName} ${stat.size.toString(10)} bytes`,
        );

        return outputName;
    }

    private async waitSegmentFile(sequence: number): Promise<string> {
        const dir = await this.directoryPromise;
        const segmentPath = path.join(dir, `segment-${sequence.toString(10)}.ts`);
        const startedAt = Date.now();

        while (Date.now() - startedAt < EncodedVodHlsMuxSession.SEGMENT_WAIT_TIMEOUT) {
            if (this.isStopping) throw new Error('EncodedVodHlsSessionStopped');
            if (this.failure !== null) throw this.failure;
            if (fs.existsSync(segmentPath) === true && (await this.isFileStable(segmentPath)) === true) {
                return segmentPath;
            }

            if (this.isCompleted === true && fs.existsSync(segmentPath) === false) {
                throw new Error('SegmentIsNotFound');
            }

            await new Promise(resolve => setTimeout(resolve, 100));
        }

        const error = new Error('SegmentWaitTimeout');
        this.fail(error);
        throw error;
    }

    private async isFileStable(filePath: string): Promise<boolean> {
        try {
            const first = await fs.promises.stat(filePath);
            if (first.size <= 0) {
                return false;
            }

            await new Promise(resolve => setTimeout(resolve, 150));
            const second = await fs.promises.stat(filePath);

            return first.size === second.size && second.size > 0;
        } catch {
            return false;
        }
    }
}

const stoppingStreamProcesses = new WeakMap<ChildProcess, Promise<void>>();
const stopStreamProcess = (process: ChildProcess): Promise<void> => {
    const existing = stoppingStreamProcesses.get(process);
    if (existing !== undefined) return existing;
    const stopped = (async (): Promise<void> => {
        // Kill the owned tree before cmd.exe can exit and orphan its native encoder.
        if (
            globalThis.process.platform === 'win32' &&
            process.pid !== undefined &&
            process.exitCode === null &&
            process.signalCode === null
        ) {
            await new Promise<void>((resolve, reject) => {
                execFile(
                    'taskkill',
                    ['/PID', String(process.pid), '/T', '/F'],
                    { windowsHide: true, timeout: 5000 },
                    error => {
                        if (error && process.exitCode === null && process.signalCode === null) reject(error);
                        else resolve();
                    },
                );
            });
        }
        await killManaged(process);
    })();
    stoppingStreamProcesses.set(process, stopped);
    void stopped.catch(() => stoppingStreamProcesses.delete(process));
    return stopped;
};

@injectable()
export default class StreamApiModel implements IStreamApiModel {
    private vodRequestOrder = 0;
    private vodRequests = new Map<
        string,
        { order: number; registered: number; navigation: number; source: number; accessedAt: number }
    >();
    private vodFailures = new Map<string, { count: number; at: number }>();
    private failedVodSessions = new WeakSet<object>();
    private static readonly TS_VOD_HLS_SEGMENT_DURATION = 180 / (30000 / 1001);
    private static readonly VOD_HLS_SESSION_TTL = 10 * 60 * 1000;
    private static readonly VOD_HLS_CLIENT_TTL = 30 * 1000;
    private static readonly VOD_HLS_RELEASE_GRACE = 2 * 1000;
    private static readonly VOD_HLS_CLEANUP_INTERVAL = 5 * 1000;
    private static readonly VOD_HLS_VIDEO_INFO_CACHE_TTL = 5 * 1000;
    private static readonly SHARED_LIVE_STREAM_RECENT_BYTES = 512 * 1024;
    private static readonly SHARED_LIVE_STREAM_SUBSCRIBER_MAX_BUFFER = 16 * 1024 * 1024;
    private static readonly SHARED_LIVE_STREAM_STOP_GRACE = 2 * 1000;

    private configure: IConfiguration;
    private liveStreamProvider: LiveStreamModelProvider;
    private liveHLSStreamProvider: LiveHLSStreamModelProvider;
    private recordedStreamProvider: RecordedStreamModelProvider;
    private recordedHLSStreamProvider: RecordedHLSStreamModelProvider;
    private streamManageModel: IStreamManageModel;
    private programDB: IProgramDB;
    private videoFileDB: IVideoFileDB;
    private recordedDB: IRecordedDB;
    private channelDB: IChannelDB;
    private apiUtil: IApiUtil;
    private videoUtil: IVideoUtil;
    private videoAnalysis: IVideoAnalysisModel;
    private log: ILogger;
    private recordedVodHlsSessions: Map<string, RecordedVodHlsMuxSession> = new Map();
    private encodedVodHlsSessions: Map<string, EncodedVodHlsMuxSession> = new Map();
    private vodHlsClients: Map<
        string,
        { session: RecordedVodHlsMuxSession | EncodedVodHlsMuxSession; lastAccess: number }
    > = new Map();
    private managedVodHlsSessions: Set<RecordedVodHlsMuxSession | EncodedVodHlsMuxSession> = new Set();
    private cleaningVodHlsSessions: WeakSet<RecordedVodHlsMuxSession | EncodedVodHlsMuxSession> = new WeakSet();
    private vodHlsCleanupPromises: Map<string, Promise<void>> = new Map();
    private recordedVodHlsVideoInfoCache: Map<apid.VideoFileId, RecordedVODHLSVideoInfoCacheEntry> = new Map();
    private sharedLiveStreams: Map<string, SharedLiveStreamSlot> = new Map();
    private vodUses = new Map<RecordedVodHlsMuxSession | EncodedVodHlsMuxSession, { release(): Promise<void> }>();
    private creatingVodSessions = new Map<string, Promise<RecordedVodHlsMuxSession | EncodedVodHlsMuxSession>>();
    private vodSessionCleanup = new WeakMap<RecordedVodHlsMuxSession | EncodedVodHlsMuxSession, Promise<void>>();

    constructor(
        @inject('IConfiguration') configure: IConfiguration,
        @inject('LiveStreamModelProvider') liveStreamProvider: LiveStreamModelProvider,
        @inject('LiveHLSStreamModelProvider') liveHLSStreamProvider: LiveHLSStreamModelProvider,
        @inject('RecordedStreamModelProvider') recordedStreamProvider: RecordedStreamModelProvider,
        @inject('RecordedHLSStreamModelProvider') recordedHLSStreamProvider: RecordedHLSStreamModelProvider,
        @inject('IStreamManageModel') streamManageModel: IStreamManageModel,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IApiUtil') apiUtil: IApiUtil,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IVideoAnalysisModel') videoAnalysis: IVideoAnalysisModel,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.configure = configure;
        this.liveStreamProvider = liveStreamProvider;
        this.liveHLSStreamProvider = liveHLSStreamProvider;
        this.recordedStreamProvider = recordedStreamProvider;
        this.recordedHLSStreamProvider = recordedHLSStreamProvider;
        this.streamManageModel = streamManageModel;
        this.programDB = programDB;
        this.videoFileDB = videoFileDB;
        this.recordedDB = recordedDB;
        this.channelDB = channelDB;
        this.apiUtil = apiUtil;
        this.videoUtil = videoUtil;
        this.videoAnalysis = videoAnalysis;
        this.log = logger.getLogger();
        const cleanupTimer = setInterval(() => this.cleanupVodHlsSessions(), StreamApiModel.VOD_HLS_CLEANUP_INTERVAL);
        cleanupTimer.unref();
    }

    /**
     * m2ts 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startLiveM2TsStream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        return this.startSharedLiveMpegTsStream('m2ts', option);
    }

    /**
     * m2ts Low Latency (mpegts.js 用) 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startLiveM2TsLLStream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        return this.startSharedLiveMpegTsStream('m2tsll', option);
    }

    private async startSharedLiveMpegTsStream(
        type: SharedLiveStreamType,
        option: apid.LiveStreamOption,
    ): Promise<StreamResponse> {
        const key = this.createSharedLiveStreamKey(type, option);
        let slot = this.sharedLiveStreams.get(key);

        if (typeof slot === 'undefined') {
            const newSlot = {} as SharedLiveStreamSlot;
            newSlot.entry = null;
            newSlot.promise = this.createSharedLiveStream(type, option, key, newSlot);
            slot = newSlot;
            this.sharedLiveStreams.set(key, slot);
        }

        let entry: SharedLiveStreamEntry;
        try {
            entry = await slot.promise;
        } catch (err) {
            if (this.sharedLiveStreams.get(key) === slot) {
                this.sharedLiveStreams.delete(key);
            }
            throw err;
        }

        if (entry.closed === true) {
            if (this.sharedLiveStreams.get(key) === slot) {
                this.sharedLiveStreams.delete(key);
            }
            return this.startSharedLiveMpegTsStream(type, option);
        }

        if (entry.stopTimer !== null) {
            clearTimeout(entry.stopTimer);
            entry.stopTimer = null;
        }

        const subscriber = new PassThrough({ highWaterMark: 4 * 1024 * 1024 });
        subscriber.on('error', () => {});
        entry.subscribers.add(subscriber);
        for (const chunk of entry.recentChunks) {
            subscriber.write(chunk);
        }

        let isReleased = false;
        const release = async (): Promise<void> => {
            if (isReleased === true) return;
            isReleased = true;
            entry.subscribers.delete(subscriber);
            if (subscriber.destroyed === false) subscriber.destroy();
            this.scheduleSharedLiveStreamStop(entry);
        };
        subscriber.once('close', () => {
            void release();
        });

        this.log.stream.info(
            `shared live stream subscriber joined: streamId=${entry.streamId.toString(10)}, subscribers=${entry.subscribers.size.toString(10)}`,
        );

        return {
            streamId: entry.streamId,
            stream: subscriber,
            release,
        };
    }

    private createSharedLiveStreamKey(type: SharedLiveStreamType, option: apid.LiveStreamOption): string {
        return [
            type,
            option.channelId.toString(10),
            option.mode.toString(10),
            option.quality ?? '',
            option.encoder ?? '',
            typeof option.isHevc === 'boolean' ? (option.isHevc === true ? 'hevc' : 'h264') : '',
        ].join('|');
    }

    private async createSharedLiveStream(
        type: SharedLiveStreamType,
        option: apid.LiveStreamOption,
        key: string,
        slot: SharedLiveStreamSlot,
    ): Promise<SharedLiveStreamEntry> {
        const conf = await this.getTsLiveConfig(type, option);
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: conf.cmd,
                preprocessor: conf.preprocessor,
            },
            option.mode,
        );

        const streamId = await this.streamManageModel.start(stream);
        const source = stream.getStream();
        const entry: SharedLiveStreamEntry = {
            key,
            slot,
            streamId,
            source,
            subscribers: new Set(),
            recentChunks: [],
            recentSize: 0,
            stopTimer: null,
            closed: false,
        };
        slot.entry = entry;

        source.on('data', (value: Buffer | string) => {
            if (entry.closed === true) return;
            const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
            entry.recentChunks.push(chunk);
            entry.recentSize += chunk.length;
            while (entry.recentSize > StreamApiModel.SHARED_LIVE_STREAM_RECENT_BYTES && entry.recentChunks.length > 1) {
                const removed = entry.recentChunks.shift();
                if (typeof removed !== 'undefined') entry.recentSize -= removed.length;
            }

            for (const subscriber of entry.subscribers) {
                subscriber.write(chunk);
                if (subscriber.writableLength > StreamApiModel.SHARED_LIVE_STREAM_SUBSCRIBER_MAX_BUFFER) {
                    this.log.stream.warn(
                        `shared live stream slow subscriber disconnected: streamId=${entry.streamId.toString(10)}`,
                    );
                    subscriber.destroy();
                }
            }
        });
        source.once('end', () => this.closeSharedLiveStream(entry));
        source.once('close', () => this.closeSharedLiveStream(entry));
        source.once('error', err => {
            this.log.stream.warn(`shared live stream source error: streamId=${streamId.toString(10)}, ${err.message}`);
            this.closeSharedLiveStream(entry, err);
        });

        this.log.stream.info(`shared live stream created: streamId=${streamId.toString(10)}, key=${key}`);
        return entry;
    }

    private scheduleSharedLiveStreamStop(entry: SharedLiveStreamEntry): void {
        if (entry.closed === true || entry.subscribers.size > 0 || entry.stopTimer !== null) return;

        entry.stopTimer = setTimeout(() => {
            entry.stopTimer = null;
            if (entry.closed === true || entry.subscribers.size > 0) return;

            entry.closed = true;
            if (this.sharedLiveStreams.get(entry.key) === entry.slot) {
                this.sharedLiveStreams.delete(entry.key);
            }
            this.log.stream.info(
                `shared live stream stopped after last subscriber: streamId=${entry.streamId.toString(10)}`,
            );
            void this.streamManageModel.stop(entry.streamId, true).catch(err => {
                this.log.stream.warn(
                    `stop shared live stream failed: streamId=${entry.streamId.toString(10)}, ${err.message}`,
                );
            });
        }, StreamApiModel.SHARED_LIVE_STREAM_STOP_GRACE);
    }

    private closeSharedLiveStream(entry: SharedLiveStreamEntry, error?: Error): void {
        if (entry.closed === true && entry.subscribers.size === 0) return;
        entry.closed = true;
        if (entry.stopTimer !== null) {
            clearTimeout(entry.stopTimer);
            entry.stopTimer = null;
        }
        if (this.sharedLiveStreams.get(entry.key) === entry.slot) {
            this.sharedLiveStreams.delete(entry.key);
        }
        for (const subscriber of entry.subscribers) {
            if (typeof error === 'undefined') subscriber.end();
            else subscriber.destroy(error);
        }
        entry.subscribers.clear();
        entry.recentChunks = [];
        entry.recentSize = 0;
    }

    /**
     * webm 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startLiveWebmStream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        const conf = await this.getTsLiveConfig('webm', option);

        // stream 生成
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: conf.cmd,
            },
            option.mode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * mp4 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startMp4Stream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        const conf = await this.getTsLiveConfig('mp4', option);

        // stream 生成
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: conf.cmd,
            },
            option.mode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * HLS 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<apid.StreamId>
     */
    public async startLiveHLSStream(option: apid.LiveStreamOption): Promise<apid.StreamId> {
        const conf = await this.getTsLiveConfig('hls', option);

        // stream 生成
        const stream = await this.liveHLSStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: conf.cmd,
            },
            option.mode,
        );

        // manager に登録
        return await this.streamManageModel.start(stream);
    }

    /**
     * config から指定した live stream コマンドを取り出す
     * @param type: 'm2ts' | 'm2tsll' | 'webm' | 'mp4' | 'hls'
     * @param option: Live stream option
     * @return Promise<StreamConfig>
     */
    private async getTsLiveConfig(
        type: 'm2ts' | 'm2tsll' | 'webm' | 'mp4' | 'hls',
        option: apid.LiveStreamOption,
    ): Promise<StreamConfig> {
        const config = this.configure.getConfig();
        const isWatchEnabled = WatchStreamProfileUtil.isEnabled(config);
        const isLiveTsEnabled = isWatchEnabled || typeof config.stream?.live?.ts !== 'undefined';
        const configuredM2Ts = config.stream?.live?.ts?.m2ts ?? [];
        const hasConfiguredUnconverted = configuredM2Ts.some(item => typeof item.cmd === 'undefined');
        const unconvertedMode = isWatchEnabled
            ? WatchStreamProfileUtil.getLiveDisplayQualityNames(config).length
            : configuredM2Ts.length;
        const isUnconverted =
            isLiveTsEnabled &&
            type === 'm2ts' &&
            (option.quality === WatchStreamProfileUtil.UNCONVERTED_QUALITY_NAME ||
                (typeof option.quality === 'undefined' &&
                    option.mode === unconvertedMode &&
                    (isWatchEnabled || hasConfiguredUnconverted === false)));
        if (isUnconverted) {
            return {};
        }

        if (isWatchEnabled && (type === 'm2ts' || type === 'm2tsll')) {
            const channel = await this.channelDB.findId(option.channelId);
            return {
                cmd: WatchStreamProfileUtil.buildLiveMpegTsCommand(config, {
                    type: type,
                    mode: option.mode,
                    channelType: channel?.channelType,
                    networkId: channel?.networkId,
                    serviceId: channel?.serviceId,
                    qualityName: option.quality,
                    encoder: option.encoder,
                    isHevc: option.isHevc,
                }),
                preprocessor:
                    channel === null
                        ? undefined
                        : WatchStreamProfileUtil.buildTsreadexLiveCommand(config, channel.serviceId),
            };
        }

        if (
            typeof config.stream === 'undefined' ||
            typeof config.stream.live === 'undefined' ||
            typeof config.stream.live.ts === 'undefined' ||
            typeof config.stream.live.ts[type] === 'undefined' ||
            typeof (config.stream.live.ts[type] as any)[option.mode] === 'undefined'
        ) {
            throw new Error('ConfigIsUndefined');
        }

        return {
            cmd: (config.stream.live.ts[type] as any)[option.mode].cmd,
        };
    }

    /**
     * M2TS Low Latency 形式の Recorded streaming を開始する
     * @param option: apid.RecordedStreanOption
     * @return Promise<StreamResponse>
     */
    public async startRecordedM2TsLLStream(option: apid.RecordedStreanOption): Promise<StreamResponse> {
        const conf = await this.getRecordedVideoConfig('m2tsll', option);

        // stream 生成
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: option.playPosition,
                cmd: conf.cmd,
                preprocessor: conf.preprocessor,
            },
            option.mode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * WebM 形式の Recorded streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startRecordedWebMStream(option: apid.RecordedStreanOption): Promise<StreamResponse> {
        const conf = await this.getRecordedVideoConfig('webm', option);

        // stream 生成
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: option.playPosition,
                cmd: conf.cmd,
            },
            option.mode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * WebM 形式の Recorded streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startRecordedMp4Stream(option: apid.RecordedStreanOption): Promise<StreamResponse> {
        const conf = await this.getRecordedVideoConfig('mp4', option);

        // stream 生成
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: option.playPosition,
                cmd: conf.cmd,
            },
            option.mode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * HLS 形式の Recorded streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<apid.StreamId>
     */
    public async startRecordedHLSStream(option: apid.RecordedStreanOption): Promise<apid.StreamId> {
        const conf = await this.getRecordedVideoConfig('hls', option);

        // stream 生成
        const stream = await this.recordedHLSStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: option.playPosition,
                cmd: conf.cmd,
            },
            option.mode,
        );

        // manager に登録
        return await this.streamManageModel.start(stream);
    }

    public async getRecordedVODHLSPlaylist(
        option: apid.RecordedStreanOption,
        startupBufferSegments: number = 1,
    ): Promise<string> {
        const request = this.beginVodRequest(option, true);
        const videoInfo = await this.getRecordedVODHLSVideoInfo(option.videoFileId);
        const isEncodedVideo = await this.isEncodedVideo(option.videoFileId);
        const streamOption = isEncodedVideo === true ? this.resolveEncodedVodHlsSubtitleOption(option) : option;
        const segmentDuration = this.getRecordedVODHLSSegmentDurationByType(isEncodedVideo, videoInfo.frameRate);
        const segmentCount = Math.max(1, Math.ceil(videoInfo.duration / segmentDuration));
        const startPosition = Math.min(
            Math.max(Number.isFinite(option.playPosition) ? option.playPosition : 0, 0),
            Math.max(videoInfo.duration - 0.001, 0),
        );
        const startSequence = Math.min(Math.floor(startPosition / segmentDuration), segmentCount - 1);
        const targetDuration = Math.ceil(segmentDuration);
        const params = this.createRecordedVODHLSQuery(streamOption);
        const lines = [
            '#EXTM3U',
            '#EXT-X-VERSION:6',
            '#EXT-X-PLAYLIST-TYPE:VOD',
            `#EXT-X-TARGETDURATION:${targetDuration}`,
            '#EXT-X-MEDIA-SEQUENCE:0',
            `#EXT-X-START:TIME-OFFSET=${startPosition.toFixed(6)},PRECISE=YES`,
        ];

        const prepareSegment = Math.min(Math.max(Math.trunc(startupBufferSegments), 1), 3, segmentCount) - 1;
        if (isEncodedVideo === true) {
            const subtitle =
                typeof streamOption.subtitleFileKey !== 'undefined'
                    ? 'prepared'
                    : typeof streamOption.subtitleIndex === 'number' && streamOption.subtitleIndex >= 0
                      ? `track:${streamOption.subtitleIndex.toString(10)}`
                      : 'none';
            this.log.stream.info(
                `recorded VOD HLS encoded playlist option: videoFileId=${streamOption.videoFileId.toString(10)}, subtitle=${subtitle}`,
            );
            const session = await this.getEncodedVodHlsSession(streamOption, videoInfo, segmentDuration);
            this.registerRecordedVODHLSClient(streamOption.vodSessionId, session, request);
            if (prepareSegment > 0) await session.prepareUntil(startSequence + prepareSegment);
        } else {
            const session = await this.getRecordedVodHlsSession(streamOption, videoInfo, segmentDuration);
            this.registerRecordedVODHLSClient(streamOption.vodSessionId, session, request);
            if (prepareSegment > 0) await session.prepareUntil(startSequence + prepareSegment);
        }

        for (let sequence = 0; sequence < segmentCount; sequence++) {
            const start = sequence * segmentDuration;
            const duration = Math.min(segmentDuration, Math.max(videoInfo.duration - start, 0.001));
            lines.push(`#EXTINF:${duration.toFixed(6)},`);
            lines.push(`segments/${sequence.toString(10)}?${params}`);
        }

        lines.push('#EXT-X-ENDLIST');

        return `${lines.join('\n')}\n`;
    }

    public async createRecordedVODHLSSegmentStream(
        option: apid.RecordedStreanOption,
        sequence: number,
    ): Promise<SegmentStreamResponse> {
        const request = this.beginVodRequest(option);
        if (request?.accepted === false) throw new Error('RecordedVodHlsRequestSuperseded');
        const videoInfo = await this.getRecordedVODHLSVideoInfo(option.videoFileId);
        const isEncodedVideo = await this.isEncodedVideo(option.videoFileId);
        const segmentDuration = this.getRecordedVODHLSSegmentDurationByType(isEncodedVideo, videoInfo.frameRate);
        const start = sequence * segmentDuration;

        if (sequence < 0 || start >= videoInfo.duration + 0.001) {
            throw new Error('OutOfRange');
        }

        if (isEncodedVideo === true) {
            const streamOption = this.resolveEncodedVodHlsSubtitleOption(option);
            const profileKey = this.createRecordedVodHlsSessionProfileKey(
                streamOption,
                videoInfo.filePath,
                segmentDuration,
            );
            let session =
                typeof option.vodSessionId === 'undefined'
                    ? undefined
                    : this.vodHlsClients.get(option.vodSessionId)?.session;
            if (!(session instanceof EncodedVodHlsMuxSession) || session.profileKey !== profileKey) {
                session = await this.findReusableRecordedVodHlsSession(
                    this.encodedVodHlsSessions.values(),
                    profileKey,
                    sequence,
                );
            }
            if (typeof session === 'undefined') {
                session = await this.getEncodedVodHlsSession(streamOption, videoInfo, segmentDuration);
            }
            if (await session.shouldRebase(sequence)) {
                const playPosition = sequence * segmentDuration;
                session = await this.getEncodedVodHlsSession(
                    {
                        ...streamOption,
                        playPosition: playPosition,
                    },
                    videoInfo,
                    segmentDuration,
                );
                this.log.stream.info(
                    `rebase recorded VOD HLS encoded session: videoFileId=${option.videoFileId.toString(10)}, ` +
                        `sequence=${sequence.toString(10)}, position=${playPosition.toFixed(3)}`,
                );
            }
            this.registerRecordedVODHLSClient(streamOption.vodSessionId, session, request);
            const buffer = await this.readVodSegment(session, sequence);

            return {
                process: null,
                processes: [],
                cleanup: async () => {},
                stream: Readable.from(buffer),
            };
        }

        const profileKey = this.createRecordedVodHlsSessionProfileKey(option, videoInfo.filePath, segmentDuration);
        let session =
            typeof option.vodSessionId === 'undefined'
                ? undefined
                : this.vodHlsClients.get(option.vodSessionId)?.session;
        if (!(session instanceof RecordedVodHlsMuxSession) || session.profileKey !== profileKey) {
            session = await this.findReusableRecordedVodHlsSession(
                this.recordedVodHlsSessions.values(),
                profileKey,
                sequence,
            );
        }
        if (typeof session === 'undefined') {
            session = await this.getRecordedVodHlsSession(option, videoInfo, segmentDuration);
        }
        if (await session.shouldRebase(sequence)) {
            const playPosition = sequence * segmentDuration;
            session = await this.getRecordedVodHlsSession(
                {
                    ...option,
                    playPosition: playPosition,
                },
                videoInfo,
                segmentDuration,
            );
            this.log.stream.info(
                `rebase recorded VOD HLS TS session: videoFileId=${option.videoFileId.toString(10)}, ` +
                    `sequence=${sequence.toString(10)}, position=${playPosition.toFixed(3)}`,
            );
        }
        this.registerRecordedVODHLSClient(option.vodSessionId, session, request);
        const buffer = await this.readVodSegment(session, sequence);

        return {
            process: null,
            processes: [],
            cleanup: async () => {},
            stream: Readable.from(buffer),
        };
    }

    public keepRecordedVODHLSSession(sessionId: string): void {
        const client = this.vodHlsClients.get(sessionId);
        if (typeof client === 'undefined') return;
        client.lastAccess = Date.now();
        client.session.keep();
    }

    public releaseRecordedVODHLSSession(sessionId: string): void {
        const client = this.vodHlsClients.get(sessionId);
        if (typeof client === 'undefined') return;
        this.vodHlsClients.delete(sessionId);
        const session = client.session;
        const timer = setTimeout(() => {
            if (this.hasVodHlsClient(session) === false) this.cleanupVodHlsSession(session);
        }, StreamApiModel.VOD_HLS_RELEASE_GRACE);
        timer.unref();
    }

    private beginVodRequest(option: apid.RecordedStreanOption, playlist = false): VodRequest | undefined {
        const id = option.vodSessionId;
        if (!id || id.length > 128) return undefined;
        this.vodRequests ??= new Map();
        const order = (this.vodRequestOrder = (this.vodRequestOrder ?? 0) + 1);
        const source = option.playPosition;
        const previous = this.vodRequests.get(id);
        const accepted = playlist || previous === undefined || previous.source === source;
        if (accepted)
            this.vodRequests.set(id, {
                order,
                source,
                registered: previous?.registered ?? 0,
                navigation: playlist ? order : (previous?.navigation ?? order),
                accessedAt: Date.now(),
            });
        return { id, order, source, accepted };
    }

    private async readVodSegment(
        session: RecordedVodHlsMuxSession | EncodedVodHlsMuxSession,
        sequence: number,
    ): Promise<Buffer> {
        try {
            return await session.getSegment(sequence);
        } catch (error) {
            if (session.isUsable?.() === false) {
                this.noteVodFailure(session);
                await this.cleanupVodHlsSession(session).catch(cleanupError =>
                    this.log.stream.warn(String(cleanupError)),
                );
            }
            throw error;
        }
    }

    private noteVodFailure(session: RecordedVodHlsMuxSession | EncodedVodHlsMuxSession): void {
        this.failedVodSessions ??= new WeakSet();
        if (this.failedVodSessions.has(session)) return;
        this.failedVodSessions.add(session);
        this.vodFailures ??= new Map();
        const key = `${session.profileKey}|${session.startSequence}`;
        const previous = this.vodFailures.get(key);
        this.vodFailures.set(key, {
            count: previous && Date.now() - previous.at < 30000 ? previous.count + 1 : 1,
            at: Date.now(),
        });
        if (this.vodFailures.size > 128) this.vodFailures.delete(this.vodFailures.keys().next().value!);
    }

    private registerRecordedVODHLSClient(
        sessionId: string | undefined,
        session: RecordedVodHlsMuxSession | EncodedVodHlsMuxSession,
        request?: VodRequest,
    ): void {
        if (typeof sessionId === 'undefined' || sessionId.length === 0 || sessionId.length > 128) return;
        this.managedVodHlsSessions.add(session);
        if (request !== undefined) {
            const current = this.vodRequests.get(sessionId);
            if (
                !request.accepted ||
                !current ||
                current.source !== request.source ||
                request.order < Math.max(current.registered, current.navigation)
            )
                return;
            current.registered = request.order;
        }
        this.vodHlsClients.set(sessionId, { session: session, lastAccess: Date.now() });
        session.keep();
    }

    private hasVodHlsClient(session: RecordedVodHlsMuxSession | EncodedVodHlsMuxSession): boolean {
        for (const client of this.vodHlsClients.values()) {
            if (client.session === session) return true;
        }
        return false;
    }

    private async findReusableRecordedVodHlsSession<T extends RecordedVodHlsMuxSession | EncodedVodHlsMuxSession>(
        sessions: Iterable<T>,
        profileKey: string,
        sequence: number,
    ): Promise<T | undefined> {
        const candidates = [...sessions]
            .filter(session => session.profileKey === profileKey && session.isUsable?.() !== false)
            .sort((left, right) => right.lastAccess - left.lastAccess);
        for (const session of candidates) {
            if ((await session.shouldRebase(sequence)) === false) return session;
        }

        return undefined;
    }

    private cleanupVodHlsSession(session: RecordedVodHlsMuxSession | EncodedVodHlsMuxSession): Promise<void> {
        const pendingCleanup = this.vodSessionCleanup.get(session);
        if (pendingCleanup !== undefined) return pendingCleanup;
        this.cleaningVodHlsSessions.add(session);
        const cleanupKeys: string[] = [];
        for (const [key, value] of this.recordedVodHlsSessions.entries()) {
            if (value === session) {
                this.recordedVodHlsSessions.delete(key);
                cleanupKeys.push(`recorded:${key}`);
            }
        }
        for (const [key, value] of this.encodedVodHlsSessions.entries()) {
            if (value === session) {
                this.encodedVodHlsSessions.delete(key);
                cleanupKeys.push(`encoded:${key}`);
            }
        }
        for (const [sessionId, client] of this.vodHlsClients.entries()) {
            if (client.session === session) this.vodHlsClients.delete(sessionId);
        }
        this.managedVodHlsSessions.delete(session);
        const cleanupPromise = session.cleanup().then(async () => {
            await this.vodUses.get(session)?.release();
            this.vodUses.delete(session);
        });
        this.vodSessionCleanup.set(session, cleanupPromise);
        void cleanupPromise.catch(error => {
            this.vodSessionCleanup.delete(session);
            this.log.stream.error(error);
        });
        for (const key of cleanupKeys) {
            this.vodHlsCleanupPromises.set(key, cleanupPromise);
            void cleanupPromise
                .then(() => {
                    if (this.vodHlsCleanupPromises.get(key) === cleanupPromise) {
                        this.vodHlsCleanupPromises.delete(key);
                    }
                })
                .catch(() => {});
        }
        return cleanupPromise;
    }

    private cleanupVodHlsSessions(): void {
        const now = Date.now();
        for (const [id, request] of this.vodRequests ?? []) {
            if (now - request.accessedAt > StreamApiModel.VOD_HLS_CLIENT_TTL) this.vodRequests.delete(id);
        }
        for (const [sessionId, client] of this.vodHlsClients.entries()) {
            if (now - client.lastAccess > StreamApiModel.VOD_HLS_CLIENT_TTL) {
                this.vodHlsClients.delete(sessionId);
            }
        }
        for (const session of [...this.managedVodHlsSessions]) {
            if (this.hasVodHlsClient(session) === false) this.cleanupVodHlsSession(session);
        }
        this.cleanupRecordedVodHlsSessions();
        this.cleanupEncodedVodHlsSessions();
    }

    private async getRecordedVodHlsSession(
        option: apid.RecordedStreanOption,
        videoInfo: RecordedVODHLSVideoInfo,
        segmentDuration: number,
    ): Promise<RecordedVodHlsMuxSession> {
        return this.getLeasedVodSession('recorded', option, videoInfo, segmentDuration, () =>
            this.createRecordedVodHlsSession(option, videoInfo, segmentDuration),
        ) as Promise<RecordedVodHlsMuxSession>;
    }

    private async getLeasedVodSession(
        kind: 'recorded' | 'encoded',
        option: apid.RecordedStreanOption,
        videoInfo: RecordedVODHLSVideoInfo,
        segmentDuration: number,
        create: () => Promise<RecordedVodHlsMuxSession | EncodedVodHlsMuxSession>,
    ): Promise<RecordedVodHlsMuxSession | EncodedVodHlsMuxSession> {
        const profile = this.createRecordedVodHlsSessionProfileKey(option, videoInfo.filePath, segmentDuration);
        if (
            option.audioIndex !== undefined &&
            (!Number.isSafeInteger(option.audioIndex) ||
                option.audioIndex < 0 ||
                (videoInfo.audioCount !== undefined && option.audioIndex >= videoInfo.audioCount))
        ) {
            throw new Error('AudioTrackNotFound');
        }
        const key = this.createRecordedVodHlsSessionKey(option, profile, segmentDuration);
        const existing =
            kind === 'recorded' ? this.recordedVodHlsSessions.get(key) : this.encodedVodHlsSessions.get(key);
        if (existing !== undefined && existing.isUsable?.() !== false) {
            existing.keep();
            return existing;
        }
        if (existing !== undefined) {
            this.noteVodFailure(existing);
            await this.cleanupVodHlsSession(existing);
        }
        const recentFailure = this.vodFailures?.get(key);
        if (recentFailure && recentFailure.count >= 2 && Date.now() - recentFailure.at < 30000) {
            throw new Error('RecordedVodHlsRetryLimit');
        }
        const pendingKey = `${kind}:${key}`;
        const pending = this.creatingVodSessions.get(pendingKey);
        if (pending !== undefined) return pending;
        let canceled = false;
        let session: RecordedVodHlsMuxSession | EncodedVodHlsMuxSession | undefined;
        const creation = (async () => {
            const video = await this.videoFileDB.findId(option.videoFileId);
            if (video === null) throw new Error('VideoFileIsNotFound');
            const use = await recordedUseClient.acquire(
                { recordedId: video.recordedId, videoFileId: video.id, purpose: 'vod-hls' },
                async () => {
                    canceled = true;
                    await creation.catch(() => undefined);
                    if (session !== undefined) await this.cleanupVodHlsSession(session);
                },
            );
            try {
                session = await create();
                this.vodUses.set(session, use);
                if (canceled) {
                    await this.cleanupVodHlsSession(session);
                    throw new Error('RecordedStreamCanceled');
                }
                return session;
            } catch (error) {
                if (session === undefined) await use.release();
                throw error;
            }
        })();
        this.creatingVodSessions.set(pendingKey, creation);
        try {
            return await creation;
        } finally {
            if (this.creatingVodSessions.get(pendingKey) === creation) this.creatingVodSessions.delete(pendingKey);
        }
    }

    private async createRecordedVodHlsSession(
        option: apid.RecordedStreanOption,
        videoInfo: RecordedVODHLSVideoInfo,
        segmentDuration: number,
    ): Promise<RecordedVodHlsMuxSession> {
        this.cleanupRecordedVodHlsSessions();

        const profileKey = this.createRecordedVodHlsSessionProfileKey(option, videoInfo.filePath, segmentDuration);
        const sessionKey = this.createRecordedVodHlsSessionKey(option, profileKey, segmentDuration);
        await this.vodHlsCleanupPromises.get(`recorded:${sessionKey}`);
        const exists = this.recordedVodHlsSessions.get(sessionKey);
        if (typeof exists !== 'undefined') {
            exists.lastAccess = Date.now();

            return exists;
        }

        const config = this.configure.getConfig();
        const preprocessor = await this.buildRecordedTsPreprocessor(
            option.videoFileId,
            videoInfo.tsInputInfo,
            option.audioIndex,
        );
        if (typeof preprocessor === 'undefined') {
            throw new Error('RecordedVODHLSPreprocessorIsUndefined');
        }
        const segmentCount = Math.max(1, Math.ceil(videoInfo.duration / segmentDuration));
        const requestedStartSequence = Math.min(
            Math.floor(
                Math.min(Math.max(option.playPosition, 0), Math.max(videoInfo.duration - 0.001, 0)) / segmentDuration,
            ),
            segmentCount - 1,
        );
        // A PCR points at an accurate transport-stream time, but not necessarily at an
        // MPEG-2 sequence header from which a hardware decoder can initialize. Feed one
        // complete HLS segment as preroll, then let the encoder discard it. The output
        // sequence, timestamp, and timed metadata therefore remain at the requested time.
        const sourceStartSequence = Math.max(0, requestedStartSequence - RECORDED_VOD_HLS_TS_PREROLL_SEGMENTS);
        const startPosition = requestedStartSequence * segmentDuration;
        const sourceStartPosition = sourceStartSequence * segmentDuration;
        const preroll = startPosition - sourceStartPosition;
        const tsInputInfo = videoInfo.tsInputInfo;
        const commandOption = {
            qualityName: option.quality,
            encoder: option.encoder,
            isHevc: option.isHevc,
            start: startPosition,
            audioIndex: preprocessor.audioSelector ? 0 : option.audioIndex,
            inputWidth: videoInfo.width,
            preroll: preroll,
        };
        const command = WatchStreamProfileUtil.buildRecordedVodHlsContinuousCommand(config, {
            ...commandOption,
            tsInputInfo,
        });
        const fallbackCommand =
            tsInputInfo === undefined
                ? undefined
                : WatchStreamProfileUtil.buildRecordedVodHlsContinuousCommand(config, commandOption);

        const pcrStartByte = await findMpegTsByteOffset(videoInfo.filePath, sourceStartPosition);
        const estimatedByte = Math.floor((videoInfo.size * sourceStartPosition) / videoInfo.duration);
        const startByte = pcrStartByte ?? Math.max(0, estimatedByte - (estimatedByte % 188));
        this.log.stream.info(
            `recorded VOD HLS TS seek: position=${startPosition.toFixed(3)}, ` +
                `sourcePosition=${sourceStartPosition.toFixed(3)}, byte=${startByte.toString(10)}, ` +
                `source=${pcrStartByte === null ? 'estimated' : 'pcr'}`,
        );
        const session = new RecordedVodHlsMuxSession({
            videoFileId: option.videoFileId,
            encoder: option.encoder,
            qualityName: option.quality,
            isHevc: option.isHevc,
            profileKey: profileKey,
            config: config,
            videoInfo: videoInfo,
            segmentDuration: segmentDuration,
            segmentCount: segmentCount,
            startByte: startByte,
            startPosition: startPosition,
            startSequence: requestedStartSequence,
            preprocessor: preprocessor,
            audioSelector: preprocessor.audioSelector,
            command: command,
            fallbackCommand: fallbackCommand,
            preserveTimestamps:
                option.client === 'ios' && WatchStreamProfileUtil.usesRecordedVodHlsFFmpeg(config, option.encoder),
            log: this.log,
            temporaryDir: config.temporaryDir ?? os.tmpdir(),
        });

        this.recordedVodHlsSessions.set(sessionKey, session);
        session.prefetch(requestedStartSequence);

        return session;
    }

    private async getEncodedVodHlsSession(
        option: apid.RecordedStreanOption,
        videoInfo: RecordedVODHLSVideoInfo,
        segmentDuration: number,
    ): Promise<EncodedVodHlsMuxSession> {
        return this.getLeasedVodSession('encoded', option, videoInfo, segmentDuration, () =>
            this.createEncodedVodHlsSession(option, videoInfo, segmentDuration),
        ) as Promise<EncodedVodHlsMuxSession>;
    }

    private async createEncodedVodHlsSession(
        option: apid.RecordedStreanOption,
        videoInfo: RecordedVODHLSVideoInfo,
        segmentDuration: number,
    ): Promise<EncodedVodHlsMuxSession> {
        this.cleanupEncodedVodHlsSessions();

        const profileKey = this.createRecordedVodHlsSessionProfileKey(option, videoInfo.filePath, segmentDuration);
        const sessionKey = this.createRecordedVodHlsSessionKey(option, profileKey, segmentDuration);
        await this.vodHlsCleanupPromises.get(`encoded:${sessionKey}`);
        const exists = this.encodedVodHlsSessions.get(sessionKey);
        if (typeof exists !== 'undefined') {
            exists.lastAccess = Date.now();

            return exists;
        }

        const preparedSubtitlePath =
            typeof option.subtitleFileKey === 'undefined'
                ? undefined
                : this.videoUtil.getPreparedSubtitlePath(option.subtitleFileKey);
        if (typeof option.subtitleFileKey !== 'undefined' && typeof preparedSubtitlePath === 'undefined') {
            throw new Error('PreparedSubtitleIsNotFound');
        }

        const segmentCount = Math.max(1, Math.ceil(videoInfo.duration / segmentDuration));
        const startSequence = Math.min(
            Math.floor(
                Math.min(Math.max(option.playPosition, 0), Math.max(videoInfo.duration - 0.001, 0)) / segmentDuration,
            ),
            segmentCount - 1,
        );
        const startPosition = startSequence * segmentDuration;
        const session = new EncodedVodHlsMuxSession({
            profileKey: profileKey,
            config: this.configure.getConfig(),
            videoInfo: videoInfo,
            segmentDuration: segmentDuration,
            segmentCount: segmentCount,
            startPosition: startPosition,
            startSequence: startSequence,
            qualityName: option.quality,
            encoder: option.encoder,
            client: option.client,
            isHevc: option.isHevc,
            audioIndex: option.audioIndex,
            subtitleIndex: option.subtitleIndex,
            subtitlePath: preparedSubtitlePath,
            subtitleStyle: {
                sizePercent: option.subtitleSize ?? 100,
                opacityPercent: option.subtitleOpacity ?? 100,
                outlineSizePercent: option.subtitleOutlineSize ?? 100,
                outlineOpacityPercent: option.subtitleOutlineOpacity ?? 100,
            },
            log: this.log,
            temporaryDir: this.configure.getConfig().temporaryDir ?? os.tmpdir(),
        });

        this.encodedVodHlsSessions.set(sessionKey, session);
        session.prefetch();

        return session;
    }

    private resolveEncodedVodHlsSubtitleOption(option: apid.RecordedStreanOption): apid.RecordedStreanOption {
        if (typeof option.subtitleIndex !== 'undefined' && option.subtitleIndex < 0) {
            return {
                ...option,
                subtitleFileKey: undefined,
            };
        }

        if (typeof option.subtitleFileKey !== 'undefined') {
            return option;
        }

        if (typeof option.subtitleIndex !== 'undefined') {
            return option;
        }

        return option;
    }

    private createRecordedVodHlsSessionProfileKey(
        option: apid.RecordedStreanOption,
        filePath: string,
        segmentDuration: number,
    ): string {
        return [
            option.videoFileId,
            filePath,
            segmentDuration,
            option.mode,
            option.quality ?? '',
            option.encoder ?? '',
            typeof option.isHevc === 'undefined' ? '' : option.isHevc === true ? 'hevc' : 'h264',
            ...(option.audioIndex === undefined ? [] : [`audio:${option.audioIndex}`]),
            typeof option.subtitleIndex === 'undefined' ? '' : option.subtitleIndex.toString(10),
            option.subtitleFileKey ?? '',
            option.subtitleSize ?? 100,
            option.subtitleOpacity ?? 100,
            option.subtitleOutlineSize ?? 100,
            option.subtitleOutlineOpacity ?? 100,
            ...(option.client === 'ios' ? ['client:ios'] : []),
        ].join('|');
    }

    private createRecordedVodHlsSessionKey(
        option: apid.RecordedStreanOption,
        profileKey: string,
        segmentDuration: number,
    ): string {
        return `${profileKey}|${Math.max(0, Math.floor(option.playPosition / segmentDuration)).toString(10)}`;
    }

    private cleanupRecordedVodHlsSessions(): void {
        const now = Date.now();
        for (const session of this.recordedVodHlsSessions.values()) {
            if (session.isUsable?.() === false || now - session.lastAccess > StreamApiModel.VOD_HLS_SESSION_TTL) {
                if (session.isUsable?.() === false) this.noteVodFailure(session);
                this.cleanupVodHlsSession(session);
            }
        }
    }

    private cleanupEncodedVodHlsSessions(): void {
        const now = Date.now();
        for (const session of this.encodedVodHlsSessions.values()) {
            if (session.isUsable?.() === false || now - session.lastAccess > StreamApiModel.VOD_HLS_SESSION_TTL) {
                if (session.isUsable?.() === false) this.noteVodFailure(session);
                this.cleanupVodHlsSession(session);
            }
        }
    }

    /**
     * config から指定した stream コマンドを取り出す
     * @param type: 'webm' | 'mp4' | 'hls'
     * @param option apid.RecordedStreanOption
     * @return Promise<StreamConfig>
     */
    private async getRecordedVideoConfig(
        type: 'webm' | 'mp4' | 'hls' | 'm2tsll',
        option: apid.RecordedStreanOption,
    ): Promise<RecordedStreamConfig> {
        const isEncodedVideo = await this.isEncodedVideo(option.videoFileId);

        const config = this.configure.getConfig();

        let cmd: string;
        if (
            WatchStreamProfileUtil.isEnabled(config) === true &&
            (typeof option.quality !== 'undefined' ||
                typeof option.encoder !== 'undefined' ||
                typeof option.isHevc !== 'undefined')
        ) {
            cmd = WatchStreamProfileUtil.buildRecordedCommand(config, {
                type: type,
                mode: option.mode,
                qualityName: option.quality,
                encoder: option.encoder,
                isHevc: option.isHevc,
                isEncodedVideo: isEncodedVideo,
            });
        } else if (type === 'm2tsll') {
            throw new Error('ConfigIsUndefined');
        } else if (typeof config.stream === 'undefined' || typeof config.stream.recorded === 'undefined') {
            throw new Error('ConfigIsUndefined');
        } else if (isEncodedVideo === true) {
            if (
                typeof config.stream.recorded.encoded === 'undefined' ||
                typeof config.stream.recorded.encoded[type] === 'undefined' ||
                typeof (config.stream.recorded.encoded[type] as any)[option.mode] === 'undefined'
            ) {
                throw new Error('ConfigIsUndefined');
            }

            cmd = (config.stream.recorded.encoded[type] as any)[option.mode].cmd;
        } else {
            if (
                typeof config.stream.recorded.ts === 'undefined' ||
                typeof config.stream.recorded.ts[type] === 'undefined' ||
                typeof (config.stream.recorded.ts[type] as any)[option.mode] === 'undefined'
            ) {
                throw new Error('ConfigIsUndefined');
            }

            cmd = (config.stream.recorded.ts[type] as any)[option.mode].cmd;
        }

        if (typeof cmd === 'undefined') {
            throw new Error('CmdIsUndefined');
        }

        const preprocessor =
            isEncodedVideo === false && WatchStreamProfileUtil.isEnabled(config) === true
                ? await this.buildRecordedTsPreprocessor(option.videoFileId)
                : undefined;

        return {
            cmd: cmd,
            preprocessor: preprocessor,
        };
    }

    private async getRecordedVODHLSVideoInfo(videoFileId: apid.VideoFileId): Promise<RecordedVODHLSVideoInfo> {
        const now = Date.now();
        const cached = this.recordedVodHlsVideoInfoCache.get(videoFileId);
        if (typeof cached !== 'undefined' && cached.expiresAt > now) {
            return cached.promise;
        }

        const promise = this.loadRecordedVODHLSVideoInfo(videoFileId);
        const entry = {
            expiresAt: now + StreamApiModel.VOD_HLS_VIDEO_INFO_CACHE_TTL,
            promise,
        };
        this.recordedVodHlsVideoInfoCache.set(videoFileId, entry);
        promise.catch(() => {
            if (this.recordedVodHlsVideoInfoCache.get(videoFileId) === entry) {
                this.recordedVodHlsVideoInfoCache.delete(videoFileId);
            }
        });

        return promise;
    }

    private async loadRecordedVODHLSVideoInfo(videoFileId: apid.VideoFileId): Promise<RecordedVODHLSVideoInfo> {
        const filePath = await this.videoUtil.getFullFilePathFromId(videoFileId);
        if (filePath === null) {
            throw new Error('GetVideoFilePathError');
        }

        let analysis = await this.videoAnalysis.get(videoFileId);
        let videoDuration: number | null | undefined;
        if (await this.isEncodedVideo(videoFileId)) {
            let video = analysis.streams.find(stream => stream.type === 'video');
            // Refresh pre-existing metadata once. A null duration is also cached,
            // so files without a track length are not repeatedly re-probed.
            if (video !== undefined && video.duration === undefined) {
                analysis = await this.videoAnalysis.get(videoFileId, true);
                video = analysis.streams.find(stream => stream.type === 'video');
            }
            videoDuration = video?.duration;
        }
        let duration = typeof videoDuration === 'number' && videoDuration > 0 ? videoDuration : analysis.duration;
        if (duration === null || Number.isFinite(duration) === false || duration <= 0) {
            throw new Error('VideoDurationIsInvalid');
        }
        if (typeof videoDuration === 'number' && videoDuration > 0) {
            const timing = getEncodedVodHlsTiming(analysis.frameRate ?? undefined);
            // Track metadata can be rounded to milliseconds. Snap it back to
            // the output frame grid so that a rounded-up boundary adds no empty segment.
            duration = Math.max(1, Math.round(duration * timing.frameRate)) / timing.frameRate;
        }

        return {
            duration,
            filePath: filePath,
            size: analysis.size,
            width: analysis.width ?? undefined,
            audioCount: analysis.streams.filter(stream => stream.type === 'audio').length,
            videoCodecName: analysis.videoCodec ?? undefined,
            videoPixelFormat: analysis.pixelFormat ?? undefined,
            frameRate: analysis.frameRate ?? undefined,
            startTime: analysis.startTime ?? undefined,
            tsInputInfo: this.toRecordedTsInputInfo(analysis.ts),
        };
    }

    private getRecordedVODHLSSegmentDurationByType(isEncodedVideo: boolean, frameRate?: number): number {
        return isEncodedVideo === true
            ? getEncodedVodHlsTiming(frameRate).segmentDuration
            : StreamApiModel.TS_VOD_HLS_SEGMENT_DURATION;
    }

    private createRecordedVODHLSQuery(option: apid.RecordedStreanOption): string {
        const params = new URLSearchParams({
            mode: option.mode.toString(10),
            ss: option.playPosition.toString(10),
        });

        if (typeof option.quality !== 'undefined') {
            params.set('quality', option.quality);
        }
        if (typeof option.encoder !== 'undefined') {
            params.set('encoder', option.encoder);
        }
        if (typeof option.isHevc !== 'undefined') {
            params.set('hevc', option.isHevc === true ? '1' : '0');
        }
        if (option.audioIndex !== undefined) params.set('audioIndex', option.audioIndex.toString(10));
        if (typeof option.subtitleIndex !== 'undefined') {
            params.set('subtitleIndex', option.subtitleIndex.toString(10));
        }
        if (typeof option.subtitleFileKey !== 'undefined') {
            params.set('subtitleFileKey', option.subtitleFileKey);
        }
        if (typeof option.subtitleSize !== 'undefined') {
            params.set('subtitleSize', option.subtitleSize.toString(10));
        }
        if (typeof option.subtitleOpacity !== 'undefined') {
            params.set('subtitleOpacity', option.subtitleOpacity.toString(10));
        }
        if (typeof option.subtitleOutlineSize !== 'undefined') {
            params.set('subtitleOutlineSize', option.subtitleOutlineSize.toString(10));
        }
        if (typeof option.subtitleOutlineOpacity !== 'undefined') {
            params.set('subtitleOutlineOpacity', option.subtitleOutlineOpacity.toString(10));
        }
        if (typeof option.vodSessionId !== 'undefined') {
            params.set('vodSessionId', option.vodSessionId);
        }
        if (option.client === 'ios') params.set('client', 'ios');

        return params.toString();
    }

    private async buildRecordedTsPreprocessor(
        videoFileId: apid.VideoFileId,
        cachedTsInputInfo?: RecordedTsInputInfo,
        audioIndex?: number,
    ): Promise<(ProcessUtil.Cmds & { audioSelector?: ProcessUtil.Cmds }) | undefined> {
        const config = this.configure.getConfig();
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            return undefined;
        }

        const recorded = await this.recordedDB.findId(video.recordedId);
        if (recorded === null) {
            return undefined;
        }

        const channel = await this.channelDB.findId(recorded.channelId);
        if (channel === null) {
            return undefined;
        }

        const filePath = this.videoUtil.getFullFilePathFromVideoFile(video);
        let serviceId = channel.serviceId;
        const tsInputInfo = cachedTsInputInfo ?? (await this.getRecordedTsInputInfo(videoFileId));
        if (tsInputInfo !== undefined) {
            serviceId = tsInputInfo.serviceId;
        } else if (filePath !== null) {
            try {
                const detectedServiceId = await this.videoUtil.getMpegTsServiceId(filePath);
                if (detectedServiceId !== null) {
                    serviceId = detectedServiceId;
                }
            } catch (err: any) {
                this.log.stream.warn(`recorded TS service id detection failed: ${err.message}`);
            }
        }

        this.log.stream.info(
            `recorded TS service id: videoFileId=${videoFileId.toString(10)}, detected=${serviceId.toString(10)}, ` +
                `database=${channel.serviceId.toString(10)}`,
        );

        const preprocessor = WatchStreamProfileUtil.buildTsreadexLiveCommand(config, serviceId);
        // tsreadex can replace the second stream with silence and drops later ones.
        // Feed the requested audio as the primary stream before normal TS processing.
        if (!preprocessor || audioIndex === undefined || audioIndex === 0) return preprocessor;
        const program = `0:p:${serviceId}`;
        return {
            ...preprocessor,
            audioSelector: {
                bin: config.ffmpeg,
                args: [
                    '-v',
                    'error',
                    '-copyts',
                    '-f',
                    'mpegts',
                    '-i',
                    'pipe:0',
                    '-map',
                    `${program}:v:0`,
                    '-map',
                    `${program}:a:${audioIndex}`,
                    '-map',
                    `${program}:s?`,
                    '-map',
                    `${program}:d?`,
                    '-c',
                    'copy',
                    '-mpegts_service_id',
                    String(serviceId),
                    '-mpegts_copyts',
                    '1',
                    '-f',
                    'mpegts',
                    'pipe:1',
                ],
            },
        };
    }

    private async getRecordedTsInputInfo(videoFileId: apid.VideoFileId): Promise<RecordedTsInputInfo | undefined> {
        try {
            const analysis = await this.videoAnalysis.get(videoFileId);
            const result = this.toRecordedTsInputInfo(analysis.ts);
            if (result === undefined) return undefined;
            this.log.stream.debug(
                `use recorded TS analysis: videoFileId=${videoFileId.toString(10)}, serviceId=${result.serviceId.toString(10)}, ` +
                    `videoPid=0x${result.videoPid.toString(16)}, audioPid=0x${result.audioPid.toString(16)}`,
            );
            return result;
        } catch (err: any) {
            this.log.stream.warn(`recorded TS analysis lookup failed: ${err.message}`);
            return undefined;
        }
    }

    private toRecordedTsInputInfo(
        ts: Awaited<ReturnType<IVideoAnalysisModel['get']>>['ts'],
    ): RecordedTsInputInfo | undefined {
        if (ts === null || ts.serviceId === null || ts.videoPid === null || ts.audioPid === null) return undefined;
        return {
            serviceId: ts.serviceId,
            videoPid: ts.videoPid,
            audioPid: ts.audioPid,
        };
    }

    /**
     * 指定された video file が エンコードされたものなのか返す
     * @param videoFileId: apid.VideoFileId
     * @return Promise<boolean>
     */
    private async isEncodedVideo(videoFileId: apid.VideoFileId): Promise<boolean> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            throw new Error('VideoFileIsNotFound');
        }

        return video.type === 'encoded';
    }

    /**
     * 指定した m2ts 形式のライブストリーミングの m3u8 形式のプレイリスト文字列を取得する
     * @param host: string host
     * @param isSecure boolean https 通信か
     * @param option: apid.LiveStreamOption
     * @return Promise<IPlayList | null>
     */
    public async getLiveM2TsStreamM3u8(
        host: string,
        isSecure: boolean,
        option: apid.LiveStreamOption,
    ): Promise<IPlayList | null> {
        const channel = await this.channelDB.findId(option.channelId);
        if (channel === null) {
            return null;
        }

        return {
            name: encodeURIComponent(channel.name + '.m3u8'),
            playList: this.apiUtil.createM3U8PlayListStr({
                host: host,
                isSecure: isSecure,
                name: channel.name,
                duration: 0,
                baseUrl: `/api/streams/live/${option.channelId.toString(10)}/m2ts?${this.buildLiveStreamQuery(option)}`,
            }),
        };
    }

    private buildLiveStreamQuery(option: apid.LiveStreamOption): string {
        const params = new URLSearchParams({
            mode: option.mode.toString(10),
        });
        if (typeof option.quality !== 'undefined') {
            params.set('quality', option.quality);
        }
        if (typeof option.encoder !== 'undefined') {
            params.set('encoder', option.encoder);
        }
        if (typeof option.isHevc !== 'undefined') {
            params.set('hevc', option.isHevc === true ? '1' : '0');
        }

        return params.toString();
    }

    /**
     * 指定した stream id のストリームを停止
     * @param streamId: apid.StreamId
     * @param isForce?: boolean 強制的に停止させるか
     * @return Promise<void>
     */
    public async stop(streamId: apid.StreamId, isForce: boolean = false): Promise<void> {
        await this.streamManageModel.stop(streamId, isForce);
    }

    /**
     * すべてのストリームを停止
     * @return Promise<void>
     */
    public async stopAll(): Promise<void> {
        await this.streamManageModel.stopAll();
    }

    /**
     * 指定したストリームを停止しないように停止タイマー情報を更新させる
     * @param streamId: apid.StreamId
     */
    public keep(streamId: apid.StreamId): void {
        this.streamManageModel.keep(streamId);
    }

    /**
     * ストリーム情報を返す
     * @param isHalfWidth: boolean 半角文字で取得するか true なら半角文字
     * @return apid.StreamInfo
     */
    public async getStreamInfos(isHalfWidth: boolean): Promise<apid.StreamInfo> {
        const infos = this.streamManageModel.getStreamInfos();

        const items: (apid.LiveStreamInfoItem | apid.VideoFileStreamInfoItem)[] = [];
        const now = new Date().getTime();
        for (const info of infos) {
            if (info.info.type === 'LiveStream' || info.info.type === 'LiveHLS') {
                // ライブストリーミング
                const item: apid.LiveStreamInfoItem = {
                    streamId: info.streamId,
                    type: info.info.type,
                    mode: info.info.mode,
                    isEnable: info.info.isEnable,
                    channelId: info.info.channelId,
                    name: '',
                    startAt: 0,
                    endAt: 0,
                };
                const program = await this.programDB.findChannelIdAndTime(info.info.channelId, now);
                if (program !== null) {
                    item.name = isHalfWidth === true ? program.halfWidthName : program.name;
                    item.startAt = program.startAt;
                    item.endAt = program.endAt;
                    if (program.description !== null && program.halfWidthDescription !== null) {
                        item.description = isHalfWidth === true ? program.halfWidthDescription : program.description;
                    }
                    if (program.extended !== null && program.halfWidthExtended !== null) {
                        item.extended = isHalfWidth === true ? program.halfWidthExtended : program.extended;
                    }
                    if (program.rawExtended !== null && program.rawHalfWidthExtended !== null) {
                        item.rawExtended =
                            isHalfWidth === true
                                ? JSON.parse(program.rawHalfWidthExtended)
                                : JSON.parse(program.rawExtended);
                    }
                }

                items.push(item);
            } else if (info.info.type === 'RecordedStream' || info.info.type === 'RecordedHLS') {
                // ビデオストリーミング
                const item: apid.VideoFileStreamInfoItem = {
                    streamId: info.streamId,
                    type: info.info.type,
                    mode: info.info.mode,
                    isEnable: info.info.isEnable,
                    channelId: 0,
                    name: '',
                    startAt: 0,
                    endAt: 0,
                    viodeFileId: info.info.videoFileId,
                    recordedId: 0,
                };

                const videoFile = await this.videoFileDB.findId(info.info.videoFileId);
                if (videoFile !== null) {
                    item.recordedId = videoFile.recordedId;
                    const recorded = await this.recordedDB.findId(videoFile.recordedId);
                    if (recorded !== null) {
                        item.channelId = recorded.channelId;
                        item.name = recorded.name;
                        item.startAt = recorded.startAt;
                        item.endAt = recorded.endAt;
                        if (recorded.description !== null && recorded.halfWidthDescription !== null) {
                            item.description =
                                isHalfWidth === true ? recorded.halfWidthDescription : recorded.description;
                        }
                        if (recorded.extended !== null && recorded.halfWidthExtended !== null) {
                            item.extended = isHalfWidth === true ? recorded.halfWidthExtended : recorded.extended;
                        }
                        if (recorded.rawExtended !== null && recorded.rawHalfWidthExtended !== null) {
                            item.rawExtended =
                                isHalfWidth === true
                                    ? JSON.parse(recorded.rawHalfWidthExtended)
                                    : JSON.parse(recorded.rawExtended);
                        }
                    }
                }

                items.push(item);
            } else {
                throw new Error('StreamInfoTypeError');
            }
        }

        return {
            items: items,
        };
    }
}
