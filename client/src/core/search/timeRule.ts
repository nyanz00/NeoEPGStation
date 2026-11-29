import type { ChannelId, RuleSearchOption, SearchTime } from '../../../../api';

export function secondsToTime(value: number): string {
    const normalized = ((value % 86_400) + 86_400) % 86_400;
    return `${Math.floor(normalized / 3_600)
        .toString()
        .padStart(2, '0')}:${Math.floor((normalized % 3_600) / 60)
        .toString()
        .padStart(2, '0')}`;
}

export function timeToSeconds(value: string): number {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (match === null) throw new Error('時刻を正しく入力してください');
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) throw new Error('時刻を正しく入力してください');
    return hour * 3_600 + minute * 60;
}

export function timeRuleRangeSeconds(startValue: string, endValue: string, previous?: SearchTime): { start: number; range: number } {
    let start = timeToSeconds(startValue);
    let end = timeToSeconds(endValue);
    if (previous?.start !== undefined && previous.range !== undefined) {
        const previousEnd = previous.start + previous.range;
        const sameStart = startValue === secondsToTime(previous.start);
        const sameEnd = endValue === secondsToTime(previousEnd);
        // The editor displays minutes. Keep the stored precision of unchanged endpoints.
        if (sameStart && sameEnd) return { start: previous.start, range: previous.range };
        if (sameStart) start += previous.start % 60;
        if (sameEnd) end += previousEnd % 60;
    }
    if (startValue === endValue) throw new Error('開始時刻と終了時刻を変えてください');
    return { start, range: end > start ? end - start : 86_400 - start + end };
}

export function mergeTimeRuleConditions(
    channelId: ChannelId,
    firstTime: { start: number; range: number; week: number },
    previous?: Pick<RuleSearchOption, 'channelIds' | 'times'>,
): Pick<RuleSearchOption, 'channelIds' | 'times'> {
    const channelIds = previous?.channelIds ?? [];
    const times = previous?.times ?? [];
    return {
        channelIds: Array.from(new Set([channelId, ...channelIds.slice(1)])),
        times: [firstTime, ...times.slice(1)],
    };
}
