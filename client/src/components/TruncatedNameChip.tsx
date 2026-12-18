import { Box, Chip, ClickAwayListener, Tooltip } from '@mui/material';
import type { ChipProps } from '@mui/material';
import { type ReactNode, useEffect, useState } from 'react';

type TruncatedNameChipProps = Omit<ChipProps, 'label' | 'onClick' | 'slotProps'> & {
    name: string;
    suffix?: string;
    maxWidth?: string | number;
    showOverflowTooltip?: boolean;
    wrapLabel?: boolean;
};

export function TruncatedNameChip({
    name,
    suffix,
    maxWidth = 'min(200px, 100%)',
    showOverflowTooltip = true,
    wrapLabel = false,
    sx,
    ...chipProps
}: TruncatedNameChipProps): ReactNode {
    const [nameElement, setNameElement] = useState<HTMLSpanElement | null>(null);
    const [truncated, setTruncated] = useState(false);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        if (!showOverflowTooltip || nameElement === null || wrapLabel) {
            setTruncated(false);
            setOpen(false);
            return;
        }

        const measure = (): void => {
            const clipped = nameElement.clientWidth > 0 && nameElement.scrollWidth > nameElement.clientWidth;
            setTruncated(clipped);
            if (!clipped) setOpen(false);
        };

        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(nameElement);
        return () => observer.disconnect();
    }, [name, nameElement, showOverflowTooltip, wrapLabel]);

    const label = (
        <>
            <Box
                component="span"
                ref={setNameElement}
                sx={{
                    minWidth: 0,
                    overflow: wrapLabel ? 'visible' : 'hidden',
                    textOverflow: wrapLabel ? 'clip' : 'ellipsis',
                    whiteSpace: wrapLabel ? 'normal' : 'nowrap',
                    overflowWrap: wrapLabel ? 'anywhere' : undefined,
                }}
            >
                {name}
            </Box>
            {suffix !== undefined && (
                <Box component="span" sx={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>
                    ・{suffix}
                </Box>
            )}
        </>
    );
    const chip = (
        <Chip
            {...chipProps}
            label={label}
            aria-label={suffix === undefined ? name : `${name}・${suffix}`}
            onClick={
                showOverflowTooltip && truncated
                    ? event => {
                          event.stopPropagation();
                          setOpen(true);
                      }
                    : undefined
            }
            sx={[
                {
                    minWidth: 0,
                    maxWidth,
                    '& .MuiChip-label': {
                        display: 'flex',
                        minWidth: 0,
                        maxWidth: '100%',
                        overflow: 'hidden',
                        ...(wrapLabel ? { py: 0.25, whiteSpace: 'normal' } : {}),
                    },
                },
                ...(Array.isArray(sx) ? sx : sx === undefined ? [] : [sx]),
            ]}
        />
    );

    if (!showOverflowTooltip) return chip;
    const tooltipOpen = truncated && open;
    return (
        <ClickAwayListener mouseEvent={tooltipOpen ? 'onPointerDown' : false} touchEvent={false} onClickAway={() => setOpen(false)}>
            <Tooltip title={truncated ? name : ''} open={tooltipOpen} onOpen={() => setOpen(true)} onClose={() => setOpen(false)} disableInteractive disableTouchListener>
                {chip}
            </Tooltip>
        </ClickAwayListener>
    );
}
