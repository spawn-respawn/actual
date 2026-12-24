import type { Locale } from 'date-fns';
import { ca } from 'date-fns/locale/ca';
import { de } from 'date-fns/locale/de';
import { enAU } from 'date-fns/locale/en-AU';
import { enCA } from 'date-fns/locale/en-CA';
import { enGB } from 'date-fns/locale/en-GB';
import { enIE } from 'date-fns/locale/en-IE';
import { enIN } from 'date-fns/locale/en-IN';
import { enNZ } from 'date-fns/locale/en-NZ';
import { enUS } from 'date-fns/locale/en-US';
import { enZA } from 'date-fns/locale/en-ZA';
import { es } from 'date-fns/locale/es';
import { fr } from 'date-fns/locale/fr';
import { it } from 'date-fns/locale/it';
import { nb } from 'date-fns/locale/nb';
import { nl } from 'date-fns/locale/nl';
import { pl } from 'date-fns/locale/pl';
import { pt } from 'date-fns/locale/pt';
import { ptBR } from 'date-fns/locale/pt-BR';
import { ru } from 'date-fns/locale/ru';
import { sv } from 'date-fns/locale/sv';
import { uk } from 'date-fns/locale/uk';
import { zhCN } from 'date-fns/locale/zh-CN';
import { zhTW } from 'date-fns/locale/zh-TW';

// Keep this list in sync with the shipped translations. Importing the
// date-fns locale namespace directly pulls every locale into the app bundle.
const locales: Record<string, Locale> = {
  ca,
  de,
  en: enUS,
  'en-au': enAU,
  'en-ca': enCA,
  'en-gb': enGB,
  'en-ie': enIE,
  'en-in': enIN,
  'en-nz': enNZ,
  'en-us': enUS,
  'en-za': enZA,
  es,
  fr,
  it,
  nb,
  nl,
  pl,
  pt,
  'pt-br': ptBR,
  ru,
  sv,
  uk,
  'zh-cn': zhCN,
  'zh-hans': zhCN,
  'zh-hant': zhTW,
  'zh-hk': zhTW,
  'zh-tw': zhTW,
};

export function getLocale(language: string) {
  if (!language || typeof language !== 'string') {
    return enUS;
  }

  const normalized = language.trim().replace(/_/g, '-').toLowerCase();
  const locale = locales[normalized];
  if (locale) {
    return locale;
  }

  // If the exact locale was not found, try the base language.
  return locales[normalized.split('-')[0]] ?? enUS;
}
