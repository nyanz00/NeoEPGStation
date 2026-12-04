import { ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { recordedUseRegistry, RecordedUseResource } from '../RecordedUseRegistry.js';
import { inject, injectable } from 'inversify';
import * as apid from '../../../api.js';
import IOperatorEncodeEvent, {
    OperatorErrorEncodeInfo,
    OperatorFinishEncodeInfo,
} from '../event/IOperatorEncodeEvent.js';
import IRecordedManageModel, {
    AddVideoFileOption,
    UploadedVideoFileOption,
} from '../operator/recorded/IRecordedManageModel.js';
import IRecordedTagManadeModel from '../operator/recordedTag/IRecordedTagManadeModel.js';
import IRecordingManageModel from '../operator/recording/IRecordingManageModel.js';
import IReservationManageModel from '../operator/reservation/IReservationManageModel.js';
import IRuleManageModel from '../operator/rule/IRuleManageModel.js';
import IThumbnailManageModel from '../operator/thumbnail/IThumbnailManageModel.js';
import IIPCServer from './IIPCServer.js';
import {
    OperatorEncodeEventFunctions,
    ModelName,
    NotifyClientMessage,
    PushEncodeMessage,
    RecordedFunctions,
    RecordedTagFunctions,
    RecordingFunctions,
    ReplayMessage,
    ReserveationFunctions,
    RuleFuntions,
    SendMessage,
    ThumbnailFunctions,
} from './IPCMessageDefine.js';
import { AddEncodeOption } from '../service/encode/IEncoderModel.js';
import IDBOperator from '../db/IDBOperator.js';
import IConfiguration from '../IConfiguration.js';
import { persistEncodeRequest } from '../encode/EncodeTaskIntake.js';

interface IFunctionIndex {
    [functionName: string]: (msg: SendMessage) => Promise<any>;
}

@injectable()
export default class IPCServer implements IIPCServer {
    private reservationManage: IReservationManageModel;
    private recordedManage: IRecordedManageModel;
    private recordedTagManage: IRecordedTagManadeModel;
    private recordingManage: IRecordingManageModel;
    private ruleManage: IRuleManageModel;
    private thumbnailManage: IThumbnailManageModel;
    private encodeEvent: IOperatorEncodeEvent;
    private child: ChildProcess | null = null;
    private peerIds = new WeakMap<ChildProcess, string>();

    public getRecordedUsePeer(child: ChildProcess): string | undefined {
        return this.peerIds.get(child);
    }
    private functions: {
        [modelName: string]: IFunctionIndex;
    } = {};

    constructor(
        @inject('IReservationManageModel')
        reservationManage: IReservationManageModel,
        @inject('IRecordedManageModel') recordedManage: IRecordedManageModel,
        @inject('IRecordedTagManadeModel') recordedTagManage: IRecordedTagManadeModel,
        @inject('IRecordingManageModel') recordingManage: IRecordingManageModel,
        @inject('IRuleManageModel') ruleManage: IRuleManageModel,
        @inject('IThumbnailManageModel') thumbnailManage: IThumbnailManageModel,
        @inject('IOperatorEncodeEvent') encodeEvent: IOperatorEncodeEvent,
        @inject('IDBOperator') private dbOperator: IDBOperator,
        @inject('IConfiguration') private configuration: IConfiguration,
    ) {
        this.reservationManage = reservationManage;
        this.recordedManage = recordedManage;
        this.recordedTagManage = recordedTagManage;
        this.recordingManage = recordingManage;
        this.ruleManage = ruleManage;
        this.thumbnailManage = thumbnailManage;
        this.encodeEvent = encodeEvent;

        this.init();
    }

    public register(child: ChildProcess): void {
        this.child = child;
        const peer = `service:${child.pid ?? 'unknown'}:${randomUUID()}`;
        this.peerIds.set(child, peer);
        const leases = new Map<string, string>();
        const markUnknown = () => {
            recordedUseRegistry.markPeerUnknown(peer);
            if (this.child === child) this.child = null;
        };
        child.once('disconnect', markUnknown);
        child.once('exit', markUnknown);

        this.child.on('message', async (msg: SendMessage) => {
            if (typeof msg !== 'object' || msg === null) return;
            const raw = msg as any;
            if (raw?.type === 'recorded-use') {
                const response: any = { type: 'recorded-use-result', id: raw.id };
                try {
                    if (typeof raw.id !== 'string' || raw.id.length > 100) throw new Error('InvalidRecordedUseRequest');
                    if (raw.op === 'acquire') {
                        if (!leases.has(raw.id))
                            leases.set(raw.id, recordedUseRegistry.acquire(peer, raw.resource as RecordedUseResource));
                    } else if (raw.op === 'release' && typeof raw.leaseRequestId === 'string') {
                        const lease = leases.get(raw.leaseRequestId);
                        if (lease !== undefined) recordedUseRegistry.release(peer, lease);
                        leases.delete(raw.leaseRequestId);
                    } else throw new Error('InvalidRecordedUseRequest');
                    response.result = true;
                } catch (error: any) {
                    response.error = error.message;
                }
                if (child.connected) child.send(response, () => {});
                return;
            }
            if (
                [
                    'heartbeat',
                    'ready',
                    'update-restart-request',
                    'update-shutdown-ready',
                    'serviceProcessStarted',
                    'serviceProcessEnded',
                ].includes((msg as any)?.type)
            ) {
                return;
            }
            if (
                typeof this.functions[msg.model] !== 'undefined' &&
                typeof this.functions[msg.model][msg.func] !== 'undefined'
            ) {
                // 指定された関数が存在するなら実行
                try {
                    const result = await this.functions[msg.model][msg.func](msg);
                    this.replay(
                        {
                            id: msg.id,
                            result: result,
                        },
                        child,
                    );
                } catch (err: any) {
                    this.replay(
                        {
                            id: msg.id,
                            error: err.message,
                        },
                        child,
                    );
                }
            } else {
                this.replay(
                    {
                        id: msg.id,
                        error: 'IPCFunctionError',
                    },
                    child,
                );
            }
        });
    }

    /**
     * 子プロセスに socket.io による状態更新通知を依頼する
     */
    public notifyClient(recordedId?: number): void {
        if (this.child === null) {
            return;
        }

        this.child.send(<any>(<NotifyClientMessage>{
            type: 'notifyClient',
            value: recordedId,
        }));
    }

    /**
     * クライアントへエンコードを依頼する
     * @param addOption: apid.AddEncodeProgramOption
     */
    public async setEncode(addOption: AddEncodeOption): Promise<void> {
        const peer = 'operator:encode-intake';
        const lease = recordedUseRegistry.acquire(peer, {
            recordedId: addOption.recordedId,
            videoFileId: addOption.sourceVideoFileId,
            purpose: 'encode-intake',
        });
        try {
            const option = await persistEncodeRequest(
                this.dbOperator,
                addOption,
                this.configuration.getConfig().encodeMaxPending ?? 1024,
            );
            if (this.child?.connected)
                this.child.send({ type: 'pushEncode', value: option.encodeId } satisfies PushEncodeMessage, () => {});
        } finally {
            recordedUseRegistry.release(peer, lease);
        }
    }

    /**
     * 応答メッセージ送信
     * @param msg: ReplayMessage
     */
    private replay(msg: ReplayMessage, child: ChildProcess): void {
        if (child.connected) child.send(msg, () => {});
    }

    /**
     * 関数登録処理
     */
    private init(): void {
        this.functions[ModelName.reserveation] = this.getReserveationFunctions();
        this.functions[ModelName.recorded] = this.getRecordedFunctions();
        this.functions[ModelName.recordedTag] = this.getRecordedTagFunctions();
        this.functions[ModelName.recording] = this.getRecordingFunctions();
        this.functions[ModelName.rule] = this.getRuleFunctions();
        this.functions[ModelName.thumbnail] = this.getThumbnailFunctions();
        this.functions[ModelName.encodeEvent] = this.getOperatorEncodeEventFunctions();
    }

    /**
     * set reserveation functions
     */
    private getReserveationFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // getBroadcastStatus
        index[ReserveationFunctions.getBroadcastStatus] = async () => {
            return this.reservationManage.getBroadcastStatus();
        };

        // add
        index[ReserveationFunctions.add] = async msg => {
            const option = this.getArgsValue<apid.ManualReserveOption>(msg, 'option');

            return await this.reservationManage.add(option);
        };

        // update
        index[ReserveationFunctions.update] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.update(reserveId);
        };

        // updateRule
        index[ReserveationFunctions.updateRule] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');
            await this.reservationManage.updateRule(ruleId);
        };

        // updateAll
        index[ReserveationFunctions.updateAll] = async msg => {
            const isUntilComplete = this.getArgsValue<boolean>(msg, 'isUntilComplete');

            if (isUntilComplete === true) {
                await this.reservationManage.updateAll();
            } else {
                this.reservationManage.updateAll();
            }
        };

        // cancel
        index[ReserveationFunctions.cancel] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.cancel(reserveId, msg.args?.options);
        };

        // removeSkip
        index[ReserveationFunctions.removeSkip] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.removeSkip(reserveId);
        };

        // removeOverlap
        index[ReserveationFunctions.removeOverlap] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.removeOverlap(reserveId);
        };

        // edit
        index[ReserveationFunctions.edit] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            const option = this.getArgsValue<apid.EditManualReserveOption>(msg, 'option');
            await this.reservationManage.edit(reserveId, option);
        };

        return index;
    }

    /**
     * set recorded functions
     */
    private getRecordedFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // delete
        index[RecordedFunctions.delete] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            await this.recordedManage.delete(recordedId, false, msg.args?.expectedVideoFileIds);
        };

        // updateVideoFileSize
        index[RecordedFunctions.updateVideoFileSize] = async msg => {
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');

            await this.recordedManage.updateVideoFileSize(videoFileId);
        };

        // addVideoFile
        index[RecordedFunctions.addVideoFile] = async msg => {
            const option = this.getArgsValue<AddVideoFileOption>(msg, 'option');

            return await this.recordedManage.addVideoFile(option);
        };

        // addUploadedVideoFile
        index[RecordedFunctions.addUploadedVideoFile] = async msg => {
            const option = this.getArgsValue<UploadedVideoFileOption>(msg, 'option');

            await this.recordedManage.addUploadedVideoFile(option);
        };

        // createNewRecorded
        index[RecordedFunctions.createNewRecorded] = async msg => {
            const option = this.getArgsValue<apid.CreateNewRecordedOption>(msg, 'option');

            return await this.recordedManage.createNewRecorded(option);
        };

        // deleteVideoFile
        index[RecordedFunctions.deleteVideoFile] = async msg => {
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');

            await this.recordedManage.deleteVideoFile(videoFileId);
        };

        // changeProtect
        index[RecordedFunctions.changeProtect] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');
            const isProtect = this.getArgsValue<boolean>(msg, 'isProtect');

            await this.recordedManage.changeProtect(recordedId, isProtect);
        };

        // getLatestCleanupPlan
        index[RecordedFunctions.getLatestCleanupPlan] = async () => {
            return await this.recordedManage.getLatestCleanupPlan();
        };

        // createCleanupPlan
        index[RecordedFunctions.createCleanupPlan] = async () => {
            return await this.recordedManage.createCleanupPlan();
        };

        // executeCleanupPlan
        index[RecordedFunctions.executeCleanupPlan] = async msg => {
            const planPath = this.getArgsValue<string>(msg, 'planPath');

            return await this.recordedManage.executeCleanupPlan(planPath);
        };

        // videoFileCleanup
        index[RecordedFunctions.videoFileCleanup] = async () => {
            await this.recordedManage.videoFileCleanup();
        };

        // dropLogFileCleanup
        index[RecordedFunctions.dropLogFileCleanup] = async () => {
            await this.recordedManage.dropLogFileCleanup();
        };

        return index;
    }

    /**
     * set recordedTag functions
     */
    private getRecordedTagFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        index[RecordedTagFunctions.create] = async msg => {
            const name = this.getArgsValue<string>(msg, 'name');
            const color = this.getArgsValue<string>(msg, 'color');

            return await this.recordedTagManage.create(name, color);
        };

        index[RecordedTagFunctions.update] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');
            const name = this.getArgsValue<string>(msg, 'name');
            const color = this.getArgsValue<string>(msg, 'color');

            await this.recordedTagManage.update(tagId, name, color);
        };

        index[RecordedTagFunctions.setRelation] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            await this.recordedTagManage.setRelation(tagId, recordedId);
        };

        index[RecordedTagFunctions.delete] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');

            await this.recordedTagManage.delete(tagId);
        };

        index[RecordedTagFunctions.deleteRelation] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            await this.recordedTagManage.deleteRelation(tagId, recordedId);
        };

        return index;
    }

    /**
     * set recording functions
     */
    private getRecordingFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        index[RecordingFunctions.getCurrentDropLogFiles] = async () => {
            return this.recordingManage.getCurrentDropLogFiles();
        };

        // resetTimer
        index[RecordingFunctions.resetTimer] = async () => {
            this.recordingManage.resetTimer();
        };

        return index;
    }

    /**
     * set rule functions
     */
    private getRuleFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // add
        index[RuleFuntions.add] = async msg => {
            const rule = this.getArgsValue<apid.AddRuleOption>(msg, 'rule');

            return await this.ruleManage.add(rule);
        };

        // update
        index[RuleFuntions.update] = async msg => {
            const rule = this.getArgsValue<apid.Rule>(msg, 'rule');

            await this.ruleManage.update(rule);
        };

        // enable
        index[RuleFuntions.enable] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');

            await this.ruleManage.enable(ruleId);
        };

        // disable
        index[RuleFuntions.disable] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');

            await this.ruleManage.disable(ruleId);
        };

        // delete
        index[RuleFuntions.delete] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');

            await this.ruleManage.delete(ruleId);
        };

        // deletes
        index[RuleFuntions.deletes] = async msg => {
            const ruleIds = this.getArgsValue<apid.RuleId[]>(msg, 'ruleIds');

            await this.ruleManage.deletes(ruleIds);
        };

        return index;
    }

    /**
     * set thumbnail functions
     */
    private getThumbnailFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // regenerate
        index[ThumbnailFunctions.regenerate] = async () => {
            await this.thumbnailManage.regenerate();
        };

        // fileCleanup
        index[ThumbnailFunctions.fileCleanup] = async () => {
            await this.thumbnailManage.fileCleanup();
        };

        // add
        index[ThumbnailFunctions.add] = async msg => {
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');

            this.thumbnailManage.add(videoFileId);
        };

        // replace
        index[ThumbnailFunctions.replace] = async msg => {
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');

            this.thumbnailManage.replace(videoFileId);
        };

        // delete
        index[ThumbnailFunctions.delete] = async msg => {
            const thumbnailId = this.getArgsValue<apid.ThumbnailId>(msg, 'thumbnailId');

            await this.thumbnailManage.delete(thumbnailId);
        };

        return index;
    }

    /**
     * set operator encode event functions
     */
    private getOperatorEncodeEventFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // emitFinishEncode
        index[OperatorEncodeEventFunctions.emitFinishEncode] = async msg => {
            const info = this.getArgsValue<OperatorFinishEncodeInfo>(msg, 'info');

            this.encodeEvent.emitFinishEncode(info);
        };

        // emitErrorEncode
        index[OperatorEncodeEventFunctions.emitErrorEncode] = async msg => {
            const info = this.getArgsValue<OperatorErrorEncodeInfo>(msg, 'info');

            this.encodeEvent.emitErrorEncode(info);
        };

        return index;
    }

    /**
     * SendMessage.args から指定した引数を取り出す
     * @param msg: SendMessage
     * @param argsName: 引数名
     * @return T
     */
    private getArgsValue<T>(msg: SendMessage, argsName: string): T {
        if (typeof msg.args === 'undefined' || typeof msg.args[argsName] === 'undefined') {
            throw new Error('IPCArgsError');
        }

        return <T>msg.args[argsName];
    }
}
