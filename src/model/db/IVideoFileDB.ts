import * as apid from '../../../api.js';
import VideoFile from '../../db/entities/VideoFile.js';

export interface UpdateFilePathOption {
    videoFileId: apid.VideoFileId;
    parentDirectoryName: string;
    filePath: string;
}

export interface VideoFileSizeSummary {
    parentDirectoryName: string;
    size: number;
}

export default interface IVideoFileDB {
    getAudioSelection(videoFileId: number, userId: number): Promise<number | undefined>;
    saveAudioSelection(videoFileId: number, userId: number, audioIndex: number): Promise<void>;
    restore(items: VideoFile[]): Promise<void>;
    insertOnce(videoFile: VideoFile): Promise<apid.VideoFileId>;
    updateFilePath(option: UpdateFilePathOption): Promise<void>;
    updateFilePaths(options: UpdateFilePathOption[]): Promise<void>;
    updateSize(videoFileId: apid.VideoFileId, size: number): Promise<void>;
    deleteOnce(VideoFileId: apid.VideoFileId): Promise<void>;
    deleteRecordedId(recordedId: apid.RecordedId): Promise<void>;
    findId(videoFileId: apid.VideoFileId): Promise<VideoFile | null>;
    findAll(): Promise<VideoFile[]>;
    getSizeSummaries(): Promise<VideoFileSizeSummary[]>;
}
