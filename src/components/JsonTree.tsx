import { useId, useState } from 'react';
import { Box, Collapse, IconButton, Typography } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { useTranslation } from 'react-i18next';
import type { JsonValue } from '../analyzers/types';
import { rawValueText, resolveDisplayValue, resolveScalarValue } from './json-display';
import type { DisplayFormatOverride, ScalarFormatOverride } from './json-display';

type JsonBranch = JsonValue[] | { [key: string]: JsonValue };

const NO_DISPLAY_FORMAT_OVERRIDES: readonly DisplayFormatOverride[] = [];
const NO_SCALAR_FORMAT_OVERRIDES: readonly ScalarFormatOverride[] = [];

function isBranch(value: JsonValue): value is JsonBranch {
  return value !== null && typeof value === 'object';
}

function branchEntries(value: JsonBranch): Array<[string, JsonValue]> {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value);
}

interface JsonTreeNodeProps {
  label: string;
  path: readonly string[];
  value: JsonValue;
  rootValue: JsonValue;
  level: number;
  displayFormatOverrides: readonly DisplayFormatOverride[];
  scalarFormatOverrides: readonly ScalarFormatOverride[];
}

function JsonTreeNode({ label, path, value, rootValue, level, displayFormatOverrides, scalarFormatOverrides }: JsonTreeNodeProps) {
  const { t } = useTranslation();
  const childrenId = useId();
  const [expanded, setExpanded] = useState(level === 0);
  const scalarValue = resolveScalarValue(value, path, rootValue, scalarFormatOverrides);
  const branch = scalarValue === undefined && isBranch(value) && branchEntries(value).length > 0;
  const entries = branch ? branchEntries(value) : [];
  const rawValue = scalarValue ?? rawValueText(value);
  const displayValue = resolveDisplayValue(value, path, rootValue, displayFormatOverrides, rawValue);
  const toggleLabel = t(expanded ? 'workspace.collapseBranch' : 'workspace.expandBranch', { name: label });

  return (
    <Box className="json-tree-node" data-path={path.join('.')}>
      <Box className={`json-tree-row ${branch ? 'json-tree-branch-row' : 'json-tree-leaf-row'}`} sx={{ pl: `${8 + level * 20}px` }}>
        {branch ? (
          <IconButton
            className="json-tree-toggle"
            size="small"
            type="button"
            aria-label={toggleLabel}
            aria-expanded={expanded}
            aria-controls={childrenId}
            title={toggleLabel}
            data-testid="json-tree-toggle"
            onClick={() => setExpanded((current) => !current)}
          >
            <ChevronRightIcon />
          </IconButton>
        ) : <Box className="json-tree-leaf-marker" aria-hidden="true" />}
        <Box className="json-tree-content">
          <Typography component="span" className="json-tree-key">{label}</Typography>
          <Typography
            component="span"
            className={`json-tree-value json-tree-display-value ${branch && displayValue === rawValue ? 'json-tree-branch-value' : ''}`}
            title={displayValue}
          >
            {displayValue}
          </Typography>
          <Typography
            component="span"
            className={`json-tree-value json-tree-raw-value ${branch ? 'json-tree-branch-value' : ''}`}
            title={rawValue}
          >
            {rawValue}
          </Typography>
        </Box>
      </Box>
      {branch && (
        <Collapse id={childrenId} in={expanded} timeout={160} unmountOnExit data-testid="json-tree-children">
          <Box className="json-tree-branch-children">
            {entries.map(([key, child]) => (
              <JsonTreeNode
                key={key}
                label={Array.isArray(value) ? `[${key}]` : key}
                path={[...path, key]}
                value={child}
                rootValue={rootValue}
                level={level + 1}
                displayFormatOverrides={displayFormatOverrides}
                scalarFormatOverrides={scalarFormatOverrides}
              />
            ))}
          </Box>
        </Collapse>
      )}
    </Box>
  );
}

interface JsonTreeProps {
  value: Record<string, JsonValue>;
  displayFormatOverrides?: readonly DisplayFormatOverride[];
  scalarFormatOverrides?: readonly ScalarFormatOverride[];
}

export default function JsonTree({
  value,
  displayFormatOverrides = NO_DISPLAY_FORMAT_OVERRIDES,
  scalarFormatOverrides = NO_SCALAR_FORMAT_OVERRIDES,
}: JsonTreeProps) {
  const { t } = useTranslation();
  const entries = Object.entries(value);
  if (entries.length === 0) return <Box className="json-tree json-tree-empty">{'{}'}</Box>;

  return (
    <Box className="json-tree" data-testid="json-tree">
      <Box className="json-tree-row json-tree-header" sx={{ pl: '8px' }}>
        <Box className="json-tree-leaf-marker" aria-hidden="true" />
        <Box className="json-tree-content">
          <Typography component="span" className="json-tree-column-heading">{t('jsonTree.key')}</Typography>
          <Typography component="span" className="json-tree-column-heading">{t('jsonTree.displayValue')}</Typography>
          <Typography component="span" className="json-tree-column-heading">{t('jsonTree.rawValue')}</Typography>
        </Box>
      </Box>
      {entries.map(([key, item]) => (
        <JsonTreeNode
          key={key}
          label={key}
          path={[key]}
          value={item}
          rootValue={value}
          level={0}
          displayFormatOverrides={displayFormatOverrides}
          scalarFormatOverrides={scalarFormatOverrides}
        />
      ))}
    </Box>
  );
}
