import AccountCircleOutlined from '@mui/icons-material/AccountCircleOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import ControlPoint from '@mui/icons-material/ControlPoint';
import DeleteOutlineOutlined from '@mui/icons-material/DeleteOutlineOutlined';
import DeleteSweepOutlined from '@mui/icons-material/DeleteSweepOutlined';
import DriveFileMoveOutlined from '@mui/icons-material/DriveFileMoveOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import MoreVertOutlined from '@mui/icons-material/MoreVertOutlined';
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import SelectAllOutlined from '@mui/icons-material/SelectAllOutlined';
import UploadOutlined from '@mui/icons-material/UploadOutlined';
import {
    Box,
    Alert,
    Autocomplete,
    Button,
    Card,
    Checkbox,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    Divider,
    FormControl,
    FormControlLabel,
    IconButton,
    InputLabel,
    LinearProgress,
    ListSubheader,
    List,
    ListItemButton,
    ListItemIcon,
    ListItemText,
    Menu,
    MenuItem,
    Popover,
    Select,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableRow,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Tooltip,
    Typography,
    useMediaQuery,
} from '@mui/material';
import type { Theme } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AddManualEncodeProgramOption, GetRecordedOption, RecordedCleanupPlanResult, RecordedItem, VideoFileId } from '../../../api';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { ChannelSelector } from '../components/ChannelSelector';
import { DateTextInput } from '../components/DateTimeInput';
import { RecordedDropInfo } from '../components/RecordedDropInfo';
import { RecordedItemActions } from '../components/RecordedItemActions';
import { RecordedBulkEncodeDialog } from '../components/RecordedBulkEncodeDialog';
import { MulticastIcon } from '../components/icons/MulticastIcon';
import { UserSelector } from '../components/UserSelector';
import { VueCompatiblePagination } from '../components/VueCompatiblePagination';
import { programDialogClose, programDialogFields, programDialogPaper } from '../components/programDialogStyles';
import { api } from '../core/api/queries';
import { createRecordedRelatedSearchOption } from '../core/media/recorded';
import type { BulkEncodeResult } from '../core/media/recordedBulkEncode';
import {
    createRecordedBulkDeleteTargets,
    deleteRecordedBulkTargets,
    getRecordedDeleteFileNames,
    type RecordedBulkDeleteOption,
    type RecordedBulkDeleteTarget,
} from '../core/media/recordedBulkDelete';
import { useNotifications } from '../core/notifications/Notifications';
import { withBasePath } from '../core/path';
import { formatProgramTime, genreNames, programDuration } from '../core/program';
import type { ActiveUserId } from '../core/storage/activeUser';
import { loadAddEncodeSettings, saveAddEncodeSettings } from '../core/storage/encode';
import { useSettings } from '../core/storage/settings';

interface RecordedFilters {
    keyword: string;
    ruleId: number | '';
    manualOnly: boolean;
    channelId: number | '';
    genre: number | '';
    encodeModes: string[];
    encodeModeMatch: 'include' | 'only';
    hasOriginalFile: boolean;
    hasDrop: boolean;
    hasError: boolean;
    hasScrambling: boolean;
    startDate: string;
    endDate: string;
    dateMode: 'range' | 'specific';
    year: string;
    month: string;
    day: string;
}

const emptyFilters: RecordedFilters = {
    keyword: '',
    ruleId: '',
    manualOnly: false,
    channelId: '',
    genre: '',
    encodeModes: [],
    encodeModeMatch: 'include',
    hasOriginalFile: false,
    hasDrop: false,
    hasError: false,
    hasScrambling: false,
    startDate: '',
    endDate: '',
    dateMode: 'range',
    year: '',
    month: '',
    day: '',
};

function formatElapsedTime(totalSeconds: number): string {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds].map(value => String(value).padStart(2, '0')).join(':');
}

