import ArrowDownwardOutlined from '@mui/icons-material/ArrowDownwardOutlined';
import ArrowUpwardOutlined from '@mui/icons-material/ArrowUpwardOutlined';
import CancelOutlined from '@mui/icons-material/CancelOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import DragIndicatorOutlined from '@mui/icons-material/DragIndicatorOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import RefreshOutlined from '@mui/icons-material/RefreshOutlined';
import SaveOutlined from '@mui/icons-material/SaveOutlined';
import SelectAllOutlined from '@mui/icons-material/SelectAllOutlined';
import SwapVertOutlined from '@mui/icons-material/SwapVertOutlined';
import {
    Alert,
    Box,
    Button,
    Card,
    CardContent,
    Checkbox,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    IconButton,
    LinearProgress,
    Stack,
    Tooltip,
    Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChannelItem, EncodeId, EncodeProgramItem, EncodeRecoveryItem } from '../../../api';
import { useCallback, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { programDialogPaper } from '../components/programDialogStyles';
import { cancelEncodeBatch } from '../core/media/encodeBulkCancel';
import { PageHeader } from '../components/PageHeader';
import { ProgramThumbnail } from '../components/ProgramThumbnail';
import { TruncatedNameChip } from '../components/TruncatedNameChip';
import { api } from '../core/api/queries';
import { useNotifications } from '../core/notifications/Notifications';
import { formatProgramDate, formatProgramTime, programDuration } from '../core/program';
import { useSettings } from '../core/storage/settings';
import { EncodeRecoverySection } from './EncodeRecoverySection';
import { EncodeDetailDialog } from './EncodeDetailDialog';

function EncodeBadge({ label, waiting, scheduled, mobile = false }: { label: string; waiting: boolean; scheduled: boolean; mobile?: boolean }): ReactNode {
    return (
        <TruncatedNameChip
            name={label}
            size="small"
            color={waiting ? 'default' : 'primary'}
            showOverflowTooltip={!scheduled}
            wrapLabel={mobile && scheduled}
            maxWidth={mobile ? '100%' : scheduled ? 'none' : 'min(200px, 40%)'}
            sx={{
                display: mobile ? { xs: 'inline-flex', sm: 'none' } : { xs: 'none', sm: 'inline-flex' },
                alignSelf: mobile ? 'start' : undefined,
                justifySelf: mobile ? 'start' : undefined,
                ...(mobile && scheduled ? { height: 'auto', minHeight: 24 } : {}),
            }}
        />
    );
}

function EncodeCard({
    item,
    waiting,
    editing,
    reordering,
    selected,
    dragged,
    channel,
    onOpen,
    onSelect,
    onCancel,
    onMoveUp,
    onMoveDown,
    queueIndex,
    onGrab,
}: {
    item: EncodeProgramItem;
    waiting: boolean;
    editing: boolean;
    reordering: boolean;
    selected: boolean;
    dragged: boolean;
    channel?: ChannelItem;
    onOpen: () => void;
    onSelect: () => void;
    onCancel: () => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    queueIndex: number;
    onGrab: (event: ReactPointerEvent<HTMLElement>, id: EncodeId) => void;
}): ReactNode {
    const percent = Math.min(100, Math.max(0, (item.percent ?? 0) * 100));
    const scheduled = item.scheduledAt !== undefined;
    const badgeLabel = scheduled ? (item.scheduledAtLabel ?? '開始予約') : item.mode;
    const reorderable = waiting && !scheduled;
    const controls =
        reordering && reorderable ? (
            <Stack direction={{ xs: 'row', sm: 'column' }} spacing={0.25} sx={{ alignSelf: 'center', gridColumn: 2, gridRow: 2, justifySelf: 'end' }}>
                <IconButton size="small" aria-label={`${item.recorded.name}を一つ上へ移動`} disabled={onMoveUp === undefined} onClick={onMoveUp}>
                    <ArrowUpwardOutlined />
                </IconButton>
                <IconButton size="small" aria-label={`${item.recorded.name}を一つ下へ移動`} disabled={onMoveDown === undefined} onClick={onMoveDown}>
                    <ArrowDownwardOutlined />
                </IconButton>
            </Stack>
        ) : !editing ? (
            <IconButton
                sx={{ gridColumn: 2, gridRow: 2, justifySelf: 'end' }}
                aria-label="エンコードをキャンセル"
                color="error"
                onClick={event => {
                    event.stopPropagation();
                    onCancel();
                }}
            >
                <CancelOutlined />
            </IconButton>
        ) : null;
    return (
        <Card
            variant="outlined"
            data-encode-queue-index={reordering && reorderable ? queueIndex : undefined}
            sx={{
                borderColor: selected || dragged ? 'primary.main' : undefined,
                bgcolor: selected || dragged ? 'action.selected' : undefined,
                opacity: dragged ? 0.72 : 1,
            }}
        >
            <CardContent
                sx={{
                    display: { xs: 'grid', sm: 'flex' },
                    gridTemplateColumns: editing ? 'auto 120px minmax(0, 1fr)' : '120px minmax(0, 1fr)',
                    columnGap: 1.5,
                    rowGap: { xs: 0, sm: 0.75 },
                    p: 1.5,
                    '&:last-child': { pb: 1.5 },
                    cursor: reordering ? undefined : 'pointer',
                    '&:hover': { bgcolor: editing || reordering ? undefined : 'action.hover' },
                }}
                onClick={editing ? onSelect : reordering ? undefined : onOpen}
            >
                {editing && (
                    <Checkbox
                        checked={selected}
                        onChange={onSelect}
                        onClick={event => event.stopPropagation()}
                        sx={{ gridColumn: 1, gridRow: 1, alignSelf: { xs: 'center', sm: 'stretch' } }}
                    />
                )}
                {reordering && reorderable && (
                    <Box
                        aria-label={`${item.recorded.name}をドラッグして並べ替え`}
                        onPointerDown={event => onGrab(event, item.id)}
                        sx={{
                            display: { xs: 'none', sm: 'grid' },
                            alignSelf: 'stretch',
                            placeItems: 'center',
                            color: 'text.secondary',
                            cursor: 'grab',
                            touchAction: 'none',
                            userSelect: 'none',
                            '&:active': { cursor: 'grabbing' },
                        }}
                    >
                        <DragIndicatorOutlined />
                    </Box>
                )}
                <Box
                    sx={{
                        display: { xs: 'grid', sm: 'contents' },
                        gridTemplateRows: 'minmax(min-content, 1fr) auto minmax(0, 1fr)',
                        gap: 1,
                        alignSelf: 'stretch',
                        alignItems: 'start',
                        gridColumn: editing ? 2 : 1,
                        gridRow: editing ? '1' : '1 / 3',
                        minWidth: 0,
                    }}
                >
                    <EncodeBadge label={badgeLabel} waiting={waiting} scheduled={scheduled} mobile />
                    <ProgramThumbnail
                        thumbnailId={item.recorded.thumbnails?.[0]}
                        channel={channel}
                        sx={{ width: { xs: 120, sm: 200 }, height: { xs: 67.5, sm: 112.5 }, aspectRatio: '16 / 9', alignSelf: 'center', gridRow: 2 }}
                    />
                </Box>
                <Box sx={{ display: { xs: 'contents', sm: 'block' }, flex: 1, minWidth: 0 }}>
                    <Box sx={{ gridColumn: editing ? 3 : 2, gridRow: 1, minWidth: 0 }}>
                        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                            <Typography
                                component={editing || reordering ? 'div' : 'button'}
                                aria-label={editing || reordering ? undefined : `${item.recorded.name}のエンコード詳細`}
                                variant="subtitle1"
                                sx={{
                                    p: 0,
                                    border: 0,
                                    background: 'none',
                                    textAlign: 'left',
                                    color: 'inherit',
                                    cursor: 'inherit',
                                    flex: 1,
                                    minWidth: 0,
                                    fontWeight: 700,
                                    display: { xs: '-webkit-box', sm: 'block' },
                                    WebkitLineClamp: { xs: 2, sm: 'unset' },
                                    WebkitBoxOrient: 'vertical',
                                    overflow: { xs: 'hidden', sm: 'visible' },
                                    overflowWrap: 'anywhere',
                                }}
                                title={item.recorded.name}
                            >
                                {item.recorded.name}
                            </Typography>
                            <EncodeBadge label={badgeLabel} waiting={waiting} scheduled={scheduled} />
                        </Stack>
                        <Typography variant="body2" color="text.secondary">
                            {channel?.name ?? item.recorded.channelId}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                            {formatProgramDate(item.recorded.startAt)} - {formatProgramTime(item.recorded.endAt)}（{programDuration(item.recorded)}分）
                        </Typography>
                    </Box>
                    {!waiting && (
                        <Box sx={{ mt: { xs: 0, sm: 1 }, minWidth: 0, gridColumn: '1 / -1', gridRow: editing ? 2 : 3 }}>
                            <Stack direction="row" sx={{ mb: 0.35, justifyContent: 'space-between' }}>
                                <Typography variant="body2">Encoding</Typography>
                                <Typography variant="body2">{Math.floor(percent)}%</Typography>
                            </Stack>
                            <LinearProgress variant={item.percent === undefined ? 'indeterminate' : 'determinate'} value={percent} sx={{ height: 8, borderRadius: 1 }} />
                            {item.log !== undefined && (
                                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }} noWrap title={item.log}>
                                    {item.log}
                                </Typography>
                            )}
                        </Box>
                    )}
                </Box>
                {controls}
            </CardContent>
        </Card>
    );
}

