import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import DataObjectIcon from '@mui/icons-material/DataObject';
import { useTranslation } from 'react-i18next';
import type { H323BusinessResult, H323Call, H323Registration } from '../analyzers/h323-business';

interface H323BusinessViewProps {
  business: H323BusinessResult;
  onEvidence: (eventId: string) => void;
  onPlaySession?: (sessionId: string) => void;
}

function time(value?: string): string { return value || '—'; }
function duration(call: H323Call): string {
  if (!call.connectedAt || !call.endedAt) return '—';
  const milliseconds = Date.parse(call.endedAt) - Date.parse(call.connectedAt);
  return milliseconds >= 0 ? `${(milliseconds / 1000).toFixed(3)} s` : '—';
}

export default function H323BusinessView({ business, onEvidence, onPlaySession }: H323BusinessViewProps) {
  const { t } = useTranslation();
  const [selectedCallId, setSelectedCallId] = useState<string | null>(business.calls[0]?.id ?? null);
  useEffect(() => {
    if (!business.calls.some((call) => call.id === selectedCallId)) setSelectedCallId(business.calls[0]?.id ?? null);
  }, [business, selectedCallId]);
  const selectedCall = business.calls.find((call) => call.id === selectedCallId) ?? null;
  const sessions = useMemo(() => selectedCall
    ? business.mediaSessions.filter((session) => selectedCall.mediaSessionIds.includes(session.id))
    : [], [business, selectedCall]);
  const { visibleIssues, consoleIssues } = useMemo(() => {
    const visibleIssues: H323BusinessResult['issues'] = [];
    const consoleIssues: H323BusinessResult['issues'] = [];
    for (const issue of business.issues) {
      (issue.code === 'media-association-incomplete' ? consoleIssues : visibleIssues).push(issue);
    }
    return { visibleIssues, consoleIssues };
  }, [business.issues]);
  useEffect(() => {
    for (const issue of consoleIssues) {
      console.warn(`[H.323] ${t(`h323.business.issues.${issue.code}`, { defaultValue: issue.message })}`, { evidenceRefs: issue.evidenceRefs });
    }
  }, [consoleIssues, t]);
  const status = (value: string) => t(`h323.business.status.${value}`, { defaultValue: value });
  const evidenceButton = (ids: string[], label?: string) => ids[0] ? (
    <Button size="small" startIcon={<DataObjectIcon />} onClick={(event) => { event.stopPropagation(); onEvidence(ids[0]); }}>
      {label ?? t('h323.openEvidence')}
    </Button>
  ) : null;

  return (
    <Stack spacing={2} data-testid="h323-business-view">
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 1.2 }}>
        {([
          ['endpoints', business.endpoints.length],
          ['gatekeepers', business.gatekeepers.length],
          ['registrations', business.registrations.length],
          ['calls', business.calls.length],
          ['issues', visibleIssues.length],
        ] as const).map(([label, count]) => (
          <Paper variant="outlined" sx={{ p: 1.5 }} key={String(label)}>
            <Typography component="small">{t(`h323.business.summary.${label}`)}</Typography>
            <Typography component="strong" sx={{ display: 'block', fontSize: '1.5rem' }}>{count}</Typography>
          </Paper>
        ))}
      </Box>

      {visibleIssues.map((issue, index) => (
        <Alert severity="warning" key={`${issue.code}-${index}`}>
          {t(`h323.business.issues.${issue.code}`, { defaultValue: issue.message })}
          <Box>{issue.evidenceRefs.map((id) => <Button size="small" key={id} onClick={() => onEvidence(id)}>{id}</Button>)}</Box>
        </Alert>
      ))}

      <Paper variant="outlined">
        <Box sx={{ p: 2, pb: 1 }}><Typography component="h2" variant="h6">{t('h323.business.registrations')}</Typography></Box>
        <TableContainer>
          <Table size="small" data-testid="h323-registration-table">
            <TableHead><TableRow>
              <TableCell>{t('h323.business.endpoint')}</TableCell><TableCell>GK</TableCell><TableCell>{t('h323.business.aliases')}</TableCell>
              <TableCell>{t('h323.business.state')}</TableCell><TableCell>{t('h323.business.registeredAt')}</TableCell>
              <TableCell>{t('h323.business.refreshedAt')}</TableCell><TableCell>{t('h323.business.unregisteredAt')}</TableCell><TableCell>{t('h323.columns.evidence')}</TableCell>
            </TableRow></TableHead>
            <TableBody>
              {business.registrations.map((registration: H323Registration) => (
                <TableRow key={registration.id}>
                  <TableCell>{registration.endpointLabel}</TableCell><TableCell>{registration.gatekeeperLabel}</TableCell>
                  <TableCell>{registration.aliases.join(', ') || '—'}</TableCell>
                  <TableCell><Chip size="small" variant="outlined" color={registration.status === 'registered' ? 'success' : registration.status === 'partial' ? 'warning' : 'default'} label={status(registration.status)} /></TableCell>
                  <TableCell className="mono">{time(registration.registeredAt)}</TableCell><TableCell className="mono">{time(registration.lastRefreshedAt)}</TableCell>
                  <TableCell className="mono">{time(registration.unregisteredAt)}</TableCell><TableCell>{evidenceButton(registration.evidenceRefs)}</TableCell>
                </TableRow>
              ))}
              {business.registrations.length === 0 && <TableRow><TableCell colSpan={8} align="center">{t('h323.business.noRegistrations')}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      <Paper variant="outlined">
        <Box sx={{ p: 2, pb: 1 }}><Typography component="h2" variant="h6">{t('h323.business.calls')}</Typography></Box>
        <TableContainer>
          <Table size="small" data-testid="h323-call-table">
            <TableHead><TableRow>
              <TableCell>{t('h323.business.caller')}</TableCell><TableCell>{t('h323.business.callee')}</TableCell><TableCell>{t('h323.business.startedAt')}</TableCell>
              <TableCell>{t('h323.business.state')}</TableCell><TableCell>{t('h323.business.connectedAt')}</TableCell><TableCell>{t('h323.business.duration')}</TableCell>
              <TableCell>{t('h323.business.releasedBy')}</TableCell><TableCell>{t('h323.business.reason')}</TableCell><TableCell>{t('h323.columns.evidence')}</TableCell>
            </TableRow></TableHead>
            <TableBody>
              {business.calls.map((call) => (
                <TableRow key={call.id} hover selected={call.id === selectedCallId} onClick={() => setSelectedCallId(call.id)} sx={{ cursor: 'pointer' }} data-testid="h323-business-call">
                  <TableCell>{call.caller}</TableCell><TableCell>{call.callee}</TableCell><TableCell className="mono">{time(call.startedAt)}</TableCell>
                  <TableCell><Chip size="small" color={call.status === 'connected' || call.status === 'released' ? 'success' : call.status === 'partial' ? 'warning' : 'default'} label={status(call.status)} /></TableCell>
                  <TableCell className="mono">{time(call.connectedAt)}</TableCell><TableCell>{duration(call)}</TableCell>
                  <TableCell>{call.releasedBy === 'unknown' ? '—' : status(call.releasedBy)}</TableCell><TableCell>{call.reason ?? call.cause ?? '—'}</TableCell>
                  <TableCell>{evidenceButton(call.evidenceRefs)}</TableCell>
                </TableRow>
              ))}
              {business.calls.length === 0 && <TableRow><TableCell colSpan={9} align="center">{t('h323.business.noCalls')}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      {selectedCall && (
        <Paper variant="outlined" sx={{ p: 2 }} data-testid="h323-call-detail">
          <Stack spacing={2}>
            <Box>
              <Typography component="h2" variant="h6">{selectedCall.caller} → {selectedCall.callee}</Typography>
              <Typography component="small">{selectedCall.callIdentifier ?? selectedCall.id}</Typography>
            </Box>
            <Box component="ol" sx={{ m: 0, pl: 3 }} data-testid="h323-call-timeline">
              {selectedCall.timeline.map((transition) => (
                <Box component="li" key={`${transition.evidenceRef}-${transition.status}`} sx={{ mb: 1 }}>
                  <Button variant="text" size="small" onClick={() => onEvidence(transition.evidenceRef)}>{status(transition.status)}</Button>
                  <Typography component="span" className="mono" sx={{ ml: 1 }}>{transition.timestamp}</Typography>
                </Box>
              ))}
            </Box>
            <Box component="section">
              <Typography component="h3" variant="subtitle1">{t('h323.business.media')}</Typography>
              {sessions.length === 0 ? <Typography component="small">{t('h323.business.noMedia')}</Typography> : sessions.map((session) => (
                <Paper key={session.id} variant="outlined" sx={{ p: 1.2, mt: 1 }}>
                  <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                    <Chip size="small" label={`${session.mediaKind} · ${session.codec}`} />
                    <Chip size="small" variant="outlined" label={status(session.acknowledgement)} />
                    <Typography component="small" className="mono">LC {session.logicalChannelNumber ?? '—'} · PT {session.declaredPayloadType ?? '—'} · {session.mediaChannel ?? '—'}</Typography>
                    {evidenceButton(session.evidenceRefs)}
                    {onPlaySession && <Button size="small" variant="contained" disabled={session.flowKeys.length === 0} onClick={() => onPlaySession(session.id)}>{t('playback.open')}</Button>}
                  </Stack>
                </Paper>
              ))}
            </Box>
            <Box component="details">
              <Typography component="summary" sx={{ cursor: 'pointer' }}>{t('h323.business.technical')}</Typography>
              <Box component="dl" className="tuple-grid" sx={{ mt: 1.5 }}>
                <Box><dt>Route</dt><dd>{selectedCall.routeMode}</dd></Box><Box><dt>Fast Start</dt><dd>{selectedCall.fastStart}</dd></Box>
                <Box><dt>H.245</dt><dd>{selectedCall.h245Mode} / Tunneling {selectedCall.h245Tunneling}</dd></Box><Box><dt>CRV</dt><dd>{selectedCall.callReferenceValues.join(', ') || '—'}</dd></Box>
                <Box><dt>{t('h323.business.confidence')}</dt><dd>{selectedCall.confidence}</dd></Box><Box><dt>Segments</dt><dd>{selectedCall.segmentIds.join(', ')}</dd></Box>
              </Box>
            </Box>
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
