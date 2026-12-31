import { ChildProcess } from 'child_process';
import axios from 'axios';
import * as events from 'events';
import * as iconv from 'iconv-lite';
import { inject, injectable } from 'inversify';
import * as net from 'net';
import * as path from 'path';
import { TextDecoder } from 'util';
import * as apid from '../../../../api.js';
import FileUtil from '../../../util/FileUtil.js';
import ProcessUtil from '../../../util/ProcessUtil.js';
import { killManaged } from '../../../util/ManagedProcess.js';
import Util from '../../../util/Util.js';
import { safeSubDirectory } from '../../../util/SubDirectoryUtil.js';
import IVideoUtil, { VideoInfo } from '../../api/video/IVideoUtil.js';
import IChannelDB from '../../db/IChannelDB.js';
import IRecordedDB from '../../db/IRecordedDB.js';
import IVideoFileDB from '../../db/IVideoFileDB.js';
import IEncodeEvent from '../../event/IEncodeEvent.js';
import IConfiguration from '../../IConfiguration.js';
import ILogger from '../../ILogger.js';
import ILoggerModel from '../../ILoggerModel.js';
import { AmatsukazeEncodeConfig } from '../../IConfigFile.js';
import IEncodeFileManageModel from './IEncodeFileManageModel.js';
import IEncodeProcessManageModel from './IEncodeProcessManageModel.js';
import type { EncodeInspection } from './EncodeInspection.js';
import { EncodeOption, EncodeProgressInfo, IEncoderModel } from './IEncoderModel.js';
import IRecordingUtilModel from '../../operator/recording/IRecordingUtilModel.js';

interface AmatsukazeOutputCandidate {
    path: string;
    size: number;
    mtimeMs: number;
    stableSince: number;
}

interface AmatsukazePushStatus {
    verifiedTaskId?: number;
    isConnected: boolean;
    isMatched: boolean;
    consoleId: number | null;
    log: string | null;
    percent: number | null;
    isReadyForOutputScan: boolean;
    isPending: boolean;
    pendingMessage: string | null;
    errorMessage: string | null;
    isCanceled: boolean;
    requiresOutputReconcile: boolean;
    updatedAt: number;
}

interface AmatsukazeRestQueueItem {
    id: number;
    srcPath: string;
    state: string;
    stateLabel: string;
    stateDetailText: string;
    progress: number;
    consoleId: number;
    encodeStart: string | null;
    encodeFinish: string | null;
}

interface AmatsukazeRestQueueView {
    items?: AmatsukazeRestQueueItem[];
    Items?: AmatsukazeRestQueueItem[];
}

interface AmatsukazePushQueueItem {
    consoleId: number;
    id: number;
    srcPath?: string;
    state: string;
    stateLabel: string;
    failReason: string;
}

const AMATSU_KAZE_CANCEL_CONFIRMATION_TIMEOUT_MS = 15_000;

interface AmatsukazePendingCancel {
    promise: Promise<number>;
    resolve: (taskId: number) => void;
    reject: (error: Error) => void;
    timerId: NodeJS.Timeout;
    sentTaskIds: Set<number>;
}

class AmatsukazePushConnection {
    private static readonly RPC_CHANGE_ITEM = 103;
    private static readonly RPC_ON_UI_DATA = 200;
    private static readonly RPC_ON_CONSOLE_UPDATE = 201;
    private static readonly RPC_ON_ENCODE_STATE = 202;
    private static readonly IDLE_CLOSE_DELAY_MS = 60 * 1000;
    private static readonly RECONNECT_MIN_DELAY_MS = 1000;
    private static readonly RECONNECT_MAX_DELAY_MS = 30 * 1000;
    private static readonly connections: Map<string, AmatsukazePushConnection> = new Map();

    public static subscribe(
        host: string,
        port: number,
        inputFilePath: string,
        initialTaskId: number | null,
        initialConsoleId: number | null,
        allowRecoveryFallback: boolean,
        onUpdate: (status: AmatsukazePushStatus) => void,
        onTaskMatched: (taskId: number) => void,
        onLog: (message: string) => void,
    ): AmatsukazePushSubscription {
        const key = `${host}:${port}`;
        let connection = AmatsukazePushConnection.connections.get(key);
        if (typeof connection === 'undefined') {
            connection = new AmatsukazePushConnection(key, host, port);
            AmatsukazePushConnection.connections.set(key, connection);
        }

        return connection.subscribe(
            inputFilePath,
            initialTaskId,
            initialConsoleId,
            allowRecoveryFallback,
            onUpdate,
            onTaskMatched,
            onLog,
        );
    }

    public static readTag(xml: string, name: string): string | undefined {
        return AmatsukazePushConnection.readTags(xml, name)[0];
    }

    public static readTags(xml: string, name: string): string[] {
        const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regexp = new RegExp(
            `<(?:\\w+:)?${escapedName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${escapedName}>`,
            'g',
        );
        const result: string[] = [];
        for (;;) {
            const match = regexp.exec(xml);
            if (match === null) {
                return result;
            }
            result.push(AmatsukazePushConnection.decodeXml(match[1].trim()));
        }
    }

    private static decodeXml(value: string): string {
        return value
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&amp;/g, '&');
    }

    private socket: net.Socket | null = null;
    private recvBuffer: Buffer = Buffer.alloc(0);
    private subscriptions: Map<number, AmatsukazePushSubscription> = new Map();
    private nextSubscriptionId: number = 1;
    private idleCloseTimerId: NodeJS.Timeout | null = null;
    private reconnectTimerId: NodeJS.Timeout | null = null;
    private reconnectAttempts: number = 0;
    private readonly decoder: TextDecoder = new TextDecoder('shift_jis');

    private constructor(
        private readonly key: string,
        private readonly host: string,
        private readonly port: number,
    ) {}

    private subscribe(
        inputFilePath: string,
        initialTaskId: number | null,
        initialConsoleId: number | null,
        allowRecoveryFallback: boolean,
        onUpdate: (status: AmatsukazePushStatus) => void,
        onTaskMatched: (taskId: number) => void,
        onLog: (message: string) => void,
    ): AmatsukazePushSubscription {
        if (this.idleCloseTimerId !== null) {
            clearTimeout(this.idleCloseTimerId);
            this.idleCloseTimerId = null;
        }

        const subscription = new AmatsukazePushSubscription(
            this.nextSubscriptionId++,
            this,
            inputFilePath,
            initialTaskId,
            initialConsoleId,
            allowRecoveryFallback,
            onUpdate,
            onTaskMatched,
            onLog,
        );
        this.subscriptions.set(subscription.id, subscription);
        this.start();

        return subscription;
    }

    public unsubscribe(subscriptionId: number): void {
        this.subscriptions.delete(subscriptionId);
        if (this.subscriptions.size > 0 || this.idleCloseTimerId !== null) {
            return;
        }

        this.idleCloseTimerId = setTimeout(() => {
            this.idleCloseTimerId = null;
            if (this.subscriptions.size === 0) {
                this.stop();
            }
        }, AmatsukazePushConnection.IDLE_CLOSE_DELAY_MS);
    }

    public canClaimFallbackConsole(subscriptionId: number, consoleId: number): boolean {
        for (const subscription of this.subscriptions.values()) {
            if (subscription.id !== subscriptionId && subscription.getConsoleId() === consoleId) {
                return false;
            }
        }

        return true;
    }

    public canClaimTask(subscriptionId: number, taskId: number): boolean {
        for (const subscription of this.subscriptions.values()) {
            if (subscription.id !== subscriptionId && subscription.getTaskId() === taskId) {
                return false;
            }
        }

        return true;
    }

    public claimConsoleFromQueue(subscriptionId: number, consoleId: number): void {
        for (const subscription of this.subscriptions.values()) {
            if (subscription.id !== subscriptionId) {
                subscription.releaseFallbackConsoleClaim(consoleId);
            }
        }
    }

    public sendFrame(frame: Buffer): boolean {
        if (this.socket === null) {
            return false;
        }

        try {
            this.socket.write(frame);
            return true;
        } catch (_err) {
            return false;
        }
    }

    public createChangeItemFrame(itemId: number): Buffer {
        const requestId = `epgstation-${Date.now().toString(36)}`;
        const xml = [
            '<ChangeItemData xmlns="http://schemas.datacontract.org/2004/07/Amatsukaze.Server" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">',
            '<ChangeType>Cancel</ChangeType>',
            `<ItemId>${itemId}</ItemId>`,
            '<Mode i:nil="true"/>',
            '<Position>0</Position>',
            '<Priority>0</Priority>',
            '<Profile i:nil="true"/>',
            `<RequestId>${requestId}</RequestId>`,
            '<workerId>0</workerId>',
            '</ChangeItemData>',
        ].join('');
        const xmlBytes = Buffer.from(xml, 'utf8');
        const chunked = Buffer.alloc(4 + xmlBytes.length);
        chunked.writeInt32LE(xmlBytes.length, 0);
        xmlBytes.copy(chunked, 4);

        const frame = Buffer.alloc(6 + chunked.length);
        frame.writeInt16LE(AmatsukazePushConnection.RPC_CHANGE_ITEM, 0);
        frame.writeInt32LE(chunked.length, 2);
        chunked.copy(frame, 6);

        return frame;
    }

    private start(): void {
        if (this.socket !== null || this.reconnectTimerId !== null || this.subscriptions.size === 0) {
            return;
        }

        const socket = net.createConnection({ host: this.host, port: this.port }, () => {
            if (this.socket !== socket) return;
            this.reconnectAttempts = 0;
            this.notifyConnected(true);
            this.notifyLog(`amatsukaze push connected: ${this.host}:${this.port}`);
        });
        this.socket = socket;

        socket.on('data', chunk => {
            this.onData(chunk);
        });
        socket.on('error', err => {
            this.notifyLog(`amatsukaze push error: ${err.message}`);
            if (this.socket === socket) socket.destroy();
        });
        socket.on('close', () => {
            if (this.socket !== socket) return;
            this.socket = null;
            this.recvBuffer = Buffer.alloc(0);
            this.notifyConnected(false);
            this.notifyLog('amatsukaze push closed');
            this.scheduleReconnect();
        });
    }

    private scheduleReconnect(): void {
        if (this.subscriptions.size === 0 || this.reconnectTimerId !== null) return;
        const delay = Math.min(
            AmatsukazePushConnection.RECONNECT_MAX_DELAY_MS,
            AmatsukazePushConnection.RECONNECT_MIN_DELAY_MS * 2 ** Math.min(this.reconnectAttempts, 5),
        );
        this.reconnectAttempts += 1;
        this.notifyLog(`amatsukaze push reconnect scheduled: ${delay.toString(10)}ms`);
        this.reconnectTimerId = setTimeout(() => {
            this.reconnectTimerId = null;
            this.start();
        }, delay);
    }

    private stop(): void {
        if (this.reconnectTimerId !== null) {
            clearTimeout(this.reconnectTimerId);
            this.reconnectTimerId = null;
        }
        if (this.socket !== null) {
            this.socket.removeAllListeners();
            this.socket.destroy();
            this.socket = null;
        }
        this.recvBuffer = Buffer.alloc(0);
        this.reconnectAttempts = 0;
        AmatsukazePushConnection.connections.delete(this.key);
    }

    private onData(chunk: Buffer): void {
        this.recvBuffer = Buffer.concat([this.recvBuffer, chunk]);
        for (;;) {
            if (this.recvBuffer.length < 6) {
                return;
            }

            const id = this.recvBuffer.readInt16LE(0);
            const size = this.recvBuffer.readInt32LE(2);
            if (this.recvBuffer.length < 6 + size) {
                return;
            }

            const payload = this.recvBuffer.subarray(6, 6 + size);
            this.recvBuffer = this.recvBuffer.subarray(6 + size);
            this.handlePacket(id, payload);
        }
    }

    private handlePacket(id: number, payload: Buffer): void {
        if (
            id !== AmatsukazePushConnection.RPC_ON_UI_DATA &&
            id !== AmatsukazePushConnection.RPC_ON_CONSOLE_UPDATE &&
            id !== AmatsukazePushConnection.RPC_ON_ENCODE_STATE
        ) {
            return;
        }

        const chunks = this.splitChunks(payload);
        const xml = chunks[0]?.toString('utf8') ?? '';
        if (id === AmatsukazePushConnection.RPC_ON_CONSOLE_UPDATE) {
            this.handleConsoleUpdate(xml);
            return;
        }

        if (id === AmatsukazePushConnection.RPC_ON_UI_DATA) {
            this.handleUIData(xml);
        }
    }

    private handleConsoleUpdate(xml: string): void {
        const index = Number(AmatsukazePushConnection.readTag(xml, 'index') ?? -999);
        const data = AmatsukazePushConnection.readTag(xml, 'data');
        if (data === undefined) {
            return;
        }

        const text = this.decoder.decode(Buffer.from(data, 'base64'));
        for (const subscription of this.subscriptions.values()) {
            subscription.handleConsoleUpdate(index, text);
        }
    }

    private handleUIData(xml: string): void {
        for (const subscription of this.subscriptions.values()) {
            subscription.handleUIData(xml);
        }
    }

    private notifyConnected(isConnected: boolean): void {
        for (const subscription of this.subscriptions.values()) {
            subscription.handleConnectionStatus(isConnected);
        }
    }

    private notifyLog(message: string): void {
        for (const subscription of this.subscriptions.values()) {
            subscription.log(message);
        }
    }

    private splitChunks(payload: Buffer): Buffer[] {
        const chunks: Buffer[] = [];
        let offset = 0;
        while (offset + 4 <= payload.length) {
            const size = payload.readInt32LE(offset);
            offset += 4;
            if (size < 0 || offset + size > payload.length) {
                return chunks;
            }
            chunks.push(payload.subarray(offset, offset + size));
            offset += size;
        }

        return chunks;
    }
}

