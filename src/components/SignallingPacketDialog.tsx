import { Box, Chip, Dialog, DialogContent, DialogTitle, IconButton, Stack, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import DataObjectIcon from '@mui/icons-material/DataObject';
import { useTranslation } from 'react-i18next';
import type { FileDataSource, SignallingMessage } from '../analyzers/types';
import { formatEndpoint } from '../network-address';
import PacketBytesPanel from './PacketBytesPanel';

export default function SignallingPacketDialog({ message, onClose, sources, onReattachFiles }: {
  message: SignallingMessage | null;
  onClose: () => void;
  sources: FileDataSource[];
  onReattachFiles: () => void;
}) {
  const { t } = useTranslation();
  const evidence = message?.evidence;
  return (
    <Dialog open={Boolean(message && evidence)} onClose={onClose} fullWidth maxWidth="lg" data-testid="sip-packet-dialog">
      {message && evidence && (
        <>
          <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <DataObjectIcon />
            <Box sx={{ flexGrow: 1 }}>{t('packetViewer.signallingTitle', { type: message.method })}</Box>
            <IconButton onClick={onClose} aria-label={t('common.close')}><CloseIcon /></IconButton>
          </DialogTitle>
          <DialogContent dividers>
            <Stack spacing={2}>
              <Box>
                <Typography component="h2" variant="h6">{message.startLine ?? message.method}</Typography>
                <Typography className="mono" component="p">
                  {message.transport.protocol} · {formatEndpoint(message.transport.sourceAddress, message.transport.sourcePort)} → {formatEndpoint(message.transport.destinationAddress, message.transport.destinationPort)}
                </Typography>
                <Stack direction="row" spacing={0.8} useFlexGap sx={{ flexWrap: 'wrap', mt: 1 }}>
                  <Chip size="small" label={message.transport.protocol} />
                  <Chip size="small" variant="outlined" label={message.timestamp ?? message.time} />
                  {message.packetIndex !== undefined && <Chip size="small" variant="outlined" label={t('analysis.packetNumber', { number: message.packetIndex + 1 })} />}
                </Stack>
              </Box>
              <PacketBytesPanel evidence={evidence} transport={message.transport} sources={sources} onReattachFiles={onReattachFiles} />
            </Stack>
          </DialogContent>
        </>
      )}
    </Dialog>
  );
}
