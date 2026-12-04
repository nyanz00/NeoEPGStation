import RestartAltOutlined from '@mui/icons-material/RestartAltOutlined';
import SystemUpdateAltOutlined from '@mui/icons-material/SystemUpdateAltOutlined';
import {
    Alert,
    Box,
    Button,
    Checkbox,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControl,
    FormControlLabel,
    InputLabel,
    LinearProgress,
    MenuItem,
    Select,
    Stack,
    Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { StartSystemUpdateOption, SystemUpdateInfo, SystemUpdatePackageManager, SystemUpdateTarget } from '../../../api';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api } from '../core/api/queries';
import { systemUpdateQueryOptions } from '../core/api/systemUpdate';
import { useActiveAdminAccess } from '../core/adminAccess';
import { useNotifications } from '../core/notifications/Notifications';
import { programDialogPaper } from './programDialogStyles';

interface Props {
    open: boolean;
    onClose: () => void;
}

const RESTART_WAIT_TIMEOUT_MS = 5 * 60_000;

const statusLabel: Record<string, string> = {
    running: '更新中',
    success: '成功',
    failed: '失敗',
    'rolled-back': '失敗（復旧済み）',
    'rollback-failed': '復旧失敗',
};

function relationSuffix(relation: string | undefined): string {
    if (relation === 'same') return '（更新済み）';
    if (relation === 'behind') return '（現在より古い）';
    if (relation === 'diverged') return '（別の履歴）';
    if (relation === 'unknown') return '（比較できません）';
    return '';
}

