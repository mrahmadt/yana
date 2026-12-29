import {
  isCommandDraft,
  type PluginViewData,
  type ToolCall,
  type ViewCallAnswer,
  type ViewCallInput,
} from '@app/contracts';
import {
  AppBridge,
  type McpUiHostContext,
  type McpUiStyles,
  PostMessageTransport,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { useQuery } from '@tanstack/react-query';
import { Hand } from 'lucide-react';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { AskDetail, AskEnd, AskShell } from '../chat/ask-shell';
import { ConfirmDialog } from '../components/overlay';
import { Button } from '../components/ui';
import { OwnPluginIcon } from './own-icon';
import { PutInBox } from './put-in-box';

// A view is as tall as it says, up to this; a taller one scrolls in its frame.
const HEIGHT_MAX = 480;
// How long a loaded page may take to start talking.
const START_MS = 15_000;
// How long after a page says that it is ready it is given what the call was given and gave.
const READY_MS = 150;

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

// A tool that the view wants to use, as the card asks for it; `answer`: null for no.
type Ask = {
  tool: string;
  detail: string;
  account?: string;
  again?: true;
  onceOnly?: true;
  onlyViews?: true;
  answer: (allow: 'once' | 'always' | null) => void;
};

// Whether the person has pressed something in the view in the last seconds. The press that opened the chat does not
// count: the view is not in use yet.
const pressedIn = (frame: HTMLIFrameElement) =>
  navigator.userActivation?.isActive !== false && document.activeElement === frame;
// The longest message a view may suggest.
const MESSAGE_MAX = 4_000;
// The most calls of a view that wait for the one before them: one that asks on a timer must not pile them up.
const CALLS_WAITING_MAX = 10;

// The view of a server's tool under its line: the server's own page, sealed in a frame, with the plugin's name around
// it. It calls tools of its own server, by their rules, and may suggest a message. Without it, the reply's text is
// there.
type OfPlugin = { plugin: ToolCall['plugin'] };

export default function ToolView({ id, plugin }: { id: string } & OfPlugin) {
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
  return <ViewFrame id={id} plugin={plugin} data={view.data} onFail={() => setFailed(true)} />;
}

function ViewFrame({
  id,
  plugin,
  data,
  onFail,
}: {
  id: string;
  data: PluginViewData;
  onFail: () => void;
} & OfPlugin) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [link, setLink] = useState<string | null>(null);
  // Whether the view may ask to open a link: one at a time, and no more once the person said no.
  const mayAsk = useRef(true);
  const [ask, setAsk] = useState<Ask | null>(null);
  const putInBox = useContext(PutInBox);
  const fail = useRef(onFail);
  fail.current = onFail;
  useEffect(() => {
    const element = frame.current;
    if (!element?.contentWindow) return;
    const bridge = new AppBridge(
      null,
      { name: 'Yana', version: '1' },
      { openLinks: {}, serverTools: {}, message: { text: {} } },
      { hostContext: surroundings() },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sending: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    let ended = false;
    bridge.oninitialized = () => {
      started = true;
      clearTimeout(timer);
      // A moment later: many pages start to listen only after they said that they are ready, and one that has to load
      // its code first would miss what is sent at once.
      clearTimeout(sending);
      sending = setTimeout(() => {
        void bridge
          .sendToolInput({ arguments: data.input })
          .then(() => bridge.sendToolResult(data.result as Parameters<AppBridge['sendToolResult']>[0]))
          .catch(() => {});
      }, READY_MS);
    };
    bridge.onsizechange = ({ height }) => {
      if (height) element.style.blockSize = `${Math.min(Math.ceil(height), HEIGHT_MAX)}px`;
    };
    // Asked first, with the whole address: the page may have chosen it to carry something off. Only after a press,
    // so that the page cannot ask by itself.
    bridge.onopenlink = async ({ url }) => {
      const address = URL.parse(url);
      if (address?.protocol !== 'https:' && address?.protocol !== 'http:') return { isError: true };
      if (!mayAsk.current || !pressedIn(element)) return { isError: true };
      mayAsk.current = false;
      setLink(address.href);
      return {};
    };
    // One call at a time, so that one card asks at a time. A tool the person refused is not asked for again.
    const refused = new Set<string>();
    let leave = () => {};
    const call = async (tool: string, args: Record<string, unknown>) => {
      const send = (more: Pick<ViewCallInput, 'allow' | 'pressed' | 'configurationVersion'>) =>
        api<ViewCallAnswer>('POST', `/api/plugins/views/${id}/call`, { tool, arguments: args, ...more });
      const no = new Error('The person did not allow this.');
      if (ended || refused.has(tool)) throw no;
      let answer = await send({ pressed: pressedIn(element) });
      if ('ask' in answer) {
        const wants = answer.ask;
        const allow = await new Promise<'once' | 'always' | null>((resolve) => {
          leave = () => resolve(null);
          if (ended) leave();
          else setAsk({ ...wants, tool, detail: JSON.stringify(args), answer: resolve });
        });
        setAsk(null);
        if (!allow) {
          refused.add(tool);
          throw no;
        }
        answer = await send({ allow, configurationVersion: wants.configurationVersion });
      }
      if ('ask' in answer) throw no;
      return answer.result;
    };
    let last: Promise<unknown> = Promise.resolve();
    let waiting = 0;
    bridge.oncalltool = ({ name, arguments: args = {} }) => {
      const failed = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] });
      if (waiting >= CALLS_WAITING_MAX) return Promise.resolve(failed('Too many calls are waiting.'));
      waiting++;
      const next = last
        .then(() => call(name, args))
        .catch((error) => failed(errorText(error)))
        .finally(() => waiting--);
      last = next;
      return next as ReturnType<NonNullable<AppBridge['oncalltool']>>;
    };
    // Put in the message box, for the person to send; never a command of the chat.
    bridge.onmessage = async ({ content }) => {
      const text = content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n')
        .trim();
      if (!text || text.length > MESSAGE_MAX || isCommandDraft(text) || !putInBox || !pressedIn(element))
        return { isError: true };
      putInBox(text);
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
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-look'] });
    const dark = darkQuery();
    dark.addEventListener('change', changed);
    return () => {
      ended = true;
      leave();
      clearTimeout(timer);
      clearTimeout(sending);
      element.removeEventListener('load', loaded);
      themes.disconnect();
      dark.removeEventListener('change', changed);
      void bridge.close();
    };
  }, [id, data, putInBox]);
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
      <div role="status">{ask && <AskCard name={data.plugin} plugin={plugin} ask={ask} />}</div>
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

