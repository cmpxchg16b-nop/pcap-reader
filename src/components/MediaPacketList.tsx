import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  MenuItem,
  Paper,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import DataObjectIcon from '@mui/icons-material/DataObject';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import { useTranslation } from 'react-i18next';
import { fiveTupleKey } from '../analyzers/types';
import type { FileDataSource, FiveTuple, MediaPacketEvent } from '../analyzers/types';
import ProtocolEventDialog from './ProtocolEventDialog';

type MediaProtocol = 'RTP' | 'RTCP';

export default function MediaPacketList({ events, tuple, sources, onReattachFiles, incomplete, initialProtocol = 'RTP' }: {
  events: MediaPacketEvent[];
  tuple: FiveTuple;
  sources: FileDataSource[];
  onReattachFiles: () => void;
  incomplete: boolean;
  initialProtocol?: MediaProtocol;
}) {
  const { t } = useTranslation();
  const [protocol, setProtocol] = useState<MediaProtocol>(initialProtocol);
  const [messageType, setMessageType] = useState('all');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [selectedEvent, setSelectedEvent] = useState<MediaPacketEvent | null>(null);
  const flowKey = fiveTupleKey(tuple);
  const flowEvents = useMemo(() => events.filter((event) => fiveTupleKey(event.transport) === flowKey), [events, flowKey]);
  const protocols = useMemo(() => (['RTP', 'RTCP'] as const).filter((item) => flowEvents.some((event) => event.protocol === item)), [flowEvents]);

  useEffect(() => {
    setProtocol(protocols.includes(initialProtocol) ? initialProtocol : protocols[0] ?? initialProtocol);
    setSelectedEvent(null);
  }, [flowKey, initialProtocol, protocols]);
  useEffect(() => { setMessageType('all'); setPage(0); }, [protocol]);
  useEffect(() => { setPage(0); }, [messageType, pageSize]);

  const protocolEvents = useMemo(() => flowEvents.filter((event) => event.protocol === protocol), [flowEvents, protocol]);
  const messageTypes = useMemo(() => Array.from(new Set(protocolEvents.map((event) => event.messageType))).sort(), [protocolEvents]);
  const filtered = useMemo(() => messageType === 'all' ? protocolEvents : protocolEvents.filter((event) => event.messageType === messageType), [protocolEvents, messageType]);
  const effectivePage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const rows = filtered.slice(effectivePage * pageSize, effectivePage * pageSize + pageSize);
  const sourceName = (id: string) => sources.find((source) => source.id === id)?.name ?? id;

  return (
    <Paper variant="outlined" className="media-packet-panel" data-testid="media-packet-list">
      <Box className="panel-heading">
        <Typography component="span"><ReceiptLongIcon />{t('media.packetList')}</Typography>
        <Chip size="small" label={t('counts.messages', { count: protocolEvents.length })} />
      </Box>
      {protocols.length > 1 && (
        <Tabs value={protocol} onChange={(_, value: MediaProtocol) => setProtocol(value)} className="media-packet-tabs">
          {protocols.map((item) => <Tab key={item} value={item} label={`${item} (${flowEvents.filter((event) => event.protocol === item).length})`} data-testid={`media-packets-${item.toLowerCase()}`} />)}
        </Tabs>
      )}
      <Box className="media-packet-content">
        {incomplete && <Alert severity="warning" sx={{ mb: 1.5 }}>{t('media.packetEventsIncomplete')}</Alert>}
        {protocolEvents.length > 0 && (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.2} sx={{ mb: 1.5 }}>
            <TextField select size="small" label={t('h323.filters.messageType')} value={messageType} onChange={(event) => setMessageType(event.target.value)} sx={{ minWidth: 180 }}>
              <MenuItem value="all">{t('h323.filters.all')}</MenuItem>
              {messageTypes.map((type) => <MenuItem key={type} value={type}>{type}</MenuItem>)}
            </TextField>
          </Stack>
        )}
        {protocolEvents.length === 0 ? (
          <Typography component="small" className="media-packet-empty">{t('media.packetEventsUnavailable', { protocol })}</Typography>
        ) : (
          <>
            <TableContainer className="media-packet-table-shell">
              <Table size="small" data-testid="media-packet-table">
                <TableHead><TableRow>
                  <TableCell>{t('h323.evidence.frame')}</TableCell>
                  <TableCell>{t('h323.columns.time')}</TableCell>
                  <TableCell>{t('h323.columns.type')}</TableCell>
                  <TableCell>{t('h323.columns.summary')}</TableCell>
                  <TableCell>{t('h323.evidence.source')}</TableCell>
                  <TableCell>{t('h323.columns.evidence')}</TableCell>
                </TableRow></TableHead>
                <TableBody>
                  {rows.map((event) => {
                    const reference = event.evidence.packetReferences[0];
                    return (
                      <TableRow key={event.id} hover onClick={() => setSelectedEvent(event)} sx={{ cursor: 'pointer' }} data-testid="media-packet-row">
                        <TableCell>{reference ? t('analysis.packetNumber', { number: reference.packetIndex + 1 }) : '—'}</TableCell>
                        <TableCell className="mono" title={event.timestamp}>{event.timestamp}</TableCell>
                        <TableCell><Chip size="small" variant="outlined" label={`${event.protocol} · ${event.messageType}`} /></TableCell>
                        <TableCell>{event.summary}</TableCell>
                        <TableCell>{reference ? sourceName(reference.sourceId) : '—'}</TableCell>
                        <TableCell><Button size="small" startIcon={<DataObjectIcon />} onClick={(clickEvent) => { clickEvent.stopPropagation(); setSelectedEvent(event); }} data-testid="media-open-packet">{t('media.openPacket')}</Button></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
            <TablePagination
              component="div"
              count={filtered.length}
              page={effectivePage}
              onPageChange={(_, value) => setPage(value)}
              rowsPerPage={pageSize}
              onRowsPerPageChange={(event) => setPageSize(Number(event.target.value))}
              rowsPerPageOptions={[25, 50, 100]}
              labelRowsPerPage={t('h323.rowsPerPage')}
              labelDisplayedRows={({ from, to, count }) => t('h323.displayedRows', { from, to, count })}
            />
          </>
        )}
      </Box>
      <ProtocolEventDialog event={selectedEvent} onClose={() => setSelectedEvent(null)} sources={sources} onReattachFiles={onReattachFiles} />
    </Paper>
  );
}
