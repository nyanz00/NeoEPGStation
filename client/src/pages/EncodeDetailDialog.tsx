import CloseOutlined from '@mui/icons-material/CloseOutlined';
import CheckBoxOutlined from '@mui/icons-material/CheckBoxOutlined';
import CheckBoxOutlineBlankOutlined from '@mui/icons-material/CheckBoxOutlineBlankOutlined';
import {
    Alert,
    Box,
    Button,
    Chip,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    IconButton,
    LinearProgress,
    Stack,
    Tab,
    Tabs,
    Typography,
} from '@mui/material';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState, useEffect, type ReactNode } from 'react';
import { createPath, Link, useLocation } from 'react-router-dom';
import type { ChannelItem, EncodeDetail, EncodeInfo, EncodeProgramItem, EncodeRecoveryItem } from '../../../api';
import { programDialogClose, programDialogPaper } from '../components/programDialogStyles';
import { TruncatedNameChip } from '../components/TruncatedNameChip';
import { api } from '../core/api/queries';
import { formatBytes } from '../core/formatBytes';
import { formatProgramDate, formatProgramTime, programDuration } from '../core/program';
import { EncodeLogPanel } from './EncodeLogPanel';

const statusLabels = {
    running: 'エンコード中',
    waiting: '待機中',
    scheduled: '開始予約',
    paused: '一時停止中',
    needs_attention: '要確認',
    completed: '完了',
    failed: '失敗',
    canceled: 'キャンセル済み',
    finishing: '終了処理中',
};

function isFinished(status: EncodeDetail['status']): boolean {
    return status === 'completed' || status === 'failed' || status === 'canceled';
}

function duration(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}

function Progress({ detail }: { detail: EncodeDetail }): ReactNode {
    const { status, startedAt, finishedAt, mode, encoder, percent } = detail;
    const [now, setNow] = useState(Date.now);
    const running = status === 'running' || status === 'finishing';
    useEffect(() => {
        if (!running) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [running]);
    const elapsed = startedAt !== undefined && (running || finishedAt !== undefined) ? Math.max(0, (finishedAt ?? now) - startedAt) : undefined;
    const fraction = status === 'completed' ? 1 : percent === undefined ? undefined : Math.min(1, Math.max(0, percent));
    const remaining = status === 'running' && elapsed && fraction && fraction < 1 ? (elapsed * (1 - fraction)) / fraction : undefined;
    const color = status === 'failed' ? 'error' : status === 'needs_attention' ? 'warning' : status === 'completed' ? 'success' : running ? 'primary' : 'default';
    return (
        <Stack
            sx={{
                px: { xs: 2, sm: 3 },
                gap: 1,
                '@media (min-width:640px) and (max-height:460px)': { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 260px', alignItems: 'center', gap: 2 },
            }}
        >
            <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75 }}>
                <Chip label={statusLabels[status]} color={color} size="small" sx={{ flexShrink: 0 }} />
                {mode && <TruncatedNameChip name={mode} size="small" variant="outlined" maxWidth="min(42%, 260px)" />}
                {encoder && <TruncatedNameChip name={encoder} size="small" variant="outlined" maxWidth="min(40%, 180px)" />}
            </Stack>
            {(running || elapsed !== undefined || fraction !== undefined) && (
                <Stack spacing={0.5}>
                    <Stack direction="row" sx={{ gap: 1.5, fontVariantNumeric: 'tabular-nums', typography: 'caption', color: 'text.secondary', flexWrap: 'wrap' }}>
                        {elapsed !== undefined && <span>経過 {duration(elapsed)}</span>}
                        {remaining !== undefined && <span>残り約 {duration(remaining)}</span>}
                        {fraction !== undefined && (
                            <Box component="strong" sx={{ ml: 'auto', color: 'text.primary' }}>
                                {Math.floor(fraction * 100)}%
                            </Box>
                        )}
                    </Stack>
                    {(running || fraction !== undefined) && (
                        <LinearProgress
                            aria-label="エンコード進捗"
                            variant={fraction === undefined ? 'indeterminate' : 'determinate'}
                            value={(fraction ?? 0) * 100}
                            sx={{ height: 6, borderRadius: 1 }}
                        />
                    )}
                </Stack>
            )}
        </Stack>
    );
}

function Row({ label, children }: { label: string; children: ReactNode }): ReactNode {
    if (children === undefined || children === null || children === '') return null;
    return (
        <Box
            sx={{
                display: 'grid',
                gridTemplateColumns: { xs: 'minmax(0, 35%) minmax(0, 1fr)', sm: '175px minmax(0, 1fr)' },
                gap: 1.5,
                py: 0.8,
                typography: 'body2',
                overflowWrap: 'anywhere',
                '& + &': { borderTop: 1, borderColor: 'divider' },
            }}
        >
            <Box component="dt" color="text.secondary">
                {label}
            </Box>
            <Box component="dd" sx={{ m: 0 }}>
                {children}
            </Box>
        </Box>
    );
}

