import { Operation } from '../../ApiOperation.js';
import IEncodeApiModel from '../../../api/encode/IEncodeApiModel.js';
import container from '../../../ModelContainer.js';
import * as api from '../../api.js';
import IEncodeManageModel from '../../encode/IEncodeManageModel.js';

export const get: Operation = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const model = container.get<IEncodeManageModel>('IEncodeManageModel');
        const result = await model.getDetail(Number(req.params.encodeId));
        if (result === null) {
            api.responseError(res, { code: 404, message: 'EncodeNotFound' });
            return;
        }
        api.responseJSON(res, 200, result);
    } catch {
        api.responseServerError(res);
    }
};

get.apiDoc = {
    summary: 'エンコード詳細取得',
    tags: ['encode'],
    parameters: [{ $ref: '#/components/parameters/PathEncodeId' }],
    responses: {
        200: {
            description: 'エンコード詳細',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EncodeDetail' } } },
        },
        404: { description: 'エンコードタスクが見つかりません' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};

export const del: Operation = async (req, res) => {
    const encodeApiModel = container.get<IEncodeApiModel>('IEncodeApiModel');

    try {
        await encodeApiModel.cancel(parseInt(req.params.encodeId, 10));
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

del.apiDoc = {
    summary: 'エンコードをキャンセル',
    tags: ['encode'],
    description: 'エンコードをキャンセルする',
    parameters: [
        {
            $ref: '#/components/parameters/PathEncodeId',
        },
    ],
    responses: {
        200: {
            description: 'エンコードをキャンセルしました',
        },
        default: {
            description: '予期しないエラー',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
    },
};
