import { Operation } from '../../../ApiOperation.js';
import container from '../../../../ModelContainer.js';
import * as api from '../../../api.js';
import IEncodeManageModel from '../../../encode/IEncodeManageModel.js';

export const get: Operation = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        // OpenAPI の整数変換で小数部が落ちる前の値を確認する。
        const values = new URL(req.originalUrl, 'http://localhost').searchParams.getAll('since');
        const since = values.length === 0 ? undefined : Number(values[0]);
        if (since !== undefined && (values.length !== 1 || !/^\d+$/.test(values[0]) || !Number.isSafeInteger(since))) {
            api.responseError(res, { code: 400, message: 'InvalidLogVersion' });
            return;
        }
        const model = container.get<IEncodeManageModel>('IEncodeManageModel');
        const result = await model.getLogs(Number(req.params.encodeId), since);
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
    summary: 'エンコードログ取得',
    tags: ['encode'],
    parameters: [
        { $ref: '#/components/parameters/PathEncodeId' },
        {
            name: 'since',
            in: 'query',
            description: '前回取得したログの version。省略すると保持中の全行を返す',
            schema: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        },
    ],
    responses: {
        200: {
            description: 'エンコードログ',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EncodeLogs' } } },
        },
        400: { description: 'ログのバージョンが不正です' },
        404: { description: 'エンコードタスクが見つかりません' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