// Under the view, not over the chat: a view may ask as soon as its chat opens.
function AskCard({ name, plugin, ask }: { name: string; ask: Ask } & OfPlugin) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <AskShell
      id={titleId}
      icon={Hand}
      logo={plugin && <OwnPluginIcon plugin={plugin} />}
      title={
        <Trans
          i18nKey={ask.account ? 'plugins.view.askOn' : 'plugins.view.ask'}
          values={{ name, tool: ask.tool.replaceAll('_', ' '), account: ask.account }}
          components={{ name: <bdi /> }}
        />
      }
    >
      {ask.detail !== '{}' && (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a long one scrolls, also with the keyboard.
        <div className="plugin-view-detail" tabIndex={0}>
          <AskDetail detail={ask.detail} />
        </div>
      )}
      {ask.again && <p className="supporting">{t('plugins.view.again')}</p>}
      <AskEnd notes={[!ask.again && !ask.onceOnly && !ask.onlyViews && t('plugins.view.alwaysText')]}>
        <Button variant="primary" onClick={() => ask.answer('once')}>
          {t('chat.approval.allow')}
        </Button>
        {!ask.again && !ask.onceOnly && (
          <Button onClick={() => ask.answer('always')}>{t('chat.approval.always')}</Button>
        )}
        <Button onClick={() => ask.answer(null)}>{t('chat.approval.deny')}</Button>
      </AskEnd>
    </AskShell>
  );
}
