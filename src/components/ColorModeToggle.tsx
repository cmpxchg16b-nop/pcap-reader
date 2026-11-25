import type { ReactNode } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';
import ContrastIcon from '@mui/icons-material/Contrast';
import DarkModeIcon from '@mui/icons-material/DarkMode';
import LightModeIcon from '@mui/icons-material/LightMode';
import { useTranslation } from 'react-i18next';

type ColorMode = 'system' | 'light' | 'dark';

const NEXT_MODE: Record<ColorMode, ColorMode> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

const MODE_ICON: Record<ColorMode, ReactNode> = {
  system: <ContrastIcon />,
  light: <LightModeIcon />,
  dark: <DarkModeIcon />,
};

export default function ColorModeToggle() {
  const { t } = useTranslation();
  const { mode, setMode } = useColorScheme();
  const currentMode: ColorMode = mode ?? 'dark';
  const label = t(`colorMode.${currentMode}`);

  return (
    <Tooltip title={t('colorMode.label', { mode: label })}>
      <IconButton
        color="inherit"
        aria-label={t('colorMode.switchWithCurrent', { mode: label })}
        data-mode={currentMode}
        onClick={() => setMode(NEXT_MODE[currentMode])}
      >
        {MODE_ICON[currentMode]}
      </IconButton>
    </Tooltip>
  );
}
