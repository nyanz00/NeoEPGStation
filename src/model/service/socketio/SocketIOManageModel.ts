import * as http from 'http';
import { inject, injectable } from 'inversify';
import * as SocketIO from 'socket.io';
import urljoin from 'url-join';
import IConfigFile from '../../IConfigFile.js';
import IConfiguration from '../../IConfiguration.js';
import ILogger from '../../ILogger.js';
import ILoggerModel from '../../ILoggerModel.js';
import ISocketIOManageModel, { RecordedPlaybackHistoryUpdate } from './ISocketIOManageModel.js';
import type IEncodeManageModel from '../encode/IEncodeManageModel.js';

interface EncodeWatch {
    id: number;
    key: string;
    since?: number;
}

@injectable()
export default class SocketIOManageModel implements ISocketIOManageModel {
    private log: ILogger;
    private config: IConfigFile;
    private ios: SocketIO.Server[] = [];
    private callTimer: NodeJS.Timeout | null = null;
    private encodeProgressCallTimer: NodeJS.Timeout | null = null;
    private isClientNotificationPending: boolean = false;
    private isEncodeNotificationPending: boolean = false;
    private readonly progressIds = new Set<number>();
    private readonly watches = new WeakMap<SocketIO.Socket, Map<number, EncodeWatch>>();
    private readProgress?: IEncodeManageModel['getProgressUpdate'];
    private historyRecordedIds = new Set<number>();

    constructor(@inject('ILoggerModel') logger: ILoggerModel, @inject('IConfiguration') configuration: IConfiguration) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
    }

    /**
     * socket.io 初期化
     * @param servers: http.Server[]
     */
    public initialize(servers: http.Server[]): void {
        for (const s of servers) {
            const io = new SocketIO.Server(s, {
                path:
                    typeof this.config.subDirectory === 'undefined'
                        ? '/socket.io'
                        : urljoin(this.config.subDirectory, '/socket.io'),
                cors: {
                    origin: '*',
                },
            });
            io.on('connection', socket => {
                socket.on('watchEncode', (items: unknown) => this.watchEncode(socket, items));
            });
            this.ios.push(io);
        }

        if (servers.length > 0) {
            this.log.system.info('SocketIO Server has started.');
            this.scheduleClientNotification();
            this.scheduleEncodeNotification();
        }
    }

    /**
     * client へ状態変更通知
     */
    public notifyClient(recordedId?: number): void {
        this.isClientNotificationPending = true;
        if (typeof recordedId === 'number' && Number.isSafeInteger(recordedId) && recordedId > 0) {
            this.historyRecordedIds.add(recordedId);
        }
        this.scheduleClientNotification();
    }

    public notifyRecordedPlaybackHistory(userId: number, settings = false): void {
        const update: RecordedPlaybackHistoryUpdate = { userId, settings };
        for (const io of this.ios) io.sockets.emit('updateRecordedPlaybackHistory', update);
    }

    /**
     * エンコードの進捗情報更新を通知
     */
    public notifyUpdateEncodeProgress(id?: number): void {
        if (id === undefined) this.isEncodeNotificationPending = true;
        else this.progressIds.add(id);
        this.scheduleEncodeNotification();
    }

    public setEncodeSource(read: IEncodeManageModel['getProgressUpdate']): void {
        this.readProgress = read;
    }

    private watchEncode(socket: SocketIO.Socket, items: unknown): void {
        if (!Array.isArray(items)) return;
        const watches = new Map<number, EncodeWatch>();
        this.watches.set(socket, watches);
        for (const item of items) {
            if (!Number.isSafeInteger(item?.id) || typeof item.key !== 'string' || watches.has(item.id)) continue;
            const since = Number.isSafeInteger(item.since) && item.since >= 0 ? item.since : undefined;
            const watch = { id: item.id, key: item.key, since };
            // Only a client with this run's key from the list API may receive its data.
            // Catch up events that arrived between the initial HTTP read and subscription.
            if (this.sendProgress(socket, watch)) watches.set(item.id, watch);
        }
    }

    private sendProgress(socket: SocketIO.Socket, watch: EncodeWatch): boolean {
        const update = this.readProgress?.(watch.id, watch.key, watch.since);
        if (!update) return false;
        socket.emit('updateEncode', update);
        if (update.logs) watch.since = update.logs.version;
        return true;
    }

    private scheduleClientNotification(): void {
        if (this.ios.length === 0 || this.isClientNotificationPending === false || this.callTimer !== null) {
            return;
        }

        this.callTimer = setTimeout(() => {
            this.callTimer = null;
            if (this.ios.length === 0 || this.isClientNotificationPending === false) {
                return;
            }
            this.isClientNotificationPending = false;
            const recordedIds = [...this.historyRecordedIds];
            this.historyRecordedIds.clear();
            for (const io of this.ios) {
                io.sockets.emit('updateStatus');
                if (recordedIds.length > 0) {
                    io.sockets.emit('updateRecordedPlaybackHistory', {
                        recordedIds,
                    } satisfies RecordedPlaybackHistoryUpdate);
                }
            }
        }, 200);
    }

    private scheduleEncodeNotification(): void {
        if (
            this.ios.length === 0 ||
            (!this.isEncodeNotificationPending && this.progressIds.size === 0) ||
            this.encodeProgressCallTimer !== null
        ) {
            return;
        }

        this.encodeProgressCallTimer = setTimeout(() => {
            this.encodeProgressCallTimer = null;
            const queueChanged = this.isEncodeNotificationPending;
            this.isEncodeNotificationPending = false;
            for (const io of this.ios) {
                if (queueChanged) io.sockets.emit('updateEncode');
                if (!this.progressIds.size) continue;
                for (const socket of io.sockets.sockets.values()) {
                    const watches = this.watches.get(socket);
                    if (!watches) {
                        if (!queueChanged) socket.emit('updateEncode');
                        continue;
                    }
                    for (const id of this.progressIds) {
                        const watch = watches.get(id);
                        if (watch && !this.sendProgress(socket, watch)) watches.delete(id);
                    }
                }
            }
            this.progressIds.clear();
        }, 200);
    }
}