class AmatsukazePushSubscription {
    private status: AmatsukazePushStatus = {
        isConnected: false,
        isMatched: false,
        consoleId: null,
        log: null,
        percent: null,
        isReadyForOutputScan: false,
        isPending: false,
        pendingMessage: null,
        errorMessage: null,
        isCanceled: false,
        requiresOutputReconcile: false,
        updatedAt: 0,
    };
    private taskId: number | null;
    private consoleTail: string = '';
    private consoleMatchSource: 'none' | 'persisted' | 'fallback' | 'queue' = 'none';
    private hasConnectedOnce: boolean = false;
    private hasVerifiedTaskIdentity: boolean = false;
    private matchedTaskState: string | null = null;
    private pendingCancel: AmatsukazePendingCancel | null = null;

    constructor(
        public readonly id: number,
        private readonly connection: AmatsukazePushConnection,
        private readonly inputFilePath: string,
        initialTaskId: number | null,
        initialConsoleId: number | null,
        private readonly allowRecoveryFallback: boolean,
        private readonly onUpdate: (status: AmatsukazePushStatus) => void,
        private readonly onTaskMatched: (taskId: number) => void,
        private readonly onLog: (message: string) => void,
    ) {
        this.taskId = initialTaskId;
        if (initialConsoleId !== null && initialConsoleId >= 0) {
            this.consoleMatchSource = 'persisted';
            this.status = {
                ...this.status,
                isMatched: initialTaskId !== null,
                consoleId: initialConsoleId,
                updatedAt: Date.now(),
            };
        }
    }

    public stop(): void {
        this.flushConsoleTail();
        this.rejectPendingCancel(new Error('AmatsukazePushSubscriptionStoppedBeforeCancelConfirmation'));
        this.connection.unsubscribe(this.id);
    }

    public getStatus(): AmatsukazePushStatus {
        return {
            ...this.status,
            verifiedTaskId: this.hasVerifiedTaskIdentity ? (this.taskId ?? undefined) : undefined,
        };
    }

    public getTaskId(): number | null {
        return this.taskId;
    }

    public getConsoleId(): number | null {
        return this.status.consoleId;
    }

    public releaseFallbackConsoleClaim(consoleId: number): void {
        if (this.consoleMatchSource !== 'fallback' || this.status.consoleId !== consoleId) {
            return;
        }

        this.consoleMatchSource = 'none';
        this.status = {
            ...this.status,
            isMatched: this.taskId !== null,
            consoleId: null,
            log: null,
            percent: null,
            isReadyForOutputScan: false,
            errorMessage: null,
            isCanceled: false,
            updatedAt: Date.now(),
        };
        this.onUpdate(this.getStatus());
    }

    public cancelTask(timeoutMs: number = AMATSU_KAZE_CANCEL_CONFIRMATION_TIMEOUT_MS): Promise<number> {
        if (this.pendingCancel !== null) {
            return this.pendingCancel.promise;
        }

        if (this.hasVerifiedTaskIdentity && this.matchedTaskState !== null) {
            if (this.matchedTaskState === 'canceled' && this.taskId !== null) {
                return Promise.resolve(this.taskId);
            }
            if (['complete', 'failed', 'prefailed'].includes(this.matchedTaskState)) {
                return Promise.reject(new Error(`AmatsukazeTaskNotActive: ${this.matchedTaskState}`));
            }
        }

        let resolveCancel!: (taskId: number) => void;
        let rejectCancel!: (error: Error) => void;
        const promise = new Promise<number>((resolve, reject) => {
            resolveCancel = resolve;
            rejectCancel = reject;
        }).finally(() => {
            if (this.pendingCancel?.promise === promise) {
                clearTimeout(this.pendingCancel.timerId);
                this.pendingCancel = null;
            }
        });
        const timerId = setTimeout(() => {
            this.rejectPendingCancel(new Error('AmatsukazeCancelConfirmationTimeoutError'));
        }, timeoutMs);
        this.pendingCancel = {
            promise,
            resolve: resolveCancel,
            reject: rejectCancel,
            timerId,
            sentTaskIds: new Set(),
        };

        if (this.hasVerifiedTaskIdentity === true) {
            this.sendCancelForMatchedTask();
        }

        return promise;
    }

    public handleConnectionStatus(isConnected: boolean): void {
        if (isConnected === false) {
            this.flushConsoleTail();
            // Amatsukaze may assign new queue IDs after restarting. Revalidate
            // the saved ID against a fresh queue snapshot before using it again.
            this.hasVerifiedTaskIdentity = false;
            this.matchedTaskState = null;
            this.pendingCancel?.sentTaskIds.clear();
        }
        const isReconnect =
            isConnected && this.hasConnectedOnce && this.status.isConnected === false && this.status.isMatched;
        if (isConnected) this.hasConnectedOnce = true;
        this.status = {
            ...this.status,
            isConnected,
            requiresOutputReconcile: this.status.requiresOutputReconcile || isReconnect,
            updatedAt: Date.now(),
        };
        this.onUpdate(this.getStatus());
    }

    public log(message: string): void {
        this.onLog(message);
    }

    public handleConsoleUpdate(index: number, text: string): void {
        if (
            index >= 0 &&
            this.status.consoleId === null &&
            this.isInputPathCp932Lossless() &&
            this.connection.canClaimFallbackConsole(this.id, index) &&
            this.isMatchingConsoleText(text)
        ) {
            this.consoleMatchSource = 'fallback';
            this.status = {
                ...this.status,
                isMatched: true,
                consoleId: index,
                isPending: false,
                pendingMessage: null,
                errorMessage: null,
                isCanceled: false,
                updatedAt: Date.now(),
            };
            this.onLog(`amatsukaze push matched console: ${index}`);
        }

        if (this.status.consoleId !== index) {
            return;
        }

        for (const line of this.applyConsoleText(text)) {
            this.processConsoleLine(line);
        }
    }

    public handleUIData(xml: string): void {
        const hasMatchedQueueItem = this.handleQueueUpdate(xml);

        const stateChangeEvent = this.readTag(xml, 'StateChangeEvent');
        if (stateChangeEvent === undefined || this.status.isMatched === false || hasMatchedQueueItem === false) {
            return;
        }

        if (stateChangeEvent === 'EncodeSucceeded') {
            this.status = {
                ...this.status,
                percent: 1,
                isReadyForOutputScan: true,
                errorMessage: null,
                isCanceled: false,
                updatedAt: Date.now(),
            };
            this.onUpdate(this.getStatus());
        } else if (stateChangeEvent === 'EncodeCanceled') {
            this.status = {
                ...this.status,
                errorMessage: null,
                isCanceled: true,
                updatedAt: Date.now(),
            };
            this.onUpdate(this.getStatus());
        } else if (stateChangeEvent === 'EncodeFailed') {
            this.status = {
                ...this.status,
                errorMessage: this.status.errorMessage || stateChangeEvent,
                isCanceled: false,
                updatedAt: Date.now(),
            };
            this.onUpdate(this.getStatus());
        }
    }

    private handleQueueUpdate(xml: string): boolean {
        const queueData = this.readTag(xml, 'QueueData');
        const queueUpdate = this.readTag(xml, 'QueueUpdate');
        if (typeof queueData === 'undefined' && typeof queueUpdate === 'undefined') {
            return false;
        }

        const serializedItems =
            typeof queueData !== 'undefined'
                ? AmatsukazePushConnection.readTags(this.readTag(queueData, 'Items') ?? queueData, 'QueueItem')
                : AmatsukazePushConnection.readTags(queueUpdate ?? '', 'Item');
        const queueItems = serializedItems.map(item => ({
            consoleId: Number(this.readTag(item, 'ConsoleId')),
            id: Number(this.readTag(item, 'Id')),
            srcPath: this.readTag(item, 'SrcPath'),
            state: this.readTag(item, 'State') ?? '',
            stateLabel: this.readTag(item, 'StateLabel') ?? '',
            failReason: this.readTag(item, 'FailReason') ?? '',
        }));
        const availableItems = queueItems.filter(
            item => Number.isNaN(item.id) === false && this.connection.canClaimTask(this.id, item.id),
        );
        const exactPathMatches = availableItems.filter(
            item =>
                typeof item.srcPath === 'string' &&
                this.isMatchingQueuePath(item.srcPath) &&
                this.getQueueStatePriority(item.state, item.stateLabel) > 0,
        );
        const basenameMatches =
            this.allowRecoveryFallback && exactPathMatches.length === 0
                ? availableItems.filter(
                      item =>
                          typeof item.srcPath === 'string' &&
                          this.isMatchingQueueBasename(item.srcPath) &&
                          this.getQueueStatePriority(item.state, item.stateLabel) > 0,
                  )
                : [];
        const taskIdMatch = this.taskId === null ? undefined : exactPathMatches.find(item => item.id === this.taskId);
        const pathMatch =
            this.selectPreferredQueueItem(exactPathMatches) ??
            (basenameMatches.length === 1 ? basenameMatches[0] : undefined);
        // A persisted ID is authoritative only after both its source path and state have
        // been verified. Once verified, keep following that exact task even if another
        // active history entry has the same source path (especially while confirming cancel).
        const matchedItem = taskIdMatch ?? pathMatch;
        const usedPathFallback = typeof matchedItem !== 'undefined' && matchedItem.id !== this.taskId;
        if (typeof matchedItem === 'undefined') {
            return false;
        }

        this.hasVerifiedTaskIdentity = true;
        const normalizedState = matchedItem.state.trim().toLowerCase();
        this.matchedTaskState = normalizedState;

        if (Number.isNaN(matchedItem.id) === false && this.taskId !== matchedItem.id) {
            this.taskId = matchedItem.id;
            this.onTaskMatched(matchedItem.id);
            if (usedPathFallback) {
                this.onLog(`amatsukaze matched task by normalized source path: ${matchedItem.id.toString(10)}`);
            }
        }

        if (
            Number.isNaN(matchedItem.consoleId) === false &&
            matchedItem.consoleId >= 0 &&
            ['encoding', 'complete', 'failed', 'prefailed', 'canceled'].includes(normalizedState)
        ) {
            this.matchConsoleFromQueue(matchedItem.consoleId);
        }

        const isPending = this.isPendingState(matchedItem.state, matchedItem.stateLabel);
        if (isPending === true) {
            this.status = {
                ...this.status,
                isMatched: true,
                isPending: true,
                pendingMessage: matchedItem.stateLabel || matchedItem.state || 'pending',
                errorMessage: null,
                isCanceled: false,
                requiresOutputReconcile: false,
                updatedAt: Date.now(),
            };
        } else if (normalizedState === 'complete') {
            this.status = {
                ...this.status,
                isMatched: true,
                percent: 1,
                isReadyForOutputScan: true,
                isPending: false,
                pendingMessage: null,
                errorMessage: null,
                isCanceled: false,
                requiresOutputReconcile: false,
                updatedAt: Date.now(),
            };
        } else if (normalizedState === 'canceled') {
            this.status = {
                ...this.status,
                isMatched: true,
                isPending: false,
                pendingMessage: null,
                errorMessage: null,
                isCanceled: true,
                requiresOutputReconcile: false,
                updatedAt: Date.now(),
            };
        } else if (['failed', 'prefailed'].includes(normalizedState)) {
            const failureMessage =
                matchedItem.failReason.trim() || matchedItem.stateLabel.trim() || matchedItem.state.trim();
            this.status = {
                ...this.status,
                isMatched: true,
                isPending: false,
                pendingMessage: null,
                errorMessage: failureMessage,
                isCanceled: false,
                requiresOutputReconcile: false,
                updatedAt: Date.now(),
            };
        } else {
            this.status = {
                ...this.status,
                isMatched: true,
                isPending: false,
                pendingMessage: null,
                errorMessage: null,
                isCanceled: false,
                requiresOutputReconcile: false,
                updatedAt: Date.now(),
            };
        }

        this.onUpdate(this.getStatus());
        this.confirmPendingCancel(matchedItem.id, normalizedState);

        return true;
    }

