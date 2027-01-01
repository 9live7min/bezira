import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { i18nResources } from './resources.js';

export type SupportedLocale = 'zh-CN' | 'en-US';

const initialLng: SupportedLocale = 'zh-CN';

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources: i18nResources,
    lng: initialLng,
    fallbackLng: 'en-US',
    interpolation: {
      escapeValue: false,
    },
  });
}

export { i18n };
