import { enGB, enUS, ptBR, uk, zhCN, zhTW } from 'date-fns/locale';

import { getLocale } from './locale';

describe('getLocale', () => {
  it('defaults to en-US for missing or unknown languages', () => {
    expect(getLocale('')).toBe(enUS);
    expect(getLocale('unknown')).toBe(enUS);
  });

  it('maps exact locale codes', () => {
    expect(getLocale('pt-BR')).toBe(ptBR);
    expect(getLocale('en-GB')).toBe(enGB);
    expect(getLocale('zh-Hans')).toBe(zhCN);
    expect(getLocale('zh-Hant')).toBe(zhTW);
  });

  it('falls back to the base language for regional variants', () => {
    expect(getLocale('uk-ZZ')).toBe(uk);
    expect(getLocale('nb-NO')).toBe(getLocale('nb'));
  });

  it('accepts uppercase and underscore-separated codes', () => {
    expect(getLocale('PT_br')).toBe(ptBR);
  });
});
