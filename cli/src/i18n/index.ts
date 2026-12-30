import { enMessages } from './en.js';
import { zhMessages, type I18nKey } from './zh.js';

export type CliLang = 'zh' | 'en';
export type { I18nKey };

const DICTIONARIES: Readonly<Record<CliLang, Readonly<Record<I18nKey, string>>>> = {
  zh: zhMessages,
  en: enMessages,
};

export function t(
  lang: CliLang,
  key: I18nKey,
  params?: Readonly<Record<string, string | number>>,
): string {
  const dict = DICTIONARIES[lang] ?? zhMessages;
  let template = dict[key] ?? zhMessages[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

export function getDictionaryKeys(lang: CliLang): readonly I18nKey[] {
  return Object.keys(DICTIONARIES[lang]) as I18nKey[];
}