    private selectPreferredQueueItem(items: AmatsukazePushQueueItem[]): AmatsukazePushQueueItem | undefined {
        return items.sort((left, right) => {
            const stateDiff =
                this.getQueueStatePriority(right.state, right.stateLabel) -
                this.getQueueStatePriority(left.state, left.stateLabel);
            return stateDiff !== 0 ? stateDiff : right.id - left.id;
        })[0];
    }

    private getQueueStatePriority(state: string, stateLabel: string): number {
        const normalizedState = state.trim().toLowerCase();
        if (normalizedState === 'encoding') return 4;
        if (this.isPendingState(state, stateLabel)) return 3;
        if (['complete', 'failed', 'prefailed', 'canceled'].includes(normalizedState)) return 1;
        return 0;
    }

    private confirmPendingCancel(taskId: number, state: string): void {
        const pendingCancel = this.pendingCancel;
        if (pendingCancel === null) return;

        if (state === 'canceled') {
            pendingCancel.resolve(taskId);
            return;
        }
        if (['complete', 'failed', 'prefailed'].includes(state)) {
            pendingCancel.reject(new Error(`AmatsukazeTaskNotActive: ${state}`));
            return;
        }

        this.sendCancelForMatchedTask();
    }

    private sendCancelForMatchedTask(): void {
        const pendingCancel = this.pendingCancel;
        const taskId = this.taskId;
        if (
            pendingCancel === null ||
            this.hasVerifiedTaskIdentity === false ||
            taskId === null ||
            pendingCancel.sentTaskIds.has(taskId)
        ) {
            return;
        }

        const isSent = this.connection.sendFrame(this.connection.createChangeItemFrame(taskId));
        if (isSent === true) {
            pendingCancel.sentTaskIds.add(taskId);
            this.onLog(`amatsukaze cancel requested for task: ${taskId.toString(10)}`);
        }
    }

    private rejectPendingCancel(error: Error): void {
        this.pendingCancel?.reject(error);
    }

    private matchConsoleFromQueue(consoleId: number): void {
        this.connection.claimConsoleFromQueue(this.id, consoleId);
        if (this.status.consoleId !== consoleId || this.consoleMatchSource !== 'queue') {
            this.onLog(`amatsukaze push matched console by queue: ${consoleId}`);
        }
        this.consoleMatchSource = 'queue';
        this.status = {
            ...this.status,
            isMatched: true,
            consoleId,
            isPending: false,
            pendingMessage: null,
            updatedAt: Date.now(),
        };
    }

    private isPendingState(state: string, stateLabel: string): boolean {
        const text = `${state} ${stateLabel}`.toLowerCase();

        return (
            state.trim().toLowerCase() === 'queue' ||
            state.trim().toLowerCase() === 'logopending' ||
            text.includes('pending') ||
            text.includes('ペンディング') ||
            (text.includes('ロゴ') &&
                (text.includes('未') ||
                    text.includes('無') ||
                    text.includes('なし') ||
                    text.includes('見つ') ||
                    text.includes('待')))
        );
    }

    private applyConsoleText(text: string): string[] {
        const lines: string[] = [];
        for (const ch of text) {
            if (ch === '\r' || ch === '\n') {
                if (this.consoleTail.length > 0) {
                    lines.push(this.consoleTail);
                }
                this.consoleTail = '';
            } else {
                this.consoleTail += ch;
            }
        }

        return lines;
    }

    private flushConsoleTail(): void {
        const tail = this.consoleTail;
        this.consoleTail = '';
        if (tail.length > 0) this.processConsoleLine(tail);
    }

    private processConsoleLine(rawLine: string): void {
        const line = rawLine.trim();
        if (line.length === 0) return;

        // A title such as "[100%]" is not an encode progress report.
        const percent = this.isMatchingConsoleText(line) ? null : this.parsePercent(line);
        this.status = {
            ...this.status,
            log: line,
            percent: percent ?? this.status.percent,
            isReadyForOutputScan: this.status.isReadyForOutputScan || (typeof percent === 'number' && percent >= 1),
            isPending: false,
            pendingMessage: null,
            updatedAt: Date.now(),
        };
        this.onUpdate(this.getStatus());
    }

    private isMatchingConsoleText(text: string): boolean {
        const normalizedText = path.normalize(text).toLowerCase();
        const normalizedInput = path.normalize(this.inputFilePath).toLowerCase();

        if (normalizedText.includes(normalizedInput) || text.includes(path.basename(this.inputFilePath))) {
            return true;
        }

        // Console updates use CP932 and replace unsupported characters, while queue updates arrive as UTF-8.
        const comparableTexts = this.getMatchingTextVariants(text);
        const comparableInputs = [
            ...this.getMatchingTextVariants(this.inputFilePath),
            ...this.getMatchingTextVariants(path.basename(this.inputFilePath)),
        ];

        return comparableTexts.some(comparableText =>
            comparableInputs.some(
                comparableInput => comparableInput.length > 0 && comparableText.includes(comparableInput),
            ),
        );
    }

    private isMatchingQueuePath(srcPath: string): boolean {
        const inputPaths = this.getUnicodePathVariants(this.inputFilePath);

        return this.getUnicodePathVariants(srcPath).some(value => inputPaths.includes(value));
    }

    private isMatchingQueueBasename(srcPath: string): boolean {
        const inputNames = this.getUnicodePathVariants(path.win32.basename(this.inputFilePath));

        return this.getUnicodePathVariants(path.win32.basename(srcPath)).some(value => inputNames.includes(value));
    }

    private getUnicodePathVariants(value: string): string[] {
        const normalized = path.win32
            .normalize(value)
            .replace(/[\\/]+/g, '/')
            .replace(/\/+$/, '')
            .normalize('NFC')
            .toLowerCase();

        return [normalized];
    }

    private getMatchingTextVariants(text: string): string[] {
        const normalized = path.normalize(text).toLowerCase();

        return [...new Set([normalized, normalized.normalize('NFC')].map(value => this.toCp932MatchingText(value)))];
    }

    private toCp932MatchingText(text: string): string {
        return iconv.decode(iconv.encode(text, 'cp932'), 'cp932').normalize('NFC');
    }

    private isInputPathCp932Lossless(): boolean {
        const normalizedInput = path.normalize(this.inputFilePath).normalize('NFC');

        return this.toCp932MatchingText(normalizedInput) === normalizedInput;
    }

