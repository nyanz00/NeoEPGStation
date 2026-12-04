import type { ChannelId } from '../../../../api';
import { jstDateTimeToEpoch } from '../jst';
import { allKeywordFields, animeKeywordFields, createDefaultSearchForm, type SearchFormState, subGenreKey } from './options';

export type AnimeReturnContext = {
    annictId: number;
    year?: number;
    season?: 'winter' | 'spring' | 'summer' | 'autumn';
    mode?: 'initial' | 'rerun';
};

interface ProgramSearchLink {
    keyword: string;
    channelIds?: readonly ChannelId[];
    genre?: number;
    subGenre?: number;
    week?: number;
    startDate?: string;
    anime?: AnimeReturnContext;
}

export function createProgramSearchPath({ keyword, channelIds, genre, subGenre, week, startDate, anime }: ProgramSearchLink): string {
    const params = new URLSearchParams({ keyword, auto: '1' });
    channelIds?.forEach(id => params.append('channelId', String(id)));
    if (genre !== undefined) params.set('genre', String(genre));
    if (subGenre !== undefined) params.set('subGenre', String(subGenre));
    if (week !== undefined) params.set('week', String(week));
    if (startDate !== undefined) params.set('startDate', startDate);
    if (anime !== undefined) {
        params.set('origin', 'anime');
        params.set('annictId', String(anime.annictId));
        if (anime.mode !== undefined) params.set('mode', anime.mode);
        if (anime.year !== undefined) params.set('year', String(anime.year));
        if (anime.season !== undefined) params.set('season', anime.season);
    }
    return `/search?${params.toString()}`;
}

function parseAnimeReturnContext(params: URLSearchParams): AnimeReturnContext | null {
    if (params.get('origin') !== 'anime') return null;
    const annictId = Number(params.get('annictId'));
    if (!Number.isInteger(annictId) || annictId <= 0) return null;

    const yearValue = params.get('year');
    const year = yearValue !== null && /^\d{4}$/.test(yearValue) ? Number(yearValue) : undefined;
    const seasonValue = params.get('season');
    const season = seasonValue === 'winter' || seasonValue === 'spring' || seasonValue === 'summer' || seasonValue === 'autumn' ? seasonValue : undefined;
    const mode = params.get('mode') === 'rerun' ? 'rerun' : params.get('mode') === 'initial' ? 'initial' : undefined;
    return {
        annictId,
        ...(year !== undefined && year >= 2000 && year <= 2100 ? { year } : {}),
        ...(season !== undefined ? { season } : {}),
        ...(mode !== undefined ? { mode } : {}),
    };
}

function channelIdsFromParams(params: URLSearchParams): ChannelId[] {
    return params
        .getAll('channelId')
        .map(value => Number(value))
        .filter((value): value is ChannelId => Number.isInteger(value) && value > 0);
}

function weekFromParams(params: URLSearchParams): number {
    const value = Number(params.get('week'));
    return Number.isInteger(value) && value > 0 && value <= 0x7f ? value : 0x7f;
}

function dateFromParams(params: URLSearchParams, key: string): string {
    const value = params.get(key);
    if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
    return jstDateTimeToEpoch(value, '00:00') === undefined ? '' : value;
}

function genreValues(params: URLSearchParams, key: 'genre' | 'subGenre'): number[] {
    const values = params.getAll(key).map(Number);
    return [...new Set(values.filter(value => Number.isInteger(value) && value >= 0 && value <= 15))];
}

function timeFromParams(params: URLSearchParams, key: string): string {
    const value = params.get(key);
    return value !== null && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : '';
}

function formFromParams(params: URLSearchParams): SearchFormState {
    const genres = genreValues(params, 'genre');
    return {
        ...createDefaultSearchForm(),
        keyword: params.get('keyword') ?? '',
        keywordFields: { ...(params.get('origin') === 'anime' ? animeKeywordFields : allKeywordFields) },
        channelIds: channelIdsFromParams(params),
        week: weekFromParams(params),
        genres,
        subGenres: genres.length === 1 ? genreValues(params, 'subGenre').map(value => subGenreKey(genres[0], value)) : [],
        startDate: dateFromParams(params, 'startDate'),
        startTime: timeFromParams(params, 'startTime'),
        endDate: dateFromParams(params, 'endDate'),
        endTime: timeFromParams(params, 'endTime'),
    };
}

export function parseProgramSearchRoute(params: URLSearchParams) {
    const parsedRuleId = Number(params.get('ruleId') ?? params.get('rule'));
    return {
        form: formFromParams(params),
        autoSearch: params.get('auto') === '1',
        ruleId: Number.isInteger(parsedRuleId) && parsedRuleId > 0 ? parsedRuleId : null,
        animeReturnContext: parseAnimeReturnContext(params),
    };
}
