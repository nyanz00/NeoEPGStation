import * as http from 'http';
import type IEncodeManageModel from '../encode/IEncodeManageModel.js';

export type RecordedPlaybackHistoryUpdate =
    | { userId: number; settings?: boolean; recordedIds?: never }
    | { recordedIds: number[]; userId?: never; settings?: never };

export default interface ISocketIOManageModel {
    initialize(servers: http.Server[]): void;
    notifyClient(recordedId?: number): void;
    notifyRecordedPlaybackHistory(userId: number, settings?: boolean): void;
    setEncodeSource(read: IEncodeManageModel['getProgressUpdate']): void;
    notifyUpdateEncodeProgress(id?: number): void;
}
