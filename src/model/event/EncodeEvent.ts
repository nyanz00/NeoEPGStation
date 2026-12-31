import * as events from 'events';
import { inject, injectable } from 'inversify';
import * as apid from '../../../api.js';
import ILogger from '../ILogger.js';
import ILoggerModel from '../ILoggerModel.js';
import IEncodeEvent, { ErrorEncodeInfo, FinishEncodeInfo } from './IEncodeEvent.js';

@injectable()
class EncodeEvent implements IEncodeEvent {
    private log: ILogger;
    private emitter: events.EventEmitter = new events.EventEmitter();

    constructor(@inject('ILoggerModel') logger: ILoggerModel) {
        this.log = logger.getLogger();
    }

    /**
     * エンコード追加イベント発行
     * @param encodeId: apid.EncodeId
     */
    public emitAddEncode(encodeId: apid.EncodeId): void {
        this.emitter.emit(EncodeEvent.ADD_ENCODE_EVENT, encodeId);
    }

    /**
     * エンコードキャンセルイベント発行
     * @param encodeId: apid.EncodeId
     */
    public emitCancelEncode(encodeId: apid.EncodeId): void {
        this.emitter.emit(EncodeEvent.CANCEL_ENCODE_EVENT, encodeId);
    }

    /**
     * エンコード完了イベント発行
     * @param info: FinishEncodeInfo
     */
    public async emitFinishEncode(info: FinishEncodeInfo): Promise<void> {
        const listeners = this.emitter.listeners(EncodeEvent.FINISH_ENCODE_EVENT) as Array<
            (finishInfo: FinishEncodeInfo) => void | Promise<void>
        >;
        await Promise.all(listeners.map(listener => listener(info)));
    }

    /**
     * エンコード失敗イベント発行
     */
    public emitErrorEncode(info: ErrorEncodeInfo): void {
        this.emitter.emit(EncodeEvent.ERROR_ENCODE_EVENT, info);
    }

    /**
     * エンコード進捗情報更新イベント発行
     */
    public emitUpdateEncodeProgress(id?: apid.EncodeId): void {
        this.emitter.emit(EncodeEvent.UPDATE_ENCODE_PROGRESS_EVENT, id);
    }

    /**
     * エンコード更新イベント発行
     */
    public emitUpdateEncode(): void {
        this.emitter.emit(EncodeEvent.UPDATE_ENCODE_EVENT);
    }

    /**
     * エンコード追加イベント登録
     * @param callback: (encodeId: apid.EncodeId) => void
     */
    public setAddEncode(callback: (encodeId: apid.EncodeId) => void): void {
        this.emitter.on(EncodeEvent.ADD_ENCODE_EVENT, async (encodeId: apid.EncodeId) => {
            try {
                await callback(encodeId);
            } catch (err: any) {
                this.log.system.error(err);
            }
        });
    }

    /**
     * エンコードキャンセルイベント登録
     * @param callback: (encodeId: apid.EncodeId) => void
     */
    public setCancelEncode(callback: (encodeId: apid.EncodeId) => void): void {
        this.emitter.on(EncodeEvent.CANCEL_ENCODE_EVENT, async (encodeId: apid.EncodeId) => {
            try {
                await callback(encodeId);
            } catch (err: any) {
                this.log.system.error(err);
            }
        });
    }

    /**
     * エンコード完了イベント登録
     * @param callback: (info: FinishEncodeInfo) => void
     */
    public setFinishEncode(callback: (info: FinishEncodeInfo) => void | Promise<void>): void {
        this.emitter.on(EncodeEvent.FINISH_ENCODE_EVENT, async (info: FinishEncodeInfo) => {
            try {
                await callback(info);
            } catch (err: any) {
                this.log.system.error(err);
            }
        });
    }

    /**
     * エンコード失敗イベント登録
     * @param callback: callback: () => void
     */
    public setErrorEncode(callback: (info: ErrorEncodeInfo) => void): void {
        this.emitter.on(EncodeEvent.ERROR_ENCODE_EVENT, async (info: ErrorEncodeInfo) => {
            try {
                await callback(info);
            } catch (err: any) {
                this.log.system.error(err);
            }
        });
    }

    /**
     * エンコード更新イベント登録
     * @param callback: callback: () => void
     */
    public setUpdateEncode(callback: () => void): void {
        this.emitter.on(EncodeEvent.UPDATE_ENCODE_EVENT, async () => {
            try {
                await callback();
            } catch (err: any) {
                this.log.system.error(err);
            }
        });
    }

    /**
     * エンコード進捗更新イベント登録
     * @param callback: callback: () => void
     */
    public setUpdateEncodeProgress(callback: (id?: apid.EncodeId) => void): void {
        this.emitter.on(EncodeEvent.UPDATE_ENCODE_PROGRESS_EVENT, async (id?: apid.EncodeId) => {
            try {
                await callback(id);
            } catch (err: any) {
                this.log.system.error(err);
            }
        });
    }
}

namespace EncodeEvent {
    export const ADD_ENCODE_EVENT = 'addEncodeEvent';
    export const CANCEL_ENCODE_EVENT = 'cancelEncodeEvent';
    export const FINISH_ENCODE_EVENT = 'finishEncodeEvent';
    export const ERROR_ENCODE_EVENT = 'errorEncodeEvent';
    export const UPDATE_ENCODE_EVENT = 'updateEncodeEvent';
    export const UPDATE_ENCODE_PROGRESS_EVENT = 'updateENcodeProgressEvent';
}

export default EncodeEvent;
