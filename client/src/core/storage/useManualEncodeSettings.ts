import { useEffect, useState } from 'react';
import type { AddManualEncodeProgramOption, Config, RecordedId, VideoFileId } from '../../../../api';
import { loadAddEncodeSettings, saveAddEncodeSettings } from './encode';

type ManualEncodeConfig = Pick<Config, 'encode' | 'recorded'>;

export function useManualEncodeSettings(config: ManualEncodeConfig | undefined) {
    const [initialSettings] = useState(loadAddEncodeSettings);
    const [mode, setMode] = useState(initialSettings.encodeMode ?? '');
    const [sameDirectory, setSameDirectory] = useState(initialSettings.isSaveSameDirectory);
    const [parentDir, setParentDir] = useState(initialSettings.parentDirectory ?? '');
    const [removeOriginal, setRemoveOriginal] = useState(initialSettings.removeOriginal);
    const [updateThumbnail, setUpdateThumbnail] = useState(initialSettings.updateThumbnail);

    useEffect(() => {
        if (config === undefined) return;
        setMode(current => (config.encode.includes(current) ? current : (config.encode[0] ?? '')));
        setParentDir(current => (config.recorded.includes(current) ? current : (config.recorded[0] ?? '')));
    }, [config]);

    function persist(): void {
        saveAddEncodeSettings({
            encodeMode: mode.length > 0 ? mode : null,
            parentDirectory: parentDir.length > 0 ? parentDir : null,
            isSaveSameDirectory: sameDirectory,
            removeOriginal,
            updateThumbnail,
        });
    }

    function buildOption(recordedId: RecordedId, sourceVideoFileId: VideoFileId, directory: string): AddManualEncodeProgramOption {
        const option = { recordedId, sourceVideoFileId, mode, isSaveSameDirectory: sameDirectory, removeOriginal, updateThumbnail };
        if (sameDirectory) return option;
        const subDirectory = directory.trim();
        return { ...option, parentDir, ...(subDirectory.length > 0 ? { directory: subDirectory } : {}) };
    }

    return {
        mode,
        setMode,
        sameDirectory,
        setSameDirectory,
        parentDir,
        setParentDir,
        removeOriginal,
        setRemoveOriginal,
        updateThumbnail,
        setUpdateThumbnail,
        persist,
        buildOption,
    };
}