function formatFileSize(size: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let unitIndex = 0;
    let value = Math.max(0, size);
    while (value >= 1000 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    return `${value.toFixed(1)}${units[unitIndex]}`;
}

interface RecordedReturnPosition {
    url: string;
    recordedId: number;
    scrollY: number;
    savedAt: number;
}

let recordedReturnPosition: RecordedReturnPosition | null = null;
const RECORDED_RETURN_POSITION_MAX_AGE_MS = 30 * 60 * 1000;

const recordedFilterParamNames = [
    'keyword',
    'ruleId',
    'manualOnly',
    'channelId',
    'genre',
    'encodeMode',
    'encodeModes',
    'encodeModeMatch',
    'hasOriginalFile',
    'hasDrop',
    'hasError',
    'hasScrambling',
    'startDate',
    'endDate',
    'dateMode',
    'recordedDateMode',
    'year',
    'recordedYear',
    'month',
    'recordedMonth',
    'day',
    'recordedDay',
    'recordedStartAt',
    'recordedEndAt',
] as const;

function parseFilterNumber(value: string | null, minimum: number): number | '' {
    if (value === null) return '';
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= minimum ? number : '';
}

function isTrueQuery(value: string | null): boolean {
    return value === '1' || value === 'true';
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function jstDateInput(value: number, endExclusive = false): string {
    const date = new Date((endExclusive ? value - 1 : value) + JST_OFFSET_MS);
    if (!Number.isFinite(date.getTime())) return '';
    const year = date.getUTCFullYear().toString(10).padStart(4, '0');
    const month = (date.getUTCMonth() + 1).toString(10).padStart(2, '0');
    const day = date.getUTCDate().toString(10).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function readRecordedFilters(params: URLSearchParams): RecordedFilters {
    const queryRuleId = parseFilterNumber(params.get('ruleId'), 0);
    const legacyEncodeModes = params.getAll('encodeModes');
    const recordedStartAtParam = params.get('recordedStartAt');
    const recordedEndAtParam = params.get('recordedEndAt');
    const recordedStartAt = recordedStartAtParam === null ? Number.NaN : Number(recordedStartAtParam);
    const recordedEndAt = recordedEndAtParam === null ? Number.NaN : Number(recordedEndAtParam);
    return {
        keyword: params.get('keyword') ?? '',
        ruleId: queryRuleId === 0 ? '' : queryRuleId,
        manualOnly: queryRuleId === 0 || isTrueQuery(params.get('manualOnly')),
        channelId: parseFilterNumber(params.get('channelId'), 1),
        genre: parseFilterNumber(params.get('genre'), 0),
        encodeModes: [...new Set([...params.getAll('encodeMode'), ...legacyEncodeModes].filter(value => value.length > 0))],
        encodeModeMatch: params.get('encodeModeMatch') === 'only' ? 'only' : 'include',
        hasOriginalFile: isTrueQuery(params.get('hasOriginalFile')),
        hasDrop: isTrueQuery(params.get('hasDrop')),
        hasError: isTrueQuery(params.get('hasError')),
        hasScrambling: isTrueQuery(params.get('hasScrambling')),
        startDate: params.get('startDate') ?? (Number.isFinite(recordedStartAt) ? jstDateInput(recordedStartAt) : ''),
        endDate: params.get('endDate') ?? (Number.isFinite(recordedEndAt) ? jstDateInput(recordedEndAt, true) : ''),
        dateMode: params.get('dateMode') === 'specific' || params.get('recordedDateMode') === 'specific' ? 'specific' : 'range',
        year: params.get('year') ?? params.get('recordedYear') ?? '',
        month: params.get('month') ?? params.get('recordedMonth') ?? '',
        day: params.get('day') ?? params.get('recordedDay') ?? '',
    };
}

function writeRecordedFilters(params: URLSearchParams, filters: RecordedFilters): void {
    for (const name of recordedFilterParamNames) params.delete(name);
    if (filters.keyword.length > 0) params.set('keyword', filters.keyword);
    if (filters.manualOnly) params.set('ruleId', '0');
    else if (typeof filters.ruleId === 'number') params.set('ruleId', filters.ruleId.toString(10));
    if (typeof filters.channelId === 'number') params.set('channelId', filters.channelId.toString(10));
    if (typeof filters.genre === 'number') params.set('genre', filters.genre.toString(10));
    for (const encodeMode of filters.encodeModes) params.append('encodeModes', encodeMode);
    if (filters.encodeModeMatch === 'only') params.set('encodeModeMatch', 'only');
    if (filters.hasOriginalFile) params.set('hasOriginalFile', 'true');
    if (filters.hasDrop) params.set('hasDrop', 'true');
    if (filters.hasError) params.set('hasError', 'true');
    if (filters.hasScrambling) params.set('hasScrambling', 'true');
    if (filters.dateMode === 'specific') {
        const range = specificDateRange(filters);
        if (range.start !== undefined) params.set('recordedDateMode', 'specific');
        if (filters.year.length > 0) params.set('recordedYear', filters.year);
        if (filters.month.length > 0) params.set('recordedMonth', filters.month);
        if (filters.day.length > 0) params.set('recordedDay', filters.day);
        if (range.start !== undefined) params.set('recordedStartAt', range.start.toString(10));
        if (range.end !== undefined) params.set('recordedEndAt', (range.end + 1).toString(10));
    } else {
        const start = toStartOfDay(filters.startDate);
        const end = toEndOfDay(filters.endDate);
        if (start !== undefined || end !== undefined) params.set('recordedDateMode', 'range');
        if (start !== undefined) params.set('recordedStartAt', start.toString(10));
        if (end !== undefined) params.set('recordedEndAt', (end + 1).toString(10));
    }
}

interface LocalDateParts {
    year: number;
    month: number;
    day: number;
}

function createJstDateStart(year: number, monthIndex: number, day: number): number {
    const date = new Date(0);
    date.setUTCFullYear(year, monthIndex, day);
    date.setUTCHours(0, 0, 0, 0);
    return date.getTime() - JST_OFFSET_MS;
}

function isJstDate(timestamp: number, year: number, monthIndex: number, day: number): boolean {
    const date = new Date(timestamp + JST_OFFSET_MS);
    return date.getUTCFullYear() === year && date.getUTCMonth() === monthIndex && date.getUTCDate() === day;
}

function parseLocalDate(value: string): LocalDateParts | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (match === null) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = createJstDateStart(year, month - 1, day);
    if (year < 1 || !isJstDate(date, year, month - 1, day)) return null;
    return { year, month, day };
}

function specificDateRange(filters: RecordedFilters): { start?: number; end?: number } {
    if (filters.year.length === 0) return {};
    const year = Number(filters.year);
    const month = filters.month === '' ? undefined : Number(filters.month);
    const day = filters.day === '' ? undefined : Number(filters.day);
    if (!Number.isInteger(year) || year < 1 || year > 9999) return {};
    if (month !== undefined && (!Number.isInteger(month) || month < 1 || month > 12)) return {};
    if (day !== undefined && (month === undefined || !Number.isInteger(day))) return {};
    const startDate = createJstDateStart(year, (month ?? 1) - 1, day ?? 1);
    if (!isJstDate(startDate, year, (month ?? 1) - 1, day ?? 1)) return {};
    const endDate =
        day !== undefined ? createJstDateStart(year, month! - 1, day + 1) : month !== undefined ? createJstDateStart(year, month, 1) : createJstDateStart(year + 1, 0, 1);
    return { start: startDate, end: endDate - 1 };
}

function recordedDateError(filters: RecordedFilters, startDateInputValid: boolean, endDateInputValid: boolean): string | null {
    if (filters.dateMode === 'range') {
        if (!startDateInputValid || !endDateInputValid) return '録画日の指定が不正です';
        const start = filters.startDate.length > 0 ? parseLocalDate(filters.startDate) : null;
        const end = filters.endDate.length > 0 ? parseLocalDate(filters.endDate) : null;
        if ((filters.startDate.length > 0 && start === null) || (filters.endDate.length > 0 && end === null)) return '録画日の指定が不正です';
        if (start !== null && end !== null) {
            const startAt = createJstDateStart(start.year, start.month - 1, start.day);
            const endExclusive = createJstDateStart(end.year, end.month - 1, end.day + 1);
            if (startAt >= endExclusive) return '録画日の指定が不正です';
        }
        return null;
    }

    if (filters.year.length === 0) return filters.month.length > 0 || filters.day.length > 0 ? '録画日の指定が不正です' : null;
    const year = Number(filters.year);
    const month = filters.month.length === 0 ? undefined : Number(filters.month);
    const day = filters.day.length === 0 ? undefined : Number(filters.day);
    if (!Number.isInteger(year) || year < 1 || year > 9999) return '録画日の指定が不正です';
    if (month !== undefined && (!Number.isInteger(month) || month < 1 || month > 12)) return '録画日の指定が不正です';
    if (day !== undefined) {
        if (month === undefined || !Number.isInteger(day)) return '録画日の指定が不正です';
        const date = createJstDateStart(year, month - 1, day);
        if (!isJstDate(date, year, month - 1, day)) return '録画日の指定が不正です';
    }
    return null;
}

function recordedTime(item: RecordedItem): string {
    const start = new Intl.DateTimeFormat('ja-JP', {
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone: 'Asia/Tokyo',
    }).format(new Date(item.startAt));
    return `${start} - ${formatProgramTime(item.endAt)} (${programDuration(item)} m)`;
}

function toStartOfDay(value: string): number | undefined {
    if (value.length === 0) return undefined;
    const date = parseLocalDate(value);
    return date === null ? undefined : createJstDateStart(date.year, date.month - 1, date.day);
}

function toEndOfDay(value: string): number | undefined {
    const date = parseLocalDate(value);
    return date === null ? undefined : createJstDateStart(date.year, date.month - 1, date.day + 1) - 1;
}

interface RecordedThumbnailRevealState {
    late: Set<number>;
    failed: Set<number>;
}

async function waitForRecordedThumbnails(items: RecordedItem[]): Promise<RecordedThumbnailRevealState> {
    const thumbnailIds = [...new Set(items.map(item => item.thumbnails?.[0]).filter((thumbnail): thumbnail is number => typeof thumbnail === 'number'))];
    if (thumbnailIds.length === 0) return { late: new Set(), failed: new Set() };

    const statuses = new Map<number, 'ready' | 'failed'>();
    const preload = Promise.all(
        thumbnailIds.map(
            thumbnailId =>
                new Promise<void>(resolve => {
                    const image = new Image();
                    let settled = false;
                    const finish = (status: 'ready' | 'failed'): void => {
                        if (settled) return;
                        settled = true;
                        statuses.set(thumbnailId, status);
                        resolve();
                    };
                    image.onload = () => finish('ready');
                    image.onerror = () => finish('failed');
                    image.src = withBasePath(`/api/thumbnails/${thumbnailId}`);
                    if (image.complete) finish(image.naturalWidth > 0 ? 'ready' : 'failed');
                }),
        ),
    );
    // Do not let a slow or unavailable thumbnail hold the whole page hostage.
    await Promise.race([preload, new Promise(resolve => window.setTimeout(resolve, 400))]);
    return {
        late: new Set(thumbnailIds.filter(thumbnailId => !statuses.has(thumbnailId))),
        failed: new Set(thumbnailIds.filter(thumbnailId => statuses.get(thumbnailId) === 'failed')),
    };
}

function createRecordedRequestOption(
    filters: RecordedFilters,
    page: number,
    userId: ActiveUserId,
    settings: { isHalfWidthDisplayed: boolean; recordedLength: number },
): GetRecordedOption {
    const specificRange = specificDateRange(filters);
    return {
        isHalfWidth: settings.isHalfWidthDisplayed,
        offset: (page - 1) * settings.recordedLength,
        limit: settings.recordedLength,
        keyword: filters.keyword.length === 0 ? undefined : filters.keyword,
        ruleId: filters.manualOnly ? 0 : typeof filters.ruleId === 'number' ? filters.ruleId : undefined,
        channelId: typeof filters.channelId === 'number' ? filters.channelId : undefined,
        genre: typeof filters.genre === 'number' ? filters.genre : undefined,
        encodeModes: filters.encodeModes.length === 0 ? undefined : filters.encodeModes,
        encodeModeMatch: filters.encodeModes.length === 0 ? undefined : filters.encodeModeMatch,
        hasOriginalFile: filters.hasOriginalFile || undefined,
        hasDrop: filters.hasDrop || undefined,
        hasError: filters.hasError || undefined,
        hasScrambling: filters.hasScrambling || undefined,
        recordedStartAt: filters.dateMode === 'range' ? toStartOfDay(filters.startDate) : specificRange.start,
        recordedEndAt: filters.dateMode === 'range' ? toEndOfDay(filters.endDate) : specificRange.end,
        userId: typeof userId === 'number' ? userId : undefined,
    };
}

function RecordedThumbnail({ thumbnailId, fadeIn, failed }: { thumbnailId?: number; fadeIn: boolean; failed: boolean }): ReactNode {
    const [loaded, setLoaded] = useState(!fadeIn);
    const [loadFailed, setLoadFailed] = useState(failed);

    if (thumbnailId === undefined || failed || loadFailed) return null;

    return (
        <Box
            component="img"
            src={withBasePath(`/api/thumbnails/${thumbnailId}`)}
            alt=""
            loading="eager"
            onLoad={() => setLoaded(true)}
            onError={() => setLoadFailed(true)}
            sx={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: 'block',
                opacity: loaded ? 1 : 0,
                transition: fadeIn ? 'opacity 180ms ease' : 'none',
            }}
        />
    );
}

function RecordedCard({
    item,
    channel,
    editMode,
    selected,
    focused,
    showDrop,
    fadeThumbnail,
    failedThumbnail,
    onOpen,
    onEncode,
    onStop,
    onSelect,
    onSearch,
    onChanged,
    onDeleted,
}: {
    item: RecordedItem;
    channel: string;
    editMode: boolean;
    selected: boolean;
    focused: boolean;
    showDrop: boolean;
    fadeThumbnail: boolean;
    failedThumbnail: boolean;
    onOpen: () => void;
    onEncode: () => void;
    onStop: () => void;
    onSelect: () => void;
    onSearch: () => void;
    onChanged: () => void;
    onDeleted: () => void;
}): ReactNode {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const thumbnail = item.thumbnails?.[0];
    const clickCard = (): void => (editMode ? onSelect() : onOpen());
    return (
        <Card
            id={`recorded-card-${item.id}`}
            elevation={0}
            onDragStart={event => {
                if (editMode) event.preventDefault();
            }}
            sx={{
                width: '100%',
                maxWidth: { xs: 'none', sm: 300 },
                height: { xs: 108, sm: 'auto' },
                display: { xs: 'flex', sm: 'block' },
                overflow: 'hidden',
                cursor: 'pointer',
                outline: selected || focused ? 2 : 0,
                outlineColor: focused ? 'warning.main' : 'primary.main',
                bgcolor: selected ? 'action.selected' : focused ? 'action.hover' : 'background.paper',
                transition: 'box-shadow 120ms ease, transform 120ms ease',
                '&:hover': { boxShadow: 5, transform: 'translateY(-1px)' },
            }}
        >
            <Box
                onClick={clickCard}
                sx={{
                    position: 'relative',
                    width: { xs: '32%', sm: '100%' },
                    maxWidth: { xs: 190, sm: 'none' },
                    height: { xs: '100%', sm: 'auto' },
                    aspectRatio: { xs: 'auto', sm: '16 / 9' },
                    flexShrink: 0,
                    bgcolor: '#000',
                    overflow: 'hidden',
                }}
            >
                <RecordedThumbnail
                    key={`${thumbnail ?? 'none'}-${fadeThumbnail ? 'late' : 'ready'}-${failedThumbnail ? 'failed' : 'loadable'}`}
                    thumbnailId={thumbnail}
                    fadeIn={fadeThumbnail}
                    failed={failedThumbnail}
                />
                {editMode && (
                    <Checkbox
                        checked={selected}
                        sx={{
                            position: 'absolute',
                            top: 2,
                            left: 2,
                            color: 'common.white',
                            bgcolor: 'rgba(0,0,0,.68)',
                            '&.Mui-checked': { color: 'common.white' },
                            '&:hover': { bgcolor: 'rgba(0,0,0,.82)' },
                            '&.Mui-focusVisible': { outline: '2px solid white', outlineOffset: -2 },
                        }}
                    />
                )}
            </Box>
            <Box sx={{ p: 1, flex: 1, minWidth: 0, alignSelf: { xs: 'center', sm: 'auto' } }} onClick={clickCard}>
                <Stack direction="row" spacing={0.25} sx={{ alignItems: 'center' }}>
                    <Typography variant="body2" noWrap title={item.name} sx={{ flex: 1, fontWeight: 700 }}>
                        {item.name}
                    </Typography>
                    {!editMode && (
                        <IconButton
                            size="small"
                            aria-label="録画メニュー"
                            onClick={event => {
                                event.stopPropagation();
                                setAnchor(event.currentTarget);
                            }}
                        >
                            <MoreVertOutlined fontSize="small" />
                        </IconButton>
                    )}
                </Stack>
                <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
                    {channel}
                </Typography>
                <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
                    {recordedTime(item)}
                </Typography>
                <RecordedDropInfo
                    drop={item.dropLogFile}
                    videoFiles={item.videoFiles}
                    description={item.description}
                    isRecording={item.isRecording}
                    showDrop={showDrop}
                    noWrap
                    sx={{ display: 'block' }}
                />
            </Box>
            <RecordedItemActions
                item={item}
                anchorEl={anchor}
                onClose={() => setAnchor(null)}
                onSearch={onSearch}
                onEncode={onEncode}
                onStop={item.isEncoding ? onStop : undefined}
                onChanged={onChanged}
                onDeleted={onDeleted}
            />
        </Card>
    );
}

function RecordedTableRow({
    item,
    channel,
    editMode,
    selected,
    focused,
    showDrop,
    onOpen,
    onEncode,
    onStop,
    onSelect,
    onSearch,
    onChanged,
    onDeleted,
}: {
    item: RecordedItem;
    channel: string;
    editMode: boolean;
    selected: boolean;
    focused: boolean;
    showDrop: boolean;
    onOpen: () => void;
    onEncode: () => void;
    onStop: () => void;
    onSelect: () => void;
    onSearch: () => void;
    onChanged: () => void;
    onDeleted: () => void;
}): ReactNode {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    return (
        <TableRow
            id={`recorded-card-${item.id}`}
            hover
            selected={selected}
            onClick={() => (editMode ? onSelect() : onOpen())}
            sx={{ cursor: 'pointer', bgcolor: focused ? 'action.hover' : undefined, outline: focused ? 2 : 0, outlineColor: 'warning.main' }}
        >
            <TableCell sx={{ minWidth: 280 }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    {editMode && <Checkbox checked={selected} tabIndex={-1} />}
                    <Typography variant="body2" sx={{ fontWeight: 700 }}>
                        {item.name}
                    </Typography>
                    {showDrop && item.dropLogFile !== undefined && !item.isRecording && (
                        <RecordedDropInfo drop={item.dropLogFile} videoFiles={item.videoFiles} showDrop noWrap sx={{ flex: '0 0 auto' }} />
                    )}
                </Stack>
            </TableCell>
            <TableCell sx={{ minWidth: 150 }}>{channel}</TableCell>
            <TableCell sx={{ minWidth: 220, whiteSpace: 'nowrap' }}>{recordedTime(item)}</TableCell>
            <TableCell align="right" sx={{ width: 60 }} onClick={event => event.stopPropagation()}>
                {!editMode && (
                    <IconButton
                        size="small"
                        aria-label="録画メニュー"
                        onClick={event => {
                            event.stopPropagation();
                            setAnchor(event.currentTarget);
                        }}
                    >
                        <MoreVertOutlined fontSize="small" />
                    </IconButton>
                )}
                <RecordedItemActions
                    item={item}
                    anchorEl={anchor}
                    onClose={() => setAnchor(null)}
                    onSearch={onSearch}
                    onEncode={onEncode}
                    onStop={item.isEncoding ? onStop : undefined}
                    onChanged={onChanged}
                    onDeleted={onDeleted}
                />
            </TableCell>
        </TableRow>
    );
}

function RecordedEncodeDialog({ item, onClose, onChanged }: { item: RecordedItem | null; onClose: () => void; onChanged: () => void }): ReactNode {
    const queryClient = useQueryClient();
    const { notify } = useNotifications();
    const config = useQuery({ queryKey: ['config'], queryFn: api.getConfig, staleTime: Number.POSITIVE_INFINITY });
    const [initialSettings] = useState(loadAddEncodeSettings);
    const [sourceVideoFileId, setSourceVideoFileId] = useState<VideoFileId | ''>('');
    const [mode, setMode] = useState(initialSettings.encodeMode ?? '');
    const [sameDirectory, setSameDirectory] = useState(initialSettings.isSaveSameDirectory);
    const [parentDir, setParentDir] = useState(initialSettings.parentDirectory ?? '');
    const [directory, setDirectory] = useState('');
    const [removeOriginal, setRemoveOriginal] = useState(initialSettings.removeOriginal);
    const [updateThumbnail, setUpdateThumbnail] = useState(initialSettings.updateThumbnail);
    const files = item?.videoFiles ?? [];
    const sourceVideoFileExists = sourceVideoFileId !== '' && files.some(video => video.id === sourceVideoFileId);
    const canEncode = item !== null && sourceVideoFileExists && mode.length > 0 && (sameDirectory || parentDir.length > 0);

    const persistSettings = (): void => {
        saveAddEncodeSettings({
            encodeMode: mode.length > 0 ? mode : null,
            parentDirectory: parentDir.length > 0 ? parentDir : null,
            isSaveSameDirectory: sameDirectory,
            removeOriginal,
            updateThumbnail,
        });
    };
    const close = (): void => {
        if (addEncode.isPending) return;
        persistSettings();
        onClose();
    };
    const addEncode = useMutation({
        mutationFn: (option: AddManualEncodeProgramOption) => {
            if (item === null || !item.videoFiles?.some(video => video.id === option.sourceVideoFileId)) {
                return Promise.reject(new Error('選択した録画ファイルは存在しません。'));
            }
            return api.addManualEncode(option);
        },
        onSuccess: async () => {
            persistSettings();
            onClose();
            notify('エンコードキューに追加しました。', 'success');
            onChanged();
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['encode'] }), queryClient.invalidateQueries({ queryKey: ['recorded'] })]);
        },
        onError: error => notify(`エンコードを追加できません: ${error.message}`, 'error'),
    });

    useEffect(() => {
        if (item === null) return;
        const nextFiles = item.videoFiles ?? [];
        setSourceVideoFileId(current => (current !== '' && nextFiles.some(video => video.id === current) ? current : (nextFiles[0]?.id ?? '')));
    }, [item?.videoFiles]);
    useEffect(() => {
        if (item === null) return;
        setDirectory('');
    }, [item?.id]);
    useEffect(() => {
        const data = config.data;
        if (data === undefined) return;
        setMode(current => (data.encode.includes(current) ? current : (data.encode[0] ?? '')));
        setParentDir(current => (data.recorded.includes(current) ? current : (data.recorded[0] ?? '')));
    }, [config.data]);

    return (
        <Dialog
            open={item !== null}
            onClose={close}
            fullWidth
            maxWidth="sm"
            aria-labelledby="recorded-list-encode-title"
            slotProps={{
                paper: {
                    sx: theme => ({
                        ...programDialogPaper(theme),
                        '& .MuiDialogTitle-root': { ...programDialogPaper(theme)['& .MuiDialogTitle-root'], py: 1.5 },
                        '& .MuiDialogActions-root': { ...programDialogPaper(theme)['& .MuiDialogActions-root'], py: 1 },
                        '& .MuiCheckbox-root': { py: 0.5 },
                    }),
                },
            }}
        >
            <DialogTitle id="recorded-list-encode-title">{item?.name ?? '録画'}</DialogTitle>
            <IconButton aria-label="閉じる" disabled={addEncode.isPending} onClick={close} sx={programDialogClose}>
                <CloseOutlined />
            </IconButton>
            <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 1.5, bgcolor: 'action.hover' }}>
                <Stack spacing={1}>
                    <Box sx={programDialogFields}>
                        <FormControl fullWidth size="small">
                            <InputLabel>元ファイル</InputLabel>
                            <Select label="元ファイル" value={sourceVideoFileId} onChange={event => setSourceVideoFileId(Number(event.target.value))}>
                                {files.map(video => (
                                    <MenuItem key={video.id} value={video.id}>
                                        {video.name}
                                    </MenuItem>
                                ))}
                            </Select>
                        </FormControl>
                        <FormControl fullWidth size="small">
                            <InputLabel>エンコードプリセット</InputLabel>
                            <Select label="エンコードプリセット" value={mode} onChange={event => setMode(event.target.value)}>
                                {config.data?.encode.map(value => (
                                    <MenuItem key={value} value={value}>
                                        {value}
                                    </MenuItem>
                                ))}
                            </Select>
                        </FormControl>
                    </Box>
                    <Box sx={programDialogFields}>
                        <FormControl fullWidth size="small" disabled={sameDirectory}>
                            <InputLabel>保存先</InputLabel>
                            <Select label="保存先" value={parentDir} onChange={event => setParentDir(event.target.value)}>
                                {config.data?.recorded.map(value => (
                                    <MenuItem key={value} value={value}>
                                        {value}
                                    </MenuItem>
                                ))}
                            </Select>
                        </FormControl>
                        <TextField disabled={sameDirectory} size="small" label="サブディレクトリ" value={directory} onChange={event => setDirectory(event.target.value)} />
                    </Box>
                    <Stack spacing={0}>
                        <FormControlLabel
                            control={<Checkbox checked={sameDirectory} onChange={event => setSameDirectory(event.target.checked)} />}
                            label="元ファイルと同じ場所に保存"
                        />
                        <FormControlLabel control={<Checkbox checked={removeOriginal} onChange={event => setRemoveOriginal(event.target.checked)} />} label="元ファイル削除" />
                        <FormControlLabel control={<Checkbox checked={updateThumbnail} onChange={event => setUpdateThumbnail(event.target.checked)} />} label="サムネイル再生成" />
                    </Stack>
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button color="inherit" variant="outlined" disabled={addEncode.isPending} onClick={close}>
                    キャンセル
                </Button>
                <Button
                    variant="contained"
                    disabled={!canEncode || addEncode.isPending}
                    onClick={() => {
                        if (item === null || !sourceVideoFileExists) return;
                        const option: AddManualEncodeProgramOption = {
                            recordedId: item.id,
                            sourceVideoFileId,
                            mode,
                            removeOriginal,
                            updateThumbnail,
                            isSaveSameDirectory: sameDirectory,
                        };
                        if (!sameDirectory) {
                            option.parentDir = parentDir;
                            if (directory.trim().length > 0) option.directory = directory.trim();
                        }
                        addEncode.mutate(option);
                    }}
                >
                    追加
                </Button>
            </DialogActions>
        </Dialog>
    );
}

