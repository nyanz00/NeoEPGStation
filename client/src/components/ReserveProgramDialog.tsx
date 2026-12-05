import CloseOutlined from '@mui/icons-material/CloseOutlined';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import { Box, Button, Chip, Dialog, DialogActions, DialogContent, IconButton, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChannelItem, ReserveItem } from '../../../api';
import { type ReactNode, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatGuideTime } from '../core/guide/time';
import { api } from '../core/api/queries';
import { ApiError } from '../core/api/client';
import { useSettings } from '../core/storage/settings';
import { useNotifications } from '../core/notifications/Notifications';
import { invalidateReserveQueries, removeReserveByItem, reserveChangeCopy, reserveChangeKind } from '../core/reserves';
import { LinkifiedProgramText } from './LinkifiedProgramText';
import { ProgramBroadcastDetails } from './ProgramBroadcastDetails';
import { ProgramDialogTitle, programDialogCloseTop, programDialogTitleBottomPadding } from './ProgramDialogTitle';
import { programDialogClose, programDialogPaper } from './programDialogStyles';
import { TruncatedNameChip } from './TruncatedNameChip';
import { ReserveChangeButton } from './ReserveChangeButton';

function reserveLabel(item: ReserveItem): string {
    if (item.isConflict) return '競合';
    if (item.isSkip) return '除外';
    if (item.isOverlap) return '重複';
    return '予約';
}

