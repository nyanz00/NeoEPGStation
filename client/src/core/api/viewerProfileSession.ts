import type { QueryClient } from '@tanstack/react-query';
import type { ViewerProfileSession } from '../../../../api';
import { viewerProfileStore } from '../storage/viewerProfile';

const startupQueries = ['viewer-profiles', 'annict', 'twitter'];
const settingsQueries = [...startupQueries, 'bluesky', 'misskey', 'niconico'];
type ProfileQueryScope = 'startup' | 'settings';

export async function invalidateViewerProfileQueries(queryClient: QueryClient, scope: ProfileQueryScope): Promise<void> {
    const queries = scope === 'startup' ? startupQueries : settingsQueries;
    await Promise.all(queries.map(key => queryClient.invalidateQueries({ queryKey: [key] })));
}

export async function finishViewerProfileUnlock(
    queryClient: QueryClient,
    scope: ProfileQueryScope,
    profileId: number,
    session: ViewerProfileSession,
    onUnlocked: () => void,
): Promise<void> {
    viewerProfileStore.unlock(profileId, session.sessionToken);
    onUnlocked();
    await invalidateViewerProfileQueries(queryClient, scope);
}
