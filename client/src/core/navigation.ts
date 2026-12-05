import { useCallback } from 'react';
import { parsePath, type To, useLocation, useNavigate } from 'react-router-dom';

export const defaultSideNavigationOrder = [
    'dashboard',
    'onair',
    'guide',
    'anime',
    'recording',
    'recorded',
    'encode',
    'reserves',
    'search',
    'rule',
    'history',
    'system',
    'settings',
] as const;

export type SideNavigationItemId = (typeof defaultSideNavigationOrder)[number];

export const sideNavigationLabels: Record<SideNavigationItemId, string> = {
    dashboard: 'ダッシュボード',
    onair: '放映中',
    guide: '番組表',
    anime: 'アニメ',
    recording: '録画中',
    recorded: '録画済み',
    encode: 'エンコード',
    reserves: '予約',
    search: '検索',
    rule: 'ルール',
    history: '視聴履歴',
    system: 'システム',
    settings: '設定',
};

const sideNavigationIds = new Set<string>(defaultSideNavigationOrder);

export function isSideNavigationItemId(value: unknown): value is SideNavigationItemId {
    return typeof value === 'string' && sideNavigationIds.has(value);
}

export function normalizeSideNavigationOrder(value: unknown): SideNavigationItemId[] {
    const normalized = Array.isArray(value) ? value.filter(isSideNavigationItemId).filter((item, index, items) => items.indexOf(item) === index) : [];
    const missing = defaultSideNavigationOrder.filter(item => !normalized.includes(item));
    const settingsIndex = normalized.indexOf('settings');
    if (settingsIndex === -1) return [...normalized, ...missing];
    return [...normalized.slice(0, settingsIndex), ...missing.filter(item => item !== 'settings'), ...normalized.slice(settingsIndex)];
}

export function normalizeHiddenSideNavigationItems(value: unknown): SideNavigationItemId[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter(isSideNavigationItemId)
        .filter(item => item !== 'settings')
        .filter((item, index, items) => items.indexOf(item) === index);
}

function hasPreviousAppEntry(): boolean {
    const state = window.history.state as { idx?: unknown } | null;
    return typeof state?.idx === 'number' && state.idx > 0;
}

function appBackPath(state: unknown): string | undefined {
    return typeof state === 'object' && state !== null && 'appBack' in state && typeof state.appBack === 'string' ? state.appBack : undefined;
}

const backPageNames: Readonly<Record<string, string | undefined>> = {
    '/': sideNavigationLabels.dashboard,
    '/guide': sideNavigationLabels.guide,
    '/onair': sideNavigationLabels.onair,
    '/recorded': sideNavigationLabels.recorded,
    '/recording': sideNavigationLabels.recording,
    '/history': sideNavigationLabels.history,
    '/recorded/upload': 'アップロード',
    '/recorded/watch': '録画再生',
    '/recorded/streaming': '録画再生',
};

export function appBackLabel(state: unknown, fallback: string): string {
    const path = appBackPath(state) ?? (hasPreviousAppEntry() ? undefined : fallback);
    const pathname = path && parsePath(path).pathname;
    if (!pathname?.startsWith('/')) return '戻る';
    const name = backPageNames[pathname.toLowerCase().replace(/\/+$/, '') || '/'];
    return name === undefined ? '戻る' : `${name}に戻る`;
}

/**
 * Go back without adding another copy of the destination to browser history.
 * Directly opened pages have no React Router history entry, so replace them
 * with the caller-provided safe destination instead.
 */
export function useAppBack(fallback: To): () => void {
    const navigate = useNavigate();
    const location = useLocation();

    return useCallback(() => {
        if (hasPreviousAppEntry()) {
            void navigate(-1);
            return;
        }
        void navigate(appBackPath(location.state) ?? fallback, { replace: true });
    }, [fallback, location.state, navigate]);
}
