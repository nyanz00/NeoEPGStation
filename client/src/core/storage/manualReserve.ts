import type { ActiveUserId } from './activeUser';
import { formatJstDateTimeInput, JST_TIME_ZONE } from '../jst';
import { createSessionHistoryStore } from './sessionHistory';

export interface ManualReserveDraftEncodeSetting {
    mode: string;
    parentDirectoryName: string;
    directory: string;
}

export interface ManualReserveDraftEditorState {
    userId: ActiveUserId;
    allowEndLack: boolean;
    parentDirectoryName: string;
    directory: string;
    recordedFormat: string;
    encodes: [ManualReserveDraftEncodeSetting, ManualReserveDraftEncodeSetting, ManualReserveDraftEncodeSetting];
    deleteOriginal: boolean;
    updateThumbnail: boolean;
}

export interface ManualReserveDraftTimeSpecifiedState {
    enabled: boolean;
    name: string;
    channelId: number | '';
    startAt: string;
    endAt: string;
}

export interface ManualReserveHistorySnapshot {
    timeZone?: typeof JST_TIME_ZONE;
    routeSearch: string;
    programId: number;
    state: ManualReserveDraftEditorState;
    timeSpecified: ManualReserveDraftTimeSpecifiedState;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isActiveUserId(value: unknown): value is ActiveUserId {
    return value === null || value === 'master' || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
}

function isEncodeSetting(value: unknown): value is ManualReserveDraftEncodeSetting {
    return isRecord(value) && typeof value.mode === 'string' && typeof value.parentDirectoryName === 'string' && typeof value.directory === 'string';
}

function isEditorState(value: unknown): value is ManualReserveDraftEditorState {
    return (
        isRecord(value) &&
        isActiveUserId(value.userId) &&
        typeof value.allowEndLack === 'boolean' &&
        typeof value.parentDirectoryName === 'string' &&
        typeof value.directory === 'string' &&
        typeof value.recordedFormat === 'string' &&
        Array.isArray(value.encodes) &&
        value.encodes.length === 3 &&
        value.encodes.every(isEncodeSetting) &&
        typeof value.deleteOriginal === 'boolean' &&
        typeof value.updateThumbnail === 'boolean'
    );
}

function isTimeSpecifiedState(value: unknown): value is ManualReserveDraftTimeSpecifiedState {
    return (
        isRecord(value) &&
        typeof value.enabled === 'boolean' &&
        typeof value.name === 'string' &&
        (value.channelId === '' || (typeof value.channelId === 'number' && Number.isSafeInteger(value.channelId))) &&
        typeof value.startAt === 'string' &&
        typeof value.endAt === 'string'
    );
}

function isHistorySnapshot(value: unknown): value is ManualReserveHistorySnapshot {
    return (
        isRecord(value) &&
        typeof value.routeSearch === 'string' &&
        typeof value.programId === 'number' &&
        Number.isSafeInteger(value.programId) &&
        value.programId >= 0 &&
        isEditorState(value.state) &&
        isTimeSpecifiedState(value.timeSpecified)
    );
}

const historyStore = createSessionHistoryStore<ManualReserveHistorySnapshot>('manualReserveHistory:', 'manualReserveHistoryKeys', isHistorySnapshot);

export function loadManualReserveHistory(locationKey: string, routeSearch: string, programId: number): ManualReserveHistorySnapshot | null {
    const snapshot = historyStore.load(locationKey, value => value.routeSearch === routeSearch && value.programId === programId);
    if (snapshot === null || snapshot.timeZone === JST_TIME_ZONE) return snapshot;
    // Older drafts stored the browser's wall time. Preserve the instant they would have reserved.
    const fromLocalTime = (value: string): string => {
        const timestamp = Date.parse(value);
        return Number.isFinite(timestamp) ? formatJstDateTimeInput(timestamp) : value;
    };
    return {
        ...snapshot,
        timeZone: JST_TIME_ZONE,
        timeSpecified: { ...snapshot.timeSpecified, startAt: fromLocalTime(snapshot.timeSpecified.startAt), endAt: fromLocalTime(snapshot.timeSpecified.endAt) },
    };
}

export function saveManualReserveHistory(locationKey: string, value: ManualReserveHistorySnapshot): void {
    historyStore.save(locationKey, { ...value, timeZone: JST_TIME_ZONE });
}

export function clearManualReserveHistory(locationKey: string): void {
    historyStore.clear(locationKey);
}
