import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import i18n, {
  fallbackLng,
  LANGUAGE_STORAGE_KEY,
  localeTagFor,
  supportedLngs,
} from './index';
import type { SupportedLng } from './index';

function detectLanguage(): SupportedLng {
  try {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if ((supportedLngs as readonly string[]).includes(saved ?? '')) {
      return saved as SupportedLng;
    }
  } catch {
    // Browser detection still works when storage is unavailable.
  }
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : fallbackLng;
}

export default function I18nProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void i18n.changeLanguage(detectLanguage()).then(() => setReady(true));

    const syncDocumentLanguage = (language: string) => {
      document.documentElement.lang = localeTagFor(language);
      document.title = i18n.t('app.title');
    };
    syncDocumentLanguage(i18n.language);
    i18n.on('languageChanged', syncDocumentLanguage);
    return () => {
      i18n.off('languageChanged', syncDocumentLanguage);
    };
  }, []);

  if (!ready) return null;
  return <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
}
