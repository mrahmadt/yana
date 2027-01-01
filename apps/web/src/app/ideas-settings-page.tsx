import {
  IDEA_SOURCES,
  IDEAS_DEFAULTS,
  IDEAS_EVERY,
  IDEAS_RANGES,
  type IdeaSource,
  type IdeasEvery,
  type IdeasNow,
  type IdeasRange,
  type IdeasSettings,
  type IdeasSettingsView,
  type Me,
  type SpaceView,
} from '@app/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Lightbulb } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useOutletContext, useParams } from 'react-router';
import { api, errorText } from '../api';
import { Loading, Waiting } from '../components/loading';
import { Disclosure } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { Button, Field, Notice, Switch } from '../components/ui';
import { formatNumber, isolate } from '../i18n/format';
import { ModelFields } from '../setup/step-ai';
import { forgetIdeas, settingsKey, useIdeasSettings } from './ideas';
import { modelName, useModelChoices } from './model-names';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';

// How many reading calls a round may be given.
const CALLS = [5, 10, 15, 25, 50];
// What a round reads by itself comes last.
const SOURCES: IdeaSource[] = [...IDEA_SOURCES];
// Which control a save that failed belongs to.
type At = 'every' | 'range' | 'calls' | 'model' | `source:${IdeaSource}` | `plugin:${string}` | `assistant:${string}`;

// Each space gets its own page.
export function IdeasSettingsRoute() {
  const { me } = useOutletContext<ShellContext>();
  const { spaceId } = useParams();
  const space = me.spaces.find((item) => item.id === spaceId);
  return space ? <IdeasSettingsPage key={space.id} space={space} /> : <Navigate to="/" replace />;
}

