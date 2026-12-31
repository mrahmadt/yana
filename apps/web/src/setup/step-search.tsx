import type { SearchSettingsView, SearchTestResult } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { LoadProblem } from '../components/page-state';
import { same } from '../components/same';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice } from '../components/ui';
import { saidText } from '../i18n/said';
import { StepFooter, type StepProps } from './footer';

export function SearchStep({ onNext, onBack, onLater, inSettings, justSaved = false }: StepProps) {
  const { t } = useTranslation();
  const view = useQuery({
    queryKey: ['settings', 'search'],
    queryFn: () => api<SearchSettingsView>('GET', '/api/settings/search'),
  });
  // A choice made here; until then the page shows what is saved, or off, and in setup the default engines.
  const [touched, setTouched] = useState(false);
  // Empty: off, a choice of Settings only. In setup the step is put off instead.
  const [engine, setEngine] = useState(inSettings ? '' : 'keenable');
  const [backupEngine, setBackupEngine] = useState('parallel');
  const [searxngUrl, setSearxngUrl] = useState('');
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [useModelSearch, setUseModelSearch] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<SearchTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const settings = view.data?.settings;
  // Before the first picture: Off would show for a moment.
  useLayoutEffect(() => {
    if (!settings) return;
    setEngine(settings.engine);
    setBackupEngine(settings.backupEngine ?? '');
    setSearxngUrl(settings.searxngUrl ?? '');
    setUseModelSearch(settings.useModelSearch);
  }, [settings]);

  if (view.isPending) return <Loading label={t('setup.search.loading')} page />;
  if (view.error) return <LoadProblem error={view.error} busy={view.isFetching} onRetry={() => void view.refetch()} />;
  const engines = view.data.engines;
  const off = engine === '';
  const saved = new Set(settings?.savedKeys ?? []);
  const chosen = engines.filter((item) => item.id === engine || item.id === backupEngine);

  const body = () => ({
    engine,
    backupEngine: backupEngine || null,
    searxngUrl: searxngUrl.trim() || null,
    keys: Object.fromEntries(Object.entries(keys).filter(([, value]) => value.trim())),
    useModelSearch,
  });

  const { keys: newKeys, ...choices } = body();
  const differs = off
    ? Boolean(settings)
    : Object.keys(newKeys).length > 0 ||
      !settings ||
      !same(choices, {
        engine: settings.engine,
        backupEngine: settings.backupEngine,
        searxngUrl: settings.searxngUrl,
        useModelSearch: settings.useModelSearch,
      });

  const test = async () => {
    setBusy('test');
    setError(null);
    setResult(null);
    try {
      setResult(await api<SearchTestResult>('POST', '/api/settings/search/test', body()));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      if (off) await api('DELETE', '/api/settings/search');
      else await api('PUT', '/api/settings/search', body());
      setKeys({});
      await view.refetch();
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const label = (id: string) => engines.find((item) => item.id === id)?.label ?? id;

  return (
    <div className="stack-24" onChange={() => setTouched(true)}>
      <p className="supporting">{t(inSettings ? 'setup.search.intro' : 'setup.search.explain')}</p>
      {inSettings && !settings && <Notice tone="warning">{t('setup.search.off')}</Notice>}
      <div className="stack">
        <Field label={t('setup.search.engine')}>
          {(props) => (
            <select
              {...props}
              className="select"
              value={engine}
              onChange={(event) => {
                setEngine(event.target.value);
                if (backupEngine === event.target.value) setBackupEngine('');
                setResult(null);
              }}
            >
              {inSettings && <option value="">{t('setup.search.offChoice')}</option>}
              {engines.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.needsKey ? t('setup.search.needsKey', { engine: item.label }) : item.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        {!off && (
          <>
            <Field label={t('setup.search.backupEngine')}>
              {(props) => (
                <select
                  {...props}
                  className="select"
                  value={backupEngine}
                  onChange={(event) => {
                    setBackupEngine(event.target.value);
                    setResult(null);
                  }}
                >
                  <option value="">{t('setup.search.noBackup')}</option>
                  {engines
                    .filter((item) => item.id !== engine)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.needsKey ? t('setup.search.needsKey', { engine: item.label }) : item.label}
                      </option>
                    ))}
                </select>
              )}
            </Field>
            {chosen.some((item) => item.needsUrl) && (
              <Field label={t('setup.search.searxngUrl')} hint={t('setup.search.searxngUrlHint')}>
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    type="url"
                    value={searxngUrl}
                    onChange={(event) => setSearxngUrl(event.target.value)}
                  />
                )}
              </Field>
            )}
            {chosen
              .filter((item) => item.needsKey)
              .map((item) => (
                <Field
                  key={item.id}
                  label={t('setup.search.apiKey', { engine: item.label })}
                  hint={
                    <>
                      {saved.has(item.id) && `${t('setup.search.keySaved')} `}
                      {item.keyUrl && (
                        <a href={item.keyUrl} target="_blank" rel="noreferrer">
                          {t('setup.search.getKey')}
                        </a>
                      )}
                    </>
                  }
                >
                  {(props) => (
                    <input
                      {...props}
                      className="input"
                      type="password"
                      autoComplete="off"
                      value={keys[item.id] ?? ''}
                      onChange={(event) => setKeys({ ...keys, [item.id]: event.target.value })}
                    />
                  )}
                </Field>
              ))}
            <label className="check">
              <input
                type="checkbox"
                checked={useModelSearch}
                onChange={(event) => setUseModelSearch(event.target.checked)}
              />
              <span>{t('setup.search.useModelSearch')}</span>
            </label>
          </>
        )}
      </div>
      {!off && (
        <div className="stack-8">
          <div>
            <Button onClick={test} busy={busy === 'test'}>
              {t('setup.search.test')}
            </Button>
          </div>
          {result?.ok && (
            <Notice tone={result.usedBackup ? 'warning' : 'success'}>
              <p>
                {result.usedBackup
                  ? t('setup.search.foundWithBackup', { engine: label(result.engine), count: result.count })
                  : t('setup.search.found', { engine: label(result.engine), count: result.count })}
              </p>
            </Notice>
          )}
          {result && !result.ok && <Notice tone="error">{saidText(result)}</Notice>}
        </div>
      )}
      {inSettings ? (
        <SaveBar
          dirty={touched && differs}
          saved={justSaved}
          busy={busy === 'save'}
          error={error}
          disabled={!differs}
          onSave={save}
        />
      ) : (
        <>
          {error && <Notice tone="error">{error}</Notice>}
          <StepFooter onBack={onBack} later={onLater}>
            <Button variant="primary" onClick={save} busy={busy === 'save'}>
              {t('setup.search.saveAndContinue')}
            </Button>
          </StepFooter>
        </>
      )}
    </div>
  );
}
