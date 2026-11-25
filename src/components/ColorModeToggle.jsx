import { IconButton, Tooltip } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';
import ContrastIcon from '@mui/icons-material/Contrast';
import DarkModeIcon from '@mui/icons-material/DarkMode';
import LightModeIcon from '@mui/icons-material/LightMode';

const NEXT_MODE = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

const MODE_LABEL = {
  system: '系统',
  light: '亮色',
  dark: '深色',
};

const MODE_ICON = {
  system: <ContrastIcon />,
  light: <LightModeIcon />,
  dark: <DarkModeIcon />,
};

export default function ColorModeToggle() {
  const { mode, setMode } = useColorScheme();
  const currentMode = mode ?? 'dark';
  const label = MODE_LABEL[currentMode];

  return (
    <Tooltip title={`显示模式：${label}，点击切换`}>
      <IconButton
        color="inherit"
        aria-label={`切换显示模式，当前为${label}`}
        data-mode={currentMode}
        onClick={() => setMode(NEXT_MODE[currentMode])}
      >
        {MODE_ICON[currentMode]}
      </IconButton>
    </Tooltip>
  );
}