export function ReserveProgramDialog({
    item: selected,
    channel,
    onClose,
    onChanged,
}: {
    item: ReserveItem | null;
    channel?: ChannelItem;
    onClose: () => void;
    onChanged?: () => void;
}): ReactNode {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { notify } = useNotifications();
    const { isHalfWidthDisplayed } = useSettings();
    const [recheckId, setRecheckId] = useState<number | null>(null);
    const rechecking = selected !== null && selected.id === recheckId;
    const latest = useQuery({
        queryKey: ['reserve', selected?.id, isHalfWidthDisplayed],
        queryFn: () => api.getReserve(selected!.id, isHalfWidthDisplayed),
        enabled: rechecking,
        staleTime: 0,
        retry: false,
    });
    const statusUnknown = rechecking && (!latest.isSuccess || latest.fetchStatus !== 'idle');
    const missing = latest.error instanceof ApiError && latest.error.status === 404;
    const item = rechecking && latest.isSuccess ? latest.data : selected;
    const users = useQuery({ queryKey: ['users'], queryFn: api.getUsers, enabled: item !== null });
    const userName = users.data?.users.find(user => user.id === item?.userId)?.name;
    const changeKind = item === null ? null : reserveChangeKind(item);
    const remove = useMutation({
        mutationFn: async (target: ReserveItem) => {
            await removeReserveByItem(api, target);
            return target;
        },
        onSuccess: async target => {
            notify(reserveChangeCopy[reserveChangeKind(target)].success, 'success');
            onClose();
            onChanged?.();
            await invalidateReserveQueries(queryClient);
        },
        onError: async (error, target) => {
            notify(`予約の変更結果を確認できませんでした: ${error.message}`, 'error');
            if (recheckId === target.id) await latest.refetch();
            else setRecheckId(target.id);
            await queryClient.invalidateQueries({ queryKey: ['reserves'] });
        },
    });

    useEffect(() => setRecheckId(null), [selected?.id]);

    const closeAndNavigate = (path: string): void => {
        onClose();
        void navigate(path);
    };
    const openGuide = (): void => {
        if (item === null) return;
        const time = formatGuideTime(item.startAt);
        closeAndNavigate(`/guide?time=${time}&channelId=${item.channelId.toString(10)}`);
    };

    return (
        <Dialog
            open={item !== null}
            onClose={onClose}
            fullWidth
            maxWidth="md"
            aria-labelledby="reserve-program-title"
            slotProps={{
                paper: {
                    sx: theme => ({
                        ...programDialogPaper(theme),
                        maxWidth: 720,
                        maxHeight: 'min(94dvh, 880px)',
                        '& .MuiDialogTitle-root': {
                            ...programDialogPaper(theme)['& .MuiDialogTitle-root'],
                            padding: {
                                xs: `12px 56px ${programDialogTitleBottomPadding} 16px`,
                                sm: `12px 64px ${programDialogTitleBottomPadding} 24px`,
                            },
                        },
                    }),
                },
            }}
        >
            {item !== null && (
                <>
                    <ProgramDialogTitle id="reserve-program-title">{item.name}</ProgramDialogTitle>
                    <IconButton aria-label="閉じる" onClick={onClose} sx={{ ...programDialogClose, top: programDialogCloseTop }}>
                        <CloseOutlined />
                    </IconButton>
                    <DialogContent dividers sx={{ p: 0, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
                        <ProgramBroadcastDetails key={item.id} program={item} channel={channel} onTimeClick={openGuide} autoExpandMaxHeight="min(94dvh, 880px)" />
                        <Stack
                            spacing={2}
                            sx={{
                                px: { xs: 2, sm: 3 },
                                py: 1.5,
                                flex: '1 1 auto',
                                minHeight: 0,
                                overflowY: 'auto',
                                overflowWrap: 'anywhere',
                                '& .MuiTypography-root': { lineHeight: 1.8 },
                            }}
                        >
                            {item.description !== undefined && (
                                <Typography>
                                    <LinkifiedProgramText text={item.description} />
                                </Typography>
                            )}
                            {item.extended !== undefined && (
                                <Box sx={{ whiteSpace: 'pre-wrap' }}>
                                    {item.extended.split(/(^[◇◆].+$)/m).map((part, index) => (
                                        <Typography key={index} sx={{ fontWeight: /^[◇◆]/.test(part) ? 600 : 400, mt: /^[◇◆]/.test(part) ? 1 : 0 }}>
                                            <LinkifiedProgramText text={part.trim()} />
                                        </Typography>
                                    ))}
                                </Box>
                            )}
                        </Stack>
                        <Stack
                            direction="row"
                            spacing={1}
                            useFlexGap
                            sx={{ flexWrap: 'wrap', px: { xs: 2, sm: 3 }, py: 1, flex: '0 0 auto', borderTop: 1, borderColor: 'divider', bgcolor: 'action.hover' }}
                        >
                            {statusUnknown ? (
                                <>
                                    <Typography variant="body2" sx={{ alignSelf: 'center' }}>
                                        {latest.isFetching ? '予約状態を再確認しています…' : missing ? 'この予約はすでに削除されています。' : '予約状態を確認できません。'}
                                    </Typography>
                                    {!latest.isFetching && !missing && (
                                        <Button size="small" onClick={() => void latest.refetch()}>
                                            再試行
                                        </Button>
                                    )}
                                </>
                            ) : (
                                <>
                                    <Chip color={item.isConflict ? 'error' : 'primary'} label={reserveLabel(item)} />
                                    <TruncatedNameChip
                                        variant="outlined"
                                        name={
                                            users.isError
                                                ? '予約ユーザー取得失敗'
                                                : users.isPending
                                                  ? 'ユーザー読込中…'
                                                  : (userName ?? (item.userId === undefined ? 'ユーザー未指定' : `ユーザーID: ${item.userId}`))
                                        }
                                    />
                                </>
                            )}
                        </Stack>
                    </DialogContent>
                    <DialogActions
                        sx={{
                            flexWrap: { xs: 'nowrap !important', sm: 'wrap' },
                            gap: { xs: 0.5, sm: 1 },
                            '& .MuiButton-root': { minWidth: { xs: 0, sm: 64 }, px: { xs: 0.5, sm: 1.5 }, fontSize: { xs: '0.8125rem', sm: '0.875rem' } },
                            '& .MuiButton-startIcon': { mr: { xs: 0.5, sm: 1 } },
                        }}
                    >
                        {item.ruleId !== undefined && (
                            <Button sx={{ mr: 'auto' }} startIcon={<SearchOutlined />} onClick={() => closeAndNavigate(`/recorded?ruleId=${item.ruleId!.toString(10)}`)}>
                                <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>
                                    検索
                                </Box>
                                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                                    録画済み検索
                                </Box>
                            </Button>
                        )}
                        <Button color="inherit" onClick={onClose}>
                            閉じる
                        </Button>
                        {!statusUnknown &&
                            (item.ruleId === undefined ? (
                                <Button color="inherit" startIcon={<DescriptionOutlined />} onClick={() => closeAndNavigate(`/reserves/manual?reserveId=${item.id.toString(10)}`)}>
                                    詳細
                                </Button>
                            ) : (
                                <Button color="inherit" startIcon={<EditOutlined />} onClick={() => closeAndNavigate(`/search?ruleId=${item.ruleId!.toString(10)}`)}>
                                    編集
                                </Button>
                            ))}
                        {!statusUnknown && !item.isConflict && changeKind !== null && (
                            <ReserveChangeButton
                                key={`${item.id}-${changeKind}`}
                                kind={changeKind}
                                programName={item.name}
                                pending={remove.isPending}
                                onConfirm={() => remove.mutateAsync(item)}
                            />
                        )}
                    </DialogActions>
                </>
            )}
        </Dialog>
    );
}
