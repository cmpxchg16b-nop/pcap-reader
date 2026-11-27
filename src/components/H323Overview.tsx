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
import { useTranslation } from 'react-i18next';
import type { FileDataSource, FiveTuple, H323SignallingEvent, VoIPAnalyzeResult } from '../analyzers/types';
import { formatEndpoint } from '../network-address';
import { h323SignallingEventCount } from '../analyzers/h323-summary';
import H323BusinessView from './H323BusinessView';
import MediaTaskPanel from './MediaTaskPanel';
import ProtocolEventDialog from './ProtocolEventDialog';
import { selectH323SessionMedia } from '../media/h323';

const LAYERS: H323SignallingEvent['layer'][] = ['ras', 'h225', 'h245'];
const DECODE_STATUSES = ['decoded', 'partial', 'unsupported'] as const;

type H323Layer = H323SignallingEvent['layer'];

function tupleText(tuple: FiveTuple): string {
  return `${tuple.protocol} · ${formatEndpoint(tuple.sourceAddress, tuple.sourcePort)} → ${formatEndpoint(tuple.destinationAddress, tuple.destinationPort)}`;
}

export function displayFrameNumber(packetIndex: number): number {
  return packetIndex + 1;
}

interface H323OverviewProps {
  result: VoIPAnalyzeResult | null;
  sources: FileDataSource[];
  selectedEventId: string | null;
  onSelectEvent: (id: string | null) => void;
  onPlaySession?: (sessionId: string) => void;
  onReattachFiles: () => void;
}

