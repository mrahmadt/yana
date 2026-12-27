import { deviceOf, type ReportDevice } from '@app/contracts';

// The version that a browser says of itself, by the names of `deviceOf`; Yana Desktop's own is not in there.
const VERSIONS: Record<string, RegExp> = {
  Edge: /Edg(?:A|iOS)?\/(\d+)/,
  Opera: /OPR\/(\d+)/,
  Firefox: /(?:Firefox|FxiOS)\/(\d+)/,
  Chrome: /(?:Chrome|CriOS)\/(\d+)/,
  Safari: /Version\/(\d+)/,
};

export function appOf(agent: string, phoneApp?: string): Pick<ReportDevice, 'app' | 'system'> {
  const { app, system } = deviceOf(agent);
  if (phoneApp !== undefined) return { app: `Yana app ${phoneApp}`, system };
  const version = app && VERSIONS[app]?.exec(agent)?.[1];
  return { app: version ? `${app} ${version}` : app, system };
}

// The browser or app that shows this page, as the debug report says it.
export function reportDevice(): ReportDevice {
  const { lang, dir, dataset } = document.documentElement;
  const dark = dataset.theme ? dataset.theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  return {
    ...appOf(navigator.userAgent, window.yanaPhone?.version),
    language: lang,
    direction: dir === 'rtl' ? 'rtl' : 'ltr',
    theme: dark ? 'dark' : 'light',
  };
}
