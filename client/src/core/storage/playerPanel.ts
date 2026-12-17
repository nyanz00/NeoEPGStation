import { useEffect, useState } from 'react';

export function usePlayerPanelOpen(player: 'recorded' | 'onair') {
    const key = `neoepgstation-${player}-player-panel-open`;
    const [open, setOpen] = useState(() => {
        try {
            return localStorage.getItem(key) !== 'false';
        } catch {
            return true;
        }
    });

    useEffect(() => {
        try {
            localStorage.setItem(key, open.toString());
        } catch {
            // Keep the panel usable when browser storage is unavailable.
        }
    }, [key, open]);

    return [open, setOpen] as const;
}
