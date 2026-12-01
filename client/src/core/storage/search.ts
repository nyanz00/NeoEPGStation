import type { RuleSearchOption } from '../../../../api';
import type { SearchFormState } from '../search/options';
import { createSessionHistoryStore } from './sessionHistory';

export interface SearchHistorySnapshot {
    routeSearch: string;
    form: SearchFormState;
    submittedOption: RuleSearchOption | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isKeywordFields(value: unknown): boolean {
    return (
        isRecord(value) &&
        typeof value.caseSensitive === 'boolean' &&
        typeof value.regexp === 'boolean' &&
        typeof value.name === 'boolean' &&
        typeof value.description === 'boolean' &&
        typeof value.extended === 'boolean'
    );
}

function isSearchHistorySnapshot(value: unknown): value is SearchHistorySnapshot {
    if (!isRecord(value) || !isRecord(value.form)) return false;
    const form = value.form;
    return (
        typeof value.routeSearch === 'string' &&
        typeof form.keyword === 'string' &&
        isKeywordFields(form.keywordFields) &&
        typeof form.ignoreKeyword === 'string' &&
        isKeywordFields(form.ignoreFields) &&
        Array.isArray(form.channelIds) &&
        Array.isArray(form.channelTypes) &&
        Array.isArray(form.genres) &&
        Array.isArray(form.subGenres) &&
        (form.startHour === '' || typeof form.startHour === 'number') &&
        (form.rangeHour === '' || typeof form.rangeHour === 'number') &&
        typeof form.week === 'number' &&
        typeof form.durationMin === 'string' &&
        typeof form.durationMax === 'string' &&
        typeof form.startDate === 'string' &&
        typeof form.startTime === 'string' &&
        typeof form.endDate === 'string' &&
        typeof form.endTime === 'string' &&
        typeof form.isFree === 'boolean' &&
        (value.submittedOption === null || isRecord(value.submittedOption))
    );
}

const historyStore = createSessionHistoryStore<SearchHistorySnapshot>('searchHistory:', 'searchHistoryKeys', isSearchHistorySnapshot);

export function loadSearchHistory(locationKey: string, routeSearch: string): SearchHistorySnapshot | null {
    return historyStore.load(locationKey, value => value.routeSearch === routeSearch);
}

export function saveSearchHistory(locationKey: string, value: SearchHistorySnapshot): void {
    historyStore.save(locationKey, value);
}

export function clearSearchHistory(locationKey: string): void {
    historyStore.clear(locationKey);
}
