import AccountCircleOutlined from '@mui/icons-material/AccountCircleOutlined';
import CalendarMonthOutlined from '@mui/icons-material/CalendarMonthOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import DeleteOutlineOutlined from '@mui/icons-material/DeleteOutlineOutlined';
import DownloadOutlined from '@mui/icons-material/DownloadOutlined';
import LockOpenOutlined from '@mui/icons-material/LockOpenOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import StopCircleOutlined from '@mui/icons-material/StopCircleOutlined';
import SubtitlesOutlined from '@mui/icons-material/SubtitlesOutlined';
import SyncOutlined from '@mui/icons-material/SyncOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import ImageOutlined from '@mui/icons-material/ImageOutlined';
import { Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Menu, MenuItem, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RecordedItem, VideoFile } from '../../../api';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type VideoAnalysisInfo } from '../core/api/queries';
import { markRecordedAnnictEpisodeWatchedKeepalive } from '../core/api/annictEpisode';
import { useNotifications } from '../core/notifications/Notifications';
import { withBasePath } from '../core/path';
import { getRecordedVideoDownloadRawURL, getRecordedVideoSchemeURL, manualEncodeUnavailableReason } from '../core/media/recorded';
import { formatBytes } from '../core/formatBytes';
import type { ActiveUserId } from '../core/storage/activeUser';
import { useSettings } from '../core/storage/settings';
import { useViewerProfile } from '../core/storage/viewerProfile';
import { deleteRecordedBulkTargets, type RecordedBulkDeleteResult, type RecordedBulkDeleteTarget } from '../core/media/recordedBulkDelete';
import { RecordedDeleteResult } from './RecordedDeleteResult';
import { UserSelector } from './UserSelector';
import { dialogSurfacePaper, programDialogClose, programDialogPaper } from './programDialogStyles';

