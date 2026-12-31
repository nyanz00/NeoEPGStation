import type { QueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';
import type { EncodeInfo, EncodeLogs, EncodeProgressUpdate } from '../../../../api';

export function mergeLogs(previous: EncodeLogs | undefined, update: EncodeLogs, firstLineId?: number): EncodeLogs {
    if (update.reset || !previous) return update;
    const lines = new Map(previous.lines.filter(line => firstLineId === undefined || line.id >= firstLineId).map(line => [line.id, line]));
    for (const line of update.lines) lines.set(line.id, line);
    return { ...update, lines: [...lines.values()].slice(-1000) };
}

export function bindEncodeNotifications(socket: Socket, client: QueryClient): () => void {
    const cache = client.getQueryCache();
    const lists = { queryKey: ['encode'], type: 'active' } as const;
    let connected = false;
    let pending = false;
    const subscribe = (): void => {
        if (!connected || pending) return;
        pending = true;
        queueMicrotask(() => {
            pending = false;
            if (!connected) return;
            const watches = [];
            for (const [, data] of client.getQueriesData<EncodeInfo>(lists)) {
                for (const item of data?.runningItems ?? []) {
                    if (!item.progressKey) continue;
                    const logs = cache.find<EncodeLogs>({ queryKey: ['encodeLogs', item.id, false] });
                    watches.push({ id: item.id, key: item.progressKey, since: logs?.isActive() ? logs.state.data?.version : undefined });
                }
            }
            socket.emit('watchEncode', watches);
        });
    };
    const unsubscribe = cache.subscribe(event => {
        const root = event.query.queryKey[0];
        if (root !== 'encode' && root !== 'encodeLogs') return;
        // Resync after HTTP snapshots, but never echo our own cache writes.
        if (event.type === 'observerAdded' || event.type === 'observerRemoved' || (event.type === 'updated' && event.action.type === 'success' && !event.action.manual))
            subscribe();
    });
    const receive = (update?: EncodeProgressUpdate): void => {
        if (!update) {
            void client.invalidateQueries({ queryKey: ['encode'] });
            return;
        }
        // Apply the delta first. A missed or oversized delta leaves a version gap
        // that the open log panel recovers through its existing HTTP catch-up.
        const key = ['encodeLogs', update.id, false];
        const logs = cache.find<EncodeLogs>({ queryKey: key });
        if (update.logs && logs?.isActive() && logs.state.fetchStatus === 'idle' && logs.state.data?.version === update.since) {
            client.setQueryData(key, mergeLogs(logs.state.data, update.logs, update.firstLineId));
        }
        client.setQueriesData<EncodeInfo>(lists, data => {
            if (!data) return;
            const item = data.runningItems.find(row => row.id === update.id);
            if (!item || (item.logVersion ?? 0) > update.logVersion) return;
            const { percent, log, logVersion } = update;
            return { ...data, runningItems: data.runningItems.map(row => (row === item ? { ...row, percent, log, logVersion } : row)) };
        });
    };
    const connect = (): void => {
        connected = true;
        subscribe();
    };
    const disconnect = (): void => {
        connected = false;
    };
    socket.on('connect', connect);
    socket.on('disconnect', disconnect);
    socket.on('updateEncode', receive);
    return () => {
        disconnect();
        unsubscribe();
        socket.off('connect', connect);
        socket.off('disconnect', disconnect);
        socket.off('updateEncode', receive);
    };
}
