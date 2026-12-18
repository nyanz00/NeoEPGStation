import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import type { RecordedItem } from '../../../api';
import { type ReactNode } from 'react';
import { programDialogPaper } from './programDialogStyles';

export function RecordingStopDialog({ items, pending, onClose, onConfirm }: { items: RecordedItem[]; pending: boolean; onClose: () => void; onConfirm: () => void }): ReactNode {
    return (
        <Dialog open={items.length > 0} onClose={() => !pending && onClose()} fullWidth maxWidth="sm" slotProps={{ paper: { sx: theme => programDialogPaper(theme) } }}>
            <DialogTitle>録画を停止しますか？</DialogTitle>
            <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover' }}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {items.length === 1 ? `「${items[0].name}」` : `${items.length}件`}
                    の録画を停止します。停止するまでに録画されたファイルは録画済みに残ります。予約も取り消されます。
                </Typography>
            </DialogContent>
            <DialogActions>
                <Button color="inherit" variant="outlined" disabled={pending} onClick={onClose}>
                    キャンセル
                </Button>
                <Button variant="contained" disabled={pending} onClick={onConfirm} sx={{ bgcolor: '#ffa726', color: '#111', '&:hover': { bgcolor: '#fb8c00' } }}>
                    録画停止
                </Button>
            </DialogActions>
        </Dialog>
    );
}
