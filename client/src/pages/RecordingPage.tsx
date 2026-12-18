import CloseOutlined from '@mui/icons-material/CloseOutlined';
import DeleteOutlineOutlined from '@mui/icons-material/DeleteOutlineOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import RefreshOutlined from '@mui/icons-material/RefreshOutlined';
import SelectAllOutlined from '@mui/icons-material/SelectAllOutlined';
import StopCircleOutlined from '@mui/icons-material/StopCircleOutlined';
import {
    Box,
    Button,
    Card,
    CardContent,
    Checkbox,
    Chip,
    CircularProgress,
    Alert,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    IconButton,
    Stack,
    SvgIcon,
    Tooltip,
    Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChannelItem, RecordedId, RecordedItem } from '../../../api';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { createPath, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { ProgramThumbnail } from '../components/ProgramThumbnail';
import { RecordedItemActions } from '../components/RecordedItemActions';
import { RecordingStopDialog } from '../components/RecordingStopDialog';
import { programDialogPaper } from '../components/programDialogStyles';
import { VueCompatiblePagination } from '../components/VueCompatiblePagination';
import { parseListPage } from '../core/pagination/extendedPagination';
import { recordingListQueryOptions } from '../core/api/listQueries';
import { api } from '../core/api/queries';
import { createRecordedRelatedSearchOption } from '../core/media/recorded';
import { createRecordedBulkDeleteTargets, deleteRecordedBulkTargets, type RecordedBulkDeleteTarget } from '../core/media/recordedBulkDelete';
import { reconcileSelection } from '../core/selection';
import { useNotifications } from '../core/notifications/Notifications';
import { formatProgramDate, formatProgramTime, programDuration } from '../core/program';
import { useSettings } from '../core/storage/settings';

function BookEditOutlineIcon(): ReactNode {
    return (
        <SvgIcon>
            <path d="M6 20H11V22H6C4.89 22 4 21.11 4 20V4C4 2.9 4.89 2 6 2H18C19.11 2 20 2.9 20 4V10.3C19.78 10.42 19.57 10.56 19.39 10.74L18 12.13V4H13V12L10.5 9.75L8 12V4H6V20M22.85 13.47L21.53 12.15C21.33 11.95 21 11.95 20.81 12.15L19.83 13.13L21.87 15.17L22.85 14.19C23.05 14 23.05 13.67 22.85 13.47M13 19.96V22H15.04L21.17 15.88L19.13 13.83L13 19.96Z" />
        </SvgIcon>
    );
}

function RecordingCard({
    item,
    channel,
    editing,
    selected,
    onSelect,
    onOpen,
    onSearch,
    onStop,
    onChanged,
}: {
    item: RecordedItem;
    channel?: ChannelItem;
    editing: boolean;
    selected: boolean;
    onSelect: () => void;
    onOpen: () => void;
    onSearch: () => void;
    onStop: () => void;
    onChanged: () => void;
}): ReactNode {
    const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
    const drop = item.dropLogFile;
    const hasDropError = drop !== undefined && (drop.dropCnt > 0 || drop.errorCnt > 0 || drop.scramblingCnt > 0);
    return (
        <Card variant="outlined" sx={{ borderColor: selected ? 'primary.main' : undefined, bgcolor: selected ? 'action.selected' : undefined }}>
            <CardContent
                role="button"
                tabIndex={0}
                onClick={editing ? onSelect : onOpen}
                onKeyDown={event => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    (editing ? onSelect : onOpen)();
                }}
                sx={{
                    position: 'relative',
                    display: 'flex',
                    gap: { xs: 1.25, sm: 1.5 },
                    p: { xs: 1.25, sm: 1.5 },
                    cursor: 'pointer',
                    transition: theme => theme.transitions.create('background-color'),
                    '&:hover': { bgcolor: 'action.hover' },
                    '&:last-child': { pb: { xs: 1.25, sm: 1.5 } },
                }}
            >
                {editing && <Checkbox checked={selected} onChange={onSelect} onClick={event => event.stopPropagation()} />}
                <ProgramThumbnail
                    thumbnailId={item.thumbnails?.[0]}
                    channel={channel}
                    sx={{ width: { xs: 120, sm: 180 }, height: { xs: 67.5, sm: 101.25 }, alignSelf: 'center' }}
                />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="subtitle1" noWrap sx={{ fontWeight: 700 }} title={item.name}>
                        {item.name}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                        {channel?.name ?? item.channelId}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                        {formatProgramDate(item.startAt)} - {formatProgramTime(item.endAt)}（{programDuration(item)}分）
                    </Typography>
                    {drop !== undefined && (
                        <Typography variant="body2" color={hasDropError ? 'error' : 'text.secondary'} sx={{ mt: 0.5 }}>
                            drop: {drop.dropCnt} / error: {drop.errorCnt} / scrambling: {drop.scramblingCnt}
                        </Typography>
                    )}
                    {item.description !== undefined && (
                        <Typography variant="body2" sx={{ mt: 0.75, pr: { xs: 12, sm: 7 } }} noWrap title={item.description}>
                            {item.description}
                        </Typography>
                    )}
                </Box>
                <Stack
                    direction={{ xs: 'row', sm: 'column' }}
                    spacing={{ xs: 0.25, sm: 0.1 }}
                    sx={{
                        position: 'absolute',
                        // Match the original desktop card placement: the status sits beside the
                        // title block, with the action button immediately below it.
                        top: { xs: 'auto', sm: '16px' },
                        right: { xs: 0.75, sm: 8 },
                        bottom: { xs: 0.75, sm: 'auto' },
                        alignItems: 'center',
                        transform: 'none',
                    }}
                >
                    <Chip size="small" color="error" label="録画中" />
                    {!editing && (
                        <Tooltip title="録画操作">
                            <IconButton
                                size="small"
                                aria-label={`${item.name}の操作メニュー`}
                                aria-haspopup="menu"
                                onClick={event => {
                                    event.stopPropagation();
                                    setMenuAnchor(event.currentTarget);
                                }}
                                onKeyDown={event => event.stopPropagation()}
                            >
                                <BookEditOutlineIcon />
                            </IconButton>
                        </Tooltip>
                    )}
                </Stack>
            </CardContent>
            <RecordedItemActions
                item={item}
                anchorEl={menuAnchor}
                onClose={() => setMenuAnchor(null)}
                onSearch={onSearch}
                onEncode={() => undefined}
                onStop={onStop}
                onChanged={onChanged}
            />
        </Card>
    );
}

