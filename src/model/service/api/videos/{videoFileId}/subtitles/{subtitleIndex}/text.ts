import { Operation } from '../../../../../ApiOperation.js';
import IVideoApiModel from '../../../../../../api/video/IVideoApiModel.js';
import container from '../../../../../../ModelContainer.js';
import * as api from '../../../../../api.js';

export const get: Operation = async (req, res) => {
    const videoApiModel = container.get<IVideoApiModel>('IVideoApiModel');
    const controller = new AbortController();
    const onClose = (): void => {
        if (!res.writableFinished) controller.abort();
    };
    res.once('close', onClose);
    try {
        // OpenAPI has already coerced supplied numeric query parameters.
        const startAt = req.query.startAt === undefined ? undefined : Number(req.query.startAt);
        const duration = req.query.duration === undefined ? undefined : Number(req.query.duration);
        const result = await videoApiModel.getSubtitleText(
            parseInt(req.params.videoFileId, 10),
            parseInt(req.params.subtitleIndex, 10),
            startAt === undefined && duration === undefined
                ? undefined
                : {
                      startAt: startAt ?? 0,
                      duration: duration ?? Number.NaN,
                  },
            controller.signal,
        );
        if (!res.destroyed) res.status(200).json(result);
    } catch (err: any) {
        if (!res.destroyed) api.responseServerError(res, err.message);
    } finally {
        res.off('close', onClose);
    }
};

get.apiDoc = {
    summary: 'ビデオファイル内の字幕本文を取得',
    tags: ['videos'],
    description: '指定した字幕トラックをASS形式で標準出力から取得する',
    parameters: [
        {
            $ref: '#/components/parameters/PathVideoFileId',
        },
        {
            name: 'subtitleIndex',
            in: 'path',
            required: true,
            schema: {
                type: 'integer',
            },
        },
        {
            name: 'startAt',
            in: 'query',
            required: false,
            description: '部分取得を開始する再生位置（秒）',
            schema: {
                type: 'number',
                minimum: 0,
            },
        },
        {
            name: 'duration',
            in: 'query',
            required: false,
            description: '部分取得する長さ（秒、最大3600秒）',
            schema: {
                type: 'number',
                minimum: 0.001,
                maximum: 3600,
            },
        },
    ],
    responses: {
        200: {
            description: 'ASS形式の字幕本文',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/VideoSubtitleText',
                    },
                },
            },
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
