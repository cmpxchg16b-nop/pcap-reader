import { useId, useState } from 'react';
import { Box, Collapse, IconButton, Typography } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { useTranslation } from 'react-i18next';
import type { JsonValue } from '../analyzers/types';

type JsonBranch = JsonValue[] | { [key: string]: JsonValue };

function isBranch(value: JsonValue): value is JsonBranch {
  return value !== null && typeof value === 'object';
}

function branchEntries(value: JsonBranch): Array<[string, JsonValue]> {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value);
}

function leafText(value: Exclude<JsonValue, JsonBranch>): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

interface JsonTreeNodeProps {
  label: string;
  path: string;
  value: JsonValue;
  level: number;
}

function JsonTreeNode({ label, path, value, level }: JsonTreeNodeProps) {
  const { t } = useTranslation();
  const childrenId = useId();
  const [expanded, setExpanded] = useState(level === 0);
  const branch = isBranch(value) && branchEntries(value).length > 0;
  const entries = branch ? branchEntries(value) : [];
  const toggleLabel = t(expanded ? 'workspace.collapseBranch' : 'workspace.expandBranch', { name: label });

  return (
    <Box className="json-tree-node" data-path={path}>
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
          <Typography component="span" className={`json-tree-value ${branch ? 'json-tree-branch-value' : ''}`}>
            {branch ? (Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`) : isBranch(value) ? (Array.isArray(value) ? '[]' : '{}') : leafText(value)}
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
                path={`${path}.${key}`}
                value={child}
                level={level + 1}
              />
            ))}
          </Box>
        </Collapse>
      )}
    </Box>
  );
}

export default function JsonTree({ value }: { value: Record<string, JsonValue> }) {
  const entries = Object.entries(value);
  if (entries.length === 0) return <Box className="json-tree json-tree-empty">{'{}'}</Box>;

  return (
    <Box className="json-tree" data-testid="json-tree">
      {entries.map(([key, item]) => (
        <JsonTreeNode key={key} label={key} path={key} value={item} level={0} />
      ))}
    </Box>
  );
}
