import { inject, injectable } from 'inversify';
import * as apid from '../../../api.js';
import IConfigFile from '../IConfigFile.js';
import IConfiguration from '../IConfiguration.js';
import ILogger from '../ILogger.js';
import ILoggerModel from '../ILoggerModel.js';
import IAnnictApiModel from '../api/annict/IAnnictApiModel.js';
import IIPCServer from '../ipc/IIPCServer.js';
import IExternalCommandManageModel from '../operator/externalCommand/IExternalCommandManageModel.js';
import IDiscordNotificationModel from '../operator/discord/IDiscordNotificationModel.js';
import IRecordedManageModel from '../operator/recorded/IRecordedManageModel.js';
import IRecordedTagManadeModel from '../operator/recordedTag/IRecordedTagManadeModel.js';
import IRecordingManageModel from '../operator/recording/IRecordingManageModel.js';
import IReservationManageModel from '../operator/reservation/IReservationManageModel.js';
import IThumbnailManageModel from '../operator/thumbnail/IThumbnailManageModel.js';
import IOperatorEncodeEvent from './IOperatorEncodeEvent.js';
import IEPGUpdateEvent from './IEPGUpdateEvent.js';
import IEventSetter from './IEventSetter.js';
import IRecordedEvent from './IRecordedEvent.js';
import IRecordedTagEvent from './IRecordedTagEvent.js';
import IRecordingEvent from './IRecordingEvent.js';
import IReserveEvent from './IReserveEvent.js';
import IRuleEvent from './IRuleEvent.js';
import IThumbnailEvent from './IThumbnailEvent.js';
import IVideoAnalysisModel from '../video/IVideoAnalysisModel.js';
import IAutoEncodeSettingsModel from '../encode/IAutoEncodeSettingsModel.js';

@injectable()
export default class EventSetter implements IEventSetter {
    private log: ILogger;
    private epgUpdateEvent: IEPGUpdateEvent;
    private encodeEvent: IOperatorEncodeEvent;
    private ruleEvent: IRuleEvent;
    private reserveEvent: IReserveEvent;
    private recordedEvent: IRecordedEvent;
    private recordingEvent: IRecordingEvent;
    private recordedTagEvent: IRecordedTagEvent;
    private thumbnailEvent: IThumbnailEvent;
    private reservationManage: IReservationManageModel;
    private recordingManage: IRecordingManageModel;
    private recordedManage: IRecordedManageModel;
    private recordedTagManage: IRecordedTagManadeModel;
    private thumbnailManage: IThumbnailManageModel;
    private externalCommandManage: IExternalCommandManageModel;
    private discordNotification: IDiscordNotificationModel;
    private annictApiModel: IAnnictApiModel;
    private ipc: IIPCServer;
    private config: IConfigFile;
    private videoAnalysis: IVideoAnalysisModel;
    private autoEncodeSettings: IAutoEncodeSettingsModel;

