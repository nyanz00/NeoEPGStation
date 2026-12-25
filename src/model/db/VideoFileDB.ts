import { inject, injectable } from 'inversify';
import * as apid from '../../../api.js';
import VideoFile from '../../db/entities/VideoFile.js';
import VideoAudioSelection from '../../db/entities/VideoAudioSelection.js';
import IPromiseRetry from '../IPromiseRetry.js';
import IDBOperator from './IDBOperator.js';
import IVideoFileDB, { UpdateFilePathOption, VideoFileSizeSummary } from './IVideoFileDB.js';

@injectable()
export default class VideoFileDB implements IVideoFileDB {
    private op: IDBOperator;
    private promieRetry: IPromiseRetry;

    constructor(@inject('IDBOperator') op: IDBOperator, @inject('IPromiseRetry') promieRetry: IPromiseRetry) {
        this.op = op;
        this.promieRetry = promieRetry;
    }

    public async getAudioSelection(videoFileId: number, userId: number): Promise<number | undefined> {
        const db = await this.op.getConnection();
        return (await db.getRepository(VideoAudioSelection).findOneBy({ videoFileId, userId }))?.audioIndex;
    }

    public async saveAudioSelection(videoFileId: number, userId: number, audioIndex: number): Promise<void> {
        const db = await this.op.getConnection();
        await db
            .getRepository(VideoAudioSelection)
            .upsert({ videoFileId, userId, audioIndex }, ['videoFileId', 'userId']);
    }

    /**
     * バックアップから復元
     * @param items: VideoFile[]
     * @return Promise<void>
     */
    public async restore(items: VideoFile[]): Promise<void> {
        // get queryRunner
        const connection = await this.op.getConnection();
        const queryRunner = connection.createQueryRunner();

        // start transaction
        await queryRunner.startTransaction();

        let hasError = false;
        try {
            // 削除
            await queryRunner.manager.deleteAll(VideoFile);

            // 挿入処理
            for (const item of items) {
                await queryRunner.manager.insert(VideoFile, item);
            }
            await queryRunner.commitTransaction();
        } catch (err: any) {
            console.error(err);
            hasError = err;
            await queryRunner.rollbackTransaction();
        } finally {
            await queryRunner.release();
        }

        if (hasError) {
            throw new Error('restore error');
        }
    }

    /**
     * ビデオファイル情報を 1 件挿入
     * @param videoFile: VideoFile
     * @return inserted id
     */
    public async insertOnce(videoFile: VideoFile): Promise<apid.VideoFileId> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().insert().into(VideoFile).values(videoFile);

        const insertedResult = await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });

        return insertedResult.identifiers[0].id;
    }

    /**
     * ファイルパス変更
     * @param option: UpdateFilePathOption
     * @return Promise<void>
     */
    public async updateFilePath(option: UpdateFilePathOption): Promise<void> {
        await this.updateFilePaths([option]);
    }

    /**
     * 複数のビデオファイルパスを同一トランザクションで変更
     */
    public async updateFilePaths(options: UpdateFilePathOption[]): Promise<void> {
        if (options.length === 0) {
            return;
        }

        const connection = await this.op.getConnection();
        const queryRunner = connection.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
            for (const option of options) {
                const result = await queryRunner.manager.update(
                    VideoFile,
                    { id: option.videoFileId },
                    {
                        parentDirectoryName: option.parentDirectoryName,
                        filePath: option.filePath,
                    },
                );
                if (result.affected !== 1) {
                    throw new Error('VideoFileIsNull');
                }
            }
            await queryRunner.commitTransaction();
        } catch (err) {
            await queryRunner.rollbackTransaction();
            throw err;
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * ファイルサイズ更新
     * @param videoFileId: video file id
     * @param size: file size
     * @return Promise<void>
     */
    public async updateSize(videoFileId: apid.VideoFileId, size: number): Promise<void> {
        const videoFile = await this.findId(videoFileId);
        if (videoFile === null) {
            throw new Error('VideoFileIsNull');
        }

        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .createQueryBuilder()
            .update(VideoFile)
            .set({
                size: size,
            })
            .where({ id: videoFileId });

        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 指定したビデオファイル情報を 1 件削除
     * @param VideoFileId: apid.VideoFileId
     * @return Promise<void>
     */
    public async deleteOnce(VideoFileId: apid.VideoFileId): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().delete().from(VideoFile).where({
            id: VideoFileId,
        });

        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * 指定した recordedId のビデオファイル情報を削除する
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    public async deleteRecordedId(recordedId: apid.RecordedId): Promise<void> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection.createQueryBuilder().delete().from(VideoFile).where({
            recordedId: recordedId,
        });

        await this.promieRetry.run(() => {
            return queryBuilder.execute();
        });
    }

    /**
     * id を指定して取得する
     * @param videoFileId: video file id
     * @return Promise<VideoFile | null>
     */
    public async findId(videoFileId: apid.VideoFileId): Promise<VideoFile | null> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection.getRepository(VideoFile).createQueryBuilder().where({ id: videoFileId });

        const result = await this.promieRetry.run(() => {
            return queryBuilder.getOne();
        });

        return typeof result === 'undefined' ? null : result;
    }

    /**
     * 全てのビデオファイルを取得する
     */
    public async findAll(): Promise<VideoFile[]> {
        const connection = await this.op.getConnection();

        const queryBuilder = connection.getRepository(VideoFile).createQueryBuilder();

        return await this.promieRetry.run(() => {
            return queryBuilder.getMany();
        });
    }

    /**
     * 録画ディレクトリ名ごとの管理動画ファイル容量を取得する
     */
    public async getSizeSummaries(): Promise<VideoFileSizeSummary[]> {
        const connection = await this.op.getConnection();
        const queryBuilder = connection
            .getRepository(VideoFile)
            .createQueryBuilder('videoFile')
            .select('videoFile.parentDirectoryName', 'parentDirectoryName')
            .addSelect('SUM(videoFile.size)', 'size')
            .groupBy('videoFile.parentDirectoryName');
        const rows = await this.promieRetry.run(() => {
            return queryBuilder.getRawMany<{ parentDirectoryName: string; size: string | number | null }>();
        });

        return rows.map(row => ({
            parentDirectoryName: row.parentDirectoryName,
            size: Math.max(0, Number(row.size) || 0),
        }));
    }
}
