import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { type ReactNode, useId, useState } from 'react';
import { reserveChangeCopy } from '../core/reserves';
import { programDialogPaper } from './programDialogStyles';

export function ReserveChangeButton({
    kind,
    programName,
    pending,
    onConfirm,
}: {
    kind: keyof typeof reserveChangeCopy;
    programName: string;
    pending: boolean;
    onConfirm: () => Promise<unknown>;
}): ReactNode {
    const titleId = useId();
    const [open, setOpen] = useState(false);
    const close = (): void => setOpen(false);
    const copy = reserveChangeCopy[kind];
    return (
        <>
            <Button color="error" disabled={pending} onClick={() => setOpen(true)}>
                {copy.action}
            </Button>
            <Dialog open={open} onClose={() => !pending && close()} aria-labelledby={titleId} maxWidth="xs" fullWidth slotProps={{ paper: { sx: programDialogPaper } }}>
                <DialogTitle id={titleId}>{copy.title}</DialogTitle>
                <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                    <Typography>{programName}</Typography>
                    {kind === 'exclude' && (
                        <Typography color="text.secondary" sx={{ mt: 1 }}>
                            ルールから作成された予約は、ルール自体を残したまま除外扱いになります。
                        </Typography>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button color="inherit" variant="outlined" disabled={pending} onClick={close}>
                        キャンセル
                    </Button>
                    <Button
                        color={kind === 'restoreSkip' || kind === 'restoreOverlap' ? 'primary' : 'error'}
                        variant="contained"
                        disabled={pending}
                        onClick={() => void onConfirm().then(close, close)}
                    >
                        {copy.action}
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    );
}
