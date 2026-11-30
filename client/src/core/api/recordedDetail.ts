import type { RecordedId } from '../../../../api';
import { api } from './queries';

export function recordedDetailQueryOptions(recordedId: RecordedId, isHalfWidth: boolean) {
    return {
        queryKey: ['recorded-detail', recordedId, isHalfWidth] as const,
        queryFn: () => api.getRecordedItem(recordedId, isHalfWidth),
    };
}
