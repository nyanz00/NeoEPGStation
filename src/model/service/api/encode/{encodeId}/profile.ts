import { Operation } from '../../../ApiOperation.js';
import container from '../../../../ModelContainer.js';
import * as api from '../../../api.js';
import IEncodeManageModel from '../../../encode/IEncodeManageModel.js';

export const get: Operation = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const model = container.get<IEncodeManageModel>('IEncodeManageModel');
        const result = await model.getProfile(Number(req.params.encodeId));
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
    summary: 'エンコードプリセット取得',
    tags: ['encode'],
    parameters: [{ $ref: '#/components/parameters/PathEncodeId' }],
    responses: {
        200: {
            description: 'エンコードプリセット',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EncodeProfile' } } },
        },
        404: { description: 'エンコードタスクが見つかりません' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
