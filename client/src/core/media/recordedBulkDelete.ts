import type { RecordedItem } from '../../../../api';

export type RecordedBulkDeleteOption = 'all' | 'original' | 'encoded' | 'names';

export interface RecordedBulkDeleteTarget {
    item: RecordedItem;
    deleteRecording: boolean;
    videoFileIds: number[];
}

export interface RecordedDeleteFileResult {
    item: RecordedItem;
    videoFileId: number;
    fileName: string;
}

export interface RecordedDeleteFileResults {
    succeeded: RecordedDeleteFileResult[];
    failed: (RecordedDeleteFileResult & { error: string })[];
    unexecuted: RecordedDeleteFileResult[];
}

export interface RecordedBulkDeleteResult {
    succeeded: number[];
    failed: { item: RecordedItem; error: string }[];
    fileResults: RecordedDeleteFileResults;
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

interface RecordedBulkDeleteTargetResult extends RecordedDeleteFileResults {
    recordingError?: string;
}

export function getRecordedDeleteFileNames(items: RecordedItem[]): { name: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const item of items) {
        for (const file of item.videoFiles ?? []) counts.set(file.name, (counts.get(file.name) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count }));
}

export function createRecordedBulkDeleteTargets(items: RecordedItem[], option: RecordedBulkDeleteOption, names: string[]): RecordedBulkDeleteTarget[] {
    const selectedNames = new Set(names);
    if (option === 'names' && selectedNames.size === 0) return [];
    return items
        .map(item => ({
            item,
            deleteRecording: option === 'all',
            videoFileIds: (item.videoFiles ?? [])
                .filter(file => option === 'all' || (option === 'names' ? selectedNames.has(file.name) : file.type === (option === 'original' ? 'ts' : 'encoded')))
                .map(file => file.id),
        }))
        .filter(target => target.deleteRecording || target.videoFileIds.length > 0);
}

export async function deleteRecordedBulkTargets(
    targets: RecordedBulkDeleteTarget[],
    deleteRecording: (id: number, expectedVideoFileIds: readonly number[]) => Promise<void>,
    deleteVideo: (id: number) => Promise<void>,
): Promise<RecordedBulkDeleteResult> {
    const perTargetResults = await Promise.all(
        targets.map(async (target): Promise<RecordedBulkDeleteTargetResult> => {
            const result: RecordedBulkDeleteTargetResult = { succeeded: [], failed: [], unexecuted: [] };
            if (target.deleteRecording) {
                try {
                    await deleteRecording(target.item.id, target.videoFileIds);
                } catch (error) {
                    result.recordingError = getErrorMessage(error);
                }
                return result;
            }

            const filesById = new Map(target.item.videoFiles?.map(file => [file.id, file]));
            const selectedFiles = target.videoFileIds.map(videoFileId => {
                const file = filesById.get(videoFileId);
                const fileName = file?.filename && file.filename !== file.name ? `${file.name}（${file.filename}）` : (file?.name ?? `ファイルID ${videoFileId}`);
                return { item: target.item, videoFileId, fileName };
            });
            for (const [index, file] of selectedFiles.entries()) {
                try {
                    await deleteVideo(file.videoFileId);
                    result.succeeded.push(file);
                } catch (error) {
                    result.failed.push({ ...file, error: getErrorMessage(error) });
                    result.unexecuted = selectedFiles.slice(index + 1);
                    break;
                }
            }
            return result;
        }),
    );

    const succeeded: number[] = [];
    const failed: RecordedBulkDeleteResult['failed'] = [];
    perTargetResults.forEach((result, index) => {
        const item = targets[index].item;
        const error = result.recordingError ?? result.failed[0]?.error;
        if (error === undefined) succeeded.push(item.id);
        else failed.push({ item, error });
    });

    return {
        succeeded,
        failed,
        fileResults: {
            succeeded: perTargetResults.flatMap(result => result.succeeded),
            failed: perTargetResults.flatMap(result => result.failed),
            unexecuted: perTargetResults.flatMap(result => result.unexecuted),
        },
    };
}
