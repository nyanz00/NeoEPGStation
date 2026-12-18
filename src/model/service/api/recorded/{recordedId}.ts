import { Operation } from '../../ApiOperation.js';
import IRecordedApiModel from '../../../api/recorded/IRecordedApiModel.js';
import container from '../../../ModelContainer.js';
import * as api from '../../api.js';

export const get: Operation = async (req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');

    try {
        const recorded = await recordedApiModel.get(
            parseInt(req.params.recordedId, 10),
            req.query.isHalfWidth as any as boolean,
        );
        if (recorded === null) {
            api.responseError(res, {
                code: 404,
                message: 'recorded is not Found',
            });
        } else {
            api.responseJSON(res, 200, recorded);
        }
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

get.apiDoc = {
    summary: '録画詳細情報を取得',
    tags: ['recorded'],
    description: '録画詳細情報を取得する',
    parameters: [
        {
            $ref: '#/components/parameters/PathRecordedId',
        },
        {
            $ref: '#/components/parameters/IsHalfWidth',
        },
    ],
    responses: {
        200: {
            description: '録画詳細情報を取得しました',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/RecordedItem',
                    },
                },
            },
        },
        404: {
            description: '指定された id の 録画詳細情報がない',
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

export const del: Operation = async (req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');

    try {
        const selected = req.query.expectedVideoFileIds;
        let expectedIds: number[] | undefined;
        if (selected === 'none') {
            expectedIds = [];
        } else if (selected !== undefined) {
            if (typeof selected !== 'string' || !/^[1-9]\d*(,[1-9]\d*)*$/.test(selected)) {
                api.responseError(res, { code: 400, message: 'InvalidVideoFileIds' });
                return;
            }
            expectedIds = selected.split(',').map(Number);
            if (!expectedIds.every(Number.isSafeInteger) || new Set(expectedIds).size !== expectedIds.length) {
                api.responseError(res, { code: 400, message: 'InvalidVideoFileIds' });
                return;
            }
        }
        await recordedApiModel.delete(parseInt(req.params.recordedId, 10), expectedIds);
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

del.apiDoc = {
    summary: '録画を削除',
    tags: ['recorded'],
    description: '録画を削除する',
    parameters: [
        {
            $ref: '#/components/parameters/PathRecordedId',
        },
        {
            name: 'expectedVideoFileIds',
            in: 'query',
            description: '確認時の全動画ファイルID（カンマ区切り、0件は none）。現在と一致する場合のみ削除。',
            schema: { type: 'string', pattern: '^(none|[1-9][0-9]*(,[1-9][0-9]*)*)$' },
        },
    ],
    responses: {
        200: {
            description: '録画を削除しました',
        },
        409: { description: '録画ファイルの構成が変わったか、使用中です' },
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