interface QueueDrag {
    id: EncodeId;
    handle: HTMLElement;
    pointerId: number;
    x: number;
    y: number;
}

function useQueueDrag(moveItem: (id: EncodeId, index: number) => void) {
    const [drag, setDrag] = useState<QueueDrag | null>(null);
    const onGrab = (event: ReactPointerEvent<HTMLElement>, id: EncodeId): void => {
        if (drag || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ id, handle: event.currentTarget, pointerId: event.pointerId, x: event.clientX, y: event.clientY });
    };

    useEffect(() => {
        if (!drag) return;
        const { handle, pointerId, id } = drag;
        const image = createDragImage();
        let pointerY = drag.y;
        const positionImage = (x: number, y: number): void => {
            pointerY = y;
            image.style.transform = `translate(${x}px, ${y}px)`;
        };
        positionImage(drag.x, drag.y);
        const cancelDrag = (): void => setDrag(null);
        const finish = (event: PointerEvent): void => {
            if (event.pointerId !== pointerId) return;
            cancelDrag();
            if (event.type !== 'pointerup') return;
            // Wheel and edge scrolling can change the target without a pointermove.
            const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-encode-queue-index]');
            if (target) moveItem(id, Number(target.dataset.encodeQueueIndex));
        };
        const controller = new AbortController();
        const { signal } = controller;
        handle.addEventListener(
            'pointermove',
            event => {
                if (event.pointerId === pointerId) positionImage(event.clientX, event.clientY);
            },
            { signal },
        );
        handle.addEventListener('pointerup', finish, { signal });
        handle.addEventListener('pointercancel', finish, { signal });
        handle.addEventListener('lostpointercapture', finish, { signal });
        window.addEventListener('blur', cancelDrag, { signal });
        window.addEventListener(
            'keydown',
            event => {
                if (event.key === 'Escape') cancelDrag();
            },
            { signal },
        );

        let animationFrame = 0;
        let previousTime = performance.now();
        const edgeSize = Math.min(140, Math.max(72, window.innerHeight * 0.12));
        const maximumSpeed = 1_000;
        const scrollAtEdge = (time: number): void => {
            if (!handle.isConnected || !handle.hasPointerCapture(pointerId)) {
                cancelDrag();
                return;
            }
            const elapsedSeconds = Math.min(0.05, (time - previousTime) / 1_000);
            previousTime = time;
            let speed = 0;
            if (pointerY < edgeSize) {
                speed = -maximumSpeed * (1 - Math.max(0, pointerY) / edgeSize);
            } else if (pointerY > window.innerHeight - edgeSize) {
                speed = maximumSpeed * (1 - Math.max(0, window.innerHeight - pointerY) / edgeSize);
            }
            if (speed !== 0) window.scrollBy(0, speed * elapsedSeconds);
            animationFrame = window.requestAnimationFrame(scrollAtEdge);
        };

        animationFrame = window.requestAnimationFrame(scrollAtEdge);
        return () => {
            controller.abort();
            window.cancelAnimationFrame(animationFrame);
            image.remove();
            if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
        };
    }, [drag, moveItem]);
    return { draggedId: drag?.id, onGrab };
}