export function RecordedPage(): ReactNode {
    const navigate = useNavigate();
    const location = useLocation();
    const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
    const settings = useSettings();
    const queryClient = useQueryClient();
    const { notify } = useNotifications();
    const mobile = useMediaQuery((theme: Theme) => theme.breakpoints.down('sm'));
    const initialPage = Number(searchParams.get('page'));
    const initialUserId = searchParams.get('userId');
    const initialFocus = Number(searchParams.get('focus'));
    const currentListUrl = `${location.pathname}${location.search}`;
    const savedReturnPosition =
        recordedReturnPosition !== null && recordedReturnPosition.url === currentListUrl && Date.now() - recordedReturnPosition.savedAt <= RECORDED_RETURN_POSITION_MAX_AGE_MS
            ? recordedReturnPosition
            : null;
    const [userId, setUserId] = useState<ActiveUserId>(
        initialUserId === 'master' ? 'master' : Number.isSafeInteger(Number(initialUserId)) && Number(initialUserId) > 0 ? Number(initialUserId) : null,
    );
    const [page, setPage] = useState(Number.isSafeInteger(initialPage) && initialPage > 0 ? initialPage : 1);
    const [focusedRecordedId, setFocusedRecordedId] = useState<number | null>(
        Number.isSafeInteger(initialFocus) && initialFocus > 0 ? initialFocus : (savedReturnPosition?.recordedId ?? null),
    );
    const initialFilters = readRecordedFilters(searchParams);
    const [filters, setFilters] = useState<RecordedFilters>(initialFilters);
    const [draftFilters, setDraftFilters] = useState<RecordedFilters>(initialFilters);
    const [searchAnchor, setSearchAnchor] = useState<HTMLElement | null>(null);
    const [ruleSearchInput, setRuleSearchInput] = useState('');
    const [debouncedRuleSearchInput, setDebouncedRuleSearchInput] = useState('');
    const [startDateInputValid, setStartDateInputValid] = useState(true);
    const [endDateInputValid, setEndDateInputValid] = useState(true);
    const [dateInputGeneration, setDateInputGeneration] = useState(0);
    const [fileTypeMenuOpen, setFileTypeMenuOpen] = useState(false);
    const [mainMenuAnchor, setMainMenuAnchor] = useState<HTMLElement | null>(null);
    const [editMode, setEditMode] = useState(false);
    const [selected, setSelected] = useState<Set<number>>(new Set());
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [deleteOption, setDeleteOption] = useState<RecordedBulkDeleteOption>('all');
    const [deleteFileNames, setDeleteFileNames] = useState<string[]>([]);
    const deleteBusy = useRef(false);
    const [encodeTarget, setEncodeTarget] = useState<RecordedItem | null>(null);
    const [bulkEncodeTargets, setBulkEncodeTargets] = useState<RecordedItem[] | null>(null);
    const [bulkActionsOpen, setBulkActionsOpen] = useState(false);
    const [bulkUserOpen, setBulkUserOpen] = useState(false);
    const [bulkUserId, setBulkUserId] = useState<ActiveUserId>(null);
    const [moveOpen, setMoveOpen] = useState(false);
    const [moveSubDirectory, setMoveSubDirectory] = useState('');
    const [cleanupOpen, setCleanupOpen] = useState(false);
    const [cleanupConfirmOpen, setCleanupConfirmOpen] = useState(false);
    const [cleanupPath, setCleanupPath] = useState('');
    const [cleanupPlan, setCleanupPlan] = useState<RecordedCleanupPlanResult | null>(null);
    const [cleanupElapsedSeconds, setCleanupElapsedSeconds] = useState(0);
    const cleanupAutofillAttemptedRef = useRef(false);
    const cleanupAutofilledPathRef = useRef<string | null>(null);
    const specificMonthRef = useRef<HTMLInputElement>(null);
    const specificDayRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (searchAnchor === null || draftFilters.manualOnly) {
            setDebouncedRuleSearchInput('');
            return;
        }
        const timer = window.setTimeout(() => setDebouncedRuleSearchInput(ruleSearchInput.trim()), 250);
        return () => window.clearTimeout(timer);
    }, [draftFilters.manualOnly, ruleSearchInput, searchAnchor]);

    /**
     * Vue's router always pushed a new route when the recorded query changed.
     * Keep that behavior here, while making a no-op update a true no-op so
     * opening/closing the search menu cannot create duplicate history entries.
     */
    const navigateRecordedQuery = useCallback(
        (next: URLSearchParams, replace = false): void => {
            const nextSearch = next.toString();
            const currentSearch = location.search.startsWith('?') ? location.search.slice(1) : location.search;
            if (nextSearch === currentSearch) return;
            const target = `${location.pathname}${nextSearch.length > 0 ? `?${nextSearch}` : ''}`;
            void navigate(target, replace ? { replace: true } : undefined);
        },
        [location.pathname, location.search, navigate],
    );

    // A POP navigation keeps the RecordedPage mounted. Re-read all URL state
    // on every route change so the displayed page/filter never diverges from
    // the address bar (for example page 24 becoming page 4 after Back).
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const nextPageValue = Number(params.get('page'));
        const nextPage = Number.isSafeInteger(nextPageValue) && nextPageValue > 0 ? nextPageValue : 1;
        const nextUserIdValue = params.get('userId');
        const nextUserId: ActiveUserId =
            nextUserIdValue === 'master' ? 'master' : Number.isSafeInteger(Number(nextUserIdValue)) && Number(nextUserIdValue) > 0 ? Number(nextUserIdValue) : null;
        const nextFilters = readRecordedFilters(params);
        const nextFocusValue = Number(params.get('focus'));
        const nextFocus =
            Number.isSafeInteger(nextFocusValue) && nextFocusValue > 0
                ? nextFocusValue
                : recordedReturnPosition !== null && recordedReturnPosition.url === `${location.pathname}${location.search}`
                  ? recordedReturnPosition.recordedId
                  : null;

        setPage(nextPage);
        setUserId(nextUserId);
        setFilters(nextFilters);
        setDraftFilters(nextFilters);
        setStartDateInputValid(true);
        setEndDateInputValid(true);
        setDateInputGeneration(current => current + 1);
        // Keep a focus marker alive while the one-shot focus query is removed
        // with replace; otherwise the highlight disappears before scrolling.
        if (nextFocus !== null) setFocusedRecordedId(nextFocus);
    }, [location.pathname, location.search]);

    useEffect(() => {
        if (!searchParams.has('focus')) return;
        const next = new URLSearchParams(searchParams);
        next.delete('focus');
        navigateRecordedQuery(next, true);
    }, [navigateRecordedQuery, searchParams]);
    const changePage = useCallback(
        (value: number, replace = false): void => {
            setPage(value);
            const next = new URLSearchParams(searchParams);
            if (value <= 1) next.delete('page');
            else next.set('page', value.toString(10));
            navigateRecordedQuery(next, replace);
        },
        [navigateRecordedQuery, searchParams],
    );
    const applyFilters = useCallback(
        (value: RecordedFilters): void => {
            const nextFilters = { ...value, encodeModes: [...value.encodeModes] };
            setFilters(nextFilters);
            setDraftFilters(nextFilters);
            setPage(1);
            const next = new URLSearchParams(searchParams);
            next.delete('page');
            writeRecordedFilters(next, nextFilters);
            navigateRecordedQuery(next);
        },
        [navigateRecordedQuery, searchParams],
    );
    const onUserChange = useCallback(
        (value: ActiveUserId) => {
            setUserId(value);
            setPage(1);
            const next = new URLSearchParams(searchParams);
            next.delete('page');
            if (value === null) next.delete('userId');
            else next.set('userId', value.toString());
            // UserSelector initializes itself after its users query resolves;
            // replacing avoids an extra history entry for that initialization.
            navigateRecordedQuery(next, true);
        },
        [navigateRecordedQuery, searchParams],
    );
    const channels = useQuery({ queryKey: ['channels'], queryFn: api.getChannels, staleTime: 60_000 });
    const searchOptionUserId = typeof userId === 'number' ? userId : undefined;
    const searchOptions = useQuery({
        queryKey: ['recorded-options', searchOptionUserId ?? 'all'],
        queryFn: () => api.getRecordedSearchOptions(searchOptionUserId),
        enabled: userId !== null,
        staleTime: 60_000,
    });
    const ruleKeywords = useQuery({
        queryKey: ['recorded-search-rule-keywords', debouncedRuleSearchInput, typeof userId === 'number' ? userId : 'all'],
        queryFn: () =>
            api.getRuleKeywords({
                keyword: debouncedRuleSearchInput.length > 0 ? debouncedRuleSearchInput : undefined,
                userId: typeof userId === 'number' ? userId : undefined,
                limit: 1000,
            }),
        enabled: searchAnchor !== null && !draftFilters.manualOnly,
        staleTime: 60_000,
    });
    const selectedRuleId = typeof draftFilters.ruleId === 'number' ? draftFilters.ruleId : null;
    const selectedRule = useQuery({
        queryKey: ['rule', selectedRuleId],
        queryFn: () => api.getRule(selectedRuleId!),
        enabled: searchAnchor !== null && !draftFilters.manualOnly && selectedRuleId !== null,
        staleTime: 60_000,
    });
    const ruleOptions = useMemo(() => {
        const options = [...(ruleKeywords.data ?? [])];
        const selected = selectedRule.data;
        if (selected !== undefined && !options.some(option => option.id === selected.id)) {
            options.unshift({ id: selected.id, keyword: selected.searchOption.keyword ?? '' });
        }
        return options;
    }, [ruleKeywords.data, selectedRule.data]);
    const requestOption = createRecordedRequestOption(filters, page, userId, settings);
    const routePageValue = Number(searchParams.get('page'));
    const routePage = Number.isSafeInteger(routePageValue) && routePageValue > 0 ? routePageValue : 1;
    const routeUserIdValue = searchParams.get('userId');
    const routeUserId: ActiveUserId =
        routeUserIdValue === 'master' ? 'master' : Number.isSafeInteger(Number(routeUserIdValue)) && Number(routeUserIdValue) > 0 ? Number(routeUserIdValue) : null;
    const routeFilters = readRecordedFilters(searchParams);
    const routeRequestOption = createRecordedRequestOption(routeFilters, routePage, routeUserId, settings);
    const requestMatchesRoute = JSON.stringify(requestOption) === JSON.stringify(routeRequestOption);
    const recordedListUrlKey = useMemo(() => {
        const params = new URLSearchParams(location.search);
        params.delete('focus');
        const query = params.toString();
        return `${location.pathname}${query.length > 0 ? `?${query}` : ''}`;
    }, [location.pathname, location.search]);
    const [visibleRecordedListKey, setVisibleRecordedListKey] = useState('');
    const [thumbnailReveal, setThumbnailReveal] = useState<{ key: string; late: Set<number>; failed: Set<number> }>({
        key: '',
        late: new Set(),
        failed: new Set(),
    });
    const requestSignature = JSON.stringify(requestOption);
    const recordedTransitionRef = useRef({ requestSignature: '', duration: 500 });
    if (recordedTransitionRef.current.requestSignature !== requestSignature) {
        recordedTransitionRef.current = {
            requestSignature,
            duration: queryClient.getQueryData(['recorded', requestOption]) === undefined ? 500 : 320,
        };
    }
    const recordedListFadeDuration = recordedTransitionRef.current.duration;
    const records = useQuery({
        queryKey: ['recorded', requestOption],
        queryFn: () => api.getRecorded(requestOption),
        enabled: userId !== null,
    });
    useEffect(() => {
        if (!requestMatchesRoute || (!records.isSuccess && !records.isError)) return;
        let cancelled = false;
        const reveal = async (): Promise<void> => {
            const nextThumbnailReveal = records.isSuccess ? await waitForRecordedThumbnails(records.data.records) : { late: new Set<number>(), failed: new Set<number>() };
            if (!cancelled) {
                setThumbnailReveal({ key: recordedListUrlKey, ...nextThumbnailReveal });
                setVisibleRecordedListKey(recordedListUrlKey);
            }
        };
        void reveal();
        return () => {
            cancelled = true;
        };
    }, [recordedListUrlKey, records.data, records.isError, records.isSuccess, requestMatchesRoute]);
    const isRecordedListVisible = visibleRecordedListKey === recordedListUrlKey && requestMatchesRoute && (records.isPending || records.isSuccess || records.isError);
    const subDirectories = useQuery({
        queryKey: ['recorded-sub-directories'],
        queryFn: api.getRecordedSubDirectories,
        enabled: moveOpen,
        staleTime: 30_000,
    });
    const currentSelectedItems = (): RecordedItem[] => records.data?.records.filter(value => selected.has(value.id)) ?? [];
    const finishBulkEdit = async (): Promise<void> => {
        setBulkUserOpen(false);
        setMoveOpen(false);
        setEditMode(false);
        setSelected(new Set());
        await Promise.all([queryClient.invalidateQueries({ queryKey: ['recorded'] }), queryClient.invalidateQueries({ queryKey: ['recorded-options'] })]);
    };
    const bulkUpdateUser = useMutation({
        mutationFn: (nextUserId: number) =>
            api.bulkUpdateRecordedUser({
                recordedIds: currentSelectedItems().map(item => item.id),
                userId: nextUserId,
            }),
        onSuccess: async result => {
            notify(`${result.updatedCount} 件のユーザーを変更しました。`, 'success');
            await finishBulkEdit();
        },
        onError: async error => {
            notify(`ユーザーの一括変更に失敗しました: ${error.message}`, 'error');
            await queryClient.invalidateQueries({ queryKey: ['recorded'] });
        },
    });
    const moveSelected = useMutation({
        mutationFn: () =>
            api.moveRecordedToSubDirectory({
                recordedIds: currentSelectedItems().map(item => item.id),
                subDirectory: moveSubDirectory,
            }),
        onSuccess: async result => {
            const destination = moveSubDirectory.trim().length === 0 ? '録画ルート直下' : moveSubDirectory.trim();
            notify(`${result.updatedCount} 件（${result.movedFileCount} ファイル）を「${destination}」へ移動しました。`, 'success');
            await queryClient.invalidateQueries({ queryKey: ['recorded-sub-directories'] });
            await finishBulkEdit();
        },
        onError: async error => {
            notify(`サブディレクトリ移動に失敗しました: ${error.message}`, 'error');
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['recorded'] }), queryClient.invalidateQueries({ queryKey: ['recorded-sub-directories'] })]);
        },
    });
    const deleteSelected = useMutation({
        mutationFn: (targets: RecordedBulkDeleteTarget[]) => deleteRecordedBulkTargets(targets, api.deleteRecorded, api.deleteVideo),
        onSuccess: async result => {
            setDeleteOpen(false);
            setSelected(new Set(result.failed.map(entry => entry.item.id)));
            setEditMode(result.failed.length > 0);
            if (result.succeeded.length > 0) notify(`${result.succeeded.length}件の削除処理が完了しました。`, 'success');
            if (result.failed.length > 0) {
                const detail = result.failed
                    .slice(0, 3)
                    .map(entry => `${entry.item.name}: ${entry.error}`)
                    .join(' / ');
                notify(`${result.failed.length}件を削除できませんでした: ${detail}`, 'error');
            }
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['recorded'] }), queryClient.invalidateQueries({ queryKey: ['recorded-options'] })]);
        },
        onError: async error => {
            notify(`削除に失敗しました: ${error.message}`, 'error');
            await queryClient.invalidateQueries({ queryKey: ['recorded'] });
        },
        onSettled: () => {
            deleteBusy.current = false;
        },
    });
    const stopEncode = useMutation({
        mutationFn: (recordedId: number) => api.stopRecordedEncode(recordedId),
        onSuccess: async () => {
            notify('エンコードを停止しました。', 'success');
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['encode'] }), queryClient.invalidateQueries({ queryKey: ['recorded'] })]);
        },
        onError: error => notify(`エンコードを停止できません: ${error.message}`, 'error'),
    });
    const createCleanupPlan = useMutation({
        mutationFn: async () => {
            const [result] = await Promise.all([api.createRecordedCleanupPlan(), new Promise(resolve => window.setTimeout(resolve, 1_000))]);
            return result;
        },
        onSuccess: result => {
            setCleanupPlan(result);
            cleanupAutofilledPathRef.current = result.planPath;
            setCleanupPath(result.planPath);
            notify(`削除候補をリストへ書き出しました（録画 ${result.recordedFileCount} 件、サムネイル ${result.thumbnailFileCount} 件）。`, 'success');
        },
        onError: error => notify(`クリーンアップ候補を作成できません: ${error.message}`, 'error'),
    });
    const latestCleanupPlan = useQuery({
        queryKey: ['recorded-cleanup-plan'],
        queryFn: api.getLatestRecordedCleanupPlan,
        enabled: cleanupOpen,
        staleTime: 0,
    });
    const executeCleanup = useMutation({
        mutationFn: async () => {
            const [result] = await Promise.all([api.executeRecordedCleanupPlan(cleanupPath), new Promise(resolve => window.setTimeout(resolve, 1_000))]);
            return result;
        },
        onSuccess: async result => {
            setCleanupConfirmOpen(false);
            setCleanupOpen(false);
            const deletedFileCount = result.deletedRecordedFileCount + result.deletedDropLogFileCount + result.deletedThumbnailFileCount;
            const removedDbCount = result.removedMissingVideoFileCount + result.removedMissingDropLogFileCount + result.removedMissingThumbnailFileCount;
            notify(`クリーンアップ完了: ファイル${deletedFileCount}件, DB${removedDbCount}件`, 'success');
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['recorded'] }), queryClient.invalidateQueries({ queryKey: ['recorded-options'] })]);
        },
        onError: error => notify(`クリーンアップに失敗しました: ${error.message}`, 'error'),
    });
    useEffect(() => {
        if (!createCleanupPlan.isPending && !executeCleanup.isPending) {
            setCleanupElapsedSeconds(0);
            return;
        }

        const startedAt = Date.now();
        setCleanupElapsedSeconds(0);
        const timerId = window.setInterval(() => {
            setCleanupElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
        }, 1_000);
        return () => window.clearInterval(timerId);
    }, [createCleanupPlan.isPending, executeCleanup.isPending]);
    useEffect(() => {
        if (!cleanupOpen) {
            cleanupAutofillAttemptedRef.current = false;
            return;
        }
        if (latestCleanupPlan.isFetching || cleanupAutofillAttemptedRef.current) return;

        cleanupAutofillAttemptedRef.current = true;
        const plan = latestCleanupPlan.data;
        if (plan !== null && plan !== undefined) {
            if (cleanupPath.length === 0 || cleanupPath === cleanupAutofilledPathRef.current) {
                cleanupAutofilledPathRef.current = plan.planPath;
                setCleanupPath(plan.planPath);
                setCleanupPlan(plan);
            }
        } else if (cleanupPath === cleanupAutofilledPathRef.current) {
            cleanupAutofilledPathRef.current = null;
            setCleanupPath('');
            setCleanupPlan(null);
        }
    }, [cleanupOpen, cleanupPath, latestCleanupPlan.data, latestCleanupPlan.isFetching]);
    const channelMap = useMemo(() => new Map(channels.data?.map(channel => [channel.id, channel.name])), [channels.data]);
    const recordedChannelOptions = useMemo(
        () =>
            (searchOptions.data?.channels ?? []).map(option => {
                const name = channelMap.get(option.channelId) ?? option.channelId.toString(10);
                return { id: option.channelId, label: `${name} (${option.cnt})`, searchText: name };
            }),
        [channelMap, searchOptions.data?.channels],
    );
    const totalPages = Math.max(1, Math.ceil((records.data?.total ?? 0) / settings.recordedLength));
    const selectedRecords = records.data?.records.filter(item => selected.has(item.id)) ?? [];
    const deleteFileOptions = getRecordedDeleteFileNames(selectedRecords);
    const deleteTargets = createRecordedBulkDeleteTargets(selectedRecords, deleteOption, deleteFileNames);
    const selectedSize = selectedRecords.reduce((total, item) => total + (item.videoFiles?.reduce((subtotal, videoFile) => subtotal + videoFile.size, 0) ?? 0), 0);
    const hasEncodingSelection = selectedRecords.some(item => item.isEncoding);
    const currentRecordIds = records.data?.records.map(item => item.id) ?? [];
    const areAllCurrentRecordsSelected = currentRecordIds.length > 0 && currentRecordIds.every(id => selected.has(id));
    useEffect(() => {
        if (!editMode || records.data === undefined) return;
        const availableIds = new Set(records.data.records.map(item => item.id));
        setSelected(current => {
            const next = new Set([...current].filter(id => availableIds.has(id)));
            return next.size === current.size ? current : next;
        });
    }, [editMode, records.data]);
    useEffect(() => {
        if (records.isSuccess && page > totalPages) changePage(totalPages, true);
    }, [changePage, page, records.isSuccess, totalPages]);
    useEffect(() => {
        if (focusedRecordedId === null || !records.data?.records.some(item => item.id === focusedRecordedId)) return;
        const timer = window.setTimeout(() => setFocusedRecordedId(null), 1_000);
        return () => window.clearTimeout(timer);
    }, [focusedRecordedId, records.data?.records]);
    useEffect(() => {
        if (focusedRecordedId === null || !records.data?.records.some(item => item.id === focusedRecordedId)) return;
        let innerFrame = 0;
        const frame = window.requestAnimationFrame(() => {
            innerFrame = window.requestAnimationFrame(() => {
                const element = document.getElementById(`recorded-card-${focusedRecordedId}`);
                if (savedReturnPosition !== null) {
                    window.scrollTo({ top: savedReturnPosition.scrollY, behavior: 'auto' });
                    const bounds = element?.getBoundingClientRect();
                    if (bounds !== undefined && (bounds.bottom <= 0 || bounds.top >= window.innerHeight)) element?.scrollIntoView({ behavior: 'auto', block: 'center' });
                    if (recordedReturnPosition === savedReturnPosition) recordedReturnPosition = null;
                    return;
                }
                element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            });
        });
        return () => {
            window.cancelAnimationFrame(frame);
            window.cancelAnimationFrame(innerFrame);
        };
    }, [focusedRecordedId, records.data?.records, savedReturnPosition]);
    const openRecorded = useCallback(
        (recordedId: number): void => {
            recordedReturnPosition = {
                url: `${location.pathname}${location.search}`,
                recordedId,
                scrollY: window.scrollY,
                savedAt: Date.now(),
            };
            void navigate(`/recorded/detail/${recordedId}`, { state: { appBack: currentListUrl } });
        },
        [currentListUrl, navigate],
    );
    const toggleSelection = (id: number): void =>
        setSelected(current => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    const openBulkEncode = (): void => {
        setBulkActionsOpen(false);
        setBulkEncodeTargets(selectedRecords);
    };
    const onBulkEncodeCompleted = (result: BulkEncodeResult): void => {
        const succeededIds = new Set(result.succeeded.map(job => job.recordedId));
        setSelected(current => new Set([...current].filter(id => !succeededIds.has(id))));
        if (result.failed.length === 0) setEditMode(false);
        void Promise.all([queryClient.invalidateQueries({ queryKey: ['encode'] }), queryClient.invalidateQueries({ queryKey: ['recorded'] })]);
    };

    return (
        <>
            <PageHeader
                title={editMode ? `${selectedRecords.length} 件選択 (${formatFileSize(selectedSize)})` : '録画済み'}
                actions={
                    editMode ? (
                        <Stack direction="row" spacing={0.5}>
                            <Tooltip title={areAllCurrentRecordsSelected ? 'すべて解除' : 'すべて選択'}>
                                <IconButton onClick={() => setSelected(areAllCurrentRecordsSelected ? new Set() : new Set(currentRecordIds))}>
                                    <SelectAllOutlined />
                                </IconButton>
                            </Tooltip>
                            {mobile ? (
                                <Tooltip title="一括操作">
                                    <span>
                                        <IconButton aria-label="一括操作" disabled={selectedRecords.length === 0} onClick={() => setBulkActionsOpen(true)}>
                                            <MulticastIcon />
                                        </IconButton>
                                    </span>
                                </Tooltip>
                            ) : (
                                <>
                                    <Tooltip title="エンコードを一括追加">
                                        <span>
                                            <IconButton aria-label="エンコードを一括追加" disabled={selectedRecords.length === 0} onClick={openBulkEncode}>
                                                <ControlPoint />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                    <Tooltip title="ユーザーを一括変更">
                                        <span>
                                            <IconButton
                                                disabled={selectedRecords.length === 0}
                                                onClick={() => {
                                                    setBulkUserId(null);
                                                    setBulkUserOpen(true);
                                                }}
                                            >
                                                <AccountCircleOutlined />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                    <Tooltip title="サブディレクトリへ一括移動">
                                        <span>
                                            <IconButton
                                                disabled={selectedRecords.length === 0}
                                                onClick={() => {
                                                    setMoveSubDirectory('');
                                                    setMoveOpen(true);
                                                }}
                                            >
                                                <DriveFileMoveOutlined />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                </>
                            )}
                            <Tooltip title="削除">
                                <span>
                                    <IconButton
                                        disabled={selectedRecords.length === 0}
                                        onClick={() => {
                                            if (deleteBusy.current) return;
                                            setDeleteOption('all');
                                            setDeleteFileNames([]);
                                            setDeleteOpen(true);
                                        }}
                                    >
                                        <DeleteOutlineOutlined />
                                    </IconButton>
                                </span>
                            </Tooltip>
                            <Tooltip title="編集を終了">
                                <IconButton
                                    onClick={() => {
                                        setEditMode(false);
                                        setSelected(new Set());
                                    }}
                                >
                                    <CloseOutlined />
                                </IconButton>
                            </Tooltip>
                        </Stack>
                    ) : (
                        <Stack direction="row" spacing={0.25} sx={{ alignItems: 'center' }}>
                            <UserSelector value={userId} onChange={onUserChange} minWidth={160} />
                            <Tooltip title="検索">
                                <IconButton
                                    onClick={event => {
                                        setDraftFilters(filters);
                                        setRuleSearchInput('');
                                        setStartDateInputValid(true);
                                        setEndDateInputValid(true);
                                        setDateInputGeneration(current => current + 1);
                                        setSearchAnchor(event.currentTarget);
                                    }}
                                >
                                    <SearchOutlined />
                                </IconButton>
                            </Tooltip>
                            <Tooltip title="メニュー">
                                <IconButton onClick={(event: MouseEvent<HTMLElement>) => setMainMenuAnchor(event.currentTarget)}>
                                    <MoreVertOutlined />
                                </IconButton>
                            </Tooltip>
                        </Stack>
                    )
                }
            />
            <Menu
                anchorEl={mainMenuAnchor}
                open={mainMenuAnchor !== null}
                onClose={() => setMainMenuAnchor(null)}
                anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            >
                <MenuItem
                    onClick={() => {
                        setMainMenuAnchor(null);
                        setEditMode(true);
                    }}
                >
                    <EditOutlined sx={{ mr: 1.5 }} />
                    編集
                </MenuItem>
                <MenuItem
                    onClick={() => {
                        setMainMenuAnchor(null);
                        setCleanupOpen(true);
                    }}
                >
                    <DeleteSweepOutlined sx={{ mr: 1.5 }} />
                    クリーンアップ
                </MenuItem>
                <MenuItem
                    onClick={() => {
                        setMainMenuAnchor(null);
                        void navigate('/recorded/upload');
                    }}
                >
                    <UploadOutlined sx={{ mr: 1.5 }} />
                    アップロード
                </MenuItem>
            </Menu>
            <Box
                key={visibleRecordedListKey}
                sx={{
                    p: 0.5,
                    opacity: isRecordedListVisible ? 1 : 0,
                    visibility: isRecordedListVisible ? 'visible' : 'hidden',
                    animation: isRecordedListVisible ? `recorded-list-fade-in ${recordedListFadeDuration}ms ease both` : 'none',
                    '@keyframes recorded-list-fade-in': {
                        from: { opacity: 0 },
                        to: { opacity: 1 },
                    },
                }}
            >
                {records.isPending ? (
                    <Box sx={{ py: 8, textAlign: 'center' }}>
                        <CircularProgress />
                    </Box>
                ) : records.error !== null ? (
                    <Typography color="error" sx={{ p: 2 }}>
                        録画済み情報を取得できません: {records.error.message}
                    </Typography>
                ) : records.data.records.length === 0 ? (
                    <Typography color="text.secondary" sx={{ py: 8, textAlign: 'center' }}>
                        録画済み番組はありません。
                    </Typography>
                ) : settings.isShowTableMode ? (
                    <TableContainer component={Card} variant="outlined" sx={{ width: 'min(1000px, 100%)', mx: 'auto' }}>
                        <Table size="small">
                            <TableHead>
                                <TableRow>
                                    <TableCell>タイトル</TableCell>
                                    <TableCell>放送局</TableCell>
                                    <TableCell>時間</TableCell>
                                    <TableCell aria-label="操作" />
                                </TableRow>
                            </TableHead>
                            <TableBody>
                                {records.data.records.map(item => (
                                    <RecordedTableRow
                                        key={item.id}
                                        item={item}
                                        channel={channelMap.get(item.channelId) ?? item.channelId.toString(10)}
                                        editMode={editMode}
                                        selected={selected.has(item.id)}
                                        focused={settings.isHighlightRecordedOnReturn && focusedRecordedId === item.id}
                                        showDrop={settings.isShowDropInfoInsteadOfDescription}
                                        onOpen={() => openRecorded(item.id)}
                                        onEncode={() => setEncodeTarget(item)}
                                        onStop={() => stopEncode.mutate(item.id)}
                                        onSelect={() => toggleSelection(item.id)}
                                        onSearch={() => {
                                            const option = createRecordedRelatedSearchOption(item);
                                            applyFilters({ ...emptyFilters, keyword: option.keyword ?? '', ruleId: option.ruleId ?? '' });
                                        }}
                                        onChanged={() => void queryClient.invalidateQueries({ queryKey: ['recorded'] })}
                                        onDeleted={() => {
                                            void Promise.all([
                                                queryClient.invalidateQueries({ queryKey: ['recorded'] }),
                                                queryClient.invalidateQueries({ queryKey: ['recorded-options'] }),
                                            ]);
                                        }}
                                    />
                                ))}
                            </TableBody>
                        </Table>
                    </TableContainer>
                ) : (
                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(auto-fill, minmax(min(280px, 100%), 300px))' },
                            justifyContent: 'center',
                            gap: { xs: 0.5, sm: 1 },
                        }}
                    >
                        {records.data.records.map(item => (
                            <RecordedCard
                                key={item.id}
                                item={item}
                                channel={channelMap.get(item.channelId) ?? item.channelId.toString(10)}
                                editMode={editMode}
                                selected={selected.has(item.id)}
                                focused={settings.isHighlightRecordedOnReturn && focusedRecordedId === item.id}
                                showDrop={settings.isShowDropInfoInsteadOfDescription}
                                fadeThumbnail={thumbnailReveal.key === recordedListUrlKey && item.thumbnails?.[0] !== undefined && thumbnailReveal.late.has(item.thumbnails[0])}
                                failedThumbnail={thumbnailReveal.key === recordedListUrlKey && item.thumbnails?.[0] !== undefined && thumbnailReveal.failed.has(item.thumbnails[0])}
                                onOpen={() => openRecorded(item.id)}
                                onEncode={() => setEncodeTarget(item)}
                                onStop={() => stopEncode.mutate(item.id)}
                                onSelect={() => toggleSelection(item.id)}
                                onSearch={() => {
                                    const option = createRecordedRelatedSearchOption(item);
                                    applyFilters({ ...emptyFilters, keyword: option.keyword ?? '', ruleId: option.ruleId ?? '' });
                                }}
                                onChanged={() => void queryClient.invalidateQueries({ queryKey: ['recorded'] })}
                                onDeleted={() => {
                                    void Promise.all([
                                        queryClient.invalidateQueries({ queryKey: ['recorded'] }),
                                        queryClient.invalidateQueries({ queryKey: ['recorded-options'] }),
                                    ]);
                                }}
                            />
                        ))}
                    </Box>
                )}
                {!editMode && totalPages > 1 && <VueCompatiblePagination count={totalPages} page={page} onChange={(_event, value) => changePage(value)} sx={{ my: 2 }} />}
            </Box>

            <RecordedEncodeDialog item={encodeTarget} onClose={() => setEncodeTarget(null)} onChanged={() => void queryClient.invalidateQueries({ queryKey: ['recorded'] })} />
            {bulkEncodeTargets !== null && <RecordedBulkEncodeDialog items={bulkEncodeTargets} onClose={() => setBulkEncodeTargets(null)} onCompleted={onBulkEncodeCompleted} />}
            <Dialog
                open={bulkActionsOpen}
                onClose={() => setBulkActionsOpen(false)}
                maxWidth="xs"
                fullWidth
                aria-labelledby="recorded-bulk-actions-title"
                slotProps={{ paper: { sx: programDialogPaper } }}
            >
                <DialogTitle id="recorded-bulk-actions-title">一括操作</DialogTitle>
                <IconButton aria-label="閉じる" onClick={() => setBulkActionsOpen(false)} sx={programDialogClose}>
                    <CloseOutlined />
                </IconButton>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 1, bgcolor: 'action.hover' }}>
                    <List disablePadding>
                        <ListItemButton disabled={selectedRecords.length === 0} onClick={openBulkEncode}>
                            <ListItemIcon>
                                <ControlPoint />
                            </ListItemIcon>
                            <ListItemText primary="エンコードを一括追加" />
                        </ListItemButton>
                        <ListItemButton
                            disabled={selectedRecords.length === 0}
                            onClick={() => {
                                setBulkActionsOpen(false);
                                setBulkUserId(null);
                                setBulkUserOpen(true);
                            }}
                        >
                            <ListItemIcon>
                                <AccountCircleOutlined />
                            </ListItemIcon>
                            <ListItemText primary="ユーザーを一括変更" />
                        </ListItemButton>
                        <ListItemButton
                            disabled={selectedRecords.length === 0}
                            onClick={() => {
                                setBulkActionsOpen(false);
                                setMoveSubDirectory('');
                                setMoveOpen(true);
                            }}
                        >
                            <ListItemIcon>
                                <DriveFileMoveOutlined />
                            </ListItemIcon>
                            <ListItemText primary="サブディレクトリへ一括移動" />
                        </ListItemButton>
                    </List>
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" onClick={() => setBulkActionsOpen(false)}>
                        閉じる
                    </Button>
                </DialogActions>
            </Dialog>

            <Popover
                open={searchAnchor !== null}
                anchorEl={searchAnchor}
                onClose={() => {
                    setFileTypeMenuOpen(false);
                    setSearchAnchor(null);
                }}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{ paper: { sx: { width: 640, maxWidth: 'calc(100vw - 16px)' } } }}
            >
                <Box
                    component="form"
                    onSubmit={event => {
                        event.preventDefault();
                        const error = recordedDateError(draftFilters, startDateInputValid, endDateInputValid);
                        if (error !== null) {
                            notify(error, 'error');
                            return;
                        }
                        applyFilters(draftFilters);
                        setFileTypeMenuOpen(false);
                        setSearchAnchor(null);
                    }}
                    sx={{ p: 2 }}
                >
                    <Typography variant="h6" sx={{ mb: 1 }}>
                        録画済み検索
                    </Typography>
                    <Stack spacing={2} sx={{ pt: 1 }}>
                        <TextField
                            autoFocus
                            label="キーワード"
                            value={draftFilters.keyword}
                            onChange={event => setDraftFilters(value => ({ ...value, keyword: event.target.value }))}
                        />
                        <Autocomplete
                            options={ruleOptions}
                            value={typeof draftFilters.ruleId === 'number' ? (ruleOptions.find(option => option.id === draftFilters.ruleId) ?? null) : null}
                            disabled={draftFilters.manualOnly}
                            loading={ruleKeywords.isFetching || selectedRule.isFetching}
                            filterOptions={options => options}
                            getOptionLabel={option => (option.keyword.length > 0 ? option.keyword : `ルール ${option.id}`)}
                            isOptionEqualToValue={(option, value) => option.id === value.id}
                            onInputChange={(_event, value, reason) => {
                                if (reason === 'input' || reason === 'clear') {
                                    setRuleSearchInput(value);
                                    setDraftFilters(current => ({ ...current, ruleId: '' }));
                                }
                            }}
                            onChange={(_event, value) => setDraftFilters(current => ({ ...current, ruleId: value?.id ?? '' }))}
                            noOptionsText={ruleKeywords.isError ? 'ルールを取得できません' : '該当するルールはありません'}
                            renderInput={params => <TextField {...params} label="ルール" placeholder="ルールのキーワードを入力" />}
                        />
                        {(ruleKeywords.isError || selectedRule.isError) && (
                            <Alert
                                severity="error"
                                action={
                                    <Button
                                        color="inherit"
                                        size="small"
                                        onClick={() => {
                                            if (ruleKeywords.isError) void ruleKeywords.refetch();
                                            if (selectedRule.isError) void selectedRule.refetch();
                                        }}
                                    >
                                        再試行
                                    </Button>
                                }
                            >
                                ルール候補を取得できませんでした。
                            </Alert>
                        )}
                        <ChannelSelector
                            options={recordedChannelOptions}
                            value={draftFilters.channelId}
                            placeholder="すべて／局名を入力して絞り込み"
                            loading={searchOptions.isLoading || channels.isLoading}
                            onChange={value => setDraftFilters(current => ({ ...current, channelId: value }))}
                        />
                        <FormControl fullWidth>
                            <InputLabel>ジャンル</InputLabel>
                            <Select
                                label="ジャンル"
                                value={draftFilters.genre}
                                onChange={event => setDraftFilters(value => ({ ...value, genre: event.target.value as number | '' }))}
                            >
                                <MenuItem value="">
                                    <em>すべて</em>
                                </MenuItem>
                                {searchOptions.data?.genres.map(option => (
                                    <MenuItem key={option.genre} value={option.genre}>
                                        {genreNames[option.genre] ?? option.genre} ({option.cnt})
                                    </MenuItem>
                                ))}
                            </Select>
                        </FormControl>
                        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                            <FormControl fullWidth>
                                <InputLabel>ファイルタイプ</InputLabel>
                                <Select
                                    multiple
                                    open={fileTypeMenuOpen}
                                    onOpen={() => setFileTypeMenuOpen(true)}
                                    onClose={() => setFileTypeMenuOpen(false)}
                                    label="ファイルタイプ"
                                    value={draftFilters.encodeModes}
                                    onChange={event => setDraftFilters(value => ({ ...value, encodeModes: event.target.value as string[] }))}
                                    renderValue={values => values.join('、')}
                                    MenuProps={{
                                        slotProps: {
                                            paper: {
                                                sx: {
                                                    maxHeight: 'min(65vh, 520px)',
                                                },
                                            },
                                        },
                                    }}
                                >
                                    <ListSubheader
                                        sx={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 1,
                                            borderBottom: 1,
                                            borderColor: 'divider',
                                            bgcolor: 'background.paper',
                                            lineHeight: 1,
                                            py: 1,
                                            zIndex: 1,
                                        }}
                                    >
                                        <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
                                            {draftFilters.encodeModes.length} 件選択中
                                        </Typography>
                                        <Button
                                            type="button"
                                            size="small"
                                            variant="outlined"
                                            onClick={event => {
                                                event.preventDefault();
                                                event.stopPropagation();
                                                setFileTypeMenuOpen(false);
                                            }}
                                        >
                                            完了
                                        </Button>
                                    </ListSubheader>
                                    <MenuItem value="__ts__">
                                        <Checkbox checked={draftFilters.encodeModes.includes('__ts__')} />
                                        TS
                                    </MenuItem>
                                    {searchOptions.data?.encode.map(option => (
                                        <MenuItem key={option.name} value={option.name}>
                                            <Checkbox checked={draftFilters.encodeModes.includes(option.name)} />
                                            {option.suffix === undefined ? option.name : `${option.name} (${option.suffix})`}
                                        </MenuItem>
                                    ))}
                                </Select>
                            </FormControl>
                            <ToggleButtonGroup
                                exclusive
                                size="small"
                                value={draftFilters.encodeModeMatch}
                                onChange={(_event, value: 'include' | 'only' | null) => value !== null && setDraftFilters(current => ({ ...current, encodeModeMatch: value }))}
                                sx={{ flex: '0 0 auto', '& .MuiToggleButton-root': { whiteSpace: 'nowrap', px: 1.5 } }}
                            >
                                <ToggleButton value="include">含む</ToggleButton>
                                <ToggleButton value="only">のみ</ToggleButton>
                            </ToggleButtonGroup>
                        </Stack>
                        <Stack>
                            <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
                                <FormControlLabel
                                    control={
                                        <Checkbox
                                            checked={draftFilters.hasOriginalFile}
                                            onChange={event => setDraftFilters(value => ({ ...value, hasOriginalFile: event.target.checked }))}
                                        />
                                    }
                                    label="元ファイルを含む"
                                />
                                <FormControlLabel
                                    control={
                                        <Checkbox
                                            checked={draftFilters.manualOnly}
                                            onChange={event => setDraftFilters(value => ({ ...value, manualOnly: event.target.checked, ruleId: '' }))}
                                        />
                                    }
                                    label="手動録画のみ"
                                />
                            </Stack>
                            <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
                                <FormControlLabel
                                    control={
                                        <Checkbox checked={draftFilters.hasDrop} onChange={event => setDraftFilters(value => ({ ...value, hasDrop: event.target.checked }))} />
                                    }
                                    label="drop"
                                />
                                <FormControlLabel
                                    control={
                                        <Checkbox checked={draftFilters.hasError} onChange={event => setDraftFilters(value => ({ ...value, hasError: event.target.checked }))} />
                                    }
                                    label="error"
                                />
                                <FormControlLabel
                                    control={
                                        <Checkbox
                                            checked={draftFilters.hasScrambling}
                                            onChange={event => setDraftFilters(value => ({ ...value, hasScrambling: event.target.checked }))}
                                        />
                                    }
                                    label="scrambling"
                                />
                            </Stack>
                        </Stack>
                        <ToggleButtonGroup
                            exclusive
                            size="small"
                            value={draftFilters.dateMode}
                            onChange={(_event, value: 'range' | 'specific' | null) => {
                                if (value === null) return;
                                setDraftFilters(current => ({ ...current, dateMode: value }));
                                setStartDateInputValid(true);
                                setEndDateInputValid(true);
                                setDateInputGeneration(current => current + 1);
                            }}
                        >
                            <ToggleButton value="range">期間</ToggleButton>
                            <ToggleButton value="specific">日付指定</ToggleButton>
                        </ToggleButtonGroup>
                        {draftFilters.dateMode === 'range' ? (
                            <Stack direction="row" spacing={1}>
                                <DateTextInput
                                    key={`start-${dateInputGeneration}`}
                                    label="開始日"
                                    value={draftFilters.startDate}
                                    onChange={value => setDraftFilters(current => ({ ...current, startDate: value }))}
                                    onValidityChange={setStartDateInputValid}
                                />
                                <DateTextInput
                                    key={`end-${dateInputGeneration}`}
                                    label="終了日"
                                    value={draftFilters.endDate}
                                    onChange={value => setDraftFilters(current => ({ ...current, endDate: value }))}
                                    onValidityChange={setEndDateInputValid}
                                />
                            </Stack>
                        ) : (
                            <Stack direction="row" spacing={1}>
                                <TextField
                                    fullWidth
                                    label="年"
                                    inputMode="numeric"
                                    value={draftFilters.year}
                                    slotProps={{ htmlInput: { maxLength: 4 } }}
                                    onChange={event => {
                                        const year = event.target.value.replace(/\D/g, '').slice(0, 4);
                                        setDraftFilters(value => ({ ...value, year }));
                                        if (year.length === 4) specificMonthRef.current?.focus();
                                    }}
                                />
                                <TextField
                                    fullWidth
                                    label="月"
                                    inputMode="numeric"
                                    inputRef={specificMonthRef}
                                    disabled={draftFilters.year.length !== 4}
                                    value={draftFilters.month}
                                    slotProps={{ htmlInput: { maxLength: 2 } }}
                                    onChange={event => {
                                        const month = event.target.value.replace(/\D/g, '').slice(0, 2);
                                        setDraftFilters(value => ({ ...value, month, day: '' }));
                                        if (month.length === 2) specificDayRef.current?.focus();
                                    }}
                                />
                                <TextField
                                    fullWidth
                                    label="日"
                                    inputMode="numeric"
                                    inputRef={specificDayRef}
                                    disabled={draftFilters.month === ''}
                                    value={draftFilters.day}
                                    slotProps={{ htmlInput: { maxLength: 2 } }}
                                    onChange={event => setDraftFilters(value => ({ ...value, day: event.target.value.replace(/\D/g, '').slice(0, 2) }))}
                                />
                            </Stack>
                        )}
                    </Stack>
                    <Stack direction="row" spacing={1} sx={{ mt: 2, alignItems: 'center' }}>
                        <Button
                            type="button"
                            color="error"
                            onClick={() => {
                                setDraftFilters(emptyFilters);
                                setRuleSearchInput('');
                                setStartDateInputValid(true);
                                setEndDateInputValid(true);
                                setDateInputGeneration(current => current + 1);
                            }}
                        >
                            クリア
                        </Button>
                        <Box sx={{ flex: 1 }} />
                        <Button
                            type="button"
                            onClick={() => {
                                setFileTypeMenuOpen(false);
                                setSearchAnchor(null);
                            }}
                        >
                            閉じる
                        </Button>
                        <Button type="submit" variant="contained">
                            検索
                        </Button>
                    </Stack>
                </Box>
            </Popover>

            <Dialog
                open={bulkUserOpen}
                onClose={() => !bulkUpdateUser.isPending && setBulkUserOpen(false)}
                maxWidth="xs"
                fullWidth
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle sx={{ position: 'relative' }}>
                    ユーザーを一括変更
                    <IconButton aria-label="閉じる" disabled={bulkUpdateUser.isPending} onClick={() => setBulkUserOpen(false)} sx={programDialogClose}>
                        <CloseOutlined />
                    </IconButton>
                </DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography variant="body2" sx={{ mb: 2 }}>
                        選択した {selectedRecords.length} 件の録画を別のユーザーへ変更します。
                    </Typography>
                    <UserSelector value={bulkUserId} onChange={setBulkUserId} includeMaster={false} label="変更先ユーザー" minWidth={220} />
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" disabled={bulkUpdateUser.isPending} onClick={() => setBulkUserOpen(false)}>
                        キャンセル
                    </Button>
                    <Button
                        variant="contained"
                        disabled={typeof bulkUserId !== 'number' || bulkUpdateUser.isPending}
                        onClick={() => typeof bulkUserId === 'number' && bulkUpdateUser.mutate(bulkUserId)}
                    >
                        変更
                    </Button>
                </DialogActions>
            </Dialog>

            <Dialog
                open={moveOpen}
                onClose={() => !moveSelected.isPending && setMoveOpen(false)}
                maxWidth="sm"
                fullWidth
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle sx={{ position: 'relative' }}>
                    サブディレクトリへ一括移動
                    <IconButton aria-label="閉じる" disabled={moveSelected.isPending} onClick={() => setMoveOpen(false)} sx={programDialogClose}>
                        <CloseOutlined />
                    </IconButton>
                </DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography variant="body2" sx={{ mb: 2 }}>
                        選択した {selectedRecords.length} 件に紐づく、元録画とエンコード済みを含むすべての動画ファイルを移動します。
                    </Typography>
                    {hasEncodingSelection && (
                        <Alert severity="warning" sx={{ mb: 2 }}>
                            エンコード中の録画が含まれています。エンコード完了または停止後に移動してください。
                        </Alert>
                    )}
                    <Autocomplete
                        freeSolo
                        options={subDirectories.data?.directories ?? []}
                        value={moveSubDirectory}
                        loading={subDirectories.isPending}
                        onInputChange={(_event, value) => setMoveSubDirectory(value)}
                        onChange={(_event, value) => setMoveSubDirectory(value ?? '')}
                        renderInput={params => (
                            <TextField
                                {...params}
                                autoFocus
                                label="移動先サブディレクトリ"
                                placeholder="既存の保存先を選択、または新しい名前を入力"
                                helperText="存在しない名前は新しく作成します。空欄のまま実行すると録画ルート直下へ移動します。"
                            />
                        )}
                    />
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
                        複数の録画保存ルートにファイルがある場合は、それぞれのルート内に同じサブディレクトリを作成して移動します。
                    </Typography>
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" disabled={moveSelected.isPending} onClick={() => setMoveOpen(false)}>
                        キャンセル
                    </Button>
                    <Button variant="contained" disabled={hasEncodingSelection || moveSelected.isPending} onClick={() => moveSelected.mutate()}>
                        移動
                    </Button>
                </DialogActions>
            </Dialog>

            <Dialog
                open={deleteOpen}
                onClose={() => !deleteBusy.current && setDeleteOpen(false)}
                maxWidth="xs"
                fullWidth
                aria-labelledby="recorded-bulk-delete-title"
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle id="recorded-bulk-delete-title">録画を削除</DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography variant="body2" sx={{ mb: 2 }}>
                        選択した {selectedRecords.length} 件から削除するファイルを選択してください。
                    </Typography>
                    <FormControl fullWidth disabled={deleteSelected.isPending}>
                        <InputLabel>削除対象</InputLabel>
                        <Select label="削除対象" value={deleteOption} onChange={event => setDeleteOption(event.target.value as RecordedBulkDeleteOption)}>
                            <MenuItem value="all">すべて</MenuItem>
                            <MenuItem value="original">オリジナルファイルだけ</MenuItem>
                            <MenuItem value="encoded">エンコードファイルだけ</MenuItem>
                            <MenuItem value="names">ファイル名を指定</MenuItem>
                        </Select>
                    </FormControl>
                    {deleteOption === 'names' && (
                        <Stack role="group" aria-label="削除するファイル名" sx={{ mt: 2 }}>
                            {deleteFileOptions.map(option => (
                                <FormControlLabel
                                    key={option.name}
                                    disabled={deleteSelected.isPending}
                                    control={
                                        <Checkbox
                                            checked={deleteFileNames.includes(option.name)}
                                            onChange={event =>
                                                setDeleteFileNames(current => (event.target.checked ? [...current, option.name] : current.filter(name => name !== option.name)))
                                            }
                                        />
                                    }
                                    label={`${option.name || '（名前なし）'} (${option.count})`}
                                />
                            ))}
                            {deleteFileOptions.length === 0 && <Typography sx={{ color: 'text.secondary' }}>削除できる動画ファイルがありません。</Typography>}
                        </Stack>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" disabled={deleteSelected.isPending} onClick={() => !deleteBusy.current && setDeleteOpen(false)}>
                        キャンセル
                    </Button>
                    <Button
                        color="error"
                        variant="contained"
                        disabled={deleteSelected.isPending || deleteTargets.length === 0}
                        onClick={() => {
                            if (deleteBusy.current || deleteTargets.length === 0) return;
                            deleteBusy.current = true;
                            deleteSelected.mutate(deleteTargets);
                        }}
                    >
                        削除
                    </Button>
                </DialogActions>
            </Dialog>

            <Dialog
                open={cleanupOpen}
                onClose={() => {
                    if (!createCleanupPlan.isPending && !executeCleanup.isPending) setCleanupOpen(false);
                }}
                maxWidth="sm"
                fullWidth
                scroll="paper"
                aria-labelledby="cleanup-dialog-title"
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle id="cleanup-dialog-title">クリーンアップ</DialogTitle>
                <IconButton aria-label="閉じる" disabled={createCleanupPlan.isPending || executeCleanup.isPending} onClick={() => setCleanupOpen(false)} sx={programDialogClose}>
                    <CloseOutlined />
                </IconButton>
                {createCleanupPlan.isPending || executeCleanup.isPending ? (
                    <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 4, bgcolor: 'action.hover' }}>
                        <Typography variant="h6" sx={{ fontWeight: 700 }}>
                            {createCleanupPlan.isPending ? '候補リスト作成中' : 'クリーンアップ実行中'}
                        </Typography>
                        <LinearProgress sx={{ mt: 3, height: 6, borderRadius: 1 }} />
                        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                            処理継続中・経過時間 {formatElapsedTime(cleanupElapsedSeconds)}
                        </Typography>
                        {createCleanupPlan.isPending && (
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                                録画件数が多い場合、ファイル走査には時間がかかります。このままお待ちください。
                            </Typography>
                        )}
                    </DialogContent>
                ) : (
                    <>
                        <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                            <Typography variant="body2" sx={{ mb: 1.5 }}>
                                クリーンアップは、まず削除候補リストを書き出します。ファイルを確認して、消したくない行を削除してから実行してください。
                            </Typography>
                            <Button variant="outlined" onClick={() => createCleanupPlan.mutate()}>
                                {cleanupPath.length > 0 ? '候補リストを再作成' : '候補リストを作成'}
                            </Button>
                            {cleanupPlan !== null && (
                                <Box sx={{ mt: 1.5 }}>
                                    <Typography variant="body2">候補リスト:</Typography>
                                    <TextField value={cleanupPlan.planPath} slotProps={{ input: { readOnly: true } }} size="small" fullWidth />
                                    <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1, lineHeight: 1.7 }}>
                                        録画ファイル: {cleanupPlan.recordedFileCount} 件 (EPGStation形式らしいもの {cleanupPlan.epgstationLikeRecordedFileCount} 件 / その他{' '}
                                        {cleanupPlan.otherRecordedFileCount} 件)
                                        <br />
                                        空ディレクトリ候補: {cleanupPlan.recordedDirectoryCount} 件 / 実体の無い録画DB: {cleanupPlan.missingVideoFileCount} 件
                                        <br />
                                        drop log: {cleanupPlan.dropLogFileCount} 件 / 実体の無いdrop log DB: {cleanupPlan.missingDropLogFileCount} 件
                                        <br />
                                        thumbnail: {cleanupPlan.thumbnailFileCount} 件 / 実体の無いthumbnail DB: {cleanupPlan.missingThumbnailFileCount} 件
                                    </Typography>
                                </Box>
                            )}
                            <Divider sx={{ my: 2 }} />
                            <Typography variant="body2" sx={{ mb: 1 }}>
                                編集済みの候補リストを実行
                            </Typography>
                            <TextField
                                label="候補リストのパス"
                                value={cleanupPath}
                                onChange={event => {
                                    cleanupAutofilledPathRef.current = null;
                                    setCleanupPlan(null);
                                    setCleanupPath(event.target.value);
                                }}
                                fullWidth
                                slotProps={{
                                    input: {
                                        endAdornment:
                                            latestCleanupPlan.isFetching && cleanupPath.length === 0 ? (
                                                <CircularProgress size={20} />
                                            ) : cleanupPath.length === 0 ? undefined : (
                                                <IconButton
                                                    size="small"
                                                    aria-label="候補リストのパスを消去"
                                                    onClick={() => {
                                                        cleanupAutofilledPathRef.current = null;
                                                        setCleanupPlan(null);
                                                        setCleanupPath('');
                                                    }}
                                                >
                                                    <CloseOutlined fontSize="small" />
                                                </IconButton>
                                            ),
                                    },
                                }}
                            />
                        </DialogContent>
                        <DialogActions>
                            <Button color="inherit" variant="outlined" onClick={() => setCleanupOpen(false)}>
                                キャンセル
                            </Button>
                            <Button variant="contained" color="error" disabled={cleanupPath.length === 0} onClick={() => setCleanupConfirmOpen(true)}>
                                リストを実行
                            </Button>
                        </DialogActions>
                    </>
                )}
            </Dialog>
            <Dialog
                open={cleanupConfirmOpen}
                onClose={() => setCleanupConfirmOpen(false)}
                maxWidth="xs"
                fullWidth
                aria-labelledby="cleanup-confirm-dialog-title"
                slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}
            >
                <DialogTitle id="cleanup-confirm-dialog-title">クリーンアップ最終確認</DialogTitle>
                <IconButton aria-label="閉じる" onClick={() => setCleanupConfirmOpen(false)} sx={programDialogClose}>
                    <CloseOutlined />
                </IconButton>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography color="error" sx={{ fontWeight: 700 }}>
                        注意: 本当に削除しますか？
                        <br />
                        一度削除したファイルは元に戻せません。
                    </Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
                        実行する候補リスト:
                    </Typography>
                    <TextField value={cleanupPath} slotProps={{ input: { readOnly: true } }} size="small" fullWidth />
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" onClick={() => setCleanupConfirmOpen(false)}>
                        キャンセル
                    </Button>
                    <Button
                        variant="contained"
                        color="error"
                        disabled={executeCleanup.isPending}
                        onClick={() => {
                            setCleanupConfirmOpen(false);
                            executeCleanup.mutate();
                        }}
                    >
                        削除を実行
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    );
}