export function RecordedItemActions({
    item,
    anchorEl,
    onClose,
    onSearch,
    onEncode,
    onThumbnail,
    onStop,
    onSubtitle,
    onChanged,
    onDeleted = onChanged,
    includeDownload = false,
    detailActionOrder = false,
}: {
    item: RecordedItem;
    anchorEl: HTMLElement | null;
    onClose: () => void;
    onSearch: () => void;
    onEncode: () => void;
    onThumbnail?: () => void;
    onStop?: () => void;
    onSubtitle?: () => void;
    onChanged?: () => void;
    onDeleted?: () => void;
    includeDownload?: boolean;
    detailActionOrder?: boolean;
}): ReactNode {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const settings = useSettings();
    const viewerProfile = useViewerProfile();
    const config = useQuery({ queryKey: ['config'], queryFn: api.getConfig, staleTime: Number.POSITIVE_INFINITY });
    const { notify } = useNotifications();
    const [userOpen, setUserOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [downloadOpen, setDownloadOpen] = useState(false);
    const [infoOpen, setInfoOpen] = useState(false);
    const [infoVideoId, setInfoVideoId] = useState<number | null>(null);
    const [selectedUserId, setSelectedUserId] = useState<ActiveUserId>(item.userId ?? null);
    const [deleteIds, setDeleteIds] = useState<Set<number>>(new Set());
    const [deleteResult, setDeleteResult] = useState<RecordedBulkDeleteResult | null>(null);
    const files = useMemo(() => item.videoFiles ?? [], [item.videoFiles]);
    const retryingFiles = (deleteResult?.fileResults.failed.length ?? 0) > 0;
    const allFilesSelected = !retryingFiles && files.length > 0 && files.every(file => deleteIds.has(file.id));
    const partialRecordingSelection = item.isRecording && deleteIds.size > 0 && !allFilesSelected;
    const info = useQuery({
        queryKey: ['video-info', infoVideoId],
        queryFn: () => api.getVideoInfo(infoVideoId!),
        enabled: infoOpen && infoVideoId !== null,
        refetchInterval: query => {
            const status = query.state.data?.keyframes?.status;
            return status === 'pending' || status === 'analyzing' ? 3000 : false;
        },
    });
    const reanalyze = useMutation({
        mutationFn: (videoId: number) => api.getVideoInfo(videoId, true),
        onSuccess: (data, videoId) => queryClient.setQueryData(['video-info', videoId], data),
        onError: error => notify(`再解析に失敗しました: ${error.message}`, 'error'),
    });
    const annictEpisodeKey = ['recorded-annict-episode', item.id, viewerProfile.profileId] as const;
    const annictEpisode = useQuery({
        queryKey: annictEpisodeKey,
        queryFn: () => api.getRecordedAnnictEpisode(item.id),
        enabled: includeDownload && settings.annictAutoWatchOnDownload,
        retry: false,
    });

    useEffect(() => setSelectedUserId(item.userId ?? null), [item.userId]);
    useEffect(() => {
        if (!deleteOpen) return;
        const availableIds = new Set(files.map(file => file.id));
        setDeleteIds(current => new Set([...current].filter(id => availableIds.has(id))));
    }, [deleteOpen, files]);

    const openDeleteDialog = (): void => {
        setDeleteIds(new Set(settings.deleteRecordedDefaultValue ? files.map(file => file.id) : []));
        setDeleteResult(null);
        setDeleteOpen(true);
    };

    const refreshListAndFilters = () => Promise.all([queryClient.invalidateQueries({ queryKey: ['recorded'] }), queryClient.invalidateQueries({ queryKey: ['recorded-options'] })]);

    const protect = useMutation({
        mutationFn: () => (item.isProtected ? api.unprotectRecorded(item.id) : api.protectRecorded(item.id)),
        onSuccess: async () => {
            notify(item.isProtected ? '保護を解除しました。' : '録画を保護しました。', 'success');
            onChanged?.();
            await queryClient.invalidateQueries({ queryKey: ['recorded'] });
        },
        onError: error => notify(`保護状態を変更できません: ${error.message}`, 'error'),
    });
    const updateUser = useMutation({
        mutationFn: (userId: number) => api.updateRecordedUser(item.id, userId),
        onSuccess: async () => {
            setUserOpen(false);
            notify('ユーザーを変更しました。', 'success');
            onChanged?.();
            await refreshListAndFilters();
        },
        onError: error => notify(`ユーザーを変更できません: ${error.message}`, 'error'),
    });
    const deleteFiles = useMutation({
        mutationFn: (target: RecordedBulkDeleteTarget) => deleteRecordedBulkTargets([target], api.deleteRecorded, api.deleteVideo),
        onSuccess: async (result, target) => {
            const succeeded = result.succeeded.includes(target.item.id);
            if (succeeded) {
                setDeleteOpen(false);
                notify(`${item.name} を削除しました。`, 'success');
                if (target.deleteRecording) onDeleted?.();
                else onChanged?.();
            } else {
                setDeleteResult(result);
                if (result.fileResults.failed.length > 0 || result.fileResults.unexecuted.length > 0) {
                    setDeleteIds(new Set([...result.fileResults.failed, ...result.fileResults.unexecuted].map(entry => entry.videoFileId)));
                }
                onChanged?.();
            }
            await refreshListAndFilters();
        },
        onError: async error => {
            notify(error.message === 'RecordedFilesChanged' ? '録画ファイルの構成が変わりました。削除対象を確認してください。' : `削除に失敗しました: ${error.message}`, 'error');
            onChanged?.();
            await refreshListAndFilters();
        },
    });
    const closeThen = (action: () => void): void => {
        onClose();
        action();
    };
    const download = (video: VideoFile, playlist: boolean): void => {
        if (settings.annictAutoWatchOnDownload && annictEpisode.data?.state === 'matched' && annictEpisode.data.writeConfigured && !annictEpisode.data.watched) {
            void markRecordedAnnictEpisodeWatchedKeepalive(item.id)
                .then(result => {
                    queryClient.setQueryData(annictEpisodeKey, result);
                    notify('download開始時にAnnictへ「見た」を記録しました。', 'success');
                })
                .catch(error => {
                    notify(`Annictへ自動記録できませんでした。downloadは継続します: ${error instanceof Error ? error.message : String(error)}`, 'warning');
                });
        }
        if (playlist) {
            window.location.href = withBasePath(`/api/videos/${video.id}/playlist`);
            return;
        }
        const schemeURL = config.data === undefined ? null : getRecordedVideoSchemeURL(video, config.data, settings, 'download');
        window.location.href = schemeURL ?? getRecordedVideoDownloadRawURL(video.id);
    };

    return (
        <>
            <Menu anchorEl={anchorEl} open={anchorEl !== null} onClose={onClose} disableScrollLock>
                {includeDownload && (
                    <MenuItem onClick={() => closeThen(() => setDownloadOpen(true))}>
                        <DownloadOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        download
                    </MenuItem>
                )}
                {item.ruleId !== undefined && (
                    <MenuItem onClick={() => closeThen(() => void navigate(`/search?ruleId=${item.ruleId}`))}>
                        <CalendarMonthOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        rule
                    </MenuItem>
                )}
                <MenuItem onClick={() => closeThen(onSearch)}>
                    <SearchOutlined fontSize="small" sx={{ mr: 1.5 }} />
                    search
                </MenuItem>
                <MenuItem onClick={() => closeThen(() => setUserOpen(true))}>
                    <AccountCircleOutlined fontSize="small" sx={{ mr: 1.5 }} />
                    user
                </MenuItem>
                {config.data !== undefined && manualEncodeUnavailableReason(item.isRecording, config.data.encode) === undefined && (
                    <MenuItem onClick={() => closeThen(onEncode)}>
                        <SyncOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        encode
                    </MenuItem>
                )}
                {detailActionOrder && onThumbnail !== undefined && (
                    <MenuItem onClick={() => closeThen(onThumbnail)}>
                        <ImageOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        thumbnail
                    </MenuItem>
                )}
                {detailActionOrder && config.data?.developerMode === true && onSubtitle !== undefined && (
                    <MenuItem onClick={() => closeThen(onSubtitle)}>
                        <SubtitlesOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        subtitle
                    </MenuItem>
                )}
                {!item.isRecording && files.length > 0 && (
                    <MenuItem
                        onClick={() =>
                            closeThen(() => {
                                setInfoVideoId(files[0].id);
                                setInfoOpen(true);
                            })
                        }
                    >
                        <InfoOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        Info
                    </MenuItem>
                )}
                {(item.isRecording || item.isEncoding) && onStop !== undefined && (
                    <MenuItem onClick={() => closeThen(onStop)}>
                        <StopCircleOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        stop
                    </MenuItem>
                )}
                <MenuItem onClick={() => closeThen(() => protect.mutate())}>
                    {item.isProtected ? <LockOpenOutlined fontSize="small" sx={{ mr: 1.5 }} /> : <LockOutlined fontSize="small" sx={{ mr: 1.5 }} />}
                    {item.isProtected ? 'unprotect' : 'protect'}
                </MenuItem>
                {!detailActionOrder && config.data?.developerMode === true && onSubtitle !== undefined && (
                    <MenuItem onClick={() => closeThen(onSubtitle)}>
                        <SubtitlesOutlined fontSize="small" sx={{ mr: 1.5 }} />
                        subtitle
                    </MenuItem>
                )}
                <MenuItem onClick={() => closeThen(openDeleteDialog)}>
                    <DeleteOutlineOutlined fontSize="small" sx={{ mr: 1.5 }} />
                    delete
                </MenuItem>
            </Menu>

            <Dialog
                open={userOpen}
                onClose={() => !updateUser.isPending && setUserOpen(false)}
                fullWidth
                maxWidth="xs"
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle sx={{ position: 'relative' }}>
                    ユーザー変更
                    <IconButton aria-label="閉じる" disabled={updateUser.isPending} onClick={() => setUserOpen(false)} sx={programDialogClose}>
                        <CloseOutlined />
                    </IconButton>
                </DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography variant="body2" sx={{ mb: 2 }}>
                        {item.name} のユーザーを変更
                    </Typography>
                    <UserSelector value={selectedUserId} onChange={setSelectedUserId} includeMaster={false} />
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" disabled={updateUser.isPending} onClick={() => setUserOpen(false)}>
                        キャンセル
                    </Button>
                    <Button
                        variant="contained"
                        disabled={typeof selectedUserId !== 'number' || updateUser.isPending}
                        onClick={() => typeof selectedUserId === 'number' && updateUser.mutate(selectedUserId)}
                    >
                        変更
                    </Button>
                </DialogActions>
            </Dialog>

            <Dialog
                open={deleteOpen}
                onClose={() => !deleteFiles.isPending && setDeleteOpen(false)}
                fullWidth
                maxWidth="xs"
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle>録画を削除</DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography variant="body2" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
                        {item.name} から削除するファイルを選択してください。
                    </Typography>
                    <Stack>
                        {files.map(file => (
                            <Box key={file.id} component="label" sx={{ display: 'flex', alignItems: 'center', minHeight: 44, overflowWrap: 'anywhere' }}>
                                <Checkbox
                                    checked={deleteIds.has(file.id)}
                                    disabled={deleteFiles.isPending}
                                    onChange={() =>
                                        setDeleteIds(current => {
                                            const next = new Set(current);
                                            if (next.has(file.id)) next.delete(file.id);
                                            else next.add(file.id);
                                            return next;
                                        })
                                    }
                                />
                                {file.name} ({formatBytes(file.size)})
                            </Box>
                        ))}
                    </Stack>
                    {partialRecordingSelection && <Typography variant="body2">個別にファイルを削除するには先に録画を停止してください。</Typography>}
                    {deleteResult !== null && <RecordedDeleteResult result={deleteResult} />}
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" disabled={deleteFiles.isPending} onClick={() => setDeleteOpen(false)}>
                        キャンセル
                    </Button>
                    <Button
                        color="error"
                        variant="contained"
                        disabled={deleteIds.size === 0 || partialRecordingSelection || deleteFiles.isPending}
                        onClick={() => deleteFiles.mutate({ item, deleteRecording: allFilesSelected, videoFileIds: [...deleteIds] })}
                    >
                        削除
                    </Button>
                </DialogActions>
            </Dialog>

            <Dialog
                open={downloadOpen}
                onClose={() => setDownloadOpen(false)}
                fullWidth
                maxWidth="sm"
                slotProps={{
                    paper: {
                        sx: theme => ({
                            ...dialogSurfacePaper(theme),
                            width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' },
                            m: { xs: 1.5, sm: 4 },
                            maxHeight: 'calc(100dvh - 24px)',
                        }),
                    },
                }}
            >
                <DialogTitle sx={{ position: 'relative', pr: 7, fontSize: { xs: '1.15rem', sm: '1.25rem' }, overflowWrap: 'anywhere' }}>
                    {item.name}
                    <IconButton aria-label="閉じる" onClick={() => setDownloadOpen(false)} sx={programDialogClose}>
                        <CloseOutlined />
                    </IconButton>
                </DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2 }}>
                    <Typography sx={{ mb: 1, fontWeight: 600 }}>video files</Typography>
                    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ alignItems: 'flex-start', flexWrap: { sm: 'wrap' }, mb: 2 }}>
                        {files.map(file => (
                            <Button
                                key={file.id}
                                variant="contained"
                                onClick={() => download(file, false)}
                                sx={{ width: 'fit-content', maxWidth: '100%', minWidth: 0, justifyContent: 'flex-start', textAlign: 'left', overflowWrap: 'anywhere' }}
                            >
                                {file.name} ({formatBytes(file.size)})
                            </Button>
                        ))}
                    </Stack>
                    <Typography sx={{ mb: 1, fontWeight: 600 }}>play lists</Typography>
                    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ alignItems: 'flex-start', flexWrap: { sm: 'wrap' } }}>
                        {files.map(file => (
                            <Button key={file.id} variant="contained" onClick={() => download(file, true)} sx={{ width: 'fit-content', maxWidth: '100%', minWidth: 0 }}>
                                {file.name}
                            </Button>
                        ))}
                    </Stack>
                </DialogContent>
                <DialogActions sx={{ borderTop: 1, borderColor: 'divider', px: { xs: 2, sm: 3 }, py: 1.5 }}>
                    <Button onClick={() => setDownloadOpen(false)}>閉じる</Button>
                </DialogActions>
            </Dialog>

            <Dialog
                open={infoOpen}
                onClose={() => setInfoOpen(false)}
                fullWidth
                maxWidth="md"
                slotProps={{
                    paper: {
                        sx: theme => ({
                            ...programDialogPaper(theme),
                            '& .MuiDialogTitle-root': { ...programDialogPaper(theme)['& .MuiDialogTitle-root'], py: 1.5, pr: { xs: 2, sm: 3 } },
                            '& .MuiDialogActions-root': { ...programDialogPaper(theme)['& .MuiDialogActions-root'], py: 1 },
                        }),
                    },
                }}
            >
                <DialogTitle>Info</DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2 }}>
                    {files.length > 1 && (
                        <Stack direction="row" spacing={1} sx={{ mb: 2, flexWrap: 'wrap' }}>
                            {files.map(file => (
                                <Button key={file.id} variant={infoVideoId === file.id ? 'contained' : 'outlined'} onClick={() => setInfoVideoId(file.id)}>
                                    {file.name}
                                </Button>
                            ))}
                        </Stack>
                    )}
                    {info.data !== undefined ? (
                        <>
                            {info.isError && (
                                <Typography color="error" sx={{ mb: 2 }}>
                                    Could not refresh the latest analysis information: {info.error.message}
                                </Typography>
                            )}
                            <VideoInfoView info={info.data} />
                        </>
                    ) : info.isLoading ? (
                        <Typography color="text.secondary">Loading analysis information...</Typography>
                    ) : info.isError ? (
                        <Typography color="error">Could not load analysis information: {info.error.message}</Typography>
                    ) : null}
                </DialogContent>
                <DialogActions>
                    <Button variant="contained" disabled={reanalyze.isPending || infoVideoId === null} onClick={() => infoVideoId !== null && reanalyze.mutate(infoVideoId)}>
                        Reanalyze
                    </Button>
                    <Button color="inherit" variant="outlined" onClick={() => setInfoOpen(false)}>
                        閉じる
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    );
}

