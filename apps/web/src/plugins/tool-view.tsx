import type { PluginViewData } from '@app/contracts';
import {
  AppBridge,
  type McpUiHostContext,
  type McpUiStyles,
  PostMessageTransport,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api } from '../api';
import { ConfirmDialog } from '../components/overlay';

// A view is as tall as it says, up to this; a taller one scrolls in its frame.
const HEIGHT_MAX = 480;
// How long a loaded page may take to start talking.
const START_MS = 15_000;

// Yana's colours under the names that views read.
const STYLES: Partial<McpUiStyles> = {
  '--color-background-primary': '--color-panel',
  '--color-background-secondary': '--color-subtle',
  '--color-background-tertiary': '--color-tonal',
  '--color-background-info': '--color-information-soft',
  '--color-background-danger': '--color-danger-soft',
  '--color-background-success': '--color-success-soft',
  '--color-background-warning': '--color-warning-soft',
  '--color-text-primary': '--color-ink',
  '--color-text-secondary': '--color-ink-muted',
  '--color-text-info': '--color-information',
  '--color-text-danger': '--color-danger',
  '--color-text-success': '--color-success',
  '--color-text-warning': '--color-warning',
  '--color-border-primary': '--color-separator',
  '--color-border-secondary': '--color-control-border',
  '--color-ring-primary': '--color-focus',
};

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

// What a view is told of the page around it.
function surroundings(): McpUiHostContext {
  const chosen = document.documentElement.getAttribute('data-theme');
  const style = getComputedStyle(document.documentElement);
  return {
    theme: (chosen ?? (darkQuery().matches ? 'dark' : 'light')) as 'light' | 'dark',
    platform: 'web',
    displayMode: 'inline',
    availableDisplayModes: ['inline'],
    containerDimensions: { maxHeight: HEIGHT_MAX },
    locale: document.documentElement.lang || undefined,
    styles: {
      variables: Object.fromEntries(
        Object.entries(STYLES).map(([name, own]) => [name, style.getPropertyValue(own as string).trim()]),
      ) as McpUiStyles,
    },
  };
}

// The view of a server's tool under its line: the server's own page, sealed in a frame, with the plugin's name around
// it. It only shows: it calls no tool. Without it, the reply's text is there.
export default function ToolView({ id }: { id: string }) {
  const { t } = useTranslation();
  const view = useQuery({
    queryKey: ['plugin-view', id],
    queryFn: () => api<PluginViewData>('GET', `/api/plugins/views/${id}`),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const [failed, setFailed] = useState(false);
  if (view.isPending) return null;
  // Its plugin was removed, or the catalog blocks it: the call's line stays, with nothing in place of the view.
  if (view.error instanceof ApiError && [403, 404].includes(view.error.status)) return null;
  if (!view.data || failed) return <p className="supporting">{t('plugins.view.failed')}</p>;
  return <ViewFrame id={id} data={view.data} onFail={() => setFailed(true)} />;
}

function ViewFrame({ id, data, onFail }: { id: string; data: PluginViewData; onFail: () => void }) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [link, setLink] = useState<string | null>(null);
  // Whether the view may ask to open a link: one at a time, and no more once the person said no.
  const mayAsk = useRef(true);
  const fail = useRef(onFail);
  fail.current = onFail;
  useEffect(() => {
    const element = frame.current;
    if (!element?.contentWindow) return;
    const bridge = new AppBridge(
      null,
      { name: 'Yana', version: '1' },
      { openLinks: {} },
      { hostContext: surroundings() },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    let ended = false;
    bridge.oninitialized = () => {
      started = true;
      clearTimeout(timer);
      void bridge
        .sendToolInput({ arguments: data.input })
        .then(() => bridge.sendToolResult(data.result as Parameters<AppBridge['sendToolResult']>[0]))
        .catch(() => {});
    };
    bridge.onsizechange = ({ height }) => {
      if (height) element.style.blockSize = `${Math.min(Math.ceil(height), HEIGHT_MAX)}px`;
    };
    // Asked first, with the whole address: the page may have chosen it to carry something off. Only after a press,
    // so that the page cannot ask by itself.
    bridge.onopenlink = async ({ url }) => {
      const address = URL.parse(url);
      if (address?.protocol !== 'https:' && address?.protocol !== 'http:') return { isError: true };
      if (!mayAsk.current || navigator.userActivation?.isActive === false) return { isError: true };
      mayAsk.current = false;
      setLink(address.href);
      return {};
    };
    const loaded = () => {
      clearTimeout(timer);
      if (!started) timer = setTimeout(() => fail.current(), START_MS);
    };
    // It talks to this frame only, and listens before the page loads.
    void bridge.connect(new PostMessageTransport(element.contentWindow, element.contentWindow)).then(() => {
      if (ended) return;
      element.addEventListener('load', loaded);
      element.src = `/api/plugins/views/${id}/page`;
    });
    const changed = () => bridge.setHostContext(surroundings());
    const themes = new MutationObserver(changed);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const dark = darkQuery();
    dark.addEventListener('change', changed);
    return () => {
      ended = true;
      clearTimeout(timer);
      element.removeEventListener('load', loaded);
      themes.disconnect();
      dark.removeEventListener('change', changed);
      void bridge.close();
    };
  }, [id, data]);
  const name = <bdi />;
  return (
    <figure className="plugin-view">
      <figcaption className="supporting">
        <Trans i18nKey="plugins.view.from" values={{ name: data.plugin }} components={{ name }} />
      </figcaption>
      <iframe
        ref={frame}
        title={t('plugins.view.title', { name: data.plugin, tool: data.tool })}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        loading="lazy"
      />
      <ConfirmDialog
        open={link !== null}
        title={t('plugins.view.linkTitle')}
        body={
          <>
            <p>
              <Trans i18nKey="plugins.view.linkText" values={{ name: data.plugin }} components={{ name }} />
            </p>
            <p className="plugin-view-link" dir="ltr">
              {link}
            </p>
          </>
        }
        confirmLabel={t('plugins.view.open')}
        variant="primary"
        onConfirm={() => {
          if (link) window.open(link, '_blank', 'noopener,noreferrer');
          setLink(null);
          mayAsk.current = true;
        }}
        onClose={() => setLink(null)}
      />
    </figure>
  );
}