    private isFirstreserveationUpdate: boolean = true;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IEPGUpdateEvent') epgUpdateEvent: IEPGUpdateEvent,
        @inject('IOperatorEncodeEvent') encodeEvent: IOperatorEncodeEvent,
        @inject('IRuleEvent') ruleEvent: IRuleEvent,
        @inject('IReserveEvent') reserveEvent: IReserveEvent,
        @inject('IRecordingEvent') recordingEvent: IRecordingEvent,
        @inject('IRecordedTagEvent') recordedTagEvent: IRecordedTagEvent,
        @inject('IRecordedEvent') recordedEvent: IRecordedEvent,
        @inject('IThumbnailEvent') thumbnailEvent: IThumbnailEvent,
        @inject('IReservationManageModel')
        reservationManage: IReservationManageModel,
        @inject('IRecordingManageModel') recordingManage: IRecordingManageModel,
        @inject('IRecordedManageModel') recordedManage: IRecordedManageModel,
        @inject('IRecordedTagManadeModel') recordedTagManage: IRecordedTagManadeModel,
        @inject('IThumbnailManageModel') thumbnailManage: IThumbnailManageModel,
        @inject('IExternalCommandManageModel') externalCommandManage: IExternalCommandManageModel,
        @inject('IDiscordNotificationModel') discordNotification: IDiscordNotificationModel,
        @inject('IAnnictApiModel') annictApiModel: IAnnictApiModel,
        @inject('IIPCServer') ipc: IIPCServer,
        @inject('IConfiguration') configure: IConfiguration,
        @inject('IVideoAnalysisModel') videoAnalysis: IVideoAnalysisModel,
        @inject('IAutoEncodeSettingsModel') autoEncodeSettings: IAutoEncodeSettingsModel,
    ) {
        this.log = logger.getLogger();
        this.epgUpdateEvent = epgUpdateEvent;
        this.encodeEvent = encodeEvent;
        this.ruleEvent = ruleEvent;
        this.reserveEvent = reserveEvent;
        this.recordedEvent = recordedEvent;
        this.recordingEvent = recordingEvent;
        this.recordedTagEvent = recordedTagEvent;
        this.thumbnailEvent = thumbnailEvent;
        this.reservationManage = reservationManage;
        this.recordingManage = recordingManage;
        this.recordedManage = recordedManage;
        this.recordedTagManage = recordedTagManage;
        this.thumbnailManage = thumbnailManage;
        this.externalCommandManage = externalCommandManage;
        this.discordNotification = discordNotification;
        this.annictApiModel = annictApiModel;
        this.ipc = ipc;
        this.config = configure.getConfig();
        this.videoAnalysis = videoAnalysis;
        this.autoEncodeSettings = autoEncodeSettings;
    }

    /**
     * event をセットする
     */
    public set(): void {
        // EPG 更新完了イベント
        this.epgUpdateEvent.setUpdated(async () => {
            await this.recordedManage.historyCleanup().catch(() => {});

            await this.reservationManage.updateAll(this.isFirstreserveationUpdate);
            this.isFirstreserveationUpdate = false;
        });

        // ルール追加イベント
        this.ruleEvent.setAdded(ruleId => {
            this.ipc.notifyClient();
            this.updateRuleReservation(ruleId);
        });

        // ルール更新イベント
        this.ruleEvent.setUpdated(ruleId => {
            this.ipc.notifyClient();
            this.updateRuleReservation(ruleId);
        });

        // ルール有効化イベント
        this.ruleEvent.setEnabled(ruleId => {
            this.ipc.notifyClient();
            this.updateRuleReservation(ruleId);
        });

        // ルール無効化イベント
        this.ruleEvent.setDisabled(ruleId => {
            this.ipc.notifyClient();
            this.updateRuleReservation(ruleId);
        });

        // ルール削除イベント
        this.ruleEvent.setDeleted(ruleId => {
            this.ipc.notifyClient();
            this.recordedManage.removeRuleId(ruleId).catch(err => {
                this.log.system.error(`failed to remove ruleId from recorded. ruleId: ${ruleId}`);
                this.log.system.error(err);
            });
            this.updateRuleReservation(ruleId);
        });

        // 予約情報更新イベント
        this.reserveEvent.setUpdated(diff => {
            this.ipc.notifyClient();
            this.recordingManage.update(diff);

            // コマンド実行
            this.externalCommandManage.addUpdateReseves(diff);
        });

        // 録画準備開始イベント
        this.recordingEvent.setStartPrepRecording(reserve => {
            this.ipc.notifyClient();
            this.externalCommandManage.addRecordingPrepStartCmd(reserve);
        });

        // 録画準備キャンセルイベント
        this.recordingEvent.setCancelPrepRecording(reserve => {
            this.ipc.notifyClient();
            this.externalCommandManage.addRecordingPrepRecFailedCmd(reserve);
        });

        // 録画準備失敗イベント
        this.recordingEvent.setPrepRecordingFailed(async reserve => {
            this.ipc.notifyClient();
            // ルール再計算で予約が先に削除されていても、未処理の Promise rejection にしない。
            await this.reservationManage.cancel(reserve.id, { ignoreNotFound: true });
            this.externalCommandManage.addRecordingPrepRecFailedCmd(reserve);
        });

        // 録画開始イベント
        this.recordingEvent.setStartRecording(async (reserve, recorded) => {
            // tag の追加
            if (reserve.tags !== null) {
                await this.setTag(recorded.id, reserve.tags).catch(err => {
                    this.log.system.fatal('setTag error');
                    this.log.system.fatal(err);
                });
            }

            if (typeof recorded.videoFiles !== 'undefined') {
                for (const videoFile of recorded.videoFiles) {
                    this.thumbnailManage.addDuringRecording(videoFile.id);
                }
            }

            this.ipc.notifyClient();
            this.externalCommandManage.addRecordingStartCmd(recorded);
            this.discordNotification.notifyRecordingStart(recorded);
        });

        // 録画失敗イベント
        this.recordingEvent.setRecordingFailed((_reserve, recorded) => {
            this.ipc.notifyClient();
            if (recorded !== null) {
                if (typeof recorded.videoFiles !== 'undefined') {
                    for (const videoFile of recorded.videoFiles) {
                        this.thumbnailManage.stopDuringRecording(videoFile.id);
                    }
                }
                this.externalCommandManage.addRecordingFailedCmd(recorded);
            }
            this.discordNotification.notifyRecordingFailed(_reserve, recorded);
        });

        // 録画リトライオーバーイベント
        this.recordingEvent.setRecordingRetryOver(reserve => {
            // 予約から削除
            this.reservationManage.cancel(reserve.id).catch(() => {});
        });

        // 録画完了
        this.recordingEvent.setFinishRecording(async (reserve, recorded, isNeedDeleteReservation, result) => {
            const scheduledAt =
                reserve.encodeStartDelayMinutes > 0
                    ? Date.now() + reserve.encodeStartDelayMinutes * 60 * 1000
                    : undefined;
            if (isNeedDeleteReservation === true) {
                if (reserve.ruleId === null || (reserve.ruleId !== null && reserve.isEventRelay == true)) {
                    // 手動予約 or ルール予約によるイベントリレー予約を削除
                    this.reservationManage.cancel(reserve.id).catch(() => {});
                } else {
                    // 重複を更新するために予約更新
                    this.reservationManage.updateRule(reserve.ruleId, false, false, true).catch(() => {});
                }
            }

            if (typeof recorded.videoFiles !== 'undefined' && recorded.videoFiles.length > 0) {
                for (const videoFile of recorded.videoFiles) {
                    this.thumbnailManage.stopDuringRecording(videoFile.id);
                    this.videoAnalysis.enqueue(videoFile.id);
                }
                // サムネイル作成
                this.thumbnailManage.add(recorded.videoFiles[0].id);

                let skipAutoEncode = false;
                if ([reserve.encodeMode1, reserve.encodeMode2, reserve.encodeMode3].some(mode => mode !== null)) {
                    try {
                        const { dropThreshold } = await this.autoEncodeSettings.getSettings();
                        const dropCount = recorded.dropLogFile?.dropCnt;
                        skipAutoEncode =
                            dropThreshold !== null && typeof dropCount === 'number' && dropCount >= dropThreshold;
                        if (skipAutoEncode) {
                            this.log.system.info(
                                `skip automatic encoding: recordedId=${recorded.id}, drop=${dropCount}, threshold=${dropThreshold}`,
                            );
                        }
                    } catch (err) {
                        skipAutoEncode = true;
                        this.log.system.error(`failed to read automatic encode settings; skip encoding: ${err}`);
                    }
                }

                // エンコード追加 1
                if (skipAutoEncode === false && reserve.encodeMode1 !== null) {
                    await this.ipc
                        .setEncode({
                            recordedId: recorded.id,
                            sourceVideoFileId: recorded.videoFiles[0].id,
                            parentDir:
                                reserve.encodeParentDirectoryName1 === null
                                    ? this.config.recorded[0].name
                                    : reserve.encodeParentDirectoryName1,
                            directory: reserve.encodeDirectory1 === null ? undefined : reserve.encodeDirectory1,
                            mode: reserve.encodeMode1,
                            isSaveSameDirectory: false,
                            removeOriginal: reserve.isDeleteOriginalAfterEncode,
                            updateThumbnail: reserve.updateThumbnail,
                            scheduledAt,
                        })
                        .catch(error =>
                            this.log.system.error(`automatic encode intake failed: ${recorded.id}: ${error}`),
                        );
                }

                // エンコード追加 2
                if (skipAutoEncode === false && reserve.encodeMode2 !== null) {
                    await this.ipc
                        .setEncode({
                            recordedId: recorded.id,
                            sourceVideoFileId: recorded.videoFiles[0].id,
                            parentDir:
                                reserve.encodeParentDirectoryName2 === null
                                    ? this.config.recorded[0].name
                                    : reserve.encodeParentDirectoryName2,
                            directory: reserve.encodeDirectory2 === null ? undefined : reserve.encodeDirectory2,
                            mode: reserve.encodeMode2,
                            isSaveSameDirectory: false,
                            removeOriginal: reserve.isDeleteOriginalAfterEncode,
                            updateThumbnail: reserve.updateThumbnail,
                            scheduledAt,
                        })
                        .catch(error =>
                            this.log.system.error(`automatic encode intake failed: ${recorded.id}: ${error}`),
                        );
                }

                // エンコード追加 3
                if (skipAutoEncode === false && reserve.encodeMode3 !== null) {
                    await this.ipc
                        .setEncode({
                            recordedId: recorded.id,
                            sourceVideoFileId: recorded.videoFiles[0].id,
                            parentDir:
                                reserve.encodeParentDirectoryName3 === null
                                    ? this.config.recorded[0].name
                                    : reserve.encodeParentDirectoryName3,
                            directory: reserve.encodeDirectory3 === null ? undefined : reserve.encodeDirectory3,
                            mode: reserve.encodeMode3,
                            isSaveSameDirectory: false,
                            removeOriginal: reserve.isDeleteOriginalAfterEncode,
                            updateThumbnail: reserve.updateThumbnail,
                            scheduledAt,
                        })
                        .catch(error =>
                            this.log.system.error(`automatic encode intake failed: ${recorded.id}: ${error}`),
                        );
                }
            }

            // tag の追加
            if (reserve.tags !== null) {
                await this.setTag(recorded.id, reserve.tags).catch(err => {
                    this.log.system.fatal('setTag error');
                    this.log.system.fatal(err);
                });
            }

            // コマンド実行
            if (result === 'success') {
                this.externalCommandManage.addRecordingFinishCmd(recorded);
                this.discordNotification.notifyRecordingFinish(recorded);
            }

            // Annict の障害が録画完了処理へ影響しないよう、照合は独立して実行する。
            void this.annictApiModel.matchRecordedEpisode(recorded.id).catch(err => {
                this.log.system.warn(
                    `Annict recorded episode match failed: recordedId=${recorded.id}, error=${
                        err instanceof Error ? err.message : String(err)
                    }`,
                );
            });

            this.ipc.notifyClient();
        });

        // イベントリレーによる予約依頼
        this.recordingEvent.setEventRelay(async programs => {
            for (const program of programs) {
                await this.reservationManage.addEventRelay(program.programId, program.parentReserve).catch(() => {});
            }
        });

        // サムネイル作成完了
        this.thumbnailEvent.setAdded((_videoFileId, recordedId) => {
            this.ipc.notifyClient(recordedId);
        });

        // サムネイル削除
        this.thumbnailEvent.setDeleted(recordedId => {
            this.ipc.notifyClient(recordedId);
        });

        // 録画削除
        this.recordedEvent.setDeleteRecorded(recorded => {
            this.ipc.notifyClient(recorded.id);

            if (typeof recorded.videoFiles !== 'undefined') {
                for (const videoFile of recorded.videoFiles) {
                    this.thumbnailManage.stopDuringRecording(videoFile.id);
                }
            }

            // cancel reserve
            if (recorded.isRecording === true && recorded.reserveId !== null) {
                this.reservationManage.cancel(recorded.reserveId);
            }
        });

        // video file サイズ更新
        this.recordedEvent.setUpdateVideoFileSize(() => {
            this.ipc.notifyClient();
        });

        // video file 追加
        this.recordedEvent.setAddVideoFile(videoFileId => {
            this.ipc.notifyClient();
            this.videoAnalysis.enqueue(videoFileId);
        });

        // 録画済み番組新規追加
        this.recordedEvent.setCreateNewRecorded(() => {
            this.ipc.notifyClient();
        });

        // upload video file
        this.recordedEvent.setAddUploadedVideoFile((videoFileId, needsCreateThumbnail) => {
            this.ipc.notifyClient();
            this.videoAnalysis.enqueue(videoFileId, true);
            // サムネイル作成
            if (needsCreateThumbnail === true) {
                this.thumbnailManage.add(videoFileId);
            }
        });

        // video file 削除
        this.recordedEvent.setDeleteVideoFile(() => {
            this.ipc.notifyClient();
        });

        // タグ作成
        this.recordedTagEvent.setCreated(_tag => {
            this.ipc.notifyClient();
        });

        // タグ更新
        this.recordedTagEvent.setUpdated(_tagId => {
            this.ipc.notifyClient();
        });

        // タグ関連付け
        this.recordedTagEvent.setRelated((_tagId, _recordedId) => {
            this.ipc.notifyClient();
        });

        // タグ削除
        this.recordedTagEvent.setDeleted(_tagId => {
            this.ipc.notifyClient();
        });

        // タグ関連付け削除
        this.recordedTagEvent.setDeletedRelation((_tagId, _recordedId) => {
            this.ipc.notifyClient();
        });

        // 保護状態変更
        this.recordedEvent.setChangeProtect(() => {
            this.ipc.notifyClient();
        });

        // エンコード完了
        this.encodeEvent.setFinishEncode(info => {
            this.externalCommandManage.addEncodingFinishCmd(info);
            this.discordNotification.notifyEncodingFinish(info);
        });

        this.encodeEvent.setErrorEncode(info => {
            this.externalCommandManage.addEncodingFailedCmd(info);
            this.discordNotification.notifyEncodingFailed(info);
        });
    }

    /**
     * 指定した recordedId に tag 情報を関連付けさせる
     * @param recordedId: apid.RecordedId
     * @param tagsStr: string
     * @return Promise<void>
     */
    private async setTag(recordedId: apid.RecordedId, tagsStr: string): Promise<void> {
        let tags: apid.RecordedTagId[] = [];
        try {
            tags = JSON.parse(tagsStr);
        } catch (err: any) {
            this.log.system.error(`reserve tags parese error: ${tagsStr}`);
            this.log.system.error(err);

            return;
        }

        if (tags.length > 0) {
            for (const tagId of tags) {
                await this.recordedTagManage.setRelation(tagId, recordedId).catch(err => {
                    this.log.system.error(err);
                });
            }
        }
    }

    private updateRuleReservation(ruleId: apid.RuleId): void {
        this.reservationManage.updateRule(ruleId).catch(err => {
            this.log.system.error(`failed to update reservations for rule. ruleId: ${ruleId}`);
            this.log.system.error(err);
        });
    }
}
