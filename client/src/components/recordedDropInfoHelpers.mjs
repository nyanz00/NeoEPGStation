export function hasRecordedDropError(drop) {
    return drop.dropCnt > 0 || drop.errorCnt > 0 || drop.scramblingCnt > 0;
}

export function sumRecordedVideoFileSize(videoFiles) {
    return videoFiles?.reduce((total, videoFile) => total + Math.max(0, videoFile.size), 0) ?? 0;
}
