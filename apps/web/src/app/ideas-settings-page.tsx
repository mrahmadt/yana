import {
  IDEA_SOURCES,
  IDEAS_EVERY,
  type IdeaSource,
  type IdeasEvery,
  type IdeasServerSettings,
  type IdeasSettings,
  type IdeasSettingsView,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Disclosure } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { Button, Field, Notice, Switch } from '../components/ui';
import { ModelFields } from '../setup/step-ai';
import { modelName, useModelChoices } from './model-names';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

// Plugins become a source with their own step: until then the page does not offer them.
const SOURCES = IDEA_SOURCES.filter((source) => source !== 'plugins');
type Shown = Exclude<IdeaSource, 'plugins'>;

// A person's settings for ideas: how often, what they are made from, and the model. Each choice applies at once.
export function IdeasSettingsPage() {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const client = useQueryClient();
  const key = ['ideas-settings', me.user.id];
  const view = useQuery({ queryKey: key, queryFn: () => api<IdeasSettingsView>('GET', '/api/me/ideas') });
  const choices = useModelChoices();
  const [busy, setBusy] = useState(false);
  // Which control the save that failed belongs to.
  const [failed, setFailed] = useState<{ at: 'every' | 'model' | Shown; text: string } | null>(null);

  const title = t('settings.pages.account.ideas');
  const frame = { group: 'account' as const, groupName: t('settings.groups.account'), title };
  if (view.isPending) return <Loading label={t('settings.ideas.loading')} page />;
  if (!view.data)
    return (
      <SettingsPage {...frame}>
        <LoadProblem error={view.error} busy={view.isFetching} onRetry={() => void view.refetch()} />
      </SettingsPage>
    );

  const { allowed, ...own } = view.data;
  const save = async (at: 'every' | 'model' | Shown, change: Partial<IdeasSettings>) => {
    setBusy(true);
    setFailed(null);
    try {
      await api('PUT', '/api/me/ideas', { ...own, ...change });
      client.setQueryData<IdeasSettingsView>(key, { ...own, ...change, allowed });
      // The page and the number on the side menu follow the settings.
      await client.invalidateQueries({ queryKey: ['ideas'] });
      await client.invalidateQueries({ queryKey: ['ideas-fresh'] });
    } catch (cause) {
      setFailed({ at, text: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };
  const problem = (at: 'every' | 'model' | Shown) =>
    failed?.at === at && (
      <p className="field-error" role="alert">
        {failed.text}
      </p>
    );

  const automatic = choices.data?.defaults.model ?? null;
  const used = own.model ?? automatic;
  const connection = used && choices.data?.connections.find((each) => each.id === used.connectionId);
  const offered = connection?.models.some((each) => each.id === used?.model);

  return (
    <SettingsPage {...frame} intro={t('settings.ideas.intro')}>
      {!allowed && <Notice>{t('settings.ideas.notAllowed')}</Notice>}
      <div className="stack-8">
        <Field label={t('settings.ideas.every.label')} hint={t('settings.ideas.every.hint')}>
          {(props) => (
            <select
              {...props}
              className="select"
              value={own.every}
              disabled={busy}
              onChange={(event) => void save('every', { every: event.target.value as IdeasEvery })}
            >
              {IDEAS_EVERY.map((every) => (
                <option key={every} value={every}>
                  {t(`settings.ideas.every.${every}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        {problem('every')}
      </div>
      <section className="stack">
        <div className="stack-4">
          <h2>{t('settings.ideas.sources.title')}</h2>
          <p className="supporting">{t('settings.ideas.sources.hint')}</p>
        </div>
        {SOURCES.map((source) => (
          <div key={source} className="stack-8">
            <Switch
              label={t(`settings.ideas.sources.${source}`)}
              description={t(`settings.ideas.sources.${source}Text`)}
              checked={!own.sourcesOff.includes(source)}
              busy={busy}
              onChange={(on) =>
                void save(source, {
                  sourcesOff: on ? own.sourcesOff.filter((each) => each !== source) : [...own.sourcesOff, source],
                })
              }
            />
            {problem(source)}
          </div>
        ))}
      </section>
      <Disclosure label={t('common.moreOptions')} startOpen={own.model !== null}>
        {choices.isPending ? (
          <Loading shape="rows" />
        ) : !choices.data ? (
          <Notice tone="error">
            {t('routines.model.failed')}
            <Button onClick={() => void choices.refetch()}>{t('chat.tryAgain')}</Button>
          </Notice>
        ) : (
          <>
            <ModelFields
              label={t('settings.ideas.model.label')}
              hint={
                used && connection && offered
                  ? t('settings.ideas.model.where', {
                      model: modelName(choices.data, used),
                      provider: connection.label,
                    })
                  : t('settings.ideas.model.none')
              }
              empty={
                automatic
                  ? t('settings.ideas.model.automaticNamed', { name: modelName(choices.data, automatic) })
                  : t('settings.ideas.model.automatic')
              }
              emptyEffort={t('settings.ideas.model.automaticEffort')}
              missing={own.model ? t('routines.model.gone', { name: own.model.model }) : undefined}
              connections={choices.data.connections}
              value={own.model}
              disabled={busy}
              onChange={(model) => void save('model', { model })}
            />
            {problem('model')}
          </>
        )}
      </Disclosure>
    </SettingsPage>
  );
}

// The admin's switch, on the server's Details page: ideas for everyone on this server, or for nobody.
export function IdeasForServer() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = ['ideas-server'];
  const setting = useQuery({ queryKey: key, queryFn: () => api<IdeasServerSettings>('GET', '/api/settings/ideas') });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!setting.data) return null;
  const set = async (on: boolean) => {
    setBusy(true);
    setFailed(null);
    try {
      await api('PUT', '/api/settings/ideas', { off: !on });
      client.setQueryData<IdeasServerSettings>(key, { off: !on });
      // The side menu shows or hides the page.
      await client.invalidateQueries({ queryKey: ['me'] });
      await client.invalidateQueries({ queryKey: ['ideas'] });
      await client.invalidateQueries({ queryKey: ['ideas-settings'] });
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack">
      <h2>{t('settings.server.ideas.title')}</h2>
      <Switch
        label={t('settings.server.ideas.label')}
        description={t('settings.server.ideas.text')}
        checked={!setting.data.off}
        busy={busy}
        onChange={(on) => void set(on)}
      />
      {failed && (
        <p className="field-error" role="alert">
          {failed}
        </p>
      )}
    </section>
  );
}