function VideoInfoView({ info }: { info: VideoAnalysisInfo }): ReactNode {
    const audios = info.streams.filter(stream => stream.type === 'audio');
    const subtitles = info.streams.filter(stream => stream.type === 'subtitle');
    const ts = info.ts as Record<string, any> | null;
    const keyframes = info.keyframes;
    const rows: Array<[string, string]> = [
        ['File', info.fileName],
        ['Format', info.formatName ?? '-'],
        ['Size', formatBytes(info.size)],
        ['Duration', info.duration === null ? '-' : `${info.duration.toFixed(3)} sec`],
        ['Video', [info.videoCodec, info.videoProfile].filter(Boolean).join(' / ') || '-'],
        ['Resolution', info.width === null || info.height === null ? '-' : `${info.width} x ${info.height}`],
        ['Frame rate', info.frameRate === null ? '-' : `${info.frameRate.toFixed(3)} fps`],
        ['Pixel / HDR', [info.pixelFormat, info.bitDepth === null ? null : `${info.bitDepth} bit`, info.hdr].filter(Boolean).join(' / ') || '-'],
        ['Audio', audios.map(stream => `${stream.index}: ${stream.codec ?? '-'} ${stream.language ?? ''} ${stream.channels ?? ''}ch`).join('\n') || '-'],
        ['Subtitle', subtitles.map(stream => `${stream.index}: ${stream.codec ?? '-'} ${stream.language ?? ''} ${stream.title ?? ''}`).join('\n') || '-'],
        ['TS IDs', ts === null ? '-' : `network=${ts.networkId ?? '-'} transport=${ts.transportStreamId ?? '-'} service=${ts.serviceId ?? '-'}`],
        [
            'TS PIDs',
            ts === null ? '-' : `PMT=${ts.pmtPid ?? '-'} PCR=${ts.pcrPid ?? '-'} video=${ts.videoPid ?? '-'} audio=${ts.audioPid ?? '-'} subtitle=${ts.subtitlePid ?? '-'}`,
        ],
    ];
    const footerRows: Array<[string, string]> = [
        ['Analyzed', formatLatestAnalysisDate(info.analyzedAt, keyframes?.analyzedAt ?? null)],
        ['Status', getVideoAnalysisStatus(info)],
    ];
    return (
        <Stack spacing={2}>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(100px, 160px) 1fr', gap: 1 }}>
                {rows.map(([label, value]) => (
                    <Box key={label} sx={{ display: 'contents' }}>
                        <Typography color="text.secondary">{label}</Typography>
                        <Typography sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{value}</Typography>
                    </Box>
                ))}
            </Box>
            {keyframes !== undefined && <KeyframeIntervalInfo keyframes={keyframes} />}
            <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(100px, 160px) 1fr', gap: 1 }}>
                {footerRows.map(([label, value]) => (
                    <Box key={label} sx={{ display: 'contents' }}>
                        <Typography color="text.secondary">{label}</Typography>
                        <Typography sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{value}</Typography>
                    </Box>
                ))}
            </Box>
        </Stack>
    );
}