    private parsePercent(line: string): number | null {
        const match = line.match(/(?:^|[\s[(])(\d+(?:\.\d+)?)\s*%/);
        if (match === null) {
            return null;
        }

        const percent = parseFloat(match[1]);
        if (Number.isNaN(percent) || percent < 0 || percent > 100) {
            return null;
        }

        return percent / 100;
    }

    private readTag(xml: string, name: string): string | undefined {
        return AmatsukazePushConnection.readTag(xml, name);
    }
}

@injectable()
class EncoderModel implements IEncoderModel {
    private log: ILogger;
    private configure: IConfiguration;
    private processManager: IEncodeProcessManageModel;
    private fileManager: IEncodeFileManageModel;
    private videoFileDB: IVideoFileDB;
    private recordedDB: IRecordedDB;
    private channelDB: IChannelDB;
    private videoUtil: IVideoUtil;
    private encodeEvent: IEncodeEvent;
    private recodingUtil: IRecordingUtilModel;

    private listener: events.EventEmitter = new events.EventEmitter();

    private encodeOption: EncodeOption | null = null; // エンコード情報
    private childProcess: ChildProcess | null = null; // エンコードプロセス
    private timerId: NodeJS.Timeout | null = null; // タイムアウト検知用タイマーid
    private isCanceld: boolean = false; // キャンセルが呼び出されたか?
    private isFinished: boolean = false;
    private preserveAmatsukazeOutputOnCancel = false;
    private currentOutputFilePath: string | null = null;
    private progressInfo: EncodeProgressInfo | null = null;
    private inspection?: EncodeInspection;
    private readonly returnPending = { stdout: false, stderr: false };
    private lastConsoleSource?: 'stdout' | 'stderr';

    public setInspection(inspection: EncodeInspection): void {
        this.inspection = inspection;
    }
    private amatsukazePushSubscription: AmatsukazePushSubscription | null = null;
    private encodingProgressBuffer: { stdout: string; stderr: string } = {
        stdout: '',
        stderr: '',
    };
    private lastEncoderMessage: string = '';
    private encoderOutputTail: string = '';
    private amatsukazeErrorMessage: string = '';
    private onAmatsukazeTaskMatched: ((taskId: number) => void) | null = null;
    private readonly finishHandoffPromise: Promise<void>;
    private resolveFinishHandoff!: () => void;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configure: IConfiguration,
        @inject('IEncodeProcessManageModel') processManager: IEncodeProcessManageModel,
        @inject('IEncodeFileManageModel') fileManager: IEncodeFileManageModel,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IEncodeEvent') encodeEvent: IEncodeEvent,
        @inject('IRecordingUtilModel') recodingUtil: IRecordingUtilModel,
    ) {
        this.log = logger.getLogger();
        this.configure = configure;
        this.processManager = processManager;
        this.fileManager = fileManager;
        this.videoFileDB = videoFileDB;
        this.recordedDB = recordedDB;
        this.channelDB = channelDB;
        this.videoUtil = videoUtil;
        this.encodeEvent = encodeEvent;
        this.recodingUtil = recodingUtil;
        this.finishHandoffPromise = new Promise(resolve => {
            this.resolveFinishHandoff = resolve;
        });
    }

    /**
     * エンコードに必要な設定をセットする
     * @param encodeOption: EncodeOption
     */
    public setOption(encodeOption: EncodeOption): void {
        if (this.encodeOption !== null) {
            this.log.encode.error('encodeOption is not null');
            throw new Error('EncodeSetOptionError');
        }

        this.encodeOption = encodeOption;
    }

    /**
     * エンコード終了イベント登録
     * @param callback
     */
    public setOnFinish(
        callback: (
            isError: boolean,
            outputFilePath: string | null,
            isCanceled: boolean,
            encoderMessage?: string,
            sourceStopped?: boolean,
        ) => void,
    ): void {
        this.listener.once(
            EncoderModel.ENCODE_FINISH_EVENT,
            (
                isError: boolean,
                outputFilePath: string | null,
                isCanceled: boolean,
                encoderMessage?: string,
                sourceStopped?: boolean,
            ) => {
                callback(isError, outputFilePath, isCanceled, encoderMessage, sourceStopped);
            },
        );
    }

    public setOnAmatsukazeTaskMatched(callback: (taskId: number) => void): void {
        this.onAmatsukazeTaskMatched = callback;
    }

    /**
     * エンコード開始
     */
    public async start(): Promise<void> {
        if (this.encodeOption === null) {
            this.log.encode.error('encodeOption is null');
            throw new Error('EncodeOptionIsNull');
        }
        this.encodingProgressBuffer = { stdout: '', stderr: '' };
        this.lastEncoderMessage = '';
        this.encoderOutputTail = '';
        this.amatsukazeErrorMessage = '';

        // エンコード元ファイルの情報を取得
        const video = await this.videoFileDB.findId(this.encodeOption.sourceVideoFileId);
        if (video === null) {
            throw new Error('VideoFileIdIsNotFound');
        }

        // 番組情報を取得する
        const recorded = await this.recordedDB.findId(this.encodeOption.recordedId);
        if (recorded === null) {
            throw new Error('RecordedIsNotFound');
        }

        this.inspection?.setSource(recorded, video);

        // 放送局情報を取得する
        const channel = await this.channelDB.findId(recorded.channelId);
        if (channel === null && this.encodeOption.resumeExistingAmatsukaze !== true) {
            throw new Error('ChannelIsNotFound');
        }

        // ソースビデオファイルのファイルパスを生成する
        const inputFilePath = await this.videoUtil.getFullFilePathFromId(this.encodeOption.sourceVideoFileId);
        if (inputFilePath === null) {
            throw new Error('VideoPathIsNotFound');
        }

        // ソースビデオファイルの存在を確認
        try {
            await FileUtil.stat(inputFilePath);
        } catch (err: any) {
            this.log.encode.error(`video file is not found: ${inputFilePath}`);
            throw err;
        }

        const config = this.configure.getConfig();

        // エンコードコマンド設定を探す
        const encodeCmd = config.encode.find(enc => {
            return enc.name === this.encodeOption?.mode;
        });
        if (typeof encodeCmd === 'undefined') {
            throw new Error('EncodeCommandIsNotFound');
        }

        const amatsukazeConfig =
            encodeCmd.type === 'amatsukaze'
                ? this.getAmatsukazeConfig(config.amatsukaze, encodeCmd.amatsukaze)
                : undefined;

        // 出力先ディレクトリパスを取得する
        const outputDirPath =
            typeof encodeCmd.suffix === 'undefined'
                ? null
                : amatsukazeConfig?.outputDirMode === 'source'
                  ? path.dirname(inputFilePath)
                  : await this.getDirPath(this.encodeOption);

        // 出力先ディレクトリの存在確認 & 作成
        if (outputDirPath !== null) {
            try {
                await FileUtil.stat(outputDirPath);
            } catch (e: any) {
                // ディレクトリが存在しなければ作成する
                this.log.encode.info(`mkdirp: ${outputDirPath}`);
                await FileUtil.mkdir(outputDirPath);
            }
        }

        // 出力先をファイルパスを生成する
        let outputFilePath: string | null = null;
        if (outputDirPath !== null && typeof encodeCmd.suffix !== 'undefined') {
            if (typeof this.encodeOption.recoveryOutputFilePath === 'string') {
                outputFilePath = this.encodeOption.recoveryOutputFilePath;
                this.fileManager.reserveFilePath(outputFilePath);
            } else {
                outputFilePath = await this.fileManager.getFilePath(outputDirPath, inputFilePath, encodeCmd.suffix);
            }
        }
        this.currentOutputFilePath = outputFilePath;
        // Notify once the detail view can read both the source and destination.
        this.encodeEvent.emitUpdateEncodeProgress();

        // DIR
        let dir: string = '';
        if (typeof encodeCmd.suffix === 'undefined' && typeof this.encodeOption.directory !== 'undefined') {
            dir = this.encodeOption.directory;
        } else if (outputFilePath !== null) {
            dir = outputFilePath;
        }

        // エンコード開始
        this.log.encode.info(
            `encode start. mode: ${this.encodeOption.mode} name: ${recorded.name} file: ${inputFilePath} -> ${outputFilePath}`,
        );
        this.log.encode.info(`encodeId: ${this.encodeOption.encodeId}`);
        this.log.encode.info(`encodeCmd.suffix: ${encodeCmd.suffix}`);
        this.log.encode.info(`queueItem.directory: ${this.encodeOption.directory}`);
        this.log.encode.info(`outputFilePath: ${outputFilePath}`);

        const amatsukazeOutputDir =
            outputFilePath !== null && typeof amatsukazeConfig !== 'undefined'
                ? this.getAmatsukazeOutputDir(amatsukazeConfig, inputFilePath, outputFilePath)
                : null;
        const amatsukazeServerInputFilePath =
            typeof amatsukazeConfig === 'undefined'
                ? inputFilePath
                : this.mapAmatsukazeServerPath(amatsukazeConfig, inputFilePath);
        const amatsukazeServerOutputDir =
            amatsukazeOutputDir === null || typeof amatsukazeConfig === 'undefined'
                ? null
                : this.mapAmatsukazeServerPath(amatsukazeConfig, amatsukazeOutputDir);
        const amatsukazeStartedAt = this.encodeOption.recoveryStartedAt ?? Date.now();
        if (typeof amatsukazeConfig !== 'undefined' && amatsukazeOutputDir !== null) {
            try {
                await FileUtil.stat(amatsukazeOutputDir);
            } catch (e: any) {
                this.log.encode.info(`mkdirp amatsukaze output: ${amatsukazeOutputDir}`);
                await FileUtil.mkdir(amatsukazeOutputDir);
            }
            if (
                this.encodeOption.resumeExistingAmatsukaze !== true &&
                outputFilePath !== null &&
                typeof amatsukazeConfig.temporaryOutputDir !== 'undefined' &&
                amatsukazeConfig.temporaryOutputDir.length > 0 &&
                (amatsukazeConfig.outputNameMatch || 'exact') === 'exact'
            ) {
                const outputExtension = amatsukazeConfig.outputExtension || path.extname(outputFilePath);
                const candidatePath = this.getAmatsukazeExactOutputCandidatePath(
                    inputFilePath,
                    amatsukazeOutputDir,
                    outputExtension,
                );
                if ((await this.existsFile(candidatePath)) === true) {
                    throw new Error(`AmatsukazeTemporaryOutputAlreadyExists: ${candidatePath}`);
                }
            }
        }

        if (
            this.encodeOption.resumeExistingAmatsukaze === true &&
            typeof amatsukazeConfig !== 'undefined' &&
            outputFilePath !== null &&
            amatsukazeOutputDir !== null
        ) {
            if ((await this.existsFile(outputFilePath)) === true) {
                this.log.encode.info(`adopt restored Amatsukaze output: ${outputFilePath}`);
                void this.childEndProcessing(0, null, outputFilePath);
                return;
            }

            const outputExtension = amatsukazeConfig.outputExtension || path.extname(outputFilePath);
            const candidatePath = this.getAmatsukazeExactOutputCandidatePath(
                inputFilePath,
                amatsukazeOutputDir,
                outputExtension,
            );
            if ((await this.existsFile(candidatePath)) === true) {
                this.log.encode.info(`resume Amatsukaze output completion wait: ${candidatePath}`);
                this.progressInfo = {
                    percent: 0,
                    log: 'Amatsukazeの完成済み出力を確認中',
                };
                this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
                void this.waitForAmatsukazeOutput(
                    { ...amatsukazeConfig, waitForOutput: true, pendingTimeoutSec: 0 },
                    outputFilePath,
                    inputFilePath,
                    amatsukazeOutputDir,
                    amatsukazeStartedAt,
                    true,
                )
                    .then(() => this.childEndProcessing(0, null, outputFilePath))
                    .catch(async err => {
                        if (this.isCanceld === true || err?.message === 'AmatsukazeEncodeCanceled') {
                            await this.childEndProcessing(null, null, outputFilePath);
                            return;
                        }
                        this.lastEncoderMessage = err instanceof Error ? err.message : String(err);
                        await this.childEndProcessing(1, null, outputFilePath);
                    });
                return;
            }

            this.progressInfo = {
                percent: 0,
                log: 'Amatsukazeの既存タスクを確認中',
            };
            this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
            void this.recoverAmatsukazeTask(
                amatsukazeConfig,
                amatsukazeServerInputFilePath,
                outputFilePath,
                inputFilePath,
                amatsukazeOutputDir,
                amatsukazeStartedAt,
            ).catch(async err => {
                if (this.isCanceld === true || err?.message === 'AmatsukazeEncodeCanceled') {
                    await this.childEndProcessing(null, null, outputFilePath);
                    return;
                }
                this.lastEncoderMessage = err instanceof Error ? err.message : String(err);
                await this.childEndProcessing(1, null, outputFilePath);
            });
            return;
        }

        if (typeof amatsukazeConfig !== 'undefined' && amatsukazeOutputDir !== null) {
            this.startAmatsukazePushClient(amatsukazeConfig, amatsukazeServerInputFilePath);
        }

        // プロセスの生成
        this.childProcess = await this.processManager.create({
            input: typeof amatsukazeConfig === 'undefined' ? inputFilePath : amatsukazeServerInputFilePath,
            output:
                outputFilePath === null || typeof amatsukazeConfig === 'undefined'
                    ? outputFilePath
                    : this.mapAmatsukazeServerPath(amatsukazeConfig, outputFilePath),
            cmd: this.createEncodeCommand(encodeCmd.cmd, amatsukazeConfig),
            replace:
                amatsukazeOutputDir === null || typeof amatsukazeConfig === 'undefined'
                    ? undefined
                    : {
                          AMATSUKAZE_ADD_TASK: amatsukazeConfig.addTaskPath || '',
                          AMATSUKAZE_ROOT: amatsukazeConfig.root || '',
                          AMATSUKAZE_IP: amatsukazeConfig.ip || '127.0.0.1',
                          AMATSUKAZE_PORT: (amatsukazeConfig.port ?? 32768).toString(10),
                          AMATSUKAZE_OUTPUT_DIR: amatsukazeServerOutputDir,
                          AMATSUKAZE_PROFILE: amatsukazeConfig.profile || '',
                          AMATSUKAZE_PRIORITY: (amatsukazeConfig.priority ?? 3).toString(10),
                          AMATSUKAZE_PROC_MODE: amatsukazeConfig.procMode || 'auto',
                      },
            priority: EncoderModel.ENCODE_PRIPORITY,
            spawnOption: {
                env: {
                    ...process.env,
                    RECORDEDID: recorded.id.toString(10),
                    INPUT: inputFilePath,
                    OUTPUT: outputFilePath === null ? '' : outputFilePath,
                    DIR: dir,
                    SUBDIR: this.encodeOption.directory || '',
                    FFMPEG: config.ffmpeg,
                    FFPROBE: config.ffprobe,
                    NAME: recorded.name,
                    HALF_WIDTH_NAME: recorded.halfWidthName,
                    DESCRIPTION: recorded.description || '',
                    HALF_WIDTH_DESCRIPTION: recorded.halfWidthDescription || '',
                    EXTENDED: recorded.extended || '',
                    HALF_WIDTH_EXTENDED: recorded.halfWidthExtended || '',
                    VIDEOTYPE: recorded.videoType || '',
                    VIDEORESOLUTION: recorded.videoResolution || '',
                    VIDEOSTREAMCONTENT:
                        typeof recorded.videoStreamContent === 'number' ? recorded.videoStreamContent.toString(10) : '',
                    VIDEOCOMPONENTTYPE:
                        typeof recorded.videoComponentType === 'number' ? recorded.videoComponentType.toString(10) : '',
                    AUDIOSAMPLINGRATE:
                        typeof recorded.audioSamplingRate === 'number' ? recorded.audioSamplingRate.toString(10) : '',
                    AUDIOCOMPONENTTYPE:
                        typeof recorded.audioComponentType === 'number' ? recorded.audioComponentType.toString(10) : '',
                    CHANNELID: typeof recorded.channelId === 'number' ? recorded.channelId.toString(10) : '',
                    CHANNELNAME: typeof channel?.name === 'string' ? channel.name : '',
                    HALF_WIDTH_CHANNELNAME: typeof channel?.halfWidthName === 'string' ? channel.halfWidthName : '',
                    GENRE1: typeof recorded.genre1 === 'number' ? recorded.genre1.toString(10) : '',
                    SUBGENRE1: typeof recorded.subGenre1 === 'number' ? recorded.subGenre1.toString(10) : '',
                    GENRE2: typeof recorded.genre2 === 'number' ? recorded.genre2.toString(10) : '',
                    SUBGENRE2: typeof recorded.subGenre2 === 'number' ? recorded.subGenre2.toString(10) : '',
                    GENRE3: typeof recorded.genre3 === 'number' ? recorded.genre3.toString(10) : '',
                    SUBGENRE3: typeof recorded.subGenre3 === 'number' ? recorded.subGenre3.toString(10) : '',
                    START_AT: recorded.startAt.toString(10),
                    END_AT: recorded.endAt.toString(10),
                    DROPLOG_ID: recorded.dropLogFile?.id.toString(10) || '',
                    DROPLOG_PATH: recorded.dropLogFile?.filePath || '',
                    ERROR_CNT: recorded.dropLogFile?.errorCnt.toString(10) || '',
                    DROP_CNT: recorded.dropLogFile?.dropCnt.toString(10) || '',
                    SCRAMBLING_CNT: recorded.dropLogFile?.scramblingCnt.toString(10) || '',
                },
            },
        });

        // タイムアウト設定
        this.timerId = setTimeout(
            async () => {
                if (this.encodeOption === null) {
                    return;
                }

                this.log.encode.error(`encode process is time out: ${this.encodeOption.encodeId} ${outputFilePath}`);
                await this.cancel();
            },
            recorded.duration *
                (typeof encodeCmd.rate === 'undefined' ? EncoderModel.DEFAULT_TIMEOUT_RATE : encodeCmd.rate),
        );

        let encodeVideoInfo: VideoInfo | null = null;
        try {
            encodeVideoInfo = await this.videoUtil.getInfo(inputFilePath);
        } catch (err: any) {
            this.log.encode.error(`get encode vidoe file info: ${inputFilePath}`);
            this.log.encode.error(err);
        }

        /**
         * プロセスの設定
         */
        // debug 用
        if (this.childProcess.stderr !== null) {
            this.childProcess.stderr.setEncoding('utf8');
            this.childProcess.stderr.on('data', data => {
                this.log.encode.debug(String(data));
                this.updateEncodingProgressInfo(data, encodeVideoInfo, 'stderr');
            });
            this.childProcess.stderr.once('end', () => {
                this.flushEncodingProgressSource('stderr', encodeVideoInfo);
            });
        }

        // 進捗情報更新用
        if (this.childProcess.stdout !== null) {
            this.childProcess.stdout.setEncoding('utf8');
            {
                // エンコードプロセスの標準出力から進捗情報を取り出す
                this.childProcess.stdout.on('data', data => {
                    try {
                        this.updateEncodingProgressInfo(data, encodeVideoInfo, 'stdout');
                    } catch (err: any) {
                        // error
                    }
                });
                this.childProcess.stdout.once('end', () => {
                    this.flushEncodingProgressSource('stdout', encodeVideoInfo);
                });
            }
        }

        let hasHandledProcessExit = false;
        const handleProcessExit = async (code: number | null, signal: NodeJS.Signals | null): Promise<void> => {
            if (hasHandledProcessExit === true) {
                return;
            }
            hasHandledProcessExit = true;
            this.flushEncodingProgressInfo(encodeVideoInfo);

            if (
                code === 0 &&
                encodeCmd.type === 'amatsukaze' &&
                typeof amatsukazeConfig !== 'undefined' &&
                outputFilePath !== null &&
                amatsukazeOutputDir !== null
            ) {
                try {
                    await this.waitForAmatsukazeOutput(
                        amatsukazeConfig,
                        outputFilePath,
                        inputFilePath,
                        amatsukazeOutputDir,
                        amatsukazeStartedAt,
                    );
                } catch (err: any) {
                    if (this.isCanceld === true || err?.message === 'AmatsukazeEncodeCanceled') {
                        await this.childEndProcessing(null, signal, outputFilePath);

                        return;
                    }

                    this.log.encode.error(`amatsukaze output wait failed: ${this.encodeOption?.encodeId}`);
                    this.log.encode.error(err);
                    if (this.lastEncoderMessage.length === 0) {
                        this.lastEncoderMessage = err instanceof Error ? err.message : String(err);
                    }
                    await this.childEndProcessing(1, signal, outputFilePath);

                    return;
                }
            }
            await this.childEndProcessing(code, signal, outputFilePath);
        };

        // プロセス終了処理
        this.childProcess.on('exit', async (code, signal) => {
            await handleProcessExit(code, signal);
        });

        // プロセスの即時終了対応
        if (ProcessUtil.isExited(this.childProcess) === true) {
            // Amatsukaze の追加コマンドはすぐ終了するため、ここで出力待ちまで await すると
            // EncodeManageModel の queue 操作用ロックをエンコード完了まで占有してしまう。
            // 終了処理は継続させつつ start() 自体は返し、後続を待機 queue へ追加可能にする。
            void handleProcessExit(this.childProcess.exitCode, this.childProcess.signalCode).catch(err => {
                this.log.encode.error(`immediate encode process exit handling failed: ${this.encodeOption?.encodeId}`);
                this.log.encode.error(err);
            });
            this.childProcess.removeAllListeners();
        }
    }

    private getAmatsukazeConfig(
        common: AmatsukazeEncodeConfig | undefined,
        encode: AmatsukazeEncodeConfig | undefined,
    ): AmatsukazeEncodeConfig {
        const result = {
            ...(common || {}),
            ...(encode || {}),
        };

        if (typeof result.addTaskPath === 'undefined' || result.addTaskPath.length === 0) {
            throw new Error('AmatsukazeAddTaskPathIsNotFound');
        }
        if (typeof result.root === 'undefined' || result.root.length === 0) {
            throw new Error('AmatsukazeRootIsNotFound');
        }
        if (typeof result.profile === 'undefined' || result.profile.length === 0) {
            throw new Error('AmatsukazeProfileIsNotFound');
        }

        return result;
    }

    private async recoverAmatsukazeTask(
        amatsukaze: AmatsukazeEncodeConfig,
        serverInputFilePath: string,
        outputFilePath: string,
        inputFilePath: string,
        outputDirPath: string,
        startedAt: number,
    ): Promise<void> {
        const queueItem = await this.waitForAmatsukazeRestQueueItem(amatsukaze, serverInputFilePath);
        if (this.isCanceld === true) throw new Error('AmatsukazeEncodeCanceled');

        const state = queueItem?.state.trim().toLowerCase() ?? '';
        if (queueItem !== null && this.encodeOption !== null) {
            this.encodeOption.amatsukazeTaskId = queueItem.id;
            this.onAmatsukazeTaskMatched?.(queueItem.id);
        }
        if (queueItem !== null && ['encoding', 'queue', 'logopending'].includes(state)) {
            if (this.encodeOption === null) throw new Error('EncodeOptionIsNull');
            if (Number.isFinite(queueItem.consoleId) && queueItem.consoleId >= 0) {
                this.encodeOption.amatsukazeConsoleId = queueItem.consoleId;
            } else {
                delete this.encodeOption.amatsukazeConsoleId;
            }
            this.log.encode.info(
                `resume Amatsukaze task from REST: id=${queueItem.id.toString(10)}, state=${queueItem.state}`,
            );
            this.startAmatsukazePushClient(amatsukaze, serverInputFilePath);
            await this.waitForAmatsukazeOutput(
                { ...amatsukaze, pendingTimeoutSec: 0 },
                outputFilePath,
                inputFilePath,
                outputDirPath,
                startedAt,
            );
            await this.childEndProcessing(0, null, outputFilePath);
            return;
        }

        if (queueItem !== null && state === 'complete') {
            this.log.encode.info(`Amatsukaze REST reports completed task: ${queueItem.id.toString(10)}`);
            await this.waitForAmatsukazeOutput(
                { ...amatsukaze, waitForOutput: true, pendingTimeoutSec: 0 },
                outputFilePath,
                inputFilePath,
                outputDirPath,
                startedAt,
                true,
            );
            await this.childEndProcessing(0, null, outputFilePath);
            return;
        }

        const reason =
            queueItem === null
                ? 'matching task was not found'
                : `${queueItem.state}: ${queueItem.stateDetailText || queueItem.stateLabel}`;
        this.log.encode.warn(`restart interrupted Amatsukaze task: ${reason}`);
        await this.restartInterruptedAmatsukazeTask(outputFilePath);
    }

    private async restartInterruptedAmatsukazeTask(outputFilePath: string): Promise<void> {
        if (this.encodeOption === null) throw new Error('EncodeOptionIsNull');
        if (this.isCanceld === true) throw new Error('AmatsukazeEncodeCanceled');
        delete this.encodeOption.resumeExistingAmatsukaze;
        delete this.encodeOption.restartInterruptedAmatsukaze;
        delete this.encodeOption.amatsukazeTaskId;
        delete this.encodeOption.amatsukazeConsoleId;
        delete this.encodeOption.recoveryStartedAt;
        if (this.currentOutputFilePath === outputFilePath) {
            this.fileManager.release(outputFilePath);
            this.currentOutputFilePath = null;
        }
        await this.start();
    }

    private async waitForAmatsukazeRestQueueItem(
        amatsukaze: AmatsukazeEncodeConfig,
        serverInputFilePath: string,
    ): Promise<AmatsukazeRestQueueItem | null> {
        let reconnectAttempts = 0;
        let successfulMisses = 0;
        while (this.isCanceld === false) {
            try {
                const matched = this.selectAmatsukazeRestQueueItem(
                    await this.queryAmatsukazeRestQueueItems(amatsukaze, serverInputFilePath),
                );
                if (matched !== null) return matched;
                successfulMisses += 1;
                if (successfulMisses >= 3) return null;
                await Util.sleep(1000);
            } catch (err: any) {
                successfulMisses = 0;
                const delay = Math.min(30000, 1000 * 2 ** Math.min(reconnectAttempts, 5));
                reconnectAttempts += 1;
                const message = axios.isAxiosError(err) ? err.message : String(err);
                this.log.encode.info(`wait for Amatsukaze REST API (${message}), retry in ${delay.toString(10)}ms`);
                this.progressInfo = {
                    percent: 0,
                    log: `Amatsukaze REST APIの起動を待機中 (${Math.round(delay / 1000).toString(10)}秒後に再試行)`,
                };
                this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
                await Util.sleep(delay);
            }
        }
        throw new Error('AmatsukazeEncodeCanceled');
    }

    private async queryAmatsukazeRestQueueItems(
        amatsukaze: AmatsukazeEncodeConfig,
        serverInputFilePath: string,
    ): Promise<AmatsukazeRestQueueItem[]> {
        const host = amatsukaze.ip || '127.0.0.1';
        const tcpPort = amatsukaze.port ?? 32768;
        const restPort = amatsukaze.restPort ?? tcpPort + 1;
        const hostForUrl = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
        const url = new URL(`http://${hostForUrl}:${restPort.toString(10)}/api/queue`);
        url.searchParams.set('search', path.basename(serverInputFilePath));
        url.searchParams.set('searchTargets', 'file');

        const response = await axios.get<AmatsukazeRestQueueView>(url.toString(), { timeout: 5000 });
        const rawItems = response.data.items ?? response.data.Items ?? [];
        const items = rawItems
            .map(item => this.normalizeAmatsukazeRestQueueItem(item))
            .filter(item => Number.isFinite(item.id) && this.isSameAmatsukazePath(item.srcPath, serverInputFilePath));
        return items;
    }

    private normalizeAmatsukazeRestQueueItem(item: any): AmatsukazeRestQueueItem {
        const read = (camel: string, pascal: string): any => item?.[camel] ?? item?.[pascal];
        return {
            id: Number(read('id', 'Id')),
            srcPath: String(read('srcPath', 'SrcPath') ?? ''),
            state: String(read('state', 'State') ?? ''),
            stateLabel: String(read('stateLabel', 'StateLabel') ?? ''),
            stateDetailText: String(read('stateDetailText', 'StateDetailText') ?? ''),
            progress: Number(read('progress', 'Progress') ?? 0),
            consoleId: Number(read('consoleId', 'ConsoleId') ?? -1),
            encodeStart: read('encodeStart', 'EncodeStart') ?? null,
            encodeFinish: read('encodeFinish', 'EncodeFinish') ?? null,
        };
    }

    private selectAmatsukazeRestQueueItem(items: AmatsukazeRestQueueItem[]): AmatsukazeRestQueueItem | null {
        const statePriority: Record<string, number> = {
            encoding: 4,
            queue: 3,
            logopending: 3,
            complete: 1,
            failed: 1,
            prefailed: 1,
            canceled: 1,
        };
        return (
            items.sort((left, right) => {
                const stateDiff =
                    (statePriority[right.state.trim().toLowerCase()] ?? 0) -
                    (statePriority[left.state.trim().toLowerCase()] ?? 0);
                return stateDiff !== 0 ? stateDiff : right.id - left.id;
            })[0] ?? null
        );
    }

    private isSameAmatsukazePath(left: string, right: string): boolean {
        const normalize = (value: string): string =>
            value
                .normalize('NFC')
                .replace(/[\\/]+/g, '/')
                .replace(/\/$/, '')
                .toLowerCase();
        return normalize(left) === normalize(right);
    }

    private startAmatsukazePushClient(amatsukaze: AmatsukazeEncodeConfig, inputFilePath: string): void {
        this.stopAmatsukazePushClient();
        const host = amatsukaze.ip || '127.0.0.1';
        const port = amatsukaze.port ?? 32768;
        this.amatsukazePushSubscription = AmatsukazePushConnection.subscribe(
            host,
            port,
            inputFilePath,
            this.encodeOption?.amatsukazeTaskId ?? null,
            this.encodeOption?.amatsukazeConsoleId ?? null,
            this.encodeOption?.resumeExistingAmatsukaze === true,
            status => this.updateAmatsukazePushProgress(status),
            taskId => {
                if (this.encodeOption !== null) this.encodeOption.amatsukazeTaskId = taskId;
                this.onAmatsukazeTaskMatched?.(taskId);
            },
            message => this.log.encode.info(message),
        );
    }

    private stopAmatsukazePushClient(): void {
        if (this.amatsukazePushSubscription === null) {
            return;
        }

        this.amatsukazePushSubscription.stop();
        this.amatsukazePushSubscription = null;
    }

    private updateAmatsukazePushProgress(status: AmatsukazePushStatus): void {
        const historyChanged = this.inspection?.setPushTask(status.verifiedTaskId);
        if (
            status.consoleId !== null &&
            this.encodeOption !== null &&
            this.encodeOption.amatsukazeConsoleId !== status.consoleId
        ) {
            this.encodeOption.amatsukazeConsoleId = status.consoleId;
            if (typeof this.encodeOption.amatsukazeTaskId === 'number') {
                this.onAmatsukazeTaskMatched?.(this.encodeOption.amatsukazeTaskId);
            }
        }
        const errorMessage = status.errorMessage?.trim() || null;
        if (errorMessage || status.log) this.inspection?.push(errorMessage || status.log!);
        if (status.log === null && status.percent === null && errorMessage === null) {
            if (historyChanged) this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
            return;
        }
        if (errorMessage !== null) {
            this.amatsukazeErrorMessage = errorMessage;
            this.lastEncoderMessage = errorMessage;
        } else if (status.log !== null && status.log.trim().length > 0) {
            this.lastEncoderMessage = status.log.trim();
        }

        this.progressInfo = {
            percent:
                status.percent !== null && Number.isNaN(status.percent) === false
                    ? Math.max(0, Math.min(1, status.percent))
                    : (this.progressInfo?.percent ?? 0),
            log:
                errorMessage !== null
                    ? `Amatsukaze: ${errorMessage}`
                    : status.log !== null
                      ? `Amatsukaze: ${status.log}`
                      : (this.progressInfo?.log ?? 'Amatsukaze'),
        };
        this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
    }

    private getAmatsukazeOutputDir(
        amatsukaze: AmatsukazeEncodeConfig,
        inputFilePath: string,
        outputFilePath: string,
    ): string {
        const sourceDir = path.dirname(inputFilePath);
        const outputDir = path.dirname(outputFilePath);

        if (typeof amatsukaze.temporaryOutputDir !== 'undefined' && amatsukaze.temporaryOutputDir.length > 0) {
            return this.replaceAmatsukazeOutputDirVariables(amatsukaze.temporaryOutputDir, sourceDir, outputDir);
        }

        if (typeof amatsukaze.outputDir !== 'undefined' && amatsukaze.outputDir.length > 0) {
            return this.replaceAmatsukazeOutputDirVariables(amatsukaze.outputDir, sourceDir, outputDir);
        }

        return amatsukaze.outputDirMode === 'source' ? sourceDir : outputDir;
    }

    private replaceAmatsukazeOutputDirVariables(value: string, sourceDir: string, outputDir: string): string {
        return value.replace(/%SOURCE_DIR%/g, sourceDir).replace(/%OUTPUT_DIR%/g, outputDir);
    }

    private mapAmatsukazeServerPath(amatsukaze: AmatsukazeEncodeConfig, localPath: string): string {
        const mappings = amatsukaze.pathMappings ?? [];
        const resolvedLocalPath = path.resolve(localPath);
        let matched: { from: string; to: string; relative: string } | null = null;

        for (const mapping of mappings) {
            if (
                typeof mapping.from !== 'string' ||
                mapping.from.length === 0 ||
                typeof mapping.to !== 'string' ||
                mapping.to.length === 0
            ) {
                continue;
            }

            const resolvedFrom = path.resolve(mapping.from);
            const relative = path.relative(resolvedFrom, resolvedLocalPath);
            const isInside =
                relative.length === 0 ||
                (relative !== '..' &&
                    relative.startsWith(`..${path.sep}`) === false &&
                    path.isAbsolute(relative) === false);
            if (isInside === false || (matched !== null && resolvedFrom.length <= matched.from.length)) continue;

            matched = {
                from: resolvedFrom,
                to: mapping.to,
                relative,
            };
        }

        if (matched === null) return localPath;
        if (matched.relative.length === 0) return matched.to;

        const isWindowsTarget = /^[a-zA-Z]:[\\/]/.test(matched.to) || /^\\\\/.test(matched.to);
        const targetPath = isWindowsTarget ? path.win32 : path.posix;
        return targetPath.join(matched.to, ...matched.relative.split(path.sep));
    }

    private createEncodeCommand(cmd: string | undefined, amatsukaze: AmatsukazeEncodeConfig | undefined): string {
        if (typeof amatsukaze === 'undefined') {
            if (typeof cmd === 'undefined' || cmd.length === 0) {
                throw new Error('EncodeCommandIsNotFound');
            }

            return cmd;
        }

        if (typeof cmd !== 'undefined' && cmd.length > 0) {
            return cmd;
        }

        const args = [
            amatsukaze.addTaskPath || '',
            '-r',
            '%AMATSUKAZE_ROOT%',
            '-f',
            '%INPUT%',
            '-ip',
            '%AMATSUKAZE_IP%',
            '-p',
            '%AMATSUKAZE_PORT%',
            '-o',
            '%AMATSUKAZE_OUTPUT_DIR%',
            '-s',
            '%AMATSUKAZE_PROFILE%',
            '--priority',
            '%AMATSUKAZE_PRIORITY%',
            '--proc-mode',
            '%AMATSUKAZE_PROC_MODE%',
        ];

        if (amatsukaze.noMove !== false) {
            args.push('--no-move');
        }

        return args.join(' ');
    }

    private async waitForAmatsukazeOutput(
        amatsukaze: AmatsukazeEncodeConfig,
        outputFilePath: string,
        inputFilePath: string,
        outputDirPath: string,
        startedAt: number,
        reconcileOutputImmediately: boolean = false,
    ): Promise<void> {
        if (amatsukaze.waitForOutput === false) {
            return;
        }

        const waitIntervalMs = (amatsukaze.waitIntervalSec ?? 10) * 1000;
        const finishDelayMs = (amatsukaze.finishDelaySec ?? 30) * 1000;
        const stableMs = (amatsukaze.stableSec ?? 30) * 1000;
        const pendingTimeoutMs =
            typeof amatsukaze.pendingTimeoutSec === 'number' && amatsukaze.pendingTimeoutSec <= 0
                ? 0
                : (amatsukaze.pendingTimeoutSec ?? 300) * 1000;
        const outputExtension = (amatsukaze.outputExtension || path.extname(outputFilePath)).toLowerCase();
        let candidate: AmatsukazeOutputCandidate | null = null;
        let pendingSince: number | null = null;
        let isReadyForOutputScan = false;

        this.log.encode.info(`wait amatsukaze output: ${outputFilePath}`);
        if ((amatsukaze.outputNameMatch || 'exact') === 'exact') {
            this.log.encode.info(
                `amatsukaze exact output candidate: ${this.getAmatsukazeExactOutputCandidatePath(
                    inputFilePath,
                    outputDirPath,
                    outputExtension,
                )}`,
            );
        }

        while (this.isCanceld === false) {
            const pushStatus = this.amatsukazePushSubscription?.getStatus();
            const requiresOutputReconcile = reconcileOutputImmediately || pushStatus?.requiresOutputReconcile === true;
            if (typeof pushStatus !== 'undefined') {
                if (pushStatus.isCanceled === true) {
                    this.isCanceld = true;
                    throw new Error('AmatsukazeEncodeCanceled');
                }
                if (pushStatus.errorMessage !== null) {
                    const errorMessage = pushStatus.errorMessage.trim() || 'EncodeFailed';
                    this.amatsukazeErrorMessage = errorMessage;
                    throw new Error(`Amatsukaze encode failed: ${errorMessage}`);
                }
                isReadyForOutputScan = isReadyForOutputScan || pushStatus.isReadyForOutputScan;
                if (pushStatus.isPending === true) {
                    if (pendingSince === null) {
                        pendingSince = Date.now();
                        this.log.encode.warn(
                            `amatsukaze task pending: ${pushStatus.pendingMessage || path.basename(inputFilePath)}`,
                        );
                    }
                    this.progressInfo = {
                        percent: this.progressInfo?.percent ?? 0,
                        log: `Amatsukaze pending: ${pushStatus.pendingMessage || path.basename(inputFilePath)}`,
                    };
                    this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);

                    if (pendingTimeoutMs > 0 && Date.now() - pendingSince >= pendingTimeoutMs) {
                        this.log.encode.warn(
                            `cancel amatsukaze pending task: ${this.amatsukazePushSubscription?.getTaskId()}`,
                        );
                        let isCancellationConfirmed = false;
                        try {
                            await this.cancelAmatsukazeTask();
                            isCancellationConfirmed = true;
                        } catch (err: any) {
                            // Push へ命令を書けただけではキャンセル成功とは限らない。
                            // 確認できない場合はタスクを失敗終了させず、次の状態更新を
                            // 待ちながら監視を継続する。
                            this.log.encode.warn(
                                `amatsukaze pending cancellation was not confirmed: ${err?.message || err}`,
                            );
                            pendingSince = Date.now();
                            this.progressInfo = {
                                percent: this.progressInfo?.percent ?? 0,
                                log: 'Amatsukazeのキャンセル結果を確認できないため監視を継続中',
                            };
                            this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
                        }
                        if (isCancellationConfirmed) throw new Error('AmatsukazeEncodeCanceled');
                    }
                } else {
                    pendingSince = null;
                }
            }

            if (isReadyForOutputScan === true || requiresOutputReconcile) {
                if (requiresOutputReconcile === false && (await this.existsFile(outputFilePath)) === true) {
                    this.log.encode.info(`amatsukaze output found: ${outputFilePath}`);
                    await Util.sleep(finishDelayMs);

                    return;
                }

                const ignoreStartedAt =
                    this.encodeOption?.resumeExistingAmatsukaze === true ||
                    (typeof amatsukaze.temporaryOutputDir !== 'undefined' && amatsukaze.temporaryOutputDir.length > 0);
                const directOutput = requiresOutputReconcile
                    ? await this.getAmatsukazeOutputCandidate(outputFilePath, startedAt, ignoreStartedAt)
                    : null;
                const found =
                    directOutput ??
                    (await this.findAmatsukazeOutputCandidate(
                        inputFilePath,
                        outputFilePath,
                        outputDirPath,
                        outputExtension,
                        amatsukaze.outputNameMatch || 'exact',
                        startedAt,
                        ignoreStartedAt,
                    ));

                if (found !== null) {
                    if (
                        candidate !== null &&
                        candidate.path === found.path &&
                        candidate.size === found.size &&
                        candidate.mtimeMs === found.mtimeMs
                    ) {
                        if (Date.now() - candidate.stableSince >= stableMs) {
                            if (found.path !== outputFilePath) {
                                await this.moveAmatsukazeOutput(found.path, outputFilePath);
                            } else {
                                this.log.encode.info(`amatsukaze reconciled completed output: ${outputFilePath}`);
                            }
                            await Util.sleep(finishDelayMs);

                            return;
                        }
                    } else {
                        candidate = {
                            path: found.path,
                            size: found.size,
                            mtimeMs: found.mtimeMs,
                            stableSince: Date.now(),
                        };
                    }
                }
            }

            if (this.progressInfo === null) {
                this.progressInfo = {
                    percent: 0,
                    log: `waiting for Amatsukaze output: ${path.basename(outputFilePath)}`,
                };
                this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
            }
            await Util.sleep(waitIntervalMs);
        }

        throw new Error('AmatsukazeEncodeCanceled');
    }