export function VersionManagementDialog({ open, onClose }: Props): ReactNode {
    const { notify } = useNotifications();
    const queryClient = useQueryClient();
    const adminAccess = useActiveAdminAccess();
    const canManageVersion = adminAccess.status === 'admin';
    const [packageManager, setPackageManager] = useState<SystemUpdatePackageManager>('auto');
    const [preserveLocalChanges, setPreserveLocalChanges] = useState(false);
    const [restartRequested, setRestartRequested] = useState(false);
    const [confirmation, setConfirmation] = useState<{ request: StartSystemUpdateOption; commit: string; message: string } | null>(null);
    const logRef = useRef<HTMLPreElement>(null);
    const followLogsRef = useRef(true);
    const info = useQuery({
        ...systemUpdateQueryOptions,
        enabled: open,
        refetchOnMount: 'always',
        refetchInterval: query => (query.state.data?.job?.status === 'running' ? 2_000 : 60_000),
    });
    const job = info.data?.job;
    const running = job?.status === 'running';
    useEffect(() => {
        if (!open) setConfirmation(null);
    }, [open]);
    useEffect(() => {
        if (open) followLogsRef.current = true;
    }, [job?.id, open]);
    useEffect(() => {
        const logElement = logRef.current;
        if (logElement === null || !followLogsRef.current) return;
        logElement.scrollTop = logElement.scrollHeight;
    }, [job?.id, job?.logs.length, open]);
    useEffect(() => {
        if (info.data?.rememberedPackageManager !== null && info.data?.rememberedPackageManager !== undefined) {
            setPackageManager(info.data.rememberedPackageManager);
        }
    }, [info.data?.rememberedPackageManager]);
    useEffect(() => {
        if (!restartRequested) return;
        let cancelled = false;
        let timer: number | undefined;
        const deadline = Date.now() + RESTART_WAIT_TIMEOUT_MS;
        const pollRestart = async (): Promise<void> => {
            try {
                const data = await systemUpdateQueryOptions.queryFn();
                if (cancelled) return;
                if (data.job?.restartRequired !== true) {
                    // The restarted server serves rebuilt client assets with new chunk names,
                    // so reload instead of continuing with the old bundle.
                    notify('再起動が完了しました。画面を再読み込みします', 'info');
                    window.location.reload();
                    return;
                }
                queryClient.setQueryData<SystemUpdateInfo>(systemUpdateQueryOptions.queryKey, data);
            } catch {
                // The service is expected to be temporarily unavailable while restarting.
            }
            if (cancelled) return;
            if (Date.now() >= deadline) {
                setRestartRequested(false);
                notify('再起動の完了を確認できませんでした。サービスの状態を確認してから画面を再読み込みしてください', 'warning');
                return;
            }
            timer = window.setTimeout(() => void pollRestart(), 2_000);
        };
        timer = window.setTimeout(() => void pollRestart(), 1_500);
        return () => {
            cancelled = true;
            if (timer !== undefined) window.clearTimeout(timer);
        };
    }, [notify, queryClient, restartRequested]);

    const start = useMutation({
        mutationFn: async (request: StartSystemUpdateOption) => {
            if (!canManageVersion) throw new Error('アクティブユーザーの管理者権限を確認できません');
            return api.startSystemUpdate(request);
        },
        onSuccess: job => {
            notify('更新処理を開始しました', 'info');
            queryClient.setQueryData<SystemUpdateInfo>(systemUpdateQueryOptions.queryKey, current => (current === undefined ? current : { ...current, job }));
        },
        onError: error => notify(`更新を開始できませんでした: ${error.message}`, 'error'),
    });
    const restart = useMutation({
        mutationFn: async () => {
            if (!canManageVersion) throw new Error('アクティブユーザーの管理者権限を確認できません');
            await api.restartAfterSystemUpdate();
        },
        onSuccess: () => {
            setRestartRequested(true);
            notify('再起動を要求しました。完了を確認しています', 'info');
        },
        onError: error => notify(`再起動できませんでした: ${error.message}`, 'error'),
    });
    const refresh = useMutation({
        mutationFn: () => api.getSystemUpdateInfo(true),
        onSuccess: data => queryClient.setQueryData(systemUpdateQueryOptions.queryKey, data),
        onError: error => notify(`更新情報を再取得できませんでした: ${error.message}`, 'error'),
    });
    const canStartUpdate = (target: SystemUpdateTarget, preserveChanges: boolean): boolean =>
        open &&
        canManageVersion &&
        !running &&
        !start.isPending &&
        info.data?.gitError === null &&
        info.data.isGitRepository &&
        (info.data.isClean || preserveChanges) &&
        info.data.targets[target]?.canApply === true;

    const begin = (target: SystemUpdateTarget): void => {
        const targetInfo = info.data?.targets[target];
        if (!targetInfo || !canStartUpdate(target, preserveLocalChanges)) return;
        const rollback = targetInfo.relation === 'behind';
        const localChangeNotice = preserveLocalChanges ? '未コミットの変更は退避され、更新後のファイルで上書きされます。' : '';
        const developWarning =
            target === 'develop'
                ? '\n\n【警告】develop版はテストされていない開発中のコードです。更新後にNeoEPGStationが起動できなくなり、手動での復旧が必要になる可能性があります。'
                : '';
        setConfirmation({
            request: { target, packageManager, preserveLocalChanges },
            commit: targetInfo.commit,
            message: `${targetInfo.label} へ${rollback ? 'ロールバック' : '更新'}します。${localChangeNotice}DBとconfig.ymlのバックアップ後にコードを切り替えてビルドします。${developWarning}\n\n続行しますか？`,
        });
    };
    const canConfirm =
        confirmation !== null &&
        canStartUpdate(confirmation.request.target, confirmation.request.preserveLocalChanges) &&
        info.data?.targets[confirmation.request.target]?.commit === confirmation.commit;

    return (
        <Dialog open={open} onClose={running ? undefined : onClose} fullWidth maxWidth="md" slotProps={{ paper: { sx: programDialogPaper } }}>
            <DialogTitle>バージョン管理</DialogTitle>
            <DialogContent dividers sx={{ minHeight: 0 }}>
                {info.isPending ? (
                    <LinearProgress />
                ) : info.data === undefined ? (
                    info.isError ? (
                        <Alert
                            severity="error"
                            action={
                                <Button color="inherit" size="small" onClick={() => void info.refetch()} disabled={info.isFetching}>
                                    再試行
                                </Button>
                            }
                        >
                            更新情報を取得できませんでした: {info.error.message}
                        </Alert>
                    ) : null
                ) : (
                    <Stack spacing={2.5}>
                        {!running && (info.isFetching || refresh.isPending) && (
                            <Typography variant="body2" color="text.secondary" role="status">
                                更新情報を取得しています…
                            </Typography>
                        )}
                        {adminAccess.status === 'checking' && <Alert severity="info">管理者権限を確認しています。確認が終わるまでWeb更新と再起動は利用できません。</Alert>}
                        {adminAccess.status === 'error' && (
                            <Alert
                                severity="warning"
                                action={
                                    <Button
                                        color="inherit"
                                        size="small"
                                        onClick={() =>
                                            void Promise.all([
                                                queryClient.invalidateQueries({ queryKey: ['users'] }),
                                                queryClient.invalidateQueries({ queryKey: ['viewer-profiles'] }),
                                            ])
                                        }
                                    >
                                        再試行
                                    </Button>
                                }
                            >
                                管理者権限を確認できないため、Web更新と再起動を無効にしています: {adminAccess.error?.message ?? 'ユーザー情報の取得に失敗しました'}
                            </Alert>
                        )}
                        {adminAccess.status === 'locked' && (
                            <Alert severity="warning">管理者ユーザーの外部連携プロフィールがロックされています。既存のプロフィール選択画面でロックを解除してください。</Alert>
                        )}
                        {adminAccess.status === 'not-admin' && (
                            <Alert severity="info">バージョン情報は閲覧できます。Web更新と再起動には管理者ユーザーをアクティブにしてください。</Alert>
                        )}
                        {info.isError && (
                            <Alert
                                severity="warning"
                                action={
                                    <Button color="inherit" size="small" onClick={() => void info.refetch()} disabled={info.isFetching}>
                                        再試行
                                    </Button>
                                }
                            >
                                更新情報の再取得に失敗しました。前回の情報を表示しています: {info.error.message}
                            </Alert>
                        )}
                        {info.data.gitError !== null && <Alert severity="error">Gitを実行できませんでした: {info.data.gitError}</Alert>}
                        {info.data.gitError === null && !info.data.isGitRepository && <Alert severity="warning">Git clone環境ではないためWeb UIから更新できません。</Alert>}
                        {info.data.gitError === null && info.data.isGitRepository && !info.data.isClean && (
                            <Alert severity="warning">
                                <Typography variant="body2">未コミットの変更があります。</Typography>
                                <Box component="pre" sx={{ m: 0, mt: 1, maxHeight: 120, overflow: 'auto', fontSize: '0.75rem', whiteSpace: 'pre-wrap' }}>
                                    {info.data.dirtyFiles.join('\n')}
                                </Box>
                            </Alert>
                        )}
                        {info.data.targets.error !== null && (
                            <Alert
                                severity="warning"
                                action={
                                    <Button color="inherit" size="small" disabled={running || info.isFetching || refresh.isPending} onClick={() => refresh.mutate()}>
                                        再試行
                                    </Button>
                                }
                            >
                                最新情報を取得できませんでした。取得済みの情報がある場合は前回の情報を表示しています: {info.data.targets.error}
                            </Alert>
                        )}
                        {info.data.targets.stable?.relation === 'behind' && info.data.targets.stable.canApply && (
                            <Alert severity="warning">
                                安定版 {info.data.targets.stable.label} は現在より古いバージョンですが、DB互換性を妨げる不可逆な変更がないためロールバックできます。
                            </Alert>
                        )}
                        {info.data.targets.stable !== null && !info.data.targets.stable.canApply && (
                            <Alert severity="info">
                                安定版 {info.data.targets.stable.label} は更新対象にできません。
                                {info.data.targets.stable.blockedReason === null ? '' : ` ${info.data.targets.stable.blockedReason}`}
                            </Alert>
                        )}
                        <Box>
                            <Typography variant="overline" color="text.secondary">
                                現在
                            </Typography>
                            <Typography variant="h6">v{info.data.version}</Typography>
                            <Typography variant="body2" color="text.secondary">
                                {info.data.branch ?? 'detached HEAD'} / {info.data.commit?.slice(0, 8) ?? '不明'}
                            </Typography>
                        </Box>
                        <FormControl size="small" sx={{ width: 240 }} disabled={running || !canManageVersion}>
                            <InputLabel>パッケージ管理</InputLabel>
                            <Select label="パッケージ管理" value={packageManager} onChange={event => setPackageManager(event.target.value as SystemUpdatePackageManager)}>
                                <MenuItem value="auto">自動判定（{info.data.packageManager}）</MenuItem>
                                <MenuItem value="npm">npm</MenuItem>
                                <MenuItem value="pnpm">pnpm</MenuItem>
                            </Select>
                        </FormControl>
                        {!info.data.isClean && info.data.gitError === null && info.data.isGitRepository && (
                            <FormControlLabel
                                control={<Checkbox checked={preserveLocalChanges} disabled={!canManageVersion} onChange={event => setPreserveLocalChanges(event.target.checked)} />}
                                label="未コミットの変更を退避して上書き更新する"
                            />
                        )}
                        {info.data.targets.develop?.canApply && (
                            <Alert severity="error" variant="outlined">
                                <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                                    develop版への更新は危険です
                                </Typography>
                                <Typography variant="body2">
                                    develop版はテストされていない開発中のコードです。更新後にNeoEPGStationが起動できなくなり、手動での復旧が必要になる可能性があります。
                                </Typography>
                            </Alert>
                        )}
                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                            <Button
                                variant="contained"
                                startIcon={<SystemUpdateAltOutlined />}
                                disabled={!canStartUpdate('stable', preserveLocalChanges)}
                                onClick={() => begin('stable')}
                            >
                                安定版 {info.data.targets.stable?.label ?? '取得不可'}
                                {relationSuffix(info.data.targets.stable?.relation)} へ{info.data.targets.stable?.relation === 'behind' ? '戻す' : '更新'}
                            </Button>
                            <Button
                                variant="outlined"
                                startIcon={<SystemUpdateAltOutlined />}
                                disabled={!canStartUpdate('develop', preserveLocalChanges)}
                                onClick={() => begin('develop')}
                            >
                                {info.data.targets.develop?.label ?? 'develop取得不可'}
                                {relationSuffix(info.data.targets.develop?.relation)} へ更新
                            </Button>
                            <Button disabled={running || info.isFetching || refresh.isPending} onClick={() => refresh.mutate()}>
                                更新情報を再取得
                            </Button>
                        </Stack>
                        {job !== null && job !== undefined && (
                            <Stack spacing={1}>
                                <Typography variant="subtitle1">処理結果: {statusLabel[job.status] ?? job.status}</Typography>
                                {running && <LinearProgress />}
                                <Typography variant="body2">段階: {job.stage}</Typography>
                                {job.error !== null && <Alert severity={job.status === 'rolled-back' ? 'warning' : 'error'}>{job.error}</Alert>}
                                {job.stashCommit !== null && <Alert severity="info">更新前のローカル変更はstash {job.stashCommit.slice(0, 12)} に保存されています。</Alert>}
                                <Box
                                    ref={logRef}
                                    component="pre"
                                    onScroll={event => {
                                        const logElement = event.currentTarget;
                                        followLogsRef.current = logElement.scrollHeight - logElement.scrollTop - logElement.clientHeight < 24;
                                    }}
                                    sx={{
                                        m: 0,
                                        p: 1.5,
                                        height: 300,
                                        minHeight: 300,
                                        maxHeight: 300,
                                        overflow: 'auto',
                                        bgcolor: 'background.default',
                                        borderRadius: 1,
                                        fontSize: '0.75rem',
                                        whiteSpace: 'pre-wrap',
                                    }}
                                >
                                    {job.logs.join('\n')}
                                </Box>
                                {job.restartRequired && (
                                    <Alert severity="success" sx={{ '& .MuiAlert-message': { width: '100%', minWidth: 0 } }}>
                                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { xs: 'flex-start', sm: 'center' } }}>
                                            <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
                                                更新は完了しています。サービス管理下で再起動すると新しいバージョンが反映されます。手動起動中は端末から再起動してください。
                                            </Typography>
                                            <Button
                                                color="inherit"
                                                startIcon={<RestartAltOutlined />}
                                                disabled={!canManageVersion || restart.isPending || restartRequested}
                                                onClick={() => restart.mutate()}
                                                sx={{ minWidth: 96, flexShrink: 0, whiteSpace: 'nowrap', alignSelf: { xs: 'flex-end', sm: 'center' } }}
                                            >
                                                {restartRequested ? '再起動中…' : '再起動'}
                                            </Button>
                                        </Stack>
                                    </Alert>
                                )}
                            </Stack>
                        )}
                    </Stack>
                )}
            </DialogContent>
            <DialogActions>
                <Button color="inherit" variant="outlined" onClick={onClose} disabled={running}>
                    閉じる
                </Button>
            </DialogActions>
            <Dialog
                open={open && confirmation !== null}
                onClose={() => setConfirmation(null)}
                maxWidth="xs"
                fullWidth
                aria-labelledby="system-update-confirm-title"
                aria-describedby="system-update-confirm-message"
                slotProps={{ paper: { sx: programDialogPaper } }}
            >
                <DialogTitle id="system-update-confirm-title">Web更新の確認</DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography id="system-update-confirm-message" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                        {confirmation?.message}
                    </Typography>
                    {confirmation !== null && !canConfirm && (
                        <Alert severity="warning" sx={{ mt: 2 }}>
                            更新条件が変わりました。確認画面を閉じて、対象を選び直してください。
                        </Alert>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button autoFocus color="inherit" variant="outlined" onClick={() => setConfirmation(null)}>
                        キャンセル
                    </Button>
                    <Button
                        variant="contained"
                        disabled={!canConfirm}
                        onClick={() => {
                            if (!canConfirm || confirmation === null) return;
                            setConfirmation(null);
                            start.mutate(confirmation.request);
                        }}
                    >
                        続行
                    </Button>
                </DialogActions>
            </Dialog>
        </Dialog>
    );
}
