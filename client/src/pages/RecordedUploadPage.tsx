import AddOutlined from '@mui/icons-material/AddOutlined';
import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import DeleteOutlineOutlined from '@mui/icons-material/DeleteOutlineOutlined';
import UploadOutlined from '@mui/icons-material/UploadOutlined';
import { Alert, Box, Button, Card, CardContent, CircularProgress, FormControl, IconButton, InputLabel, MenuItem, Select, Stack, TextField, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateNewRecordedOption, UploadVideoFileOption, VideoFileType } from '../../../api';
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { ChannelSelector } from '../components/ChannelSelector';
import { DateTextInput, TimeTextInput } from '../components/DateTimeInput';
import { UserSelector } from '../components/UserSelector';
import { api } from '../core/api/queries';
import { jstDateTimeToEpoch } from '../core/jst';
import { inferUploadFilename } from '../core/media/uploadFilename';
import { useAppBack } from '../core/navigation';
import { useNotifications } from '../core/notifications/Notifications';
import type { ActiveUserId } from '../core/storage/activeUser';

interface UploadFileState {
    key: number;
    file: File;
    viewName: string;
    fileType: VideoFileType;
    parentDirectoryName: string;
    subDirectory: string;
}

export function RecordedUploadPage(): ReactNode {
    const navigate = useNavigate();
    const goBack = useAppBack('/recorded');
    const queryClient = useQueryClient();
    const { notify } = useNotifications();
    const nextKey = useRef(1);
    const [userId, setUserId] = useState<ActiveUserId>(null);
    const [channelId, setChannelId] = useState<number | ''>('');
    const [date, setDate] = useState('');
    const [dateInputValid, setDateInputValid] = useState(true);
    const [time, setTime] = useState('');
    const [timeInputValid, setTimeInputValid] = useState(true);
    const [duration, setDuration] = useState('');
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [extended, setExtended] = useState('');
    const [files, setFiles] = useState<UploadFileState[]>([]);
    const [uploading, setUploading] = useState(false);
    const [unconfirmedCleanupIds, setUnconfirmedCleanupIds] = useState<number[]>([]);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const channels = useQuery({ queryKey: ['channels'], queryFn: api.getChannels, staleTime: 60_000 });
    const config = useQuery({ queryKey: ['config'], queryFn: api.getConfig, staleTime: Number.POSITIVE_INFINITY });
    const onUserChange = useCallback((value: ActiveUserId) => setUserId(value), []);
    const channelOptions = useMemo(
        () => (channels.data ?? []).map(channel => ({ id: channel.id, label: channel.name, searchText: `${channel.name} ${channel.halfWidthName}` })),
        [channels.data],
    );
    const primaryIsM2ts = files[0]?.file.name.toLowerCase().endsWith('.m2ts') === true;

    const addFiles = (event: ChangeEvent<HTMLInputElement>): void => {
        const selected = Array.from(event.target.files ?? []);
        const parent = config.data?.recorded[0] ?? '';
        const inferred = selected.map(file => ({ file, inference: inferUploadFilename(file.name) }));
        const primary = inferred[0]?.inference;
        if (primary !== undefined) {
            const inferredDate = primary.date;
            const inferredTime = primary.time;
            const inferredName = primary.programName;
            if (inferredDate !== undefined) {
                if (date.length === 0) setDateInputValid(true);
                setDate(current => current || inferredDate);
            }
            if (inferredTime !== undefined) {
                if (time.length === 0) setTimeInputValid(true);
                setTime(current => current || inferredTime);
            }
            if (inferredName !== undefined) setName(current => current || inferredName);
        }
        setFiles(current => [
            ...current,
            ...inferred.map(({ file, inference }) => ({
                key: nextKey.current++,
                file,
                viewName: inference.viewName,
                fileType: inference.fileType,
                parentDirectoryName: parent,
                subDirectory: '',
            })),
        ]);
        event.target.value = '';
    };
    const updateFile = (key: number, update: Partial<UploadFileState>): void => {
        setFiles(current => current.map(item => (item.key === key ? { ...item, ...update } : item)));
    };
    const hasCompleteStartAt = date.length > 0 && time.length > 0;
    const hasPartialStartAt = (date.length > 0 || time.length > 0) && !hasCompleteStartAt;
    const hasValidDuration = duration.length === 0 || Number(duration) > 0;
    const hasManualProgramInfo = typeof channelId === 'number' && hasCompleteStartAt && Number(duration) > 0 && name.trim().length > 0;
    const canUpload =
        typeof userId === 'number' &&
        (primaryIsM2ts ? dateInputValid && timeInputValid && !hasPartialStartAt && hasValidDuration : hasManualProgramInfo) &&
        files.length > 0 &&
        files.every(file => file.viewName.trim().length > 0 && file.parentDirectoryName.length > 0);

    const upload = async (): Promise<void> => {
        if (!canUpload || typeof userId !== 'number') return;
        const startAt = hasCompleteStartAt ? jstDateTimeToEpoch(date, time) : undefined;
        if (hasCompleteStartAt && startAt === undefined) {
            notify('日付または時刻が不正です。', 'error');
            return;
        }
        setUploading(true);
        let recordedId: number | undefined;
        try {
            let filesToAttach = files;
            if (primaryIsM2ts) {
                const primary = files[0];
                if (primary === undefined) return;
                const remaining = files.slice(1);
                const uploadOption: UploadVideoFileOption = {
                    userId,
                    parentDirectoryName: primary.parentDirectoryName,
                    viewName: primary.viewName.trim(),
                    fileType: primary.fileType,
                    file: primary.file,
                };
                if (typeof channelId === 'number') uploadOption.channelId = channelId;
                if (startAt !== undefined) uploadOption.startAt = startAt;
                if (Number(duration) > 0) uploadOption.duration = Number(duration) * 60_000;
                if (name.trim().length > 0) uploadOption.name = name.trim();
                if (description.trim().length > 0) uploadOption.description = description.trim();
                if (extended.trim().length > 0) uploadOption.extended = extended.trim();
                if (primary.subDirectory.trim().length > 0) uploadOption.subDirectory = primary.subDirectory.trim();
                recordedId = await api.uploadVideo(uploadOption);
                filesToAttach = remaining;
            } else {
                if (typeof channelId !== 'number' || startAt === undefined) return;
                const option: CreateNewRecordedOption = {
                    userId,
                    channelId,
                    startAt,
                    endAt: startAt + Number(duration) * 60_000,
                    name: name.trim(),
                };
                if (description.trim().length > 0) option.description = description.trim();
                if (extended.trim().length > 0) option.extended = extended.trim();
                recordedId = await api.createRecorded(option);
            }
            for (const item of filesToAttach) {
                const uploadOption: UploadVideoFileOption = {
                    recordedId,
                    parentDirectoryName: item.parentDirectoryName,
                    viewName: item.viewName.trim(),
                    fileType: item.fileType,
                    file: item.file,
                };
                if (item.subDirectory.trim().length > 0) uploadOption.subDirectory = item.subDirectory.trim();
                await api.uploadVideo(uploadOption);
            }
        } catch (error) {
            const id = recordedId;
            if (id !== undefined) {
                try {
                    await api.deleteRecorded(id);
                } catch (cleanupError) {
                    const alreadyDeleted = cleanupError instanceof Error && cleanupError.message === 'RecordedIdIsNotFound';
                    if (mountedRef.current && !alreadyDeleted) setUnconfirmedCleanupIds(ids => (ids.includes(id) ? ids : [...ids, id]));
                }
            }
            if (mountedRef.current) notify(`アップロードに失敗しました: ${error instanceof Error ? error.message : String(error)}`, 'error');
            return;
        } finally {
            if (recordedId !== undefined) {
                await Promise.allSettled([queryClient.invalidateQueries({ queryKey: ['recorded'] }), queryClient.invalidateQueries({ queryKey: ['recorded-options'] })]);
            }
            if (mountedRef.current) setUploading(false);
        }
        if (mountedRef.current) {
            notify('アップロードが完了しました。', 'success');
            void navigate(`/recorded/detail/${recordedId}`, { state: { appBack: '/recorded/upload' } });
        }
    };

    return (
        <>
            <PageHeader
                title="アップロード"
                actions={
                    <Button startIcon={<ArrowBackOutlined />} onClick={goBack}>
                        戻る
                    </Button>
                }
            />
            <Box sx={{ p: { xs: 2, md: 3 }, maxWidth: 900, mx: 'auto' }}>
                <Stack spacing={2}>
                    <Card variant="outlined">
                        <CardContent>
                            <Typography variant="h6" sx={{ mb: 2 }}>
                                番組情報
                            </Typography>
                            {primaryIsM2ts && (
                                <Typography color="text.secondary" sx={{ mb: 2 }}>
                                    M2TSでは、空欄の放送局・開始日時・長さ・番組名・概要・詳細をファイル内のEITから取得します。
                                </Typography>
                            )}
                            <Stack spacing={2}>
                                <UserSelector value={userId} onChange={onUserChange} includeMaster={false} />
                                <ChannelSelector
                                    required={!primaryIsM2ts}
                                    options={channelOptions}
                                    value={channelId}
                                    loading={channels.isLoading}
                                    placeholder="局名を入力して選択"
                                    onChange={setChannelId}
                                />
                                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                                    <DateTextInput label="開始日" value={date} onChange={setDate} onValidityChange={setDateInputValid} />
                                    <TimeTextInput label="開始時刻" value={time} onChange={setTime} onValidityChange={setTimeInputValid} />
                                    <TextField
                                        fullWidth
                                        label="長さ（分）"
                                        type="number"
                                        value={duration}
                                        onChange={event => setDuration(event.target.value)}
                                        slotProps={{ htmlInput: { min: 1 } }}
                                    />
                                </Stack>
                                <TextField required={!primaryIsM2ts} label="番組名" value={name} onChange={event => setName(event.target.value)} />
                                <TextField label="概要" value={description} onChange={event => setDescription(event.target.value)} multiline minRows={2} />
                                <TextField label="詳細" value={extended} onChange={event => setExtended(event.target.value)} multiline minRows={3} />
                            </Stack>
                        </CardContent>
                    </Card>
                    <Card variant="outlined">
                        <CardContent>
                            <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
                                <Typography variant="h6">ビデオファイル</Typography>
                                <Button component="label" variant="outlined" startIcon={<AddOutlined />}>
                                    ファイル追加
                                    <input hidden type="file" multiple onChange={addFiles} />
                                </Button>
                            </Stack>
                            {files.length === 0 ? (
                                <Typography color="text.secondary">アップロードするファイルを追加してください。</Typography>
                            ) : (
                                <Stack spacing={2}>
                                    {files.map(item => (
                                        <Box key={item.key} sx={{ borderTop: 1, borderColor: 'divider', pt: 2 }}>
                                            <Stack direction="row" sx={{ alignItems: 'center', mb: 1 }}>
                                                <Typography sx={{ flex: 1, wordBreak: 'break-all' }}>{item.file.name}</Typography>
                                                <IconButton aria-label="ファイルを削除" onClick={() => setFiles(current => current.filter(value => value.key !== item.key))}>
                                                    <DeleteOutlineOutlined />
                                                </IconButton>
                                            </Stack>
                                            <Stack spacing={1.5}>
                                                <TextField
                                                    label="ファイルタイプ名"
                                                    value={item.viewName}
                                                    onChange={event => updateFile(item.key, { viewName: event.target.value })}
                                                />
                                                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                                                    <FormControl fullWidth>
                                                        <InputLabel>ファイルタイプ</InputLabel>
                                                        <Select
                                                            label="ファイルタイプ"
                                                            value={item.fileType}
                                                            onChange={event => updateFile(item.key, { fileType: event.target.value as VideoFileType })}
                                                        >
                                                            <MenuItem value="ts">TS</MenuItem>
                                                            <MenuItem value="encoded">エンコード済み</MenuItem>
                                                        </Select>
                                                    </FormControl>
                                                    <FormControl fullWidth>
                                                        <InputLabel>保存先</InputLabel>
                                                        <Select
                                                            label="保存先"
                                                            value={item.parentDirectoryName}
                                                            onChange={event => updateFile(item.key, { parentDirectoryName: event.target.value })}
                                                        >
                                                            {config.data?.recorded.map(value => (
                                                                <MenuItem key={value} value={value}>
                                                                    {value}
                                                                </MenuItem>
                                                            ))}
                                                        </Select>
                                                    </FormControl>
                                                </Stack>
                                                <TextField
                                                    label="サブディレクトリ"
                                                    value={item.subDirectory}
                                                    onChange={event => updateFile(item.key, { subDirectory: event.target.value })}
                                                />
                                            </Stack>
                                        </Box>
                                    ))}
                                </Stack>
                            )}
                        </CardContent>
                    </Card>
                    {unconfirmedCleanupIds.map(id => (
                        <Alert
                            key={id}
                            severity="warning"
                            action={
                                <Button component={RouterLink} to={`/recorded/detail/${id}`} state={{ appBack: '/recorded/upload' }} color="inherit" size="small">
                                    録画詳細を開く
                                </Button>
                            }
                        >
                            録画ID {id} の削除を確認できませんでした。一部のファイルが残っている可能性があります。
                        </Alert>
                    ))}
                    <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <Button
                            variant="contained"
                            size="large"
                            startIcon={uploading ? <CircularProgress size={18} /> : <UploadOutlined />}
                            disabled={!canUpload || uploading}
                            onClick={() => void upload()}
                        >
                            {uploading ? 'アップロード中' : 'アップロード'}
                        </Button>
                    </Box>
                </Stack>
            </Box>
        </>
    );
}
