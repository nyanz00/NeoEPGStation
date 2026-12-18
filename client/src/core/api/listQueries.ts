import type { GetReserveType, UserId } from '../../../../api';
import { api } from './queries';

type UserScopedQueryInput = {
    userId?: UserId;
    isHalfWidth: boolean;
};

type PaginatedQueryInput = UserScopedQueryInput & {
    page: number;
    pageSize: number;
};

export const onAirReserveListQueryOptions = {
    queryKey: ['reserve-lists', 'onair'] as const,
    queryFn: () => {
        const now = Date.now();
        return api.getReserveLists({ startAt: now - 6 * 3_600_000, endAt: now + 12 * 3_600_000 });
    },
    staleTime: 30_000,
};

export function recordingListQueryOptions({ page, userId, isHalfWidth, pageSize }: PaginatedQueryInput) {
    const offset = (page - 1) * pageSize;
    return {
        queryKey: ['recording', page, userId, isHalfWidth, pageSize] as const,
        queryFn: () => api.getRecording({ isHalfWidth, userId, offset, limit: pageSize }),
    };
}

export function reserveListQueryOptions({ type, page, userId, isHalfWidth, pageSize }: PaginatedQueryInput & { type: GetReserveType }) {
    const offset = (page - 1) * pageSize;
    return {
        queryKey: ['reserves', type, userId, page, isHalfWidth, pageSize] as const,
        queryFn: () => api.getReserves({ type, isHalfWidth, userId, offset, limit: pageSize }),
    };
}

export function reserveCountQueryOptions({ type, userId, isHalfWidth }: UserScopedQueryInput & { type: GetReserveType }) {
    return {
        queryKey: ['reserves', 'count', type, userId, isHalfWidth] as const,
        queryFn: () => api.getReserves({ type, isHalfWidth, userId, offset: 0, limit: 1 }),
    };
}
