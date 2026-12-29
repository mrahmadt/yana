import type { PluginSuggestion, PluginView } from '@app/contracts';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Notice } from '../components/ui';
import { AccountAccess, needsAccountChoice } from './account-access';
import { isOf, useCatalog } from './catalog';
import { AddEntryDialog } from './catalog-page';
import { usePluginActions, usePlugins } from './data';
import { PluginIcon } from './parts';

// What a suggestion names, as it is now: the person's plugin when they have it, else the catalog's entry.
export function useSuggested({ key }: { key: string }) {
  const plugins = usePlugins();
  const catalog = useCatalog();
  const entry = catalog.data?.plugins?.find((each) => each.id === key);
  const plugin = plugins.data?.find((each) => each.id === key || (entry && isOf(each, entry)));
  return { plugin, entry, ready: plugins.isSuccess && !catalog.isPending };
}

export function SuggestedIcon({
  suggestion,
  small = true,
}: {
  suggestion: { key: string; name: string };
  small?: boolean;
}) {
  const { plugin, entry } = useSuggested(suggestion);
  return (
    <PluginIcon
      plugin={{ id: suggestion.key, name: suggestion.name, icon: plugin?.icon ?? entry?.icon }}
      small={small}
    />
  );
}

// Gives a suggested plugin to an assistant: at once when the person has it, else after the dialog that adds it.
export function EnableSuggestion({
  suggestion,
  assistantId,
  label,
  ariaLabel,
  variant = 'tonal',
  disabled,
  onEnabled,
  onError,
}: {
  suggestion: { key: string; name: string };
  assistantId: string;
  label: string;
  // Names the plugin, where several are listed.
  ariaLabel?: string;
  // The card of a chat has one main button; a list of several has none.
  variant?: 'primary' | 'tonal';
  disabled?: boolean;
  onEnabled?: () => void | Promise<void>;
  // Where the line of a refusal goes; without it, under the button.
  onError?: (line: string | null) => void;
}) {
  const actions = usePluginActions();
  const { plugin, entry, ready } = useSuggested(suggestion);
  const [adding, setAdding] = useState(false);
  const [choosing, setChoosing] = useState<PluginView | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const setError = onError ?? setLine;
  const give = async (target?: PluginView) => {
    setError(null);
    if (target && needsAccountChoice(target) && (target.installation || !target.assistants.includes(assistantId)))
      return setChoosing(target);
    setBusy(true);
    try {
      if (target) await actions.assign(target.id, assistantId, true);
      await onEnabled?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const gone = ready && !plugin && !entry;
  const offline = plugin?.installation?.available === false && !plugin.assistants.includes(assistantId);
  const { t } = useTranslation();
  return (
    <>
      <Button
        variant={variant}
        busy={busy}
        disabled={disabled || !ready || gone || offline}
        aria-label={ariaLabel}
        onClick={() => (plugin ? void give(plugin) : setAdding(true))}
      >
        {label}
      </Button>
      {offline && <p className="supporting">{t('plugins.managed.offline')}</p>}
      {line && (
        <p className="field-error" role="alert">
          {line}
        </p>
      )}
      {adding && entry && (
        <AddEntryDialog
          entry={entry}
          onClose={() => setAdding(false)}
          onAdded={(added) => {
            setAdding(false);
            return give(added);
          }}
        />
      )}
      {choosing && (
        <AccountAccess
          plugin={choosing}
          assistantId={assistantId}
          name={choosing.name}
          onClose={() => setChoosing(null)}
          onSaved={() => give()}
        />
      )}
    </>
  );
}

// A suggested plugin's name, why, and what connecting it takes.
// `settled`: it was answered, so nothing is left to connect.
export function SuggestionText({
  suggestion,
  id,
  settled,
}: {
  suggestion: PluginSuggestion;
  id?: string;
  settled?: boolean;
}) {
  return (
    <span className="plugin-row-text">
      <bdi className="label" id={id}>
        {suggestion.name}
      </bdi>
      <span dir="auto">{suggestion.reason}</span>
      {!settled && <SuggestionNeeds suggestion={suggestion} />}
    </span>
  );
}

// What connecting a suggested plugin takes.
export function SuggestionNeeds({ suggestion }: { suggestion: { key: string } }) {
  const { t } = useTranslation();
  const { plugin, entry, ready } = useSuggested(suggestion);
  if (plugin) return <span className="supporting">{t('plugins.suggested.have')}</span>;
  if (ready && !entry) return <span className="supporting">{t('plugins.suggested.gone')}</span>;
  if (!entry || !('server' in entry)) return null;
  return <span className="supporting">{t(`plugins.catalog.needs.${entry.signIn.kind}`)}</span>;
}

// While an assistant is made: plugins to choose, which are set up once it is there.
export function ChooseSuggested({
  suggestions,
  chosen,
  onChange,
}: {
  suggestions: PluginSuggestion[];
  chosen: PluginSuggestion[];
  onChange: (chosen: PluginSuggestion[]) => void;
}) {
  const { t } = useTranslation();
  // One that was chosen stays in the list when a later text brings others.
  const list = [...chosen.filter((each) => !suggestions.some(({ key }) => key === each.key)), ...suggestions];
  if (list.length === 0) return null;
  return (
    <fieldset className="plain-fieldset stack-8">
      <legend className="label">{t('plugins.suggested.title')}</legend>
      <p className="supporting">{t('plugins.suggested.choose')}</p>
      {list.map((suggestion) => {
        const on = chosen.some(({ key }) => key === suggestion.key);
        return (
          <label key={suggestion.key} className="choice">
            <input
              type="checkbox"
              checked={on}
              onChange={() =>
                onChange(on ? chosen.filter(({ key }) => key !== suggestion.key) : [...chosen, suggestion])
              }
            />
            <SuggestedIcon suggestion={suggestion} />
            <SuggestionText suggestion={suggestion} />
          </label>
        );
      })}
    </fieldset>
  );
}

// The answer comes some seconds after Save, perhaps out of view.
const showArrived = (section: HTMLElement | null) => section?.scrollIntoView({ block: 'nearest' });

// After a save: the plugins that fit what was saved.
export function SuggestedAfterSave({
  suggestions,
  assistantId,
  intro,
}: {
  suggestions: PluginSuggestion[];
  assistantId: string;
  intro: string;
}) {
  const { t } = useTranslation();
  if (suggestions.length === 0) return null;
  return (
    <section className="stack" ref={showArrived}>
      <div className="stack-8">
        <h2>{t('plugins.suggested.title')}</h2>
        <p className="supporting" role="status">
          {intro}
        </p>
      </div>
      <SuggestedPlugins suggestions={suggestions} assistantId={assistantId} ignorable />
    </section>
  );
}

// Suggested plugins of an assistant that is there, each with Add, and Ignore when `ignorable`.
export function SuggestedPlugins({
  suggestions,
  assistantId,
  ignorable,
}: {
  suggestions: PluginSuggestion[];
  assistantId: string;
  ignorable?: boolean;
}) {
  return (
    <ul className="suggested-plugins">
      {suggestions.map((suggestion) => (
        <SuggestedPlugin key={suggestion.key} suggestion={suggestion} assistantId={assistantId} ignorable={ignorable} />
      ))}
    </ul>
  );
}

function SuggestedPlugin({
  suggestion,
  assistantId,
  ignorable,
}: {
  suggestion: PluginSuggestion;
  assistantId: string;
  ignorable?: boolean;
}) {
  const { t } = useTranslation();
  const { plugin } = useSuggested(suggestion);
  const nameId = useId();
  const [ignored, setIgnored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const given = plugin?.assistants.includes(assistantId);
  const ignore = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/assistants/${assistantId}/plugin-suggestions/ignore`, { key: suggestion.key });
      setIgnored(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="plugin-choice" aria-labelledby={nameId}>
      <SuggestedIcon suggestion={suggestion} />
      <div className="stack-8 grow">
        <SuggestionText suggestion={suggestion} id={nameId} settled={given || ignored} />
        {given || ignored ? (
          <p className="supporting" role="status">
            {t(given ? 'plugins.suggested.added' : 'plugins.suggested.ignored')}
          </p>
        ) : (
          <div className="row">
            <EnableSuggestion
              suggestion={suggestion}
              assistantId={assistantId}
              label={t('plugins.suggested.add')}
              ariaLabel={t('plugins.suggested.addLabel', { name: suggestion.name })}
              disabled={busy}
            />
            {ignorable && (
              <Button
                busy={busy}
                aria-label={t('plugins.suggested.ignoreLabel', { name: suggestion.name })}
                onClick={() => void ignore()}
              >
                {t('plugins.suggested.ignore')}
              </Button>
            )}
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </li>
  );
}

// Right after an assistant was made: the plugins that were chosen. One the person has already is given at once; with
// nothing left to do, `onDone` runs by itself.
export function SetUpSuggested({
  assistant,
  chosen,
  doneLabel,
  heading,
  onDone,
}: {
  assistant: { id: string; name: string };
  chosen: PluginSuggestion[];
  doneLabel: string;
  heading: (title: string, intro: string) => ReactNode;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const plugins = usePlugins();
  const catalog = useCatalog();
  const [ready, setReady] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    if (started.current || plugins.isPending || catalog.isPending) return;
    started.current = true;
    const has = chosen.map(({ key }) => {
      const entry = catalog.data?.plugins?.find((each) => each.id === key);
      return plugins.data?.find((each) => each.id === key || (entry && isOf(each, entry)));
    });
    void Promise.allSettled(
      has.map((plugin) =>
        plugin && !needsAccountChoice(plugin) ? actions.assign(plugin.id, assistant.id, true) : Promise.reject(),
      ),
    ).then((given) => {
      if (given.every((each) => each.status === 'fulfilled')) onDone();
      else setReady(true);
    });
  }, [plugins, catalog, chosen, actions, assistant.id, onDone]);
  if (!ready) return <Loading label={t('pages.gettingReady')} page />;
  return (
    <div className="stack-24">
      {heading(
        t('plugins.suggested.setUpTitle', { name: assistant.name }),
        t('plugins.suggested.setUpText', { name: assistant.name }),
      )}
      <SuggestedPlugins suggestions={chosen} assistantId={assistant.id} />
      <div className="row">
        <Button variant="primary" onClick={onDone}>
          {doneLabel}
        </Button>
      </div>
    </div>
  );
}