export default function H323Overview({ result, sources, selectedEventId, onSelectEvent, onPlaySession, onReattachFiles }: H323OverviewProps) {
  const { t } = useTranslation();
  const [viewMode, setViewMode] = useState<'business' | 'layers'>('business');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const activeMedia = useMemo(() => result && activeSessionId ? selectH323SessionMedia(result, activeSessionId) : null, [result, activeSessionId]);
  const allEvents = useMemo<H323SignallingEvent[]>(() => result?.signalling.h323.events ?? [], [result]);
  const selectedEvent = allEvents.find((event) => event.id === selectedEventId) ?? null;
  const [layer, setLayer] = useState<H323Layer>(selectedEvent?.layer ?? 'ras');
  const [messageType, setMessageType] = useState('all');
  const [sourceId, setSourceId] = useState('all');
  const [decodeStatus, setDecodeStatus] = useState('all');
  const [address, setAddress] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);

  useEffect(() => {
    if (selectedEvent) {
      setLayer(selectedEvent.layer);
      setViewMode('layers');
    }
  }, [selectedEvent?.id]);
  useEffect(() => { setActiveSessionId(null); }, [result]);
  useEffect(() => { setPage(0); }, [layer, messageType, sourceId, decodeStatus, address, pageSize]);
  useEffect(() => { setMessageType('all'); setSourceId('all'); setDecodeStatus('all'); setAddress(''); }, [layer]);

  const layerEvents = useMemo(() => allEvents.filter((event) => event.layer === layer), [allEvents, layer]);
  const messageTypes = useMemo(() => Array.from(new Set(layerEvents.map((event) => event.messageType))).sort(), [layerEvents]);
  const sourceIds = useMemo(() => Array.from(new Set(layerEvents.flatMap((event) => event.evidence.packetReferences.map((reference) => reference.sourceId)))).sort(), [layerEvents]);
  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const event of layerEvents) counts.set(event.messageType, (counts.get(event.messageType) ?? 0) + 1);
    return Array.from(counts.entries()).sort((left, right) => left[0].localeCompare(right[0]));
  }, [layerEvents]);
  const filtered = useMemo(() => {
    const query = address.trim().toLocaleLowerCase();
    return layerEvents.filter((event) => {
      if (messageType !== 'all' && event.messageType !== messageType) return false;
      if (sourceId !== 'all' && !event.evidence.packetReferences.some((reference) => reference.sourceId === sourceId)) return false;
      if (decodeStatus !== 'all' && event.decodeStatus !== decodeStatus) return false;
      if (query && !`${tupleText(event.transport)} ${event.summary}`.toLocaleLowerCase().includes(query)) return false;
      return true;
    });
  }, [layerEvents, messageType, sourceId, decodeStatus, address]);
  const pageRows = filtered.slice(page * pageSize, page * pageSize + pageSize);
  const incomplete = result?.coverage.h323EventsComplete === false;
  const sourceName = (id: string) => sources.find((source) => source.id === id)?.name ?? id;
  const timeRange = layerEvents.length === 0 ? '—' : `${layerEvents[0].timestamp} — ${layerEvents[layerEvents.length - 1].timestamp}`;

  return (
    <Box className="view" data-testid="h323-overview">
      <Box className="view-header">
        <Box>
          <Typography className="section-kicker">SIGNALING / H.323</Typography>
          <Box className="view-title-row"><Typography component="h1">{t('h323.title')}</Typography><Chip label={h323SignallingEventCount(result)} size="small" /></Box>
          <Typography component="p">{t('h323.description')}</Typography>
        </Box>
      </Box>

      <Paper variant="outlined" sx={{ mb: 2 }}>
        <Tabs value={viewMode} onChange={(_, value: 'business' | 'layers') => { setViewMode(value); if (value === 'business') onSelectEvent(null); }} data-testid="h323-view-tabs">
          <Tab value="business" label={t('h323.businessView')} data-testid="h323-business-tab" />
          <Tab value="layers" label={t('h323.layersView')} data-testid="h323-layers-tab" />
        </Tabs>
      </Paper>

      {viewMode === 'business' ? (
        <>
          <H323BusinessView
            business={result?.signalling.h323.business ?? { endpoints: [], gatekeepers: [], registrations: [], calls: [], capabilitySets: [], mediaSessions: [], events: [], issues: [] }}
            onEvidence={(id) => { setViewMode('layers'); onSelectEvent(id); }}
            onPlaySession={onPlaySession ?? setActiveSessionId}
          />
          {activeMedia && (
            <Box sx={{ mt: 2 }}>
              {activeMedia.issue && <Alert severity="warning" sx={{ mb: 1 }}>{t('mapping.businessUnavailable')}<br />{activeMedia.issue}</Alert>}
              <MediaTaskPanel key={activeSessionId} sources={sources} selection={activeMedia.selection} fileStem={activeMedia.fileStem} onReattachFiles={onReattachFiles} />
            </Box>
          )}
        </>
      ) : (
        <>
          <Paper variant="outlined" sx={{ mb: 2 }}>
            <Tabs value={layer} onChange={(_, value: H323Layer) => setLayer(value)} variant="scrollable" scrollButtons="auto">
              {LAYERS.map((item) => (
                <Tab
                  key={item}
                  value={item}
                  label={`${t(`h323.layers.${item}`)} (${allEvents.filter((event) => event.layer === item).length})`}
                  data-testid={`h323-layer-${item}`}
                />
              ))}
            </Tabs>
          </Paper>

          <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1.5 }}>
              <Typography component="strong">{t('h323.layerSummary')}</Typography>
              <Typography component="small">{t('h323.timeRange', { range: timeRange })}</Typography>
            </Box>
            <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap' }} spacing={0.8}>
              {typeCounts.length === 0 ? <Typography component="small">{t('h323.noMessages')}</Typography> : typeCounts.map(([type, count]) => (
                <Chip key={type} label={`${type} · ${count}`} size="small" variant={messageType === type ? 'filled' : 'outlined'} onClick={() => setMessageType(messageType === type ? 'all' : type)} />
              ))}
            </Stack>
          </Paper>

          {incomplete && <Alert severity="warning" sx={{ mb: 2 }}>{t('h323.coverageIncomplete')}</Alert>}

          <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.2} sx={{ mb: 2 }}>
            <TextField select size="small" label={t('h323.filters.messageType')} value={messageType} onChange={(event) => setMessageType(event.target.value)} sx={{ minWidth: 220 }}>
              <MenuItem value="all">{t('h323.filters.all')}</MenuItem>
              {messageTypes.map((type) => <MenuItem key={type} value={type}>{type}</MenuItem>)}
            </TextField>
            <TextField select size="small" label={t('h323.filters.source')} value={sourceId} onChange={(event) => setSourceId(event.target.value)} sx={{ minWidth: 180 }}>
              <MenuItem value="all">{t('h323.filters.all')}</MenuItem>
              {sourceIds.map((id) => <MenuItem key={id} value={id}>{sourceName(id)}</MenuItem>)}
            </TextField>
            <TextField select size="small" label={t('h323.filters.status')} value={decodeStatus} onChange={(event) => setDecodeStatus(event.target.value)} sx={{ minWidth: 150 }}>
              <MenuItem value="all">{t('h323.filters.all')}</MenuItem>
              {DECODE_STATUSES.map((status) => <MenuItem key={status} value={status}>{t(`h323.status.${status}`)}</MenuItem>)}
            </TextField>
            <TextField size="small" label={t('h323.filters.address')} value={address} onChange={(event) => setAddress(event.target.value)} fullWidth />
          </Stack>

          <Paper variant="outlined" className="table-shell">
            <TableContainer>
              <Table size="small" data-testid="h323-event-table">
                <TableHead>
                  <TableRow>
                    <TableCell>{t('h323.columns.time')}</TableCell>
                    <TableCell>{t('h323.columns.type')}</TableCell>
                    <TableCell>{t('h323.columns.source')}</TableCell>
                    <TableCell>{t('h323.columns.destination')}</TableCell>
                    <TableCell>{t('h323.columns.summary')}</TableCell>
                    <TableCell>{t('h323.columns.status')}</TableCell>
                    <TableCell>{t('h323.columns.evidence')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pageRows.map((event) => (
                    <TableRow key={event.id} hover>
                      <TableCell className="mono" title={event.timestamp}>{event.timestamp}</TableCell>
                      <TableCell>{event.messageType}</TableCell>
                      <TableCell className="mono">{formatEndpoint(event.transport.sourceAddress, event.transport.sourcePort)}</TableCell>
                      <TableCell className="mono">{formatEndpoint(event.transport.destinationAddress, event.transport.destinationPort)}</TableCell>
                      <TableCell>{event.summary}</TableCell>
                      <TableCell><Chip size="small" variant="outlined" label={t(`h323.status.${event.decodeStatus}`)} color={event.decodeStatus === 'decoded' ? 'success' : event.decodeStatus === 'partial' ? 'warning' : 'default'} /></TableCell>
                      <TableCell><Button size="small" startIcon={<DataObjectIcon />} onClick={() => onSelectEvent(event.id)} data-testid="h323-evidence-button">{t('h323.openEvidence')}</Button></TableCell>
                    </TableRow>
                  ))}
                  {pageRows.length === 0 && (
                    <TableRow><TableCell colSpan={7} align="center" sx={{ py: 5 }}>{t('h323.noMatchingMessages')}</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </TableContainer>
            <TablePagination
              component="div"
              count={filtered.length}
              page={Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1))}
              onPageChange={(_, value) => setPage(value)}
              rowsPerPage={pageSize}
              onRowsPerPageChange={(event) => setPageSize(Number(event.target.value))}
              rowsPerPageOptions={[25, 50, 100]}
              labelRowsPerPage={t('h323.rowsPerPage')}
              labelDisplayedRows={({ from, to, count }) => t('h323.displayedRows', { from, to, count })}
            />
          </Paper>
        </>
      )}

      <ProtocolEventDialog event={selectedEvent} onClose={() => onSelectEvent(null)} sources={sources} onReattachFiles={onReattachFiles} />
    </Box>
  );
}
