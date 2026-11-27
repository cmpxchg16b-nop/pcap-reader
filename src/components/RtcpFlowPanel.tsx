import { Box, Chip, Paper, Typography } from '@mui/material';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import { useTranslation } from 'react-i18next';
import type { RtcpFlow } from '../analyzers/types';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export default function RtcpFlowPanel({ flow, associated = false }: { flow: RtcpFlow; associated?: boolean }) {
  const { t } = useTranslation();
  return (
    <Paper variant="outlined" className="tuple-panel rtcp-flow-panel" data-testid="rtcp-flow-panel">
      <Box className="panel-heading">
        <Typography component="span"><AccountTreeIcon />{t('media.rtcpAnalysis')}</Typography>
        <Chip size="small" variant="outlined" label={t(associated ? 'media.rtcpSameTuple' : 'media.rtcpStandalone')} />
      </Box>
      <Box component="dl" className="rtcp-flow-metrics">
        <Box><Typography component="dt">{t('media.rtcpDatagrams')}</Typography><Typography component="dd">{flow.packetCount.toLocaleString()}</Typography></Box>
        <Box><Typography component="dt">{t('media.rtcpMessages')}</Typography><Typography component="dd">{flow.messageCount.toLocaleString()}</Typography></Box>
        <Box><Typography component="dt">{t('media.totalSize')}</Typography><Typography component="dd">{formatBytes(flow.totalBytes)}<Typography component="small">{flow.totalBytes.toLocaleString()} B</Typography></Typography></Box>
        <Box><Typography component="dt">{t('media.rtcpPacketTypes')}</Typography><Typography component="dd">{flow.packetTypes.join(', ') || '—'}</Typography></Box>
        <Box><Typography component="dt">{t('media.ssrc')}</Typography><Typography className="mono" component="dd">{flow.ssrcs.join(', ') || '—'}</Typography></Box>
      </Box>
    </Paper>
  );
}
