import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  TablePagination,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import DataObjectIcon from '@mui/icons-material/DataObject';
import { useTranslation } from 'react-i18next';
import { FileContentUnavailableError } from '../analyzers/types';
import type { EvidenceRef, FileDataSource, FiveTuple } from '../analyzers/types';
import { readEvidenceBytes } from '../evidence/read-evidence';
import type { EvidenceBytes } from '../evidence/read-evidence';

interface PacketBytesPanelProps {
  evidence: EvidenceRef;
  transport: FiveTuple;
  sources: FileDataSource[];
  onReattachFiles: () => void;
}

interface HexByte {
  hex: string;
  ascii: string;
  selected: boolean;
}

interface HexLine {
  offset: number;
  bytes: HexByte[];
  highlighted: boolean;
}

function buildLines(bytes: Uint8Array, start: number, end: number, selectedRange?: { offset: number; length: number }): HexLine[] {
  const lines: HexLine[] = [];
  for (let offset = start; offset < end; offset += 16) {
    const lineEnd = Math.min(offset + 16, end);
    const lineBytes: HexByte[] = [];
    for (let index = offset; index < lineEnd; index += 1) {
      const byte = bytes[index];
      lineBytes.push({
        hex: byte.toString(16).padStart(2, '0'),
        ascii: byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '·',
        selected: Boolean(selectedRange && index >= selectedRange.offset && index < selectedRange.offset + selectedRange.length),
      });
    }
    lines.push({ offset, bytes: lineBytes, highlighted: lineBytes.some((byte) => byte.selected) });
  }
  return lines;
}

export default function PacketBytesPanel({ evidence, transport, sources, onReattachFiles }: PacketBytesPanelProps) {
  const { t } = useTranslation();
  const [result, setResult] = useState<EvidenceBytes | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'payload' | 'frame'>('payload');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(1024);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setResult(null);
    setView('payload');
    setPage(0);
    void readEvidenceBytes(sources, transport, evidence).then((value) => {
      if (active) setResult(value);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason : new Error(String(reason)));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [evidence, transport, sources]);

  const bytes = view === 'frame' ? result?.frame : result?.payload;
  const effectivePage = Math.min(page, Math.max(0, Math.ceil((bytes?.length ?? 0) / pageSize) - 1));
  const start = effectivePage * pageSize;
  const end = Math.min(start + pageSize, bytes?.length ?? 0);
  const lines = useMemo(
    () => bytes ? buildLines(bytes, start, end, view === 'payload' ? result?.selectedRange : undefined) : [],
    [bytes, start, end, view, result?.selectedRange],
  );
  const sourceReference = evidence.packetReferences[0];
  const sourceName = sourceReference ? sources.find((source) => source.id === sourceReference.sourceId)?.name ?? sourceReference.sourceId : '—';

  function locateSelection(): void {
    if (!result?.selectedRange) return;
    setView('payload');
    setPage(Math.floor(result.selectedRange.offset / pageSize));
  }

  return (
    <Paper variant="outlined" className="packet-bytes-panel" data-testid="packet-bytes-panel">
      <Box className="panel-heading">
        <Typography component="span"><DataObjectIcon />{t('packetViewer.title')}</Typography>
        {result && <Chip size="small" variant="outlined" label={t(result.mode === 'tcp' ? 'packetViewer.tcpMessage' : 'packetViewer.udpDatagram')} />}
      </Box>
      <Box className="packet-bytes-body">
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} className="packet-bytes-toolbar">
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography component="strong">{result?.mode === 'tcp' ? t('packetViewer.reassembledMessage') : t('packetViewer.capturedBytes')}</Typography>
            <Typography component="small">
              {sourceReference ? t('packetViewer.sourceFrame', { source: sourceName, frame: sourceReference.packetIndex + 1 }) : sourceName}
              {result?.mode === 'tcp' ? ` · ${t('packetViewer.contributingSegments', { count: evidence.packetReferences.length })}` : ''}
            </Typography>
          </Box>
          {result?.frame && (
            <ToggleButtonGroup exclusive size="small" value={view} onChange={(_, value: 'payload' | 'frame' | null) => { if (value) { setView(value); setPage(0); } }} aria-label={t('packetViewer.byteScope')}>
              <ToggleButton value="payload">{t('packetViewer.protocolPayload')}</ToggleButton>
              <ToggleButton value="frame">{t('packetViewer.fullFrame')}</ToggleButton>
            </ToggleButtonGroup>
          )}
        </Stack>

        {result?.mode === 'tcp' && <Typography className="packet-bytes-note">{t('packetViewer.tcpExplanation')}</Typography>}
        {result?.selectedRange && view === 'payload' && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }} className="packet-bytes-selection">
            <Chip size="small" color="primary" variant="outlined" label={t('packetViewer.selectedRange', { offset: result.selectedRange.offset, length: result.selectedRange.length })} />
            <Button size="small" onClick={locateSelection}>{t('packetViewer.locateSelection')}</Button>
          </Stack>
        )}

        {loading && <Box className="packet-bytes-state"><CircularProgress size={24} /><Typography>{t('packetViewer.loading')}</Typography></Box>}
        {error && (
          <Alert
            severity="warning"
            action={<Button color="inherit" size="small" onClick={onReattachFiles}>{t('packetViewer.reattach')}</Button>}
          >
            {error instanceof FileContentUnavailableError
              ? t('packetViewer.fileUnavailable', { name: error.sourceName })
              : t('packetViewer.readFailed', { reason: error.message })}
          </Alert>
        )}
        {!loading && !error && bytes && (
          <>
            <Box className="hex-view" role="table" aria-label={t('packetViewer.hexTable')} data-testid="hex-view">
              <Box className="hex-view-header" role="row">
                <Box component="span" role="columnheader">{t('packetViewer.offset')}</Box>
                <Box component="span" role="columnheader">00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F</Box>
                <Box component="span" role="columnheader">ASCII</Box>
              </Box>
              {lines.map((line) => (
                <Box className={`hex-line ${line.highlighted ? 'is-selected' : ''}`} role="row" key={line.offset} data-offset={line.offset}>
                  <Box component="span" role="cell" className="hex-offset">{line.offset.toString(16).padStart(8, '0')}</Box>
                  <Box component="span" role="cell" className="hex-values">
                    {line.bytes.map((byte, index) => (
                      <span className={byte.selected ? 'is-selected-byte' : ''} key={line.offset + index}>{byte.hex}{index === 7 ? '  ' : ' '}</span>
                    ))}
                  </Box>
                  <Box component="span" role="cell" className="hex-ascii">
                    {line.bytes.map((byte, index) => <span className={byte.selected ? 'is-selected-byte' : ''} key={line.offset + index}>{byte.ascii}</span>)}
                  </Box>
                </Box>
              ))}
            </Box>
            <TablePagination
              component="div"
              className="packet-bytes-pagination"
              count={bytes.length}
              page={effectivePage}
              onPageChange={(_, value) => setPage(value)}
              rowsPerPage={pageSize}
              onRowsPerPageChange={(event) => { setPageSize(Number(event.target.value)); setPage(0); }}
              rowsPerPageOptions={[256, 1024, 4096, 16384]}
              labelRowsPerPage={t('packetViewer.bytesPerPage')}
              labelDisplayedRows={({ from, to, count }) => t('packetViewer.displayedBytes', { from, to, count })}
            />
          </>
        )}
      </Box>
    </Paper>
  );
}
