import { computed, ref } from 'vue';
import { request } from '@/api/api';
import { i18n } from './useSiYuan';

import zhCN from '@arco-design/web-vue/es/locale/lang/zh-cn';
import enUS from '@arco-design/web-vue/es/locale/lang/en-us';
import esES from '@arco-design/web-vue/es/locale/lang/es-es';
import jaJP from '@arco-design/web-vue/es/locale/lang/ja-jp';
import idID from '@arco-design/web-vue/es/locale/lang/id-id';
import frFR from '@arco-design/web-vue/es/locale/lang/fr-fr';
import ptPT from '@arco-design/web-vue/es/locale/lang/pt-pt';
import deDE from '@arco-design/web-vue/es/locale/lang/de-de';
import koKR from '@arco-design/web-vue/es/locale/lang/ko-kr';
import itIT from '@arco-design/web-vue/es/locale/lang/it-it';
import thTH from '@arco-design/web-vue/es/locale/lang/th-th';
import viVN from '@arco-design/web-vue/es/locale/lang/vi-vn';

const locales: Record<string, typeof zhCN> = {
  zh: zhCN,
  en: enUS,
  es: esES,
  ja: jaJP,
  id: idID,
  fr: frFR,
  pt: ptPT,
  de: deDE,
  ko: koKR,
  it: itIT,
  th: thTH,
  vi: viVN,
};

export function formatMsg(key: string) {
  const msg = i18n.value.msg;
  return [msg?.begin, msg?.[key] || key].filter(Boolean).join(' ');
}

const localeType = ref('zh_CN');
// SiYuan sends both short and regional codes, e.g. en, en_US and zh-CN.
const locale = computed(() => locales[localeType.value.split(/[_-]/)[0].toLowerCase()] || enUS);
let localeRequest: Promise<void> | undefined;

export function useLocale() {
  // App and Calendar mount together. Keep the resolved locale and retry failed reads on remount.
  localeRequest ??= request('/api/system/getConf').then(data => {
    const lang = data?.conf?.lang;
    if (typeof lang === 'string' && lang) localeType.value = lang;
    else localeRequest = undefined;
  }).catch(error => {
    localeRequest = undefined;
    console.warn('[calendar] failed to load the language setting', error);
  });
  return { localeType, locale };
}
