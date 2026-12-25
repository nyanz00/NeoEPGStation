import { Operation } from '../../../ApiOperation.js';
import IVideoApiModel from '../../../../api/video/IVideoApiModel.js';
import container from '../../../../ModelContainer.js';
import * as api from '../../../api.js';
import { getActiveUserId } from '../../activeUser.js';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IVideoApiModel>('IVideoApiModel');
        res.set('Cache-Control', 'private, no-store');
        res.status(200).json(await model.getAudioTracks(Number(req.params.videoFileId), getActiveUserId(req)));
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

export const put: Operation = async (req, res) => {
    try {
        const model = container.get<IVideoApiModel>('IVideoApiModel');
        await model.saveAudioSelection(Number(req.params.videoFileId), getActiveUserId(req), req.body.audioIndex);
        res.status(204).end();
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

put.apiDoc = {
    summary: 'アクティブユーザーの音声トラック選択を保存',
    tags: ['videos'],
    parameters: [{ $ref: '#/components/parameters/PathVideoFileId' }],
    requestBody: {
        required: true,
        content: {
            'application/json': {
                schema: {
                    type: 'object',
                    required: ['audioIndex'],
                    properties: { audioIndex: { type: 'integer', minimum: 0 } },
                },
            },
        },
    },
    responses: { 204: { description: '保存しました' }, default: { description: '保存に失敗しました' } },
};
