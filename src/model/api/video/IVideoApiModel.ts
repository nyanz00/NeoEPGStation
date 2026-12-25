import * as apid from '../../../../api.js';
import IPlayList from '../IPlayList.js';
import { SubtitleTextRange, VideoRecordingTimeInfo } from './IVideoUtil.js';

export interface VideoFilePathInfo {
    path: string;
    mime: string;
}

export default interface IVideoApiModel {
    getFullFilePath(videoFileId: apid.VideoFileId): Promise<VideoFilePathInfo | null>;
    getWebPlaybackFilePath(videoFileId: apid.VideoFileId, audioIndex?: number): Promise<VideoFilePathInfo | null>;
    getAudioTracks(videoFileId: apid.VideoFileId, userId?: number): Promise<apid.VideoAudioTracks>;
    saveAudioSelection(videoFileId: apid.VideoFileId, userId: number, audioIndex: number): Promise<void>;
    getM3u8(host: string, isSecure: boolean, videoFileId: apid.VideoFileId): Promise<IPlayList | null>;
    deleteVideoFile(videoFileId: apid.VideoFileId): Promise<void>;
    getDuration(videoFileId: apid.VideoFileId): Promise<number>;
    getMpegTsRecordingTime(videoFileId: apid.VideoFileId): Promise<VideoRecordingTimeInfo | null>;
    getSubtitles(videoFileId: apid.VideoFileId): Promise<apid.VideoSubtitles>;
    getSubtitleText(
        videoFileId: apid.VideoFileId,
        subtitleIndex: number,
        range?: SubtitleTextRange,
        signal?: AbortSignal,
    ): Promise<apid.VideoSubtitleText>;
    prepareSubtitle(videoFileId: apid.VideoFileId, subtitleIndex: number): Promise<apid.VideoPreparedSubtitle>;
    startSubtitleTransfer(
        targetVideoFileId: apid.VideoFileId,
        option: apid.SubtitleTransferOption,
    ): Promise<apid.SubtitleTransferTask>;
    startSubtitleRename(
        videoFileId: apid.VideoFileId,
        subtitleIndex: number,
        option: apid.SubtitleRenameOption,
    ): Promise<apid.SubtitleTransferTask>;
    startSubtitleReorder(
        videoFileId: apid.VideoFileId,
        option: apid.SubtitleReorderOption,
    ): Promise<apid.SubtitleTransferTask>;
    getSubtitleTransferTask(targetVideoFileId: apid.VideoFileId, taskId: string): Promise<apid.SubtitleTransferTask>;
    sendToKodi(host: string, isSecure: boolean, kodiName: string, videoFileId: apid.VideoFileId): Promise<void>;
}
