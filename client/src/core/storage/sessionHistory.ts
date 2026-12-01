type SnapshotValidator<T> = (value: unknown) => value is T;

export function createSessionHistoryStore<T>(keyPrefix: string, indexKey: string, isSnapshot: SnapshotValidator<T>) {
    const maxEntries = 30;

    function loadIndex(): string[] {
        try {
            const value = JSON.parse(sessionStorage.getItem(indexKey) ?? '[]') as unknown;
            return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
        } catch {
            return [];
        }
    }

    return {
        load(locationKey: string, matches: (snapshot: T) => boolean): T | null {
            if (locationKey.length === 0) return null;
            try {
                const value = JSON.parse(sessionStorage.getItem(`${keyPrefix}${locationKey}`) ?? 'null') as unknown;
                return isSnapshot(value) && matches(value) ? value : null;
            } catch {
                return null;
            }
        },

        save(locationKey: string, value: T): void {
            if (locationKey.length === 0) return;
            try {
                sessionStorage.setItem(`${keyPrefix}${locationKey}`, JSON.stringify(value));
                const keys = loadIndex().filter(key => key !== locationKey);
                keys.push(locationKey);
                while (keys.length > maxEntries) {
                    const expired = keys.shift();
                    if (expired !== undefined) sessionStorage.removeItem(`${keyPrefix}${expired}`);
                }
                sessionStorage.setItem(indexKey, JSON.stringify(keys));
            } catch {
                // The page remains usable when session storage is unavailable.
            }
        },

        clear(locationKey: string): void {
            if (locationKey.length === 0) return;
            try {
                sessionStorage.removeItem(`${keyPrefix}${locationKey}`);
                sessionStorage.setItem(indexKey, JSON.stringify(loadIndex().filter(key => key !== locationKey)));
            } catch {
                // The page remains usable when session storage is unavailable.
            }
        },
    };
}