function Option({ label, value }: { label: string; value?: boolean }): ReactNode {
    return (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.65, typography: 'body2' }}>
            {value === undefined ? null : value ? (
                <CheckBoxOutlined titleAccess="有効" fontSize="small" color="primary" />
            ) : (
                <CheckBoxOutlineBlankOutlined titleAccess="無効" fontSize="small" color="action" />
            )}
            {label}
            {value === undefined ? '（不明）' : ''}
        </Stack>
    );
}

function BasicInfo({ detail, channel }: { detail: EncodeDetail; channel?: ChannelItem }): ReactNode {
    const { startAt, endAt } = detail;
    return (
        <>
            {detail.message && (
                <Alert severity={detail.status === 'failed' ? 'error' : detail.status === 'needs_attention' ? 'warning' : 'info'} sx={{ overflowWrap: 'anywhere' }}>
                    {detail.message}
                </Alert>
            )}
            <Box component="dl" sx={{ m: 0 }}>
                <Row label="放送局">{channel?.name ?? detail.channelId}</Row>
                <Row label="放送日時">
                    {startAt !== undefined && endAt !== undefined
                        ? `${formatProgramDate(startAt)} – ${formatProgramTime(endAt)}（${programDuration({ startAt, endAt })}分）`
                        : undefined}
                </Row>
                <Row label="追加日時">{formatProgramDate(detail.createdAt)}</Row>
                <Row label="開始予定">{detail.scheduledAt !== undefined ? formatProgramDate(detail.scheduledAt) : undefined}</Row>
                <Row label="開始日時">{detail.startedAt !== undefined ? formatProgramDate(detail.startedAt) : undefined}</Row>
                <Row label="終了日時">{detail.finishedAt !== undefined ? formatProgramDate(detail.finishedAt) : undefined}</Row>
                <Row label="元ファイル">{detail.sourceName}</Row>
                <Row label="形式・容量">{[detail.sourceType, detail.sourceSize !== undefined ? formatBytes(detail.sourceSize) : undefined].filter(Boolean).join(' / ')}</Row>
                <Row label="保存先">{detail.parentDir}</Row>
                <Row label="サブディレクトリ">{detail.directory || (detail.parentDir ? 'なし' : undefined)}</Row>
                <Row label="出力ファイル">{detail.outputName}</Row>
            </Box>
            <Stack direction="row" sx={{ columnGap: 2.5, rowGap: 1, flexWrap: 'wrap', borderTop: 1, borderColor: 'divider', pt: 1.5, pb: 0.5 }}>
                <Option label="元ファイルと同じ場所に保存" value={detail.isSaveSameDirectory} />
                <Option label="元ファイル削除" value={detail.removeOriginal} />
                <Option label="サムネイル再生成" value={detail.updateThumbnail} />
            </Stack>
        </>
    );
}

function Profile({ detail }: { detail: EncodeDetail }): ReactNode {
    const profile = useQuery({
        queryKey: ['encodeProfile', detail.id, detail.startedAt],
        queryFn: ({ signal }) => api.getEncodeProfile(detail.id, signal),
        gcTime: 0,
    });
    const data = profile.data;
    return (
        <>
            {profile.isPending && <CircularProgress size={24} />}
            {(profile.isError || data?.warning) && (
                <Alert
                    severity="warning"
                    action={
                        <Button color="inherit" onClick={() => void profile.refetch()}>
                            再試行
                        </Button>
                    }
                >
                    {data?.warning ?? 'プリセットを取得できませんでした'}
                </Alert>
            )}
            <Box component="dl" sx={{ m: 0 }}>
                <Row label="プリセット">{data?.mode ?? detail.mode ?? '不明'}</Row>
                <Row label="エンコーダー">{data?.encoder ?? detail.encoder ?? '不明'}</Row>
                <Row label="出力形式">{data?.format}</Row>
                <Row label="プロファイル">{data?.profileName}</Row>
                <Row label="オプション">
                    {data?.options && (
                        <Box component="code" sx={{ whiteSpace: 'pre-wrap' }}>
                            {data.options}
                        </Box>
                    )}
                </Row>
            </Box>
            {data?.settings && data.settings.length > 0 && (
                <>
                    <Typography variant="subtitle2" sx={{ mt: 2, fontWeight: 700 }}>
                        Amatsukaze の現在の設定
                    </Typography>
                    <Box component="dl" sx={{ m: 0 }}>
                        {data.settings.map(({ label, value }) => (
                            <Row key={label} label={label}>
                                {value}
                            </Row>
                        ))}
                    </Box>
                </>
            )}
        </>
    );
}