    private async existsFile(filePath: string): Promise<boolean> {
        try {
            const stats = await FileUtil.stat(filePath);

            return stats.isFile();
        } catch (err: any) {
            return false;
        }
    }

    private async findAmatsukazeOutputCandidate(
        inputFilePath: string,
        outputFilePath: string,
        outputDirPath: string,
        outputExtension: string,
        outputNameMatch: 'exact' | 'prefix',
        startedAt: number,
        ignoreStartedAt: boolean,
        excludeOutputFile: boolean = true,
    ): Promise<{ path: string; size: number; mtimeMs: number } | null> {
        const inputBaseName = path.basename(inputFilePath, path.extname(inputFilePath));

        if (outputNameMatch === 'exact') {
            const expectedPath = this.getAmatsukazeExactOutputCandidatePath(
                inputFilePath,
                outputDirPath,
                outputExtension,
            );
            if (excludeOutputFile && expectedPath === outputFilePath) {
                return null;
            }

            return this.getAmatsukazeOutputCandidate(expectedPath, startedAt, ignoreStartedAt);
        }

        const files = await FileUtil.readDir(outputDirPath);
        const candidates: { path: string; size: number; mtimeMs: number }[] = [];

        for (const file of files) {
            if (path.extname(file).toLowerCase() !== outputExtension) {
                continue;
            }

            const outputBaseName = path.basename(file, path.extname(file));
            if (
                outputBaseName
                    .normalize('NFC')
                    .toLowerCase()
                    .startsWith(inputBaseName.normalize('NFC').toLowerCase()) === false
            ) {
                continue;
            }

            const filePath = path.join(outputDirPath, file);
            if (excludeOutputFile && filePath === outputFilePath) {
                continue;
            }

            try {
                const stats = await FileUtil.stat(filePath);
                if (stats.isFile() === false || (ignoreStartedAt === false && stats.mtimeMs < startedAt - 5000)) {
                    continue;
                }
                candidates.push({
                    path: filePath,
                    size: stats.size,
                    mtimeMs: stats.mtimeMs,
                });
            } catch (err: any) {
                // skip transient files
            }
        }

        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

        return candidates.length === 0 ? null : candidates[0];
    }

