export function dateTextFromValue(value: string): string {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return match === null ? '' : `${match[1]}/${match[2]}/${match[3]}`;
}

export function parseDateText(value: string): string | null {
    const match = /^(\d{4})[/-](\d{2})[/-](\d{2})$/.exec(value.normalize('NFKC'));
    if (match === null) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1) return null;
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(0, 0, 0, 0);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${match[1]}-${match[2]}-${match[3]}`;
}

export function formatDateText(value: string): string {
    const digits = value.normalize('NFKC').replace(/\D/g, '').slice(0, 8);
    if (digits.length < 4) return digits;
    if (digits.length === 4) return `${digits}/`;
    if (digits.length < 6) return `${digits.slice(0, 4)}/${digits.slice(4)}`;
    if (digits.length === 6) return `${digits.slice(0, 4)}/${digits.slice(4)}/`;
    return `${digits.slice(0, 4)}/${digits.slice(4, 6)}/${digits.slice(6)}`;
}

export function formatTimeText(value: string): string {
    const digits = value.normalize('NFKC').replace(/\D/g, '').slice(0, 4);
    if (digits.length < 2) return digits;
    if (digits.length === 2) return `${digits}:`;
    return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

export function parseTimeText(value: string): { hour: number; minute: number } | null {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (match === null) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

export function combineDateTimeValue(date: string, time: string): string | null {
    const isoDate = parseDateText(date);
    if (isoDate === null || parseTimeText(time) === null) return null;
    return `${isoDate}T${time}`;
}

export function formatDateTimeText(value: string): string {
    const digits = value.normalize('NFKC').replace(/\D/g, '').slice(0, 12);
    const dateDigits = digits.slice(0, 8);
    const timeDigits = digits.slice(8);
    const date = formatDateText(dateDigits);
    const time = formatTimeText(timeDigits);
    return timeDigits.length > 0 ? `${date} ${time}` : date;
}

export function parseDateTimeText(value: string): string | null {
    const match = /^(\d{4}[/-]\d{2}[/-]\d{2})\s+(\d{2}:\d{2})$/.exec(value.normalize('NFKC'));
    if (match === null) return null;
    return combineDateTimeValue(match[1], match[2]);
}
