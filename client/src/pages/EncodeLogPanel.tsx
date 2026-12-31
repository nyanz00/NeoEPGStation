import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EncodeId, EncodeLogs } from '../../../api';
import { api } from '../core/api/queries';

function mergeLogs(previous: EncodeLogs | undefined, update: EncodeLogs): EncodeLogs {
    if (update.reset || !previous) return update;
    if (!update.lines.length) return { ...update, lines: previous.lines };
    const lines = new Map(previous.lines.map(line => [line.id, line]));
    for (const line of update.lines) lines.set(line.id, line);
    return { ...update, lines: [...lines.values()].slice(-1000) };
}

export function EncodeLogPanel({ id, finished, version }: { id: EncodeId; finished: boolean; version?: number }): ReactNode {
    const queryClient = useQueryClient();
    const retryHistory = useRef(false);
    const queryKey = ['encodeLogs', id, finished];
    const logs = useQuery({
        queryKey,
        // Keep the visible console during the last refresh, even if it fails.
        initialData: () => (finished ? queryClient.getQueryData<EncodeLogs>(['encodeLogs', id, false]) : undefined),
        queryFn: async ({ signal }) => {
            const previous = queryClient.getQueryData<EncodeLogs>(queryKey);
            const since = retryHistory.current ? undefined : previous?.version;
            retryHistory.current = false;
            const update = await api.getEncodeLogs(id, since, signal);
            return mergeLogs(previous, update);
        },
        refetchOnMount: 'always',
        gcTime: 0,
    });
    // If another notification arrives during a request, catch up after it settles.
    const { data, isFetching, isError, refetch } = logs;
    useEffect(() => {
        if (!finished && !isFetching && !isError && data && version !== undefined && version > data.version) {
            void refetch();
        }
    }, [finished, isFetching, isError, data, version, refetch]);
    const container = useRef<HTMLDivElement>(null);
    const [follow, setFollow] = useState(true);
    const [copyMessage, setCopyMessage] = useState('');
    const lines = logs.data?.lines;
    useLayoutEffect(() => {
        const element = container.current;
        if (element && follow) element.scrollTop = element.scrollHeight;
    }, [lines, follow]);
    const copy = async (): Promise<void> => {
        if (!lines?.length) return;
        const text = lines.map(line => line.text).join('\n');
        try {
            if (navigator.clipboard) await navigator.clipboard.writeText(text);
            else {
                // LAN access over HTTP doesn't expose the asynchronous clipboard API.
                const field = document.createElement('textarea');
                field.style.position = 'absolute';
                field.style.opacity = '0';
                field.value = text;
                container.current?.parentElement?.append(field);
                try {
                    field.select();
                    if (!document.execCommand('copy')) throw new Error();
                } finally {
                    field.remove();
                }
            }
            setCopyMessage('コピーしました');
        } catch {
            setCopyMessage('コピーできませんでした');
        }
    };
    return (
        <>
            <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 0.75 }}>
                <Typography variant="caption" color="text.secondary" sx={{ mr: 'auto' }}>
                    {logs.data?.truncated ? '直近の' : ''}
                    {lines?.length ?? 0}行
                </Typography>
                <Typography variant="caption" role="status">
                    {copyMessage}
                </Typography>
                {!follow && (
                    <Button size="small" onClick={() => setFollow(true)}>
                        末尾へ
                    </Button>
                )}
                <Button size="small" startIcon={<ContentCopyOutlined />} onClick={() => void copy()} disabled={!lines?.length}>
                    全行コピー
                </Button>
            </Stack>
            {(logs.isError || logs.data?.warning) && (
                <Alert
                    severity="warning"
                    action={
                        <Button
                            color="inherit"
                            onClick={() => {
                                retryHistory.current = true;
                                void refetch();
                            }}
                        >
                            再試行
                        </Button>
                    }
                >
                    {logs.isError ? 'ログを取得できませんでした' : logs.data?.warning}
                </Alert>
            )}
            <Box
                ref={container}
                tabIndex={0}
                aria-label="コンソールログ"
                onScroll={({ currentTarget: element }) => setFollow(element.scrollHeight - element.scrollTop - element.clientHeight < 4)}
                sx={{
                    flex: 1,
                    minHeight: 60,
                    overflow: 'auto',
                    overscrollBehavior: 'contain',
                    bgcolor: 'action.hover',
                    borderRadius: 1,
                    p: 1.5,
                    whiteSpace: 'pre',
                    fontFamily: 'monospace',
                    fontSize: '0.8125rem',
                    lineHeight: 1.65,
                    '& .warning': { color: theme => (theme.palette.mode === 'dark' ? 'warning.light' : 'warning.dark') },
                    '& .error': { color: theme => (theme.palette.mode === 'dark' ? 'error.light' : 'error.dark') },
                }}
            >
                {logs.isPending && <CircularProgress size={22} />}
                {lines?.length === 0 && !logs.isError && (
                    <Typography variant="body2" color="text.secondary">
                        ログはまだありません
                    </Typography>
                )}
                {lines?.map(line => (
                    <div className={line.level} key={line.id}>
                        {line.text || ' '}
                    </div>
                ))}
            </Box>
        </>
    );
}