function formatLatestAnalysisDate(...timestamps: Array<number | null>): string {
    const latest = timestamps
        .filter((timestamp): timestamp is number => timestamp !== null && Number.isFinite(timestamp) && Number.isFinite(new Date(timestamp).getTime()))
        .reduce<number | null>((current, timestamp) => (current === null || timestamp > current ? timestamp : current), null);
    return latest === null ? '-' : new Date(latest).toLocaleString();
}

function getVideoAnalysisStatus(info: VideoAnalysisInfo): string {
    const keyframes = info.keyframes;
    const statuses: string[] = [];
    if (info.analysisError !== null) statuses.push(`Video error: ${info.analysisError}`);
    if (keyframes === undefined) {
        statuses.push('Keyframe analysis unavailable');
    } else {
        const status = {
            pending: 'Pending',
            analyzing: 'Analyzing',
            ready: keyframes.stale ? 'Stale' : 'Ready',
            unavailable: 'Unavailable',
            error: 'Error',
        }[keyframes.status];
        const details = keyframes.error !== null && (keyframes.status === 'error' || keyframes.status === 'unavailable') ? `: ${keyframes.error}` : '';
        const staleNote = keyframes.stale && keyframes.status !== 'ready' ? ' (stale results available)' : '';
        if (keyframes.status !== 'ready' || keyframes.stale) statuses.push(`Keyframe analysis ${status}${staleNote}${details}`);
    }
    return statuses.join('; ') || 'OK';
}

