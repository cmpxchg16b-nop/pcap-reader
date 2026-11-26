import { useMemo } from 'react';
import { Box, Chip, Paper, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { fiveTupleKey } from '../analyzers/types';
import { collectMediaSegments, FULL_MEDIA_SEGMENT_ID } from '../media/segments';
import type { MediaSegmentAnalysis } from '../analyzers/types';
import MediaSegmentWorkbench from './MediaSegmentWorkbench';
import type { MediaSegmentWorkbenchProps } from './MediaSegmentWorkbench';

export type MediaFlowWorkbenchProps = Omit<MediaSegmentWorkbenchProps, 'segment'>;

function time(value: number | undefined): string {
  return value === undefined ? '—' : new Date(value).toISOString();
}

/** Lists analyzer-owned negotiation generations; each child owns independent mapping/playback/export state. */
export default function MediaFlowWorkbench(props: MediaFlowWorkbenchProps) {
  const { t } = useTranslation();
  const { result, flow } = props;
  const flowKey = fiveTupleKey(flow.fiveTuple);
  const segments = useMemo<MediaSegmentAnalysis[]>(() => {
    const bindingIds = new Set(result.media.bindings.filter((binding) => binding.flowKey === flowKey).map((binding) => binding.id));
    const analyzed = (result.media.mediaSegments ?? collectMediaSegments(result.media.bindings))
      .filter((segment) => segment.bindingIds.some((id) => bindingIds.has(id)));
    if (analyzed.length > 0) return analyzed;
    return [{ id: FULL_MEDIA_SEGMENT_ID, current: true, bindingIds: [] }];
  }, [result.media.mediaSegments, result.media.bindings, flowKey]);

  return (
    <Stack spacing={2} data-testid="media-flow-workbench">
      {segments.map((segment, index) => (
        <Paper variant="outlined" className="tuple-panel" key={segment.id} data-testid="media-segment" data-segment-id={segment.id}>
          <Box className="panel-heading">
            <Typography component="span">
              {t('mapping.segment', { index: index + 1 })}
              <Typography component="small" sx={{ ml: 1 }}>{segment.protocol?.toUpperCase() ?? 'RTP'} · {time(segment.startTimestamp)} → {time(segment.endTimestampExclusive)}</Typography>
            </Typography>
            <Chip size="small" variant="outlined" label={t(segment.current ? 'mapping.currentSegment' : 'mapping.historicalSegment')} />
          </Box>
          <Box sx={{ p: 2 }}>
            <MediaSegmentWorkbench {...props} segment={segment} />
          </Box>
        </Paper>
      ))}
    </Stack>
  );
}
