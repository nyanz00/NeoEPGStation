import type { ChannelId, ReserveEncodedOption, ReserveSaveOption } from '../../../api';

interface ReserveFileSettings {
    parentDirectoryName: string;
    directory: string;
    recordedFormat: string;
}

interface ReserveEncodeSlot {
    mode: string;
    parentDirectoryName: string;
    directory: string;
    channelIds?: ChannelId[];
}

type ReserveEncodeSlots = readonly [ReserveEncodeSlot, ReserveEncodeSlot, ReserveEncodeSlot];

interface ReserveEncodeSettings {
    deleteOriginal: boolean;
    updateThumbnail: boolean;
    startDelayMinutes?: number;
}

export function buildReserveSaveOption(value: ReserveFileSettings): ReserveSaveOption | undefined {
    const option: ReserveSaveOption = {};
    if (value.parentDirectoryName.length > 0) option.parentDirectoryName = value.parentDirectoryName;
    const directory = value.directory.trim();
    if (directory.length > 0) option.directory = directory;
    const recordedFormat = value.recordedFormat.trim();
    if (recordedFormat.length > 0) option.recordedFormat = recordedFormat;
    return Object.keys(option).length === 0 ? undefined : option;
}

export function buildReserveEncodeOption(slots: ReserveEncodeSlots, settings: ReserveEncodeSettings): ReserveEncodedOption | undefined {
    const slotIndexes = [1, 2, 3] as const;
    if (slotIndexes.every(index => slots[index - 1].mode.length === 0)) return undefined;
    const option: ReserveEncodedOption = {
        isDeleteOriginalAfterEncode: settings.deleteOriginal,
        updateThumbnail: settings.updateThumbnail,
        ...(settings.startDelayMinutes === undefined ? {} : { startDelayMinutes: settings.startDelayMinutes }),
    };
    slotIndexes.forEach(index => {
        const item = slots[index - 1];
        if (item.mode.length === 0) return;
        option[`mode${index}`] = item.mode;
        if (item.channelIds !== undefined && item.channelIds.length > 0) {
            option[`channelIds${index}`] = item.channelIds;
            if (item.channelIds.length === 1) option[`channelId${index}`] = item.channelIds[0];
        }
        if (item.parentDirectoryName.length > 0) option[`encodeParentDirectoryName${index}`] = item.parentDirectoryName;
        const directory = item.directory.trim();
        if (directory.length > 0) option[`directory${index}`] = directory;
    });
    return option;
}
