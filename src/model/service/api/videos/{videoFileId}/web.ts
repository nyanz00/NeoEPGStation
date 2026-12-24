import { Operation } from '../../../ApiOperation.js';
import IVideoApiModel from '../../../../api/video/IVideoApiModel.js';
import container from '../../../../ModelContainer.js';
import * as api from '../../../api.js';
import { responseRecordedVideo, resolveWebVideoPath } from '../../../RecordedVideoResponse.js';

export const get: Operation = async (req, res) => {
    const videoFileApiModel = container.get<IVideoApiModel>('IVideoApiModel');

    try {
        await responseRecordedVideo(
            req,
            res,
            parseInt(req.params.videoFileId, 10),
            resolveWebVideoPath(videoFileApiModel, api.parseAudioIndex(req)),
        );
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

get.apiDoc = {
    summary: 'WebKit互換ビデオファイル',
    tags: ['videos'],
    description: 'Matroska録画または音声指定時に、映像をコピーしてMP4で取得する',
    parameters: [
        {
            $ref: '#/components/parameters/PathVideoFileId',
        },
        { $ref: '#/components/parameters/AudioIndex' },
    ],
    responses: {
        200: {
            description: 'WebKitで再生可能なビデオファイルを取得しました',
            content: {
                'video/mp4': {},
                'video/quicktime': {},
                'video/x-m4v': {},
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