    private getAmatsukazeExactOutputCandidatePath(
        inputFilePath: string,
        outputDirPath: string,
        outputExtension: string,
    ): string {
        const inputBaseName = path.basename(inputFilePath, path.extname(inputFilePath));

        return path.join(outputDirPath, `${inputBaseName}${outputExtension}`);
    }

    private async getAmatsukazeOutputCandidate(
        filePath: string,
        startedAt: number,
        ignoreStartedAt: boolean,
    ): Promise<{ path: string; size: number; mtimeMs: number } | null> {
        try {
            const stats = await FileUtil.stat(filePath);
            if (stats.isFile() === false || (ignoreStartedAt === false && stats.mtimeMs < startedAt - 5000)) {
                return null;
            }

            return {
                path: filePath,
                size: stats.size,
                mtimeMs: stats.mtimeMs,
            };
        } catch (err: any) {
            return null;
        }
    }

    private async moveAmatsukazeOutput(sourcePath: string, outputFilePath: string): Promise<void> {
        this.log.encode.info(`move amatsukaze output: ${sourcePath} -> ${outputFilePath}`);
        try {
            await FileUtil.rename(sourcePath, outputFilePath);
        } catch (err: any) {
            this.log.encode.info(`rename amatsukaze output failed; copy instead: ${err.message || err}`);
            await FileUtil.move(sourcePath, outputFilePath);
        }
    }