function KeyframeIntervalInfo({ keyframes }: { keyframes: NonNullable<VideoAnalysisInfo['keyframes']> }): ReactNode {
    const hasStats = keyframes.status === 'ready' || keyframes.stale;
    const rows: Array<[string, string]> = [];
    if (hasStats) {
        rows.push(
            ['Average interval', keyframes.averageInterval === null ? '-' : `${keyframes.averageInterval.toFixed(3)} sec`],
            ['Minimum interval', keyframes.minInterval === null ? '-' : `${keyframes.minInterval.toFixed(3)} sec`],
            ['Maximum interval', keyframes.maxInterval === null ? '-' : `${keyframes.maxInterval.toFixed(3)} sec`],
            ['Sample windows', String(keyframes.sampleWindows.length)],
            ['Sampled duration', `${keyframes.sampledDuration.toFixed(3)} sec`],
            ['Keyframes', String(keyframes.keyframeCount)],
            ['Intervals', String(keyframes.intervalCount)],
        );
    }

    return (
        <Box>
            <Typography sx={{ fontWeight: 600, mb: 1 }}>Keyframe interval (estimated)</Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(100px, 160px) 1fr', gap: 1 }}>
                {rows.map(([label, value]) => (
                    <Box key={label} sx={{ display: 'contents' }}>
                        <Typography color="text.secondary">{label}</Typography>
                        <Typography sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{value}</Typography>
                    </Box>
                ))}
            </Box>
        </Box>
    );
}
