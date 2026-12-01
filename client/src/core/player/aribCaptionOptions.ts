import Hls from 'hls.js';
import { getSubtitleFontFamily } from './subtitleFont';

function isAppleSafari(): boolean {
    const userAgent = navigator.userAgent;
    return /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && /Safari/.test(userAgent) && !/Chrome|Chromium/.test(userAgent));
}

export function createAribCaptionOptions(forceSubtitleStroke: boolean): Record<string, unknown> {
    const font = getSubtitleFontFamily();
    return {
        normalFont: font,
        gaijiFont: font,
        drcsReplacement: true,
        enableAutoInBandMetadataTextTrackDetection: isAppleSafari() || !Hls.isSupported(),
        ...(forceSubtitleStroke ? { forceStrokeColor: 'black' } : {}),
    };
}
