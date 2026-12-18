import CalendarMonthOutlined from '@mui/icons-material/CalendarMonthOutlined';
import AccessTimeOutlined from '@mui/icons-material/AccessTimeOutlined';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import 'dayjs/locale/ja';
import utc from 'dayjs/plugin/utc';
import updateLocale from 'dayjs/plugin/updateLocale';
import { DateCalendar } from '@mui/x-date-pickers/DateCalendar';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { TimeClock } from '@mui/x-date-pickers/TimeClock';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { jaJP } from '@mui/x-date-pickers/locales';
import { JST_OFFSET_MS, jstDateTimeParts, jstDateTimeToEpoch, parseJstDateTimeInput } from '../core/jst';
import { programDialogPaper } from './programDialogStyles';

dayjs.extend(utc);
dayjs.extend(updateLocale);
dayjs.updateLocale('ja', { weekStart: 1 });

export type DateTimePickerMode = 'date' | 'time' | 'datetime';

// The picker edits Japanese clock fields in UTC mode so the device's DST cannot skip an hour.
// Use the same clock for MUI's notion of "today" (calendar highlight and keyboard navigation).
class JstCalendarAdapter extends AdapterDayjs {
    constructor(...options: ConstructorParameters<typeof AdapterDayjs>) {
        super(...options);
        const createDate = this.date;
        this.date = <T extends string | null | undefined>(value?: T) => createDate(value === undefined ? (new Date(Date.now() + JST_OFFSET_MS).toISOString() as T) : value, 'UTC');
    }
}

interface DateTimePickerDialogProps {
    open: boolean;
    mode: DateTimePickerMode;
    value: string;
    label: string;
    onClose: () => void;
    onCommit: (value: string) => void;
}

function initialPickerValue(mode: DateTimePickerMode, value: string): Dayjs {
    const now = Date.now();
    const timestamp = mode === 'date' ? jstDateTimeToEpoch(value, '00:00') : mode === 'time' ? jstDateTimeToEpoch(jstDateTimeParts(now).date, value) : parseJstDateTimeInput(value);
    return dayjs.utc((timestamp ?? now) + JST_OFFSET_MS);
}

export function DateTimePickerDialog({ open, mode, value, label, onClose, onCommit }: DateTimePickerDialogProps): ReactNode {
    const [draft, setDraft] = useState<Dayjs>(() => initialPickerValue(mode, value));

    useEffect(() => {
        if (open) setDraft(initialPickerValue(mode, value));
    }, [mode, open, value]);

    const commit = (): void => {
        if (draft.isValid()) onCommit(draft.format(mode === 'date' ? 'YYYY-MM-DD' : mode === 'time' ? 'HH:mm' : 'YYYY-MM-DDTHH:mm'));
    };

    return (
        <Dialog
            open={open}
            onClose={onClose}
            fullWidth
            maxWidth="sm"
            slotProps={{ paper: { sx: theme => ({ ...programDialogPaper(theme), width: { xs: 'calc(100% - 24px)', sm: 400 } }) } }}
        >
            <DialogTitle>{label}を選択</DialogTitle>
            <DialogContent sx={{ display: 'grid', placeItems: 'center', px: { xs: 1, sm: 2 }, py: 1 }}>
                <LocalizationProvider dateAdapter={JstCalendarAdapter} adapterLocale="ja" localeText={jaJP.components.MuiLocalizationProvider.defaultProps.localeText}>
                    {mode === 'date' ? (
                        <DateCalendar
                            value={draft}
                            onChange={next => next !== null && next.isValid() && setDraft(next)}
                            views={['year', 'month', 'day']}
                            openTo="day"
                            dayOfWeekFormatter={date => `${date.format('dd')}`}
                            sx={{ maxWidth: '100%' }}
                        />
                    ) : mode === 'time' ? (
                        <Stack spacing={1} sx={{ width: '100%', py: 1, alignItems: 'center' }}>
                            <Typography variant="h5" aria-live="polite">
                                {draft.format('HH:mm')}
                            </Typography>
                            <TimeClock value={draft} onChange={next => next !== null && next.isValid() && setDraft(next)} ampm={false} minutesStep={1} />
                        </Stack>
                    ) : (
                        <Stack spacing={1} sx={{ width: '100%', py: 1, alignItems: 'center' }}>
                            <DateCalendar
                                value={draft}
                                onChange={next => next !== null && next.isValid() && setDraft(current => next.hour(current.hour()).minute(current.minute()))}
                                views={['year', 'month', 'day']}
                                openTo="day"
                                dayOfWeekFormatter={date => `${date.format('dd')}`}
                                sx={{ maxWidth: '100%' }}
                            />
                            <Typography variant="h5" aria-live="polite">
                                {draft.format('HH:mm')}
                            </Typography>
                            <TimeClock
                                value={draft}
                                onChange={next => next !== null && next.isValid() && setDraft(current => current.hour(next.hour()).minute(next.minute()))}
                                ampm={false}
                                minutesStep={1}
                            />
                        </Stack>
                    )}
                </LocalizationProvider>
            </DialogContent>
            <DialogActions>
                <Button onClick={() => onCommit('')}>クリア</Button>
                <Box sx={{ flex: 1 }} />
                <Button onClick={onClose}>キャンセル</Button>
                <Button onClick={commit} variant="contained" startIcon={mode === 'date' ? <CalendarMonthOutlined /> : <AccessTimeOutlined />}>
                    選択
                </Button>
            </DialogActions>
        </Dialog>
    );
}
