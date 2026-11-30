import type { QueryClient } from '@tanstack/react-query';
import type { ReserveId, ReserveItem } from '../../../api';
import type { api } from './api/queries';
import type { ActiveUserId } from './storage/activeUser';

export type ReserveUserId = Exclude<ActiveUserId, null>;

export type ReserveKind = 'normal' | 'conflict' | 'skip' | 'overlap';

type ReserveNormalLabel = '予約' | '予約済み';

export function reserveKindLabel(kind: ReserveKind, normalLabel: ReserveNormalLabel = '予約'): string {
    return { normal: normalLabel, conflict: '競合', skip: '除外', overlap: '重複' }[kind];
}

type ReserveBadgeSummary = {
    primary: { kind: ReserveKind };
    entries: readonly { kind: ReserveKind }[];
};

export function reserveSecondaryLabel(reserve: ReserveBadgeSummary, normalLabel: ReserveNormalLabel = '予約'): string | undefined {
    const secondaryKinds = Array.from(new Set(reserve.entries.map(entry => entry.kind))).filter(kind => kind !== reserve.primary.kind);
    if (secondaryKinds.length === 0) return undefined;
    return secondaryKinds.map(kind => `${reserveKindLabel(kind, normalLabel)}あり`).join('・');
}

export function reserveSummaryLabel(reserve: ReserveBadgeSummary, normalLabel: ReserveNormalLabel = '予約'): string {
    const secondary = reserveSecondaryLabel(reserve, normalLabel);
    return secondary === undefined ? reserveKindLabel(reserve.primary.kind, normalLabel) : `${reserveKindLabel(reserve.primary.kind, normalLabel)}＋${secondary}`;
}

type ReserveMutationApi = Pick<typeof api, 'cancelReserve' | 'removeReserveSkip' | 'removeReserveOverlap'>;

export function removeReserveByKind(client: ReserveMutationApi, reserveId: ReserveId, kind: ReserveKind): Promise<void> {
    if (kind === 'skip') return client.removeReserveSkip(reserveId);
    if (kind === 'overlap') return client.removeReserveOverlap(reserveId);
    return client.cancelReserve(reserveId);
}

export function removeReserveByItem(client: ReserveMutationApi, item: ReserveItem): Promise<void> {
    const kind = item.isSkip ? 'skip' : item.isOverlap ? 'overlap' : 'normal';
    return removeReserveByKind(client, item.id, kind);
}

export async function invalidateReserveQueries(queryClient: QueryClient): Promise<void> {
    await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reserves'] }),
        queryClient.invalidateQueries({ queryKey: ['reserve-counts'] }),
        queryClient.invalidateQueries({ queryKey: ['reserve-lists'] }),
    ]);
}

export interface ResolvedReserveUser {
    userId: ReserveUserId;
    replaceRoute: boolean;
}

export function parseReserveUserFilter(value: string | null): ReserveUserId | undefined {
    if (value === 'master') return 'master';
    const id = Number(value);
    return value !== null && /^[0-9]+$/.test(value) && Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

function preferredReserveUser(activeUser: ActiveUserId, availableUserIds: readonly number[] | undefined): ReserveUserId {
    if (activeUser === 'master') return 'master';
    if (typeof activeUser === 'number' && (availableUserIds === undefined || availableUserIds.includes(activeUser))) return activeUser;
    return availableUserIds?.[0] ?? 'master';
}

export function resolveReserveUserFilter(routeValue: string | null, activeUser: ActiveUserId, availableUserIds?: readonly number[]): ResolvedReserveUser {
    const fallback = preferredReserveUser(activeUser, availableUserIds);
    if (routeValue === null) return { userId: fallback, replaceRoute: false };

    const routeUser = parseReserveUserFilter(routeValue);
    if (routeUser === 'master') return { userId: routeUser, replaceRoute: false };
    if (typeof routeUser === 'number' && (availableUserIds === undefined || availableUserIds.includes(routeUser))) {
        return { userId: routeUser, replaceRoute: false };
    }

    return {
        userId: fallback,
        replaceRoute: routeUser === undefined || availableUserIds !== undefined,
    };
}

export function reconcileReserveSelection(selected: ReadonlySet<ReserveId>, visibleIds: readonly ReserveId[]): Set<ReserveId> {
    const visible = new Set(visibleIds);
    const next = new Set([...selected].filter(id => visible.has(id)));
    if (next.size === selected.size && [...next].every(id => selected.has(id))) return selected as Set<ReserveId>;
    return next;
}

export function reserveChangeKind(item: ReserveItem): 'restoreSkip' | 'restoreOverlap' | 'exclude' | 'delete' {
    if (item.isSkip) return 'restoreSkip';
    if (item.isOverlap) return 'restoreOverlap';
    return item.ruleId !== undefined && !item.isEventRelay ? 'exclude' : 'delete';
}

export const reserveChangeCopy = {
    restoreSkip: { title: '除外から予約に戻しますか？', action: '解除', success: '除外から予約に戻しました' },
    restoreOverlap: { title: '重複状態を解除しますか？', action: '解除', success: '重複状態を解除して予約に戻しました' },
    exclude: { title: '番組を除外しますか？', action: '除外', success: '番組を除外しました' },
    delete: { title: '予約を削除しますか？', action: '削除', success: '予約を削除しました' },
};
