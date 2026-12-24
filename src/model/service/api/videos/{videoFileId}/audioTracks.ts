import { Operation } from '../../../ApiOperation.js';
import IVideoApiModel from '../../../../api/video/IVideoApiModel.js';
import container from '../../../../ModelContainer.js';
import * as api from '../../../api.js';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IVideoApiModel>('IVideoApiModel');
        res.status(200).json(await model.getAudioTracks(Number(req.params.videoFileId)));
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

get.apiDoc = {
    summary: '録画ファイルの音声トラック一覧',
    tags: ['videos'],
    parameters: [{ $ref: '#/components/parameters/PathVideoFileId' }],
    responses: {
        200: {
            description: '音声トラック一覧',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/VideoAudioTracks' } } },
        },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