    /**
     * queueItem で指定された dir パスを取得する
     * @param queueItem: EncodeOption
     * @return string
     */
    private async getDirPath(queueItem: EncodeOption): Promise<string> {
        const parentDir = this.videoUtil.getParentDirPath(queueItem.parentDir);
        if (parentDir === null) {
            this.log.encode.error(`parent dir config is not found: ${queueItem.parentDir}`);
            throw new Error('parentDirIsNotFound');
        }

        if (typeof queueItem.directory !== 'undefined' && queueItem.directory.length > 0) {
            const recorded = await this.recordedDB.findId(queueItem.recordedId);
            if (recorded !== null) {
                queueItem.directory = await this.recodingUtil.formatFilePathString(queueItem.directory, recorded);
            }
        }

        if (queueItem.directory !== undefined) queueItem.directory = safeSubDirectory(queueItem.directory);
        return queueItem.directory === undefined ? parentDir : path.join(parentDir, queueItem.directory);
    }

    /**
     * エンコード進捗情報更新
     * @param data: エンコードプロセスの標準出力
     * @param encodeId: apid.EncodeId
     */
    private updateEncodingProgressInfo(data: any, videoInfo: VideoInfo | null, source: 'stdout' | 'stderr'): void {
        if (this.encodeOption === null) {
            return;
        }

        const text = this.encodingProgressBuffer[source] + String(data);
        const lines = text.split(/(\r\n|\n|\r)/);
        this.encodingProgressBuffer[source] = (lines.pop() || '').slice(-65536);

        for (let i = 0; i < lines.length; i += 2) {
            this.processEncodingProgressLine(lines[i], videoInfo, source);
            this.returnPending[source] = lines[i + 1] === '\r';
        }
    }

    private flushEncodingProgressInfo(videoInfo: VideoInfo | null): void {
        for (const source of ['stdout', 'stderr'] as const) {
            this.flushEncodingProgressSource(source, videoInfo);
        }
    }

    private flushEncodingProgressSource(source: 'stdout' | 'stderr', videoInfo: VideoInfo | null): void {
        const tail = this.encodingProgressBuffer[source];
        this.encodingProgressBuffer[source] = '';
        if (tail.length > 0) this.processEncodingProgressLine(tail, videoInfo, source);
    }

    private processEncodingProgressLine(
        rawLine: string,
        videoInfo: VideoInfo | null,
        source: 'stdout' | 'stderr',
    ): void {
        const line = rawLine.trim();
        if (line.length === 0) return;
        this.lastEncoderMessage = line;
        this.encoderOutputTail = `${this.encoderOutputTail}${this.encoderOutputTail.length === 0 ? '' : '\n'}${line}`;
        if (this.encoderOutputTail.length > EncoderModel.ENCODER_OUTPUT_TAIL_MAX_LENGTH) {
            this.encoderOutputTail = this.encoderOutputTail.slice(-EncoderModel.ENCODER_OUTPUT_TAIL_MAX_LENGTH);
        }

        const progress = this.parseEncodingProgressLine(line, videoInfo);
        this.inspection?.console.write(
            progress?.log || line,
            this.lastConsoleSource === source && this.returnPending[source],
            progress !== null,
        );
        this.lastConsoleSource = source;
        if (progress !== null) this.progressInfo = progress;
        else if (!this.inspection) return;
        this.encodeEvent.emitUpdateEncodeProgress(this.encodeOption?.encodeId);
    }

    private getEncoderFailureMessage(): string {
        const lines = this.encoderOutputTail
            .split(/\r?\n|\r/)
            .map(line => line.trim())
            .filter(line => line.length > 0);
        const errorPattern =
            /(?:error|failed|failure|invalid|unsupported|unknown|not found|cannot|could not|no .+ found|エラー|失敗|無効|未対応|見つかりません)/i;
        let errorIndex = -1;
        for (let index = 0; index < lines.length; index++) {
            if (errorPattern.test(lines[index])) errorIndex = index;
        }

        const relevantLines =
            errorIndex === -1
                ? lines.slice(-4)
                : lines.slice(Math.max(0, errorIndex - 1), Math.min(lines.length, errorIndex + 3));
        return relevantLines.join('\n').slice(0, EncoderModel.ENCODER_FAILURE_MESSAGE_MAX_LENGTH);
    }

