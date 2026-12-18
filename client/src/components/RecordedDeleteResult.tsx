import { Alert, Box, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import type { RecordedBulkDeleteResult } from '../core/media/recordedBulkDelete';

export function RecordedDeleteResult({ result }: { result: RecordedBulkDeleteResult | null }): ReactNode {
    if (result === null) return null;

    const fileResults = result.fileResults;
    const hasFileResults = fileResults.succeeded.length + fileResults.failed.length + fileResults.unexecuted.length > 0;
    const recordedFailures = result.failed.filter(entry => !fileResults.failed.some(file => file.item.id === entry.item.id));
    if (!hasFileResults && recordedFailures.length === 0) return null;

    return (
        <Alert severity="warning" sx={{ mt: 2, overflowWrap: 'anywhere' }}>
            {hasFileResults && (
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    ファイル削除結果: 成功 {fileResults.succeeded.length} 件 / 失敗 {fileResults.failed.length} 件 / 未実行 {fileResults.unexecuted.length} 件
                </Typography>
            )}
            {fileResults.failed.map(entry => (
                <Box key={`failed-${entry.item.id}-${entry.videoFileId}`} sx={{ mt: 0.75 }}>
                    <Typography variant="body2">
                        失敗: {entry.item.name} (録画ID {entry.item.id}) / {entry.fileName} — {entry.error}
                    </Typography>
                </Box>
            ))}
            {fileResults.unexecuted.map(entry => (
                <Box key={`unexecuted-${entry.item.id}-${entry.videoFileId}`} sx={{ mt: 0.75 }}>
                    <Typography variant="body2">
                        未実行: {entry.item.name} (録画ID {entry.item.id}) / {entry.fileName}
                    </Typography>
                </Box>
            ))}
            {recordedFailures.map(entry => (
                <Box key={`record-${entry.item.id}`} sx={{ mt: 0.75 }}>
                    <Typography variant="body2">
                        録画削除失敗: {entry.item.name} (録画ID {entry.item.id}) —{' '}
                        {entry.error === 'RecordedFilesChanged' ? '録画ファイルの構成が変わりました。削除対象を確認してください。' : entry.error}
                    </Typography>
                </Box>
            ))}
        </Alert>
    );
}
