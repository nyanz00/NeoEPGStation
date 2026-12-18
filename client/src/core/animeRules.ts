import type { AnnictProgram, AnnictWorkDetail, AnnictWorkSummary, ChannelId, RuleSearchOption } from '../../../api';
import { isAudioVideoChannel, isPaidBroadcastChannel } from './channels';
import { getJstWeekday, jstDateTimeParts, jstDateTimeToEpoch } from './jst';

const openSearchPeriodEndAt = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

export function jstDateFromIso(value?: string): string | undefined {
    if (value === undefined) return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return jstDateTimeToEpoch(value, '00:00') === undefined ? undefined : value;
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return undefined;
    return jstDateTimeParts(date.getTime()).date;
}

export function animeProgramWeekMask(programs: AnnictProgram[]): number {
    return programs.reduce((week, program) => {
        const startedAt = Date.parse(program.startedAt);
        return Number.isFinite(startedAt) ? week | (1 << getJstWeekday(startedAt)) : week;
    }, 0);
}

export function firstBroadcastSearchPeriods(work: Pick<AnnictWorkSummary, 'firstProgramStartedAt' | 'releasedOn'>): RuleSearchOption['searchPeriods'] | undefined {
    const date = jstDateFromIso(work.firstProgramStartedAt) ?? (/^\d{4}-\d{2}-\d{2}$/.test(work.releasedOn ?? '') ? work.releasedOn : undefined);
    if (date === undefined) return undefined;
    const startAt = jstDateTimeToEpoch(date, '00:00');
    return startAt === undefined ? undefined : [{ startAt, endAt: openSearchPeriodEndAt }];
}

export function animeStationKey(program: AnnictProgram): string {
    return program.channelAnnictId !== undefined ? `annict:${program.channelAnnictId}` : `name:${program.channelName.normalize('NFKC').toUpperCase()}`;
}

export function annictLocalChannelIds(programs: AnnictProgram[], excludePaidChannels: boolean): ChannelId[] {
    return Array.from(
        new Set(
            programs
                .filter(program => !excludePaidChannels || !isPaidBroadcastChannel({ name: program.channelName }))
                .flatMap(program => program.localChannels.map(channel => channel.id)),
        ),
    );
}

/**
 * Build the common search root used by every anime rule/search entry point.
 *
 * Channel and weekday selection differs between the detail and bulk flows,
 * but the title, genre and first-broadcast boundary must never drift apart.
 */
export function buildAnimeSearchOption(
    work: Pick<AnnictWorkSummary, 'title' | 'firstProgramStartedAt' | 'releasedOn'>,
    channelIds: ChannelId[] = [],
    week = 0x7f,
): RuleSearchOption {
    return {
        keyword: work.title,
        name: true,
        description: false,
        extended: false,
        ...(channelIds.length > 0 ? { channelIds } : {}),
        genres: [{ genre: 7 }],
        times: [{ week: week === 0 ? 0x7f : week }],
        searchPeriods: firstBroadcastSearchPeriods(work),
    };
}

export function buildBulkAnimeSearchOption(
    work: AnnictWorkDetail,
    excludePaidChannels: boolean,
    fallbackChannels: Array<{ id: ChannelId; name: string; type?: number | null }> = [],
    now = Date.now(),
): RuleSearchOption {
    const firstByStation = new Map<string, AnnictProgram>();
    work.programs
        .filter(
            program => program.localChannels.length > 0 && Date.parse(program.startedAt) >= now && (!excludePaidChannels || !isPaidBroadcastChannel({ name: program.channelName })),
        )
        .sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt))
        .forEach(program => {
            const key = animeStationKey(program);
            if (!firstByStation.has(key)) firstByStation.set(key, program);
        });

    const programs = [...firstByStation.values()];
    const undated = (work.unscheduledChannels ?? []).filter(channel => !excludePaidChannels || !isPaidBroadcastChannel(channel));
    if (programs.length === 0 && undated.length === 0) {
        const fallbackChannelIds = excludePaidChannels
            ? fallbackChannels.filter(channel => isAudioVideoChannel(channel) && !isPaidBroadcastChannel(channel)).map(channel => channel.id)
            : [];
        return buildAnimeSearchOption(work, fallbackChannelIds);
    }
    const channelIds = Array.from(new Set([...programs.flatMap(program => program.localChannels.map(channel => channel.id)), ...undated.map(channel => channel.id)]));
    const week = undated.length > 0 ? 0x7f : animeProgramWeekMask(programs);
    return buildAnimeSearchOption(work, channelIds, week);
}
