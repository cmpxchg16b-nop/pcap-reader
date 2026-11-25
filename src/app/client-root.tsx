'use client';

import { StrictMode } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import App from '../App';
import I18nProvider from '../i18n/I18nProvider';
import theme from '../theme';

export default function ClientRoot() {
  return (
    <StrictMode>
      <ThemeProvider theme={theme} defaultMode="dark" noSsr>
        <CssBaseline enableColorScheme />
        <I18nProvider>
          <App />
        </I18nProvider>
      </ThemeProvider>
    </StrictMode>
  );
}
