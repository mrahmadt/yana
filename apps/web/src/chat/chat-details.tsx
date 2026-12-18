import type { AssistantView, ChatAbout, ChatTokens, ChatUsage } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { Gauge, Layers, MessageCircle, NotebookPen } from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import type { ShellContext } from '../app/shell';
import { AssistantMark } from '../components/kite';
import { Loading } from '../components/loading';
import { Tabs } from '../components/tabs';
import { Button, Notice } from '../components/ui';
import { formatNumber } from '../i18n/format';
import { usageTotal } from './commands';

export function ChatDetailsTitle({ assistant }: { assistant: AssistantView }) {
  const { t } = useTranslation();
  const { space } = useOutletContext<ShellContext>();
  return (
    <span className="chat-details-title">
      <AssistantMark assistant={assistant} size="small" />
      <span>
        <bdi>{assistant.name}</bdi>
        {space && (
          <span className="supporting">
            {assistant.isMain ? (
              <Trans
                i18nKey="pages.chatSubtitle"
                values={{ space: space.name, detail: t('assistantSettings.profile.mainTitle') }}
                components={{ space: <bdi /> }}
              />
            ) : (
              <bdi>{space.name}</bdi>
            )}
          </span>
        )}
      </span>
    </span>
  );
}

type Detail = 'usage' | 'about';

export function ChatDetails({ chatId, initial }: { chatId: string; initial: Detail }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(initial);
  // Each command opens a fresh snapshot. A slow read belongs only to its tab and this visit to the dialog.
  const visit = useId();
  const options = { gcTime: 0, staleTime: Infinity, networkMode: 'always' } as const;
  const usage = useQuery({
    ...options,
    queryKey: ['chat-usage', chatId, visit],
    enabled: selected === 'usage',
    queryFn: () => api<ChatUsage>('GET', `/api/chats/${chatId}/usage`),
  });
  const about = useQuery({
    ...options,
    queryKey: ['chat-about', chatId, visit],
    enabled: selected === 'about',
    queryFn: () => api<ChatAbout>('GET', `/api/chats/${chatId}/about`),
  });
  const active = selected === 'usage' ? usage : about;
  return (
    <Tabs<Detail>
      label={t('chat.commands.details')}
      tabs={[
        { id: 'usage', label: t('chat.commands.usage') },
        { id: 'about', label: t('chat.commands.about') },
      ]}
      selected={selected}
      onSelect={setSelected}
    >
      {active.isPending ? (
        <Loading shape="rows" label={t('chat.commands.loading')} />
      ) : active.isError ? (
        <Notice tone="error">
          <p>{errorText(active.error)}</p>
          <Button onClick={() => void active.refetch()}>{t('chat.tryAgain')}</Button>
        </Notice>
      ) : selected === 'usage' ? (
        usage.data && <Usage data={usage.data} />
      ) : (
        about.data && <About data={about.data} />
      )}
    </Tabs>
  );
}

function Usage({ data }: { data: ChatUsage }) {
  const { t } = useTranslation();
  const count = (n: number | null) =>
    n === null ? (
      <td aria-label={t('chat.commands.unreported')}>{t('chat.commands.missingCount')}</td>
    ) : (
      <td>{formatNumber(n)}</td>
    );
  const row = (key: keyof ChatTokens | 'total') => (
    <tr className={key === 'total' ? 'usage-total' : undefined}>
      <th scope="row">{t(`chat.commands.${key}`)}</th>
      {count(key === 'total' ? usageTotal(data.today) : data.today[key])}
      {count(key === 'total' ? usageTotal(data.overall) : data.overall[key])}
    </tr>
  );
  return (
    <>
      <div className="usage-scroll">
        <table className="command-usage" aria-label={t('chat.commands.usage')}>
          <thead>
            <tr>
              <th scope="col">{t('chat.commands.tokenHeading')}</th>
              <th scope="col">{t('chat.commands.today')}</th>
              <th scope="col">{t('chat.commands.overall')}</th>
            </tr>
          </thead>
          <tbody>
            {row('total')}
            {row('input')}
            {row('output')}
          </tbody>
          <tbody className="usage-cache">
            <tr>
              <th scope="rowgroup" colSpan={3}>
                {t('chat.commands.cache')}
              </th>
            </tr>
            {row('cacheRead')}
            {row('cacheWrite')}
          </tbody>
        </table>
      </div>
      <p className="supporting">{t('chat.commands.usageHint', { zone: data.timeZone })}</p>
    </>
  );
}

function About({ data }: { data: ChatAbout }) {
  const { t } = useTranslation();
  return (
    <>
      <dl className="command-details">
        <div>
          <dt>
            <MessageCircle size={18} aria-hidden="true" />
            {t('chat.commands.replyModel')}
          </dt>
          <dd>
            <bdi>{data.replyModel ?? t('chat.commands.noModel')}</bdi>
          </dd>
        </div>
        <div>
          <dt>
            <Layers size={18} aria-hidden="true" />
            {t('chat.commands.backgroundModel')}
          </dt>
          <dd>
            <bdi>{data.backgroundModel ?? t('chat.commands.noModel')}</bdi>
          </dd>
        </div>
        <div>
          <dt>
            <Gauge size={18} aria-hidden="true" />
            {t('chat.commands.effort')}
          </dt>
          <dd>{t(`settings.effort.levels.${data.effort}.name`)}</dd>
        </div>
        <div>
          <dt>
            <NotebookPen size={18} aria-hidden="true" />
            {t('chat.commands.memory')}
          </dt>
          <dd>{t(`setup.memory.modes.${data.memory}.title`)}</dd>
        </div>
      </dl>
      <div>
        <h3>{t('chat.commands.context')}</h3>
        <dl className="command-details">
          <div>
            <dt>{t('chat.commands.estimate')}</dt>
            <dd>
              {t('chat.commands.estimatedTokens', { count: data.chatTokens, amount: formatNumber(data.chatTokens) })}
            </dd>
          </div>
          <div>
            <dt>{t('chat.commands.contextWindow')}</dt>
            <dd>
              {data.contextWindow === null
                ? t('chat.commands.noModel')
                : t('chat.commands.tokens', { count: data.contextWindow, amount: formatNumber(data.contextWindow) })}
            </dd>
          </div>
        </dl>
      </div>
      <p className="supporting">{t('chat.commands.estimateHint')}</p>
    </>
  );
}
