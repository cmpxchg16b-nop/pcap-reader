import { useId, useState } from 'react';
import { Box, Chip, Collapse, IconButton, Paper, Typography } from '@mui/material';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { useTranslation } from 'react-i18next';
import type { RtpFlow } from '../analyzers/types';
import { groupRtpTrackStats } from '../media/rtp-stats';
import type { RtpSsrcTrackStats } from '../media/rtp-stats';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function SsrcBranch({ group }: { group: RtpSsrcTrackStats }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const childrenId = useId();
  const name = `SSRC ${group.ssrc}`;
  const toggleLabel = t(expanded ? 'workspace.collapseBranch' : 'workspace.expandBranch', { name });
  const stats = (packetCount: number, totalBytes: number) => `${packetCount.toLocaleString()} ${t('media.packets')} · ${formatBytes(totalBytes)} · ${totalBytes.toLocaleString()} B`;

  return (
    <Box className="json-tree-node" data-testid="rtp-ssrc-branch" data-ssrc={group.ssrc}>
      <Box className="json-tree-row json-tree-branch-row">
        <IconButton
          className="json-tree-toggle"
          size="small"
          type="button"
          aria-label={toggleLabel}
          aria-expanded={expanded}
          aria-controls={childrenId}
          title={toggleLabel}
          data-testid="rtp-ssrc-toggle"
          onClick={() => setExpanded((current) => !current)}
        >
          <ChevronRightIcon />
        </IconButton>
        <Box className="json-tree-content">
          <Typography component="span" className="json-tree-key">{name}</Typography>
          <Typography component="span" className="json-tree-value json-tree-branch-value">{stats(group.packetCount, group.totalBytes)}</Typography>
        </Box>
      </Box>
      <Collapse id={childrenId} in={expanded} timeout={160} unmountOnExit data-testid="rtp-ssrc-children">
        <Box className="json-tree-branch-children">
          {group.payloadTypes.map((track) => (
            <Box className="json-tree-row json-tree-leaf-row" sx={{ pl: '20px' }} key={track.payloadType} data-testid="rtp-pt-row" data-payload-type={track.payloadType}>
              <Box className="json-tree-leaf-marker" aria-hidden="true" />
              <Box className="json-tree-content">
                <Typography component="span" className="json-tree-key">PT {track.payloadType}</Typography>
                <Typography component="span" className="json-tree-value">{stats(track.packetCount, track.totalBytes)}</Typography>
              </Box>
            </Box>
          ))}
        </Box>
      </Collapse>
    </Box>
  );
}

export default function RtpTrackTree({ flow }: { flow: RtpFlow }) {
  const { t } = useTranslation();
  const groups = groupRtpTrackStats(flow);
  return (
    <Paper variant="outlined" className="tuple-panel rtp-track-panel" data-testid="rtp-track-tree">
      <Box className="panel-heading">
        <Typography component="span"><AccountTreeIcon />{t('media.trackBreakdown')}</Typography>
        <Chip size="small" label={t('counts.ssrcs', { count: groups.length })} />
      </Box>
      {groups.length > 0 ? (
        <Box className="json-tree rtp-track-tree">
          {groups.map((group) => <SsrcBranch group={group} key={group.ssrc} />)}
        </Box>
      ) : (
        <Typography component="small" className="rtp-track-unavailable">{t('media.trackBreakdownUnavailable')}</Typography>
      )}
    </Paper>
  );
}
