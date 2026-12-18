import { api } from './queries';

export const systemUpdateQueryOptions = {
    queryKey: ['system-update'] as const,
    queryFn: () => api.getSystemUpdateInfo(false),
};
