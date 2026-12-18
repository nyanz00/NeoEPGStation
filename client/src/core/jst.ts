export const JST_TIME_ZONE = 'Asia/Tokyo';
export const JST_OFFSET_MS = 9 * 60 * 60 * 1_000;

export function getJstWeekday(timestamp: number): number {
    return new Date(timestamp + JST_OFFSET_MS).getUTCDay();
}

export function jstDateTimeParts(value: number): { date: string; time: string } {
    const shifted = new Date(value + JST_OFFSET_MS);
    const year = String(shifted.getUTCFullYear()).padStart(4, '0');
    const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const day = String(shifted.getUTCDate()).padStart(2, '0');
    const hour = String(shifted.getUTCHours()).padStart(2, '0');
    const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
    return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
}

export function formatJstDateTimeInput(value: number): string {
    const { date, time } = jstDateTimeParts(value);
    return `${date}T${time}`;
}

export function parseJstDateTimeInput(value: string): number | undefined {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) || value.startsWith('0000')) return undefined;
    const timestamp = Date.parse(`${value}:00+09:00`);
    // Reject dates that the ISO parser rolls forward, such as February 30 or 24:00.
    return Number.isFinite(timestamp) && formatJstDateTimeInput(timestamp) === value ? timestamp : undefined;
}

export function jstDateTimeToEpoch(date: string, time: string): number | undefined {
    return parseJstDateTimeInput(`${date}T${time}`);
}
