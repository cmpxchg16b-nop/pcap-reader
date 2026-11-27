import {
  Box,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck';
import { useTranslation } from 'react-i18next';
import type { FileDataSource, FiveTuple, ProtocolEvent } from '../analyzers/types';
import { formatEndpoint } from '../network-address';
import JsonTree from './JsonTree';
import PacketBytesPanel from './PacketBytesPanel';
import { H323_DISPLAY_FORMAT_OVERRIDES, H323_SCALAR_FORMAT_OVERRIDES } from './h323-display';

function tupleText(tuple: FiveTuple): string {
  return `${tuple.protocol} · ${formatEndpoint(tuple.sourceAddress, tuple.sourcePort)} → ${formatEndpoint(tuple.destinationAddress, tuple.destinationPort)}`;
}

export default function ProtocolEventDialog({ event, onClose, sources, onReattachFiles }: {
  event: ProtocolEvent | null;
  onClose: () => void;
  sources: FileDataSource[];
  onReattachFiles: () => void;
}) {
  const { t } = useTranslation();
  const sourceName = (id: string) => sources.find((source) => source.id === id)?.name ?? id;
  return (
    <Dialog open={Boolean(event)} onClose={onClose} fullWidth maxWidth="lg" data-testid="h323-evidence-dialog">
      {event && (
        <>
          <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <NetworkCheckIcon />
            <Box sx={{ flexGrow: 1 }}>{t('h323.evidenceTitle', { type: event.messageType })}</Box>
            <IconButton onClick={onClose} aria-label={t('common.close')}><CloseIcon /></IconButton>
          </DialogTitle>
          <DialogContent dividers>
            <Stack spacing={2}>
              <Box>
                <Typography component="h2" variant="h6">{event.protocol} · {event.messageType}</Typography>
                <Typography component="p">{event.summary}</Typography>
                <Stack direction="row" useFlexGap spacing={0.8} sx={{ mt: 1, flexWrap: 'wrap' }}>
                  <Chip size="small" label={t(`h323.layers.${event.layer}`)} />
                  <Chip size="small" label={t(`h323.status.${event.decodeStatus}`)} />
                  <Chip size="small" variant="outlined" label={event.evidence.encapsulation} />
                </Stack>
              </Box>

              <PacketBytesPanel evidence={event.evidence} transport={event.transport} sources={sources} onReattachFiles={onReattachFiles} />

              <Box component="dl" className="tuple-grid evidence-metadata">
                <Box><Typography component="dt">{t('h323.evidence.timestamp')}</Typography><Typography className="mono" component="dd">{event.timestamp}</Typography></Box>
                <Box><Typography component="dt">{t('h323.evidence.transport')}</Typography><Typography className="mono" component="dd">{tupleText(event.transport)}</Typography></Box>
                {event.evidence.streamKey && <Box><Typography component="dt">{t('h323.evidence.streamKey')}</Typography><Typography className="mono" component="dd">{event.evidence.streamKey}</Typography></Box>}
                {event.evidence.streamOffset !== undefined && <Box><Typography component="dt">{t('h323.evidence.streamOffset')}</Typography><Typography className="mono" component="dd">{event.evidence.streamOffset}</Typography></Box>}
                {event.evidence.streamLength !== undefined && <Box><Typography component="dt">{t('h323.evidence.streamLength')}</Typography><Typography className="mono" component="dd">{event.evidence.streamLength}</Typography></Box>}
                {event.evidence.fieldPath && <Box><Typography component="dt">{t('h323.evidence.fieldPath')}</Typography><Typography className="mono" component="dd">{event.evidence.fieldPath}</Typography></Box>}
              </Box>

              <Box component="section">
                <Typography component="h2" variant="h6">{t('h323.evidence.packetReferences')}</Typography>
                <Table size="small">
                  <TableHead><TableRow><TableCell>{t('h323.evidence.source')}</TableCell><TableCell>{t('h323.evidence.frame')}</TableCell><TableCell>{t('h323.evidence.byteOffset')}</TableCell><TableCell>{t('h323.evidence.timestamp')}</TableCell></TableRow></TableHead>
                  <TableBody>
                    {event.evidence.packetReferences.map((reference) => (
                      <TableRow key={`${reference.sourceId}-${reference.packetIndex}`}>
                        <TableCell>{sourceName(reference.sourceId)}</TableCell>
                        <TableCell>{t('analysis.packetNumber', { number: reference.packetIndex + 1 })}</TableCell>
                        <TableCell className="mono">{reference.byteOffset}</TableCell>
                        <TableCell className="mono">{reference.timestamp}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>

              <Box component="section">
                <Typography component="h2" variant="h6">{t('h323.evidence.correlation')}</Typography>
                <JsonTree key={`${event.id}-correlation`} value={event.correlationHints} displayFormatOverrides={H323_DISPLAY_FORMAT_OVERRIDES} scalarFormatOverrides={H323_SCALAR_FORMAT_OVERRIDES} />
              </Box>
              <Box component="section">
                <Typography component="h2" variant="h6">{t('h323.evidence.attributes')}</Typography>
                <JsonTree key={`${event.id}-attributes`} value={event.attributes} displayFormatOverrides={H323_DISPLAY_FORMAT_OVERRIDES} scalarFormatOverrides={H323_SCALAR_FORMAT_OVERRIDES} />
              </Box>
            </Stack>
          </DialogContent>
        </>
      )}
    </Dialog>
  );
}
