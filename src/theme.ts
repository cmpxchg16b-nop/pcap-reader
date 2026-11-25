import { createTheme } from '@mui/material/styles';

declare module '@mui/material/styles' {
  interface TypeBackground {
    sidebar: string;
  }
}

const fontFamily = [
  '-apple-system',
  'BlinkMacSystemFont',
  '"Segoe UI"',
  '"PingFang SC"',
  '"Hiragino Sans GB"',
  '"Microsoft YaHei"',
  'sans-serif',
].join(',');

export const monoFontFamily = '"SFMono-Regular",Consolas,"Liberation Mono",monospace';

const theme = createTheme({
  cssVariables: {
    colorSchemeSelector: 'data-mui-color-scheme',
  },
  colorSchemes: {
    light: {
      palette: {
        primary: { main: '#147d6d', dark: '#0e6054', contrastText: '#f5faf8' },
        background: { default: '#f3f6f4', paper: '#fbfcfb', sidebar: '#e8efeb' },
        text: { primary: '#1b2925', secondary: '#5c6c66' },
        divider: '#d9e2dd',
        success: { main: '#1b7f68' },
        warning: { main: '#a15c14' },
        info: { main: '#356ea5' },
        error: { main: '#a33d36' },
      },
    },
    dark: {
      palette: {
        primary: { main: '#65d5bc', dark: '#48bda5', contrastText: '#0b241e' },
        background: { default: '#111815', paper: '#19221e', sidebar: '#0c1210' },
        text: { primary: '#e4ece8', secondary: '#9baba4' },
        divider: '#303c36',
        success: { main: '#65d5bc' },
        warning: { main: '#e0ad68' },
        info: { main: '#83b8e8' },
        error: { main: '#e58f88' },
      },
    },
  },
  typography: {
    fontFamily,
    button: { textTransform: 'none', fontWeight: 650 },
  },
  shape: { borderRadius: 10 },
  components: {
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { borderRadius: 8, minHeight: 40, whiteSpace: 'nowrap' },
      },
    },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: { root: { backgroundImage: 'none' } },
    },
    MuiTableCell: {
      styleOverrides: {
        root: ({ theme }) => ({ borderBottomColor: theme.vars.palette.divider }),
      },
    },
    MuiListItemButton: {
      styleOverrides: {
        root: ({ theme }) => ({
          borderRadius: 6,
          '&.Mui-selected': {
            color: theme.vars.palette.primary.main,
            backgroundColor: `color-mix(in srgb, ${theme.vars.palette.primary.main} 12%, transparent)`,
          },
          '&.Mui-selected:hover': {
            backgroundColor: `color-mix(in srgb, ${theme.vars.palette.primary.main} 18%, transparent)`,
          },
        }),
      },
    },
  },
});

export default theme;