    private parseEncodingProgressLine(line: string, videoInfo: VideoInfo | null): EncodeProgressInfo | null {
        const jsonProgress = this.parseJsonEncodingProgressLine(line);
        if (jsonProgress !== null) {
            return jsonProgress;
        }

        const percentProgress = this.parsePercentEncodingProgressLine(line);
        if (percentProgress !== null) {
            return percentProgress;
        }

        return this.parseTimeEncodingProgressLine(line, videoInfo);
    }

    private parseJsonEncodingProgressLine(line: string): EncodeProgressInfo | null {
        try {
            const log = JSON.parse(line);
            this.log.encode.debug(log);
            if (log.type === 'progress' && typeof log.percent === 'number' && typeof log.log === 'string') {
                return {
                    percent: Math.max(0, Math.min(1, log.percent)),
                    log: log.log,
                };
            }
        } catch (err: any) {
            // skip non JSON encoder output
        }

        return null;
    }

    private parsePercentEncodingProgressLine(line: string): EncodeProgressInfo | null {
        const match = line.match(/(?:^|[\s[(])(\d+(?:\.\d+)?)\s*%/);
        if (match === null) {
            return null;
        }

        const percent = parseFloat(match[1]);
        if (Number.isNaN(percent) || percent < 0 || percent > 100) {
            return null;
        }

        return {
            percent: percent / 100,
            log: line,
        };
    }

    private parseTimeEncodingProgressLine(line: string, videoInfo: VideoInfo | null): EncodeProgressInfo | null {
        if (videoInfo === null || videoInfo.duration <= 0) {
            return null;
        }

        const match = line.match(/time=\s*(\d+:\d+:\d+(?:\.\d+)?)/);
        if (match === null) {
            return null;
        }

        const current = this.parseDurationText(match[1]);
        if (current === null) {
            return null;
        }

        return {
            percent: Math.max(0, Math.min(1, current / videoInfo.duration)),
            log: line,
        };
    }

    private parseDurationText(text: string): number | null {
        const times = text.split(':');
        if (times.length !== 3) {
            return null;
        }

        const hour = parseFloat(times[0]);
        const minute = parseFloat(times[1]);
        const second = parseFloat(times[2]);
        if (Number.isNaN(hour) || Number.isNaN(minute) || Number.isNaN(second)) {
            return null;
        }

        return hour * 3600 + minute * 60 + second;
    }

    /**
     * エンコードプロセス終了処理
     * @param code number | null
     * @param signal NodeJS.Signals | null
     * @param outputFilePath 出力先をファイルパス
     * @param queueItem EncodeQueueItem
     */
    private async childEndProcessing(
        code: number | null,
        signal: NodeJS.Signals | null,
        outputFilePath: string | null,
    ): Promise<void> {
        if (this.isFinished === true) {
            return;
        }
        if (this.childProcess !== null) await killManaged(this.childProcess, 0);
        this.isFinished = true;

        // exit code
        this.log.encode.info(`exit code: ${code}, signal: ${signal}`);

        // タイムアウトタイマークリア
        if (this.timerId !== null) {
            clearTimeout(this.timerId);
        }
        const external =
            this.configure.getConfig().encode.find(mode => mode.name === this.encodeOption?.mode)?.type ===
            'amatsukaze';
        const sourceStopped = !external || code === 0 || this.isCanceld || this.amatsukazeErrorMessage.length > 0;
        this.stopAmatsukazePushClient();

        // ファイルパスの登録を削除
        if (outputFilePath !== null && sourceStopped) {
            this.fileManager.release(outputFilePath);
        }

        if (this.encodeOption === null) {
            this.log.encode.error('encodeOptionIsNull');
            this.resolveFinishHandoff();

            return;
        }
        const encoderFailureMessage = this.amatsukazeErrorMessage || this.getEncoderFailureMessage();

        let isError = true;
        if (this.isCanceld === true) {
            // キャンセルされた
            this.log.encode.info(`canceld encode: ${this.encodeOption.encodeId}`);
        } else if (code !== 0) {
            // エンコードが正常終了しなかった
            this.log.encode.error(`encode failed: ${this.encodeOption.encodeId} ${outputFilePath}`);
            if (encoderFailureMessage.length > 0) {
                this.log.encode.error(`encoder output:\n${encoderFailureMessage}`);
            }
        } else {
            // エンコード正常終了
            this.log.encode.info(`Successfully encod: ${this.encodeOption.encodeId} ${outputFilePath}`);

            isError = false;
        }

        if (isError === true && sourceStopped && !this.preserveAmatsukazeOutputOnCancel) {
            // 出力ファイルを削除
            if (outputFilePath !== null && (await this.existsFile(outputFilePath)) === true) {
                this.log.encode.info(`delete encode output file: ${outputFilePath}`);
                await Util.sleep(1000);

                await FileUtil.unlink(outputFilePath).catch(err => {
                    if (err?.code === 'ENOENT') {
                        return;
                    }
                    this.log.encode.error(`delete encode output file failed: ${outputFilePath}`);
                    this.log.encode.error(err);
                });
            }
        }

        // エンコードプロセスの終了を通知
        try {
            this.listener.emit(
                EncoderModel.ENCODE_FINISH_EVENT,
                isError,
                outputFilePath,
                this.isCanceld,
                encoderFailureMessage || this.lastEncoderMessage,
                sourceStopped,
            );
        } finally {
            this.listener.removeAllListeners();
            // EncodeManageModel が完了処理を登録し終えたことを cancel() 側へ通知する。
            this.resolveFinishHandoff();
        }
    }

    /**
     * キャンセル処理
     */
    public async cancel(): Promise<void> {
        const hasFinished = (): boolean => this.isFinished;
        if (this.encodeOption === null) {
            return;
        }
        if (hasFinished()) {
            await this.waitForFinishHandoff();
            return;
        }

        this.log.encode.info(`cancel encode: ${this.encodeOption.encodeId}`);
        const encodeCmd = this.configure.getConfig().encode.find(command => command.name === this.encodeOption?.mode);
        if (encodeCmd?.type === 'amatsukaze' && typeof encodeCmd.suffix !== 'undefined') {
            const alreadyStopped = await this.reconcileAmatsukazeCancellation(encodeCmd);
            if (!alreadyStopped) {
                if (this.amatsukazePushSubscription === null && this.encodeOption.resumeExistingAmatsukaze === true) {
                    // Startup can fail before the normal reconnect path (for example while
                    // metadata is being refreshed). Confirm the external task before stopping it.
                    const config = this.configure.getConfig();
                    const amatsukaze = this.getAmatsukazeConfig(config.amatsukaze, encodeCmd.amatsukaze);
                    const input = await this.videoUtil.getFullFilePathFromId(this.encodeOption.sourceVideoFileId);
                    if (amatsukaze !== undefined && input !== null) {
                        this.startAmatsukazePushClient(amatsukaze, this.mapAmatsukazeServerPath(amatsukaze, input));
                    }
                }
                try {
                    await this.cancelAmatsukazeTask();
                } catch (error) {
                    // The task can finish between the REST read and the Push reply.
                    if (!(await this.reconcileAmatsukazeCancellation(encodeCmd))) throw error;
                }
            }
        }
        if (hasFinished()) {
            await this.waitForFinishHandoff();
            return;
        }
        this.isCanceld = true;

        // プロセスが実行されていれば削除する
        if (this.childProcess === null || ProcessUtil.isExited(this.childProcess) === true) {
            await this.childEndProcessing(null, null, this.currentOutputFilePath);
        } else {
            this.log.encode.info(
                `kill encode process encodeId: ${this.encodeOption.encodeId}, pid: ${this.childProcess.pid}`,
            );

            await killManaged(this.childProcess).catch(err => {
                this.log.encode.error(`kill encode process failed: ${this.encodeOption?.encodeId}`);
                this.log.encode.error(err);
                throw err;
            });
        }

        await this.waitForFinishHandoff();
    }

    private async waitForFinishHandoff(): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            const timerId = setTimeout(() => {
                reject(new Error('EncodeFinishHandoffTimeoutError'));
            }, EncoderModel.FINISH_HANDOFF_TIMEOUT);

            void this.finishHandoffPromise.then(() => {
                clearTimeout(timerId);
                resolve();
            });
        });
    }

    private async reconcileAmatsukazeCancellation(encodeCmd: {
        amatsukaze?: AmatsukazeEncodeConfig;
    }): Promise<boolean> {
        const option = this.encodeOption;
        if (option === null || !Number.isFinite(option.amatsukazeTaskId)) return false;
        const config = this.configure.getConfig();
        const amatsukaze = this.getAmatsukazeConfig(config.amatsukaze, encodeCmd.amatsukaze);
        if (amatsukaze === undefined) return false;
        try {
            const input = await this.videoUtil.getFullFilePathFromId(option.sourceVideoFileId);
            if (input === null) return false;
            const items = await this.queryAmatsukazeRestQueueItems(
                amatsukaze,
                this.mapAmatsukazeServerPath(amatsukaze, input),
            );
            if (this.isFinished === true) return true;
            const task = items.find(item => item.id === option.amatsukazeTaskId);
            if (!task || !['complete', 'failed', 'prefailed', 'canceled'].includes(task.state.trim().toLowerCase()))
                return false;
            // Cancel abandons output validation, so it must not report a successful
            // encode or delete a completed external output that has not been collected.
            this.preserveAmatsukazeOutputOnCancel = task.state.trim().toLowerCase() === 'complete';
            this.isCanceld = true;
            this.log.encode.info(`stop monitoring terminal Amatsukaze task: id=${task.id}, state=${task.state}`);
            return true;
        } catch (error) {
            this.log.encode.warn(
                `Amatsukaze cancellation state check failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            return false;
        }
    }

    /**
     * セットされたエンコードオプションを返す
     * @returns EncodeOption | null
     */
    private async cancelAmatsukazeTask(): Promise<void> {
        const deadline = Date.now() + AMATSU_KAZE_CANCEL_CONFIRMATION_TIMEOUT_MS;
        while (this.amatsukazePushSubscription === null && this.isFinished === false && Date.now() < deadline) {
            await Util.sleep(100);
        }

        if (this.amatsukazePushSubscription === null) {
            throw new Error('AmatsukazePushSubscriptionNotReady');
        }

        const taskId = await this.amatsukazePushSubscription.cancelTask(Math.max(1, deadline - Date.now()));
        this.isCanceld = true;
        this.log.encode.info(`Amatsukaze cancellation confirmed by push: ${taskId.toString(10)}`);
    }

    public getEncodeOption(): EncodeOption | null {
        return this.encodeOption;
    }

    /**
     * エンコードの進捗情報を返す
     * @returns EncodeProgressInfo | null
     */
    public getProgressInfo(): EncodeProgressInfo | null {
        return this.progressInfo;
    }

    /**
     * encodeId を返す
     * @returns apid.EncodeId | null
     */
    public getEncodeId(): apid.EncodeId | null {
        return this.encodeOption === null ? null : this.encodeOption.encodeId;
    }

    public getOutputFilePath(): string | null {
        return this.currentOutputFilePath;
    }

    public releaseOutputReservation(): void {
        if (this.currentOutputFilePath !== null) this.fileManager.release(this.currentOutputFilePath);
    }
}

namespace EncoderModel {
    export const ENCODE_FINISH_EVENT = 'encodeFinishEvent';
    export const FINISH_HANDOFF_TIMEOUT = 5_000;
    export const ENCODE_PRIPORITY = 10;
    export const DEFAULT_TIMEOUT_RATE = 4.0;
    export const ENCODER_OUTPUT_TAIL_MAX_LENGTH = 16_384;
    export const ENCODER_FAILURE_MESSAGE_MAX_LENGTH = 4_000;
}

export default EncoderModel;
