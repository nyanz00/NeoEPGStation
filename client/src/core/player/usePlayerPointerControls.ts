import { type PointerEvent, useCallback, useRef } from 'react';

export function usePlayerPointerControls(
    persistentBottomControls: boolean,
    showPlayerControls: () => void,
    setControlsVisible: (visible: boolean) => void,
    onControlsVisibilityChange: (visible: boolean) => void,
) {
    const pointerInBottomControls = useRef(false);

    const handleControlsVisibilityChange = useCallback(
        (visible: boolean): void => {
            if (visible && pointerInBottomControls.current) return;
            setControlsVisible(visible);
            onControlsVisibilityChange(visible);
        },
        [onControlsVisibilityChange, setControlsVisible],
    );

    const handlePointerMove = useCallback(
        (event: PointerEvent<HTMLElement>): void => {
            if (event.pointerType === 'mouse' && persistentBottomControls && event.clientY >= event.currentTarget.getBoundingClientRect().bottom - 56) {
                if (!pointerInBottomControls.current) {
                    pointerInBottomControls.current = true;
                    handleControlsVisibilityChange(false);
                }
                return;
            }
            pointerInBottomControls.current = false;
            showPlayerControls();
        },
        [handleControlsVisibilityChange, persistentBottomControls, showPlayerControls],
    );

    const handlePointerLeave = useCallback((): void => {
        pointerInBottomControls.current = false;
    }, []);

    return { handlePointerMove, handlePointerLeave, handleControlsVisibilityChange };
}