export function RecordingPage(): ReactNode {
    const location = useLocation();
    const settings = useSettings();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const page = parseListPage(params.get('page'));
    const requestedUserId = params.get('userId');
    const userId = requestedUserId === null || requestedUserId === 'master' ? undefined : Number(requestedUserId);
    const scopedUserId = userId !== undefined && Number.isSafeInteger(userId) && userId > 0 ? userId : undefined;
    const [editing, setEditing] = useState(false);
    const [selected, setSelected] = useState<Set<RecordedId>>(new Set());
    const [deleteTargets, setDeleteTargets] = useState<RecordedBulkDeleteTarget[] | null>(null);
    const deleteBusy = useRef(false);
    const [stopTargets, setStopTargets] = useState<RecordedItem[]>([]);
    const queryClient = useQueryClient();
    const { notify } = useNotifications();
    const channels = useQuery({ queryKey: ['channels'], queryFn: api.getChannels, staleTime: 60_000 });
    const recording = useQuery(
        recordingListQueryOptions({
            page,
            userId: scopedUserId,
            isHalfWidth: settings.isHalfWidthDisplayed,
            pageSize: settings.recordingLength,
        }),
    );
    const recordingDropStatus = useQuery({
        queryKey: ['recording-drop-status'],
        queryFn: api.getRecordingDropStatus,
        enabled: (recording.data?.records.length ?? 0) > 0,
        refetchInterval: 5_000,
        refetchIntervalInBackground: false,
        retry: false,
    });
    const pageCount = Math.max(1, Math.ceil((recording.data?.total ?? 0) / settings.recordingLength));
    const liveDropLogFileByRecordedId = useMemo(() => new Map((recordingDropStatus.data ?? []).map(status => [status.recordedId, status.dropLogFile])), [recordingDropStatus.data]);
    const selectedWithFiles = (recording.data?.records ?? []).filter(item => selected.has(item.id) && (item.videoFiles?.length ?? 0) > 0);
    useEffect(() => {
        setEditing(false);
        setSelected(new Set());
    }, [page]);
    useEffect(() => {
        if (recording.data === undefined) return;
        const visibleIds = new Set(recording.data.records.map(item => item.id));
        setSelected(current => reconcileSelection(current, visibleIds));
        setStopTargets(current => {
            const next = current.filter(item => visibleIds.has(item.id));
            return next.length === current.length ? current : next;
        });
    }, [recording.data]);
    useEffect(() => {
        if (selected.size === 0) setDeleteTargets(null);
    }, [selected.size]);
    useEffect(() => {
        if (recording.isSuccess && page > pageCount) {
            setParams(
                current => {
                    const next = new URLSearchParams(current);
                    if (pageCount === 1) next.delete('page');
                    else next.set('page', String(pageCount));
                    return next;
                },
                { replace: true },
            );
        }
    }, [page, pageCount, recording.isSuccess, setParams]);

    const remove = useMutation({
        mutationFn: (targets: RecordedBulkDeleteTarget[]) => deleteRecordedBulkTargets(targets, api.deleteRecorded, api.deleteVideo),
        onSuccess: result => {
            setDeleteTargets(null);
            const remaining = new Set(selected);
            for (const id of result.succeeded) remaining.delete(id);
            setSelected(remaining);
            setEditing(remaining.size > 0);
            if (result.succeeded.length > 0) notify(`${result.succeeded.length}件の録画を削除しました`, 'success');
            if (result.failed.length > 0) {
                const detail = result.failed
                    .slice(0, 3)
                    .map(entry => `${entry.item.name}: ${entry.error === 'RecordedFilesChanged' ? '録画ファイルの構成が変わりました。削除対象を確認してください。' : entry.error}`)
                    .join(' / ');
                notify(`${result.failed.length}件を削除できませんでした: ${detail}`, 'error');
            }
        },
        onError: error => {
            notify(`録画の削除に失敗しました: ${error.message}`, 'error');
        },
        onSettled: async () => {
            deleteBusy.current = false;
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['recording'] }),
                queryClient.invalidateQueries({ queryKey: ['recorded'] }),
                queryClient.invalidateQueries({ queryKey: ['recorded-options'] }),
                queryClient.invalidateQueries({ queryKey: ['reserves'] }),
                queryClient.invalidateQueries({ queryKey: ['reserve-lists'] }),
            ]);
        },
    });
    const stop = useMutation({
        mutationFn: async (ids: RecordedId[]) => {
            const results = await Promise.allSettled(ids.map(id => api.stopRecording(id)));
            return {
                succeeded: ids.filter((_id, index) => results[index].status === 'fulfilled'),
                failed: ids
                    .map((id, index) => ({ id, result: results[index] }))
                    .filter((entry): entry is { id: RecordedId; result: PromiseRejectedResult } => entry.result.status === 'rejected'),
            };
        },
        onSuccess: async result => {
            setStopTargets([]);
            setSelected(new Set(result.failed.map(entry => entry.id)));
            setEditing(result.failed.length > 0);
            if (result.succeeded.length > 0) notify(`${result.succeeded.length}件の録画を停止しました。録画済みの部分は保存されます`, 'success');
            if (result.failed.length > 0) {
                const detail = result.failed
                    .slice(0, 3)
                    .map(entry => `ID ${entry.id}: ${entry.result.reason instanceof Error ? entry.result.reason.message : String(entry.result.reason)}`)
                    .join(' / ');
                notify(`${result.failed.length}件を停止できませんでした: ${detail}`, 'error');
            }
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['recording'] }),
                queryClient.invalidateQueries({ queryKey: ['recorded'] }),
                queryClient.invalidateQueries({ queryKey: ['reserves'] }),
                queryClient.invalidateQueries({ queryKey: ['reserve-lists'] }),
            ]);
        },
        onError: async error => {
            notify(`録画の停止に失敗しました: ${error.message}`, 'error');
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['recording'] }),
                queryClient.invalidateQueries({ queryKey: ['recorded'] }),
                queryClient.invalidateQueries({ queryKey: ['reserves'] }),
                queryClient.invalidateQueries({ queryKey: ['reserve-lists'] }),
            ]);
        },
    });
    const toggle = (id: RecordedId): void =>
        setSelected(current => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    const openDeleteConfirmation = (): void => {
        if (remove.isPending) return;
        const targets = createRecordedBulkDeleteTargets(selectedWithFiles, 'all', []);
        setDeleteTargets(targets.length > 0 ? targets : null);
    };
    const confirmDelete = (): void => {
        if (deleteBusy.current || remove.isPending || deleteTargets === null) return;
        const visibleIds = new Set((recording.data?.records ?? []).map(item => item.id));
        if (deleteTargets.some(target => !visibleIds.has(target.item.id))) {
            setDeleteTargets(null);
            setSelected(current => reconcileSelection(current, visibleIds));
            notify('録画中の一覧が更新されました。削除対象を再選択して確認してください。', 'error');
            void queryClient.invalidateQueries({ queryKey: ['recording'] });
            return;
        }
        deleteBusy.current = true;
        remove.mutate(deleteTargets);
    };
    const selectAll = (): void => {
        const items = recording.data?.records ?? [];
        setSelected(current => (items.length > 0 && items.every(item => current.has(item.id)) ? new Set() : new Set(items.map(item => item.id))));
    };
    const isAllSelected = (recording.data?.records.length ?? 0) > 0 && (recording.data?.records.every(item => selected.has(item.id)) ?? false);
    const selectAllLabel = isAllSelected ? 'すべて解除' : 'すべて選択';
    const deleteFileCount = deleteTargets?.reduce((count, target) => count + target.videoFileIds.length, 0) ?? 0;
    const openRelatedRecorded = (item: RecordedItem): void => {
        const option = createRecordedRelatedSearchOption(item);
        const query = option.ruleId === undefined ? `keyword=${encodeURIComponent(option.keyword ?? '')}` : `ruleId=${option.ruleId.toString(10)}`;
        void navigate(`/recorded?${query}`);
    };

    return (
        <>
            <PageHeader
                title={editing ? `${selected.size}件選択` : '録画中'}
                actions={
                    <Stack direction="row" spacing={0.5}>
                        {editing ? (
                            <>
                                <Tooltip title={selectAllLabel}>
                                    <IconButton aria-label={selectAllLabel} onClick={selectAll} sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                                        <SelectAllOutlined />
                                    </IconButton>
                                </Tooltip>
                                <Button onClick={selectAll} sx={{ display: { xs: 'none', sm: 'inline-flex' } }}>
                                    {selectAllLabel}
                                </Button>
                                <Tooltip title="録画停止">
                                    <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                                        <IconButton
                                            aria-label="録画停止"
                                            data-page-header-accent="warning"
                                            disabled={selected.size === 0}
                                            onClick={() => setStopTargets(recording.data?.records.filter(item => selected.has(item.id)) ?? [])}
                                        >
                                            <StopCircleOutlined />
                                        </IconButton>
                                    </Box>
                                </Tooltip>
                                <Button
                                    data-page-header-accent="warning"
                                    startIcon={<StopCircleOutlined />}
                                    disabled={selected.size === 0}
                                    onClick={() => setStopTargets(recording.data?.records.filter(item => selected.has(item.id)) ?? [])}
                                    sx={{ display: { xs: 'none', sm: 'inline-flex' } }}
                                >
                                    録画停止
                                </Button>
                                <Tooltip title="削除">
                                    <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                                        <IconButton
                                            aria-label="削除"
                                            data-page-header-accent="error"
                                            disabled={selectedWithFiles.length === 0 || remove.isPending}
                                            onClick={openDeleteConfirmation}
                                        >
                                            <DeleteOutlineOutlined />
                                        </IconButton>
                                    </Box>
                                </Tooltip>
                                <Button
                                    data-page-header-accent="error"
                                    startIcon={<DeleteOutlineOutlined />}
                                    disabled={selectedWithFiles.length === 0 || remove.isPending}
                                    onClick={openDeleteConfirmation}
                                    sx={{ display: { xs: 'none', sm: 'inline-flex' } }}
                                >
                                    削除
                                </Button>
                                <Tooltip title="選択を終了">
                                    <IconButton
                                        aria-label="選択を終了"
                                        onClick={() => {
                                            setEditing(false);
                                            setSelected(new Set());
                                        }}
                                        sx={{ display: { xs: 'inline-flex', sm: 'none' } }}
                                    >
                                        <CloseOutlined />
                                    </IconButton>
                                </Tooltip>
                                <Button
                                    onClick={() => {
                                        setEditing(false);
                                        setSelected(new Set());
                                    }}
                                    sx={{ display: { xs: 'none', sm: 'inline-flex' } }}
                                >
                                    終了
                                </Button>
                            </>
                        ) : (
                            <IconButton aria-label="選択" onClick={() => setEditing(true)}>
                                <EditOutlined />
                            </IconButton>
                        )}
                        <IconButton
                            aria-label="更新"
                            onClick={() =>
                                void Promise.all([queryClient.invalidateQueries({ queryKey: ['recording'] }), queryClient.invalidateQueries({ queryKey: ['channels'] })])
                            }
                        >
                            <RefreshOutlined />
                        </IconButton>
                    </Stack>
                }
            />
            <Box sx={{ width: 'min(1050px, 100%)', mx: 'auto', p: { xs: 1.5, md: 3 } }}>
                {recording.isError && (
                    <Alert severity={recording.data === undefined ? 'error' : 'warning'} action={<Button onClick={() => void recording.refetch()}>再試行</Button>}>
                        {recording.data === undefined ? '録画中情報を取得できませんでした。' : '録画中情報を更新できなかったため、取得済みの一覧を表示しています。'}
                    </Alert>
                )}
                {recording.isPending ? (
                    <Box sx={{ minHeight: 300, display: 'grid', placeItems: 'center' }}>
                        <CircularProgress />
                    </Box>
                ) : recording.data === undefined ? null : recording.data.records.length === 0 ? (
                    <Typography color="text.secondary" sx={{ py: 7, textAlign: 'center' }}>
                        録画中の番組はありません
                    </Typography>
                ) : (
                    <Stack spacing={1.25}>
                        {channels.isError && (
                            <Alert
                                severity="warning"
                                action={
                                    <Button color="inherit" size="small" onClick={() => void channels.refetch()}>
                                        再試行
                                    </Button>
                                }
                            >
                                放送局情報を取得できませんでした。
                            </Alert>
                        )}
                        {recording.data.records.map(item => {
                            const liveDropLogFile = liveDropLogFileByRecordedId.get(item.id);
                            const displayedItem = liveDropLogFile === undefined ? item : { ...item, dropLogFile: liveDropLogFile };
                            return (
                                <RecordingCard
                                    key={item.id}
                                    item={displayedItem}
                                    channel={channels.data?.find(channel => channel.id === item.channelId)}
                                    editing={editing}
                                    selected={selected.has(item.id)}
                                    onSelect={() => toggle(item.id)}
                                    onOpen={() => navigate(`/recorded/detail/${item.id}`, { state: { appBack: createPath(location) } })}
                                    onSearch={() => openRelatedRecorded(item)}
                                    onStop={() => setStopTargets([item])}
                                    onChanged={() => void queryClient.invalidateQueries({ queryKey: ['recording'] })}
                                />
                            );
                        })}
                        {pageCount > 1 && (
                            <VueCompatiblePagination
                                count={pageCount}
                                page={page}
                                onChange={(_event, value) =>
                                    setParams(current => {
                                        const next = new URLSearchParams(current);
                                        if (value === 1) next.delete('page');
                                        else next.set('page', String(value));
                                        return next;
                                    })
                                }
                                sx={{ alignSelf: 'center', pt: 2 }}
                            />
                        )}
                    </Stack>
                )}
            </Box>
            <Dialog
                open={deleteTargets !== null}
                onClose={() => {
                    if (remove.isPending) return;
                    setDeleteTargets(null);
                }}
                fullWidth
                maxWidth="sm"
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle>録画中のファイルを削除しますか？</DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography variant="body2">
                        選択した番組のうち{deleteTargets?.length ?? 0}件の録画を停止し、動画ファイル{deleteFileCount}件を削除します。
                        {deleteTargets !== null && selected.size > deleteTargets.length && '動画ファイルがない番組は削除せず、選択を残します。'}
                    </Typography>
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" disabled={remove.isPending} onClick={() => setDeleteTargets(null)}>
                        キャンセル
                    </Button>
                    <Button color="error" variant="contained" disabled={remove.isPending || deleteTargets === null} onClick={confirmDelete}>
                        削除
                    </Button>
                </DialogActions>
            </Dialog>
            <RecordingStopDialog items={stopTargets} pending={stop.isPending} onClose={() => setStopTargets([])} onConfirm={() => stop.mutate(stopTargets.map(item => item.id))} />
        </>
    );
}