// A space's settings for ideas: how often, how far back, what they are made from, for which assistants, and the model.
// Each choice applies at once.
function IdeasSettingsPage({ space }: { space: SpaceView }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const path = `/api/spaces/${space.id}/ideas`;
  const key = settingsKey(space.id);
  const { view, ended, running } = useIdeasSettings(space.id);
  const choices = useModelChoices();
  const [failed, setFailed] = useState<{ at: At; text: string } | null>(null);
  // What the person chose and the server has not saved yet. It is shown over what the server says.
  const [unsaved, setUnsaved] = useState<IdeasSettings | null>(null);
  const wanted = useRef<{ at: At; value: IdeasSettings } | null>(null);
  const sending = useRef(false);
  // Get ideas now: why no round was started.
  const [asking, setAsking] = useState(false);
  const [told, setTold] = useState<'full' | 'notReady' | { failed: string } | null>(null);

  const title = t('settings.pages.space.ideas');
  const frame = { group: 'space' as const, groupName: space.name, title };
  if (view.isPending) return <Loading label={t('settings.ideas.loading')} page />;
  if (!view.data)
    return (
      <SettingsPage {...frame}>
        <LoadProblem error={view.error} busy={view.isFetching} onRetry={() => void view.refetch()} />
      </SettingsPage>
    );

  const { allowed, plugins, assistants, webSearch, noTools, round: _round, ...saved } = view.data;
  const own = unsaved ?? saved;
  // The choices are saved one after the other, always the newest.
  const save = async (at: At, change: Partial<IdeasSettings>) => {
    wanted.current = { at, value: { ...(wanted.current?.value ?? own), ...change } };
    setUnsaved(wanted.current.value);
    setFailed(null);
    if (sending.current) return;
    sending.current = true;
    while (wanted.current) {
      const now: { at: At; value: IdeasSettings } = wanted.current;
      try {
        await api('PUT', `${path}/settings`, now.value);
        // What was read before this does not hold the choice.
        await client.cancelQueries({ queryKey: key });
        client.setQueryData<IdeasSettingsView>(key, (known) => known && { ...known, ...now.value });
      } catch (cause) {
        if (wanted.current === now) setFailed({ at: now.at, text: errorText(cause) });
      }
      if (wanted.current === now) wanted.current = null;
    }
    sending.current = false;
    setUnsaved(null);
    void client.invalidateQueries({ queryKey: key });
    // The page and the number on the side menu follow the settings.
    await forgetIdeas(client);
  };
  const problem = (at: At) =>
    failed?.at === at && (
      <p className="field-error" role="alert">
        {failed.text}
      </p>
    );
  // One of a list that is turned off: added to it, or taken from it.
  const without = (list: string[], id: string, on: boolean) =>
    on ? list.filter((each) => each !== id) : [...list, id];

  const now = async () => {
    setAsking(true);
    setTold(null);
    try {
      const answer = await api<IdeasNow>('POST', `${path}/now`);
      if (answer.result !== 'started') setTold(answer.result);
      else {
        await client.cancelQueries({ queryKey: key });
        client.setQueryData<IdeasSettingsView>(
          key,
          (known) => known && { ...known, round: { running: true, since: answer.since, at: null, outcome: null } },
        );
      }
    } catch (cause) {
      setTold({ failed: errorText(cause) });
    } finally {
      setAsking(false);
    }
  };

  const automatic = choices.data?.defaults.model ?? null;
  const used = own.model ?? automatic;
  const connection = used && choices.data?.connections.find((each) => each.id === used.connectionId);
  // As the server decides it: the model, and the effort that was chosen for it.
  const offered = connection?.models.some(
    (each) => each.id === used?.model && (!used.effort || each.efforts.includes(used.effort)),
  );
  const off = own.every === 'off';
  // Whether a round reads anything by itself.
  const reads = !own.sourcesOff.includes('plugins') || !own.sourcesOff.includes('web');
  const ideas = `/s/${space.id}/ideas`;

  return (
    <SettingsPage
      {...frame}
      intro={t('settings.ideas.intro', { space: isolate(space.name) })}
      back={
        <Link to={ideas} className="icon-button" aria-label={t('settings.ideas.back')} title={t('settings.ideas.back')}>
          <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
        </Link>
      }
      action={
        <Button
          busy={asking || running}
          disabled={
            !allowed || off || unsaved !== null || assistants.every((each) => own.assistantsOff.includes(each.id))
          }
          onClick={() => void now()}
        >
          {/* The spinner takes the place of the icon, so that the button keeps its width. */}
          {!asking && !running && <Lightbulb size="1em" aria-hidden="true" />}
          {t('settings.ideas.now.action')}
        </Button>
      }
    >
      {running && <Waiting label={t('settings.ideas.now.running')} />}
      {ended === 'ideas' && !told && (
        <Notice tone="success">
          {t('settings.ideas.now.found')}
          <Link to={ideas}>{t('settings.ideas.now.open')}</Link>
        </Notice>
      )}
      {ended === 'none' && !told && <Notice>{t('settings.ideas.now.none')}</Notice>}
      {ended === 'failed' && !told && <Notice tone="error">{t('settings.ideas.now.failed')}</Notice>}
      {told === 'full' && <Notice>{t('settings.ideas.now.full')}</Notice>}
      {told === 'notReady' && <Notice tone="warning">{t('settings.ideas.now.notReady')}</Notice>}
      {told && typeof told === 'object' && <Notice tone="error">{told.failed}</Notice>}
      {!allowed && <Notice>{t('settings.ideas.notAllowed')}</Notice>}
      {noTools && reads && <Notice tone="warning">{t('settings.ideas.noTools')}</Notice>}
      <section className="stack">
        <div className="stack-8">
          <Field label={t('settings.ideas.every.label')} hint={t('settings.ideas.every.hint')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={own.every}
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
        <div className="stack-8">
          <Field label={t('settings.ideas.range.label')} hint={t('settings.ideas.range.hint')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={own.range}
                onChange={(event) => void save('range', { range: event.target.value as IdeasRange })}
              >
                {IDEAS_RANGES.map((range) => (
                  <option key={range} value={range}>
                    {t(`settings.ideas.range.${range}`)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {problem('range')}
        </div>
      </section>
      <section className="stack">
        <div className="stack-4">
          <h2>{t('settings.ideas.sources.title')}</h2>
          <p className="supporting">{t('settings.ideas.sources.hint')}</p>
        </div>
        {SOURCES.map((source) => (
          <div key={source} className="stack-8">
            <Switch
              label={t(`settings.ideas.sources.${source}`)}
              description={
                source === 'web' && !webSearch
                  ? t('settings.ideas.sources.webNone')
                  : source === 'plugins' && plugins.length === 0
                    ? t('settings.ideas.sources.pluginsNone')
                    : t(`settings.ideas.sources.${source}Text`)
              }
              checked={!own.sourcesOff.includes(source)}
              onChange={(on) =>
                void save(`source:${source}`, { sourcesOff: without(own.sourcesOff, source, on) as IdeaSource[] })
              }
            />
            {problem(`source:${source}`)}
          </div>
        ))}
      </section>
      {plugins.length > 0 && !own.sourcesOff.includes('plugins') && (
        <section className="stack">
          <div className="stack-4">
            <h2>{t('settings.ideas.plugins.title')}</h2>
            <p className="supporting">{t('settings.ideas.plugins.hint')}</p>
          </div>
          {plugins.map((plugin) => (
            <div key={plugin.id} className="stack-8">
              <Switch
                label={plugin.name}
                checked={!own.pluginsOff.includes(plugin.id)}
                onChange={(on) =>
                  void save(`plugin:${plugin.id}`, { pluginsOff: without(own.pluginsOff, plugin.id, on) })
                }
              />
              {problem(`plugin:${plugin.id}`)}
            </div>
          ))}
        </section>
      )}
      {assistants.length > 0 && (
        <section className="stack">
          <div className="stack-4">
            <h2>{t('settings.ideas.assistants.title')}</h2>
            <p className="supporting">{t('settings.ideas.assistants.hint')}</p>
          </div>
          {assistants.map((assistant) => (
            <div key={assistant.id} className="stack-8">
              <Switch
                label={assistant.name}
                checked={!own.assistantsOff.includes(assistant.id)}
                onChange={(on) =>
                  void save(`assistant:${assistant.id}`, {
                    assistantsOff: without(own.assistantsOff, assistant.id, on),
                  })
                }
              />
              {problem(`assistant:${assistant.id}`)}
            </div>
          ))}
        </section>
      )}
      <Disclosure
        label={t('common.moreOptions')}
        startOpen={own.model !== null || noTools || own.readingCalls !== IDEAS_DEFAULTS.readingCalls}
      >
        <div className="stack-8">
          <Field label={t('settings.ideas.calls.label')} hint={t('settings.ideas.calls.hint')}>
            {(props) => (
              <select
                {...props}
                className="select"
                value={own.readingCalls}
                onChange={(event) => void save('calls', { readingCalls: Number(event.target.value) })}
              >
                {[...new Set([...CALLS, own.readingCalls])]
                  .sort((a, b) => a - b)
                  .map((calls) => (
                    <option key={calls} value={calls}>
                      {formatNumber(calls)}
                    </option>
                  ))}
              </select>
            )}
          </Field>
          {problem('calls')}
        </div>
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
                      model: isolate(modelName(choices.data, used)),
                      provider: isolate(connection.label),
                    })
                  : own.model
                    ? t('ideas.modelGone.text')
                    : t('settings.ideas.model.none')
              }
              empty={
                automatic
                  ? t('settings.ideas.model.automaticNamed', { name: isolate(modelName(choices.data, automatic)) })
                  : t('settings.ideas.model.automatic')
              }
              emptyEffort={t('settings.ideas.model.automaticEffort')}
              missing={own.model ? t('routines.model.gone', { name: own.model.model }) : undefined}
              connections={choices.data.connections}
              value={own.model}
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
  const { me } = useOutletContext<ShellContext>();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const set = async (on: boolean) => {
    setBusy(true);
    setFailed(null);
    try {
      await api('PUT', '/api/settings/ideas', { off: !on });
      // The side menu shows or hides the page, and nothing shows what was read before.
      client.setQueriesData<Me>({ queryKey: ['me'] }, (known) => known && { ...known, ideas: on });
      await client.invalidateQueries({ queryKey: ['me'] });
      await client.resetQueries({ queryKey: ['ideas-settings'] });
      await forgetIdeas(client);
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
        checked={me.ideas}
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
