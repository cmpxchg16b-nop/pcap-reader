import { useState } from 'react';
import {
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
} from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import TranslateIcon from '@mui/icons-material/Translate';
import { useTranslation } from 'react-i18next';
import i18n, { LANGUAGE_STORAGE_KEY, supportedLngs } from '../i18n';
import type { SupportedLng } from '../i18n';

const LANGUAGE_NAMES: Record<SupportedLng, string> = {
  zh: '中文',
  en: 'English',
};

export default function LanguageSwitcher() {
  const { t } = useTranslation();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const open = anchorEl !== null;
  const currentLanguage = (i18n.resolvedLanguage ?? 'en') as SupportedLng;

  const selectLanguage = (language: SupportedLng) => {
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      // Language switching remains available for the current session.
    }
    void i18n.changeLanguage(language);
    setAnchorEl(null);
  };

  return (
    <>
      <Tooltip title={t('language.label')}>
        <IconButton
          color="inherit"
          aria-label={t('language.label')}
          aria-controls={open ? 'language-menu' : undefined}
          aria-haspopup="true"
          aria-expanded={open ? 'true' : undefined}
          data-language={currentLanguage}
          onClick={(event) => setAnchorEl(event.currentTarget)}
        >
          <TranslateIcon />
        </IconButton>
      </Tooltip>
      <Menu
        id="language-menu"
        anchorEl={anchorEl}
        open={open}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { maxHeight: 'calc(100dvh - 16px)' } } }}
        sx={{ zIndex: (theme) => theme.zIndex.modal + 2 }}
      >
        {supportedLngs.map((language) => (
          <MenuItem
            key={language}
            selected={currentLanguage === language}
            data-language-option={language}
            onClick={() => selectLanguage(language)}
          >
            <ListItemIcon sx={{ minWidth: 32 }}>
              {currentLanguage === language ? <CheckIcon fontSize="small" /> : null}
            </ListItemIcon>
            <ListItemText>{LANGUAGE_NAMES[language]}</ListItemText>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
