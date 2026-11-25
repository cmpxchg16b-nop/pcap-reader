import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import zh from './locales/zh.json';

export const LANGUAGE_STORAGE_KEY = 'pcap-reader-lang';
export const supportedLngs = ['zh', 'en'] as const;
export type SupportedLng = (typeof supportedLngs)[number];
export const fallbackLng: SupportedLng = 'en';

const localeTags: Record<SupportedLng, string> = { zh: 'zh-CN', en: 'en-US' };

export function localeTagFor(language: string): string {
  return localeTags[language as SupportedLng] ?? localeTags[fallbackLng];
}

export const resources = {
  zh: { translation: zh },
  en: { translation: en },
};

void i18n.use(initReactI18next).init({
  resources,
  lng: fallbackLng,
  fallbackLng,
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
});

export default i18n;