function createDragImage(): HTMLDivElement {
    const image = document.createElement('div');
    image.textContent = '↕';
    Object.assign(image.style, {
        position: 'fixed',
        top: '-18px',
        left: '-18px',
        zIndex: '1500',
        width: '36px',
        height: '36px',
        display: 'grid',
        placeItems: 'center',
        borderRadius: '18px',
        color: '#fff',
        background: 'rgba(45, 49, 54, 0.92)',
        fontSize: '22px',
        boxShadow: '0 3px 10px rgba(0, 0, 0, 0.35)',
        pointerEvents: 'none',
    });
    document.body.append(image);
    return image;
}

export function EncodePage(): ReactNode {
    const settings = useSettings();
    const [detailItem, setDetailItem] = useState<EncodeProgramItem | EncodeRecoveryItem | null>(null);
    const [editing, setEditing] = useState(false);
    const [reordering, setReordering] = useState(false);
    const [orderedWaitItems, setOrderedWaitItems] = useState<EncodeProgramItem[]>([]);
    const [reorderBaseIds, setReorderBaseIds] = useState<EncodeId[]>([]);
    const [selected, setSelected] = useState<Set<EncodeId>>(new Set());
    const [targets, setTargets] = useState<EncodeId[]>([]);
    const [cancelCompleted, setCancelCompleted] = useState(0);
    const cancelInFlight = useRef(false);
    const queryClient = useQueryClient();
    const { notify } = useNotifications();
    const channels = useQuery({ queryKey: ['channels'], queryFn: api.getChannels, staleTime: 60_000 });
    const encodes = useQuery({ queryKey: ['encode', settings.isHalfWidthDisplayed], queryFn: () => api.getEncodes(settings.isHalfWidthDisplayed) });
    const allItems = [...(encodes.data?.runningItems ?? []), ...(encodes.data?.waitItems ?? []), ...(encodes.data?.scheduledItems ?? [])];
    const recoveryItems = encodes.data?.recoveryItems ?? [];
    const currentItemIds = new Set(allItems.map(item => item.id));
    const currentTargets = targets.filter(id => currentItemIds.has(id));
    const singleCancelTarget = currentTargets.length === 1 ? allItems.find(item => item.id === currentTargets[0]) : undefined;
    const isAllSelected = allItems.length > 0 && allItems.every(item => selected.has(item.id));
    const selectAllLabel = isAllSelected ? 'すべて解除' : 'すべて選択';

    useEffect(() => {
        setSelected(current => {
            const next = new Set([...current].filter(id => currentItemIds.has(id)));
            return next.size === current.size ? current : next;
        });
        setTargets(current => {
            const next = current.filter(id => currentItemIds.has(id));
            return next.length === current.length ? current : next;
        });
    }, [encodes.data]);

    useEffect(() => {
        if (!reordering && encodes.data !== undefined) {
            setOrderedWaitItems(encodes.data.waitItems);
        }
    }, [encodes.data, reordering]);

    const cancel = useMutation({
        mutationFn: (ids: EncodeId[]) => cancelEncodeBatch(ids, api.cancelEncode, setCancelCompleted),
        onSettled: () => {
            cancelInFlight.current = false;
        },
        onSuccess: async result => {
            setTargets([]);
            setSelected(editing ? new Set(result.failed.map(entry => entry.id)) : new Set());
            setEditing(wasEditing => wasEditing && result.failed.length > 0);
            if (result.succeeded.length > 0) notify(`${result.succeeded.length}件のエンコードをキャンセルしました`, 'success');
            if (result.failed.length > 0) {
                const detail = result.failed
                    .slice(0, 3)
                    .map(entry => `ID ${entry.id}: ${entry.result.reason instanceof Error ? entry.result.reason.message : String(entry.result.reason)}`)
                    .join(' / ');
                notify(`${result.failed.length}件をキャンセルできませんでした: ${detail}`, 'error');
            }
            await queryClient.invalidateQueries({ queryKey: ['encode'] });
        },
        onError: async error => {
            notify(`エンコードのキャンセルに失敗しました: ${error.message}`, 'error');
            await queryClient.invalidateQueries({ queryKey: ['encode'] });
        },
    });
    const reorder = useMutation({
        mutationFn: (ids: EncodeId[]) => api.reorderEncodes(ids, reorderBaseIds),
        onSuccess: async () => {
            notify('待機中エンコードの順番を変更しました', 'success');
            setReordering(false);
            await queryClient.invalidateQueries({ queryKey: ['encode'] });
        },
        onError: async error => {
            notify(
                error.message === 'EncodeQueueChangedError'
                    ? '編集中にエンコードキューが更新されました。最新の順番を読み込み直しました。'
                    : `エンコードの並べ替えに失敗しました: ${error.message}`,
                'error',
            );
            setReordering(false);
            await queryClient.invalidateQueries({ queryKey: ['encode'] });
        },
    });
    const toggle = (id: EncodeId): void =>
        setSelected(current => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    const selectAll = (): void =>
        setSelected(current => (allItems.length > 0 && allItems.every(item => current.has(item.id)) ? new Set() : new Set(allItems.map(item => item.id))));
    const moveWaitingItem = useCallback((encodeId: EncodeId, destinationIndex: number): void => {
        setOrderedWaitItems(current => {
            const sourceIndex = current.findIndex(item => item.id === encodeId);
            if (sourceIndex === -1 || destinationIndex < 0 || destinationIndex >= current.length || sourceIndex === destinationIndex) return current;
            const next = [...current];
            const [item] = next.splice(sourceIndex, 1);
            next.splice(destinationIndex, 0, item);
            return next;
        });
    }, []);
    const { draggedId, onGrab } = useQueueDrag(moveWaitingItem);
    const beginReordering = (): void => {
        const items = encodes.data?.waitItems ?? [];
        setOrderedWaitItems(items);
        setReorderBaseIds(items.map(item => item.id));
        setReordering(true);
    };
    const cancelReordering = (): void => {
        setReordering(false);
        setOrderedWaitItems(encodes.data?.waitItems ?? []);
    };
    const currentWaitIds = encodes.data?.waitItems.map(item => item.id) ?? [];
    const queueChangedWhileReordering = reordering && (currentWaitIds.length !== reorderBaseIds.length || currentWaitIds.some((id, index) => id !== reorderBaseIds[index]));
    const orderChanged = orderedWaitItems.length === reorderBaseIds.length && orderedWaitItems.some((item, index) => item.id !== reorderBaseIds[index]);
    const renderItems = (items: EncodeProgramItem[], waiting: boolean): ReactNode => (
        <Stack spacing={1.25}>
            {items.map((item, index) => (
                <EncodeCard
                    key={item.id}
                    item={item}
                    waiting={waiting}
                    editing={editing}
                    reordering={reordering}
                    selected={selected.has(item.id)}
                    dragged={draggedId === item.id}
                    channel={channels.data?.find(channel => channel.id === item.recorded.channelId)}
                    onOpen={() => setDetailItem(item)}
                    onSelect={() => toggle(item.id)}
                    onCancel={() => setTargets([item.id])}
                    onMoveUp={reordering && waiting && index > 0 ? () => moveWaitingItem(item.id, index - 1) : undefined}
                    onMoveDown={reordering && waiting && index < items.length - 1 ? () => moveWaitingItem(item.id, index + 1) : undefined}
                    queueIndex={index}
                    onGrab={onGrab}
                />
            ))}
        </Stack>
    );

    return (
        <>
            <PageHeader
                title={editing ? `${selected.size}件選択` : 'エンコード'}
                actions={
                    <Stack direction="row" spacing={0.5}>
                        {reordering ? (
                            <>
                                <Tooltip title="順番を保存">
                                    <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                                        <IconButton
                                            aria-label="順番を保存"
                                            data-page-header-accent="primary"
                                            disabled={reorder.isPending || !orderChanged || queueChangedWhileReordering}
                                            onClick={() => reorder.mutate(orderedWaitItems.map(item => item.id))}
                                        >
                                            <SaveOutlined />
                                        </IconButton>
                                    </Box>
                                </Tooltip>
                                <Button
                                    variant="contained"
                                    disabled={reorder.isPending || !orderChanged || queueChangedWhileReordering}
                                    onClick={() => reorder.mutate(orderedWaitItems.map(item => item.id))}
                                    sx={{ display: { xs: 'none', sm: 'inline-flex' } }}
                                >
                                    順番を保存
                                </Button>
                                <Tooltip title="並べ替えをキャンセル">
                                    <IconButton
                                        aria-label="並べ替えをキャンセル"
                                        disabled={reorder.isPending}
                                        onClick={cancelReordering}
                                        sx={{ display: { xs: 'inline-flex', sm: 'none' } }}
                                    >
                                        <CloseOutlined />
                                    </IconButton>
                                </Tooltip>
                                <Button disabled={reorder.isPending} onClick={cancelReordering} sx={{ display: { xs: 'none', sm: 'inline-flex' } }}>
                                    キャンセル
                                </Button>
                            </>
                        ) : editing ? (
                            <>
                                <Tooltip title={selectAllLabel}>
                                    <IconButton aria-label={selectAllLabel} onClick={selectAll} sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                                        <SelectAllOutlined />
                                    </IconButton>
                                </Tooltip>
                                <Button onClick={selectAll} sx={{ display: { xs: 'none', sm: 'inline-flex' } }}>
                                    {selectAllLabel}
                                </Button>
                                <Tooltip title="キャンセル">
                                    <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                                        <IconButton
                                            aria-label="キャンセル"
                                            data-page-header-accent="error"
                                            disabled={selected.size === 0}
                                            onClick={() => setTargets([...selected])}
                                        >
                                            <CancelOutlined />
                                        </IconButton>
                                    </Box>
                                </Tooltip>
                                <Button
                                    data-page-header-accent="error"
                                    startIcon={<CancelOutlined />}
                                    disabled={selected.size === 0}
                                    onClick={() => setTargets([...selected])}
                                    sx={{ display: { xs: 'none', sm: 'inline-flex' } }}
                                >
                                    キャンセル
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
                            <>
                                <Tooltip title="並べ替え">
                                    <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                                        <IconButton aria-label="並べ替え" disabled={(encodes.data?.waitItems.length ?? 0) < 2} onClick={beginReordering}>
                                            <SwapVertOutlined />
                                        </IconButton>
                                    </Box>
                                </Tooltip>
                                <Button
                                    startIcon={<SwapVertOutlined />}
                                    disabled={(encodes.data?.waitItems.length ?? 0) < 2}
                                    onClick={beginReordering}
                                    sx={{ whiteSpace: 'nowrap', display: { xs: 'none', sm: 'inline-flex' } }}
                                >
                                    並べ替え
                                </Button>
                                <IconButton aria-label="選択" disabled={allItems.length === 0} onClick={() => setEditing(true)}>
                                    <EditOutlined />
                                </IconButton>
                            </>
                        )}
                        <IconButton aria-label="更新" onClick={() => void queryClient.invalidateQueries({ queryKey: ['encode'] })}>
                            <RefreshOutlined />
                        </IconButton>
                    </Stack>
                }
            />
            <Box sx={{ width: 'min(900px, 100%)', mx: 'auto', p: { xs: 1.5, md: 3 } }}>
                {encodes.isPending ? (
                    <Box sx={{ minHeight: 300, display: 'grid', placeItems: 'center' }}>
                        <CircularProgress />
                    </Box>
                ) : encodes.isError ? (
                    <Typography color="error">エンコード情報を取得できませんでした</Typography>
                ) : allItems.length === 0 && recoveryItems.length === 0 ? (
                    <Typography color="text.secondary" sx={{ py: 7, textAlign: 'center' }}>
                        実行中、待機中、または開始予約中のエンコードはありません
                    </Typography>
                ) : (
                    <Stack spacing={3}>
                        {channels.isError && allItems.length > 0 && <Alert severity="warning">放送局情報を取得できないため、放送局IDで表示しています。</Alert>}
                        {queueChangedWhileReordering && <Alert severity="warning">編集中に待機キューが更新されました。キャンセルして最新の順番からやり直してください。</Alert>}
                        {encodes.data.runningItems.length > 0 && (
                            <Box>
                                <Typography variant="h6" sx={{ mb: 1 }}>
                                    エンコード中
                                </Typography>
                                {renderItems(encodes.data.runningItems, false)}
                            </Box>
                        )}
                        {encodes.data.waitItems.length > 0 && (
                            <Box>
                                <Typography variant="h6" sx={{ mb: 1 }}>
                                    待機中
                                </Typography>
                                {renderItems(reordering ? orderedWaitItems : encodes.data.waitItems, true)}
                            </Box>
                        )}
                        {encodes.data.scheduledItems.length > 0 && (
                            <Box>
                                <Typography variant="h6" sx={{ mb: 1 }}>
                                    エンコード予約
                                </Typography>
                                {renderItems(encodes.data.scheduledItems, true)}
                            </Box>
                        )}
                        <EncodeRecoverySection items={recoveryItems} onOpen={editing || reordering ? undefined : setDetailItem} />
                    </Stack>
                )}
            </Box>
            {detailItem !== null && <EncodeDetailDialog key={detailItem.id} item={detailItem} queue={encodes.data} channels={channels.data} onClose={() => setDetailItem(null)} />}
            <Dialog
                open={cancel.isPending || currentTargets.length > 0}
                onClose={() => {
                    if (!cancelInFlight.current) setTargets([]);
                }}
                maxWidth="sm"
                slotProps={{ paper: { sx: programDialogPaper } }}
            >
                <DialogTitle>エンコードをキャンセルしますか？</DialogTitle>
                <DialogContent>
                    {cancel.isPending ? (
                        <Stack spacing={2}>
                            <Typography>
                                キャンセル処理中：{cancelCompleted} / {cancel.variables?.length ?? 0}件
                            </Typography>
                            <LinearProgress variant="determinate" value={(cancelCompleted / Math.max(1, cancel.variables?.length ?? 0)) * 100} />
                        </Stack>
                    ) : singleCancelTarget !== undefined ? (
                        <Typography>
                            ［{singleCancelTarget.mode}］{singleCancelTarget.recorded.name}を停止しますか？
                        </Typography>
                    ) : (
                        <Typography>{currentTargets.length}件のエンコードをキャンセルします。</Typography>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button variant="outlined" disabled={cancel.isPending} onClick={() => setTargets([])}>
                        閉じる
                    </Button>
                    <Button
                        color="error"
                        variant="contained"
                        disabled={cancel.isPending}
                        onClick={() => {
                            if (cancelInFlight.current) return;
                            cancelInFlight.current = true;
                            setCancelCompleted(0);
                            // Remove waiting entries before stopping running encoders, so their
                            // newly freed slots do not immediately start the next selected job.
                            const running = new Set(encodes.data?.runningItems.map(item => item.id));
                            cancel.mutate([...currentTargets.filter(id => !running.has(id)), ...currentTargets.filter(id => running.has(id))]);
                        }}
                    >
                        キャンセル実行
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    );
}