interface Props {
    item: EncodeProgramItem | EncodeRecoveryItem;
    queue?: EncodeInfo;
    channels?: ChannelItem[];
    onClose: () => void;
}

export function EncodeDetailDialog({ item, queue, channels, onClose }: Props): ReactNode {
    const location = useLocation();
    const [tab, setTab] = useState(0);
    const matches = (entry: { id: number }) => entry.id === item.id;
    const running = queue?.runningItems.find(matches);
    const state = running
        ? 'running'
        : queue?.waitItems.some(matches)
          ? 'waiting'
          : queue?.scheduledItems.some(matches)
            ? 'scheduled'
            : (queue?.recoveryItems?.find(matches)?.status ?? 'removed');
    const query = useQuery({
        queryKey: ['encodeDetail', item.id, state],
        queryFn: ({ signal }) => api.getEncodeDetail(item.id, signal),
        placeholderData: keepPreviousData,
        gcTime: 0,
    });
    const detail = query.data && running && !isFinished(query.data.status) ? { ...query.data, percent: running.percent } : query.data;
    const title = item.recorded?.name ?? detail?.title ?? `エンコード #${item.id}`;
    const recordedId = item.recorded?.id ?? detail?.recordedId;
    return (
        <Dialog
            open
            onClose={onClose}
            maxWidth={false}
            slotProps={{
                paper: {
                    sx: theme => ({
                        ...programDialogPaper(theme),
                        maxWidth: 760,
                        height: 'min(670px, calc(100dvh - 24px))',
                        '& .MuiDialogTitle-root': {
                            ...programDialogPaper(theme)['& .MuiDialogTitle-root'],
                            py: { xs: 1.5, sm: 2 },
                        },
                        '@media (max-height: 460px)': {
                            '& .MuiDialogTitle-root': { py: 1 },
                            '& .MuiDialogActions-root': { py: 0.5 },
                            '& .MuiTabs-root, & .MuiTab-root': { minHeight: 36, py: 0 },
                            '& .MuiTabs-root': { mt: 0.25 },
                        },
                    }),
                },
            }}
        >
            <DialogTitle title={title}>
                <Box
                    component="span"
                    sx={{ overflow: 'hidden', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, '@media (max-height: 460px)': { WebkitLineClamp: 1 } }}
                >
                    {title}
                </Box>
            </DialogTitle>
            <IconButton aria-label="閉じる" onClick={onClose} sx={{ ...programDialogClose, '@media (max-height: 460px)': { top: 5 } }}>
                <CloseOutlined />
            </IconButton>
            {detail && <Progress detail={detail} />}
            <Tabs
                value={tab}
                onChange={(_, value: number) => setTab(value)}
                variant="fullWidth"
                aria-label="エンコード詳細"
                sx={{ mt: 1, borderBottom: 1, borderColor: 'divider' }}
            >
                <Tab label="基本情報" />
                <Tab label="プリセット" />
                <Tab label="ログ" />
            </Tabs>
            <DialogContent key={tab} role="tabpanel" sx={{ px: { xs: 2, sm: 3 }, py: 1, minHeight: 0, display: tab === 2 ? 'flex' : 'block', flexDirection: 'column' }}>
                {query.isError && (
                    <Alert
                        severity="error"
                        action={
                            <Button color="inherit" onClick={() => void query.refetch()}>
                                再試行
                            </Button>
                        }
                    >
                        エンコード情報を取得できませんでした
                    </Alert>
                )}
                {query.isPending && <CircularProgress size={26} />}
                {detail && tab === 0 && <BasicInfo detail={detail} channel={channels?.find(c => c.id === (detail.channelId ?? item.recorded?.channelId))} />}
                {detail && tab === 1 && <Profile detail={detail} />}
                {detail && tab === 2 && <EncodeLogPanel id={item.id} finished={isFinished(detail.status)} version={running?.logVersion} />}
            </DialogContent>
            <DialogActions>
                {recordedId !== undefined && (
                    <Button component={Link} to={`/recorded/detail/${recordedId}`} state={{ appBack: createPath(location) }} sx={{ mr: 'auto' }}>
                        録画詳細
                    </Button>
                )}
                <Button onClick={onClose} color="inherit">
                    閉じる
                </Button>
            </DialogActions>
        </Dialog>
    );
}
