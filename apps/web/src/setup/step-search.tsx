import type { SearchSettingsView, SearchTestResult } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

export function SearchStep({ onNext, onBack, onLater, inSettings }: StepProps) {
  const view = useQuery({
    queryKey: ['settings', 'search'],
    queryFn: () => api<SearchSettingsView>('GET', '/api/settings/search'),
  });
  const [engine, setEngine] = useState('keenable');
  const [backupEngine, setBackupEngine] = useState('parallel');
  const [searxngUrl, setSearxngUrl] = useState('');
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [useModelSearch, setUseModelSearch] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<SearchTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const settings = view.data?.settings;
  useEffect(() => {
    if (!settings) return;
    setEngine(settings.engine);
    setBackupEngine(settings.backupEngine ?? '');
    setSearxngUrl(settings.searxngUrl ?? '');
    setUseModelSearch(settings.useModelSearch);
  }, [settings]);

  if (view.isPending) return <Loading label="Loading web search…" page />;
  if (view.error) return <Notice tone="error">{view.error.message}</Notice>;
  const engines = view.data.engines;
  const saved = new Set(settings?.savedKeys ?? []);
  const chosen = engines.filter((item) => item.id === engine || item.id === backupEngine);

  const body = () => ({
    engine,
    backupEngine: backupEngine || null,
    searxngUrl: searxngUrl.trim() || null,
    keys: Object.fromEntries(Object.entries(keys).filter(([, value]) => value.trim())),
    useModelSearch,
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
      await api('PUT', '/api/settings/search', body());
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const label = (id: string) => engines.find((item) => item.id === id)?.label ?? id;

  return (
    <div className="stack-24">
      <p className="supporting">How assistants search the web. A backup engine is used when the main one fails.</p>
      <div className="stack">
        <Field label="Search engine">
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
              {engines.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                  {item.needsKey ? ' (API key)' : ''}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Backup engine">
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
              <option value="">No backup</option>
              {engines
                .filter((item) => item.id !== engine)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                    {item.needsKey ? ' (API key)' : ''}
                  </option>
                ))}
            </select>
          )}
        </Field>
        {chosen.some((item) => item.needsUrl) && (
          <Field label="SearXNG address" hint="The address of your SearXNG server, with JSON output turned on.">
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
              label={`${item.label} API key`}
              hint={
                <>
                  {saved.has(item.id) && 'A key is saved. Leave this empty to keep it. '}
                  {item.keyUrl && (
                    <a href={item.keyUrl} target="_blank" rel="noreferrer">
                      Get a key ↗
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
          <span>Use the AI’s own web search when the model offers it</span>
        </label>
      </div>
      <div className="stack-8">
        <div>
          <Button onClick={test} busy={busy === 'test'}>
            Test search
          </Button>
        </div>
        {result?.ok && (
          <Notice tone={result.usedBackup ? 'warning' : 'success'}>
            <p>
              {result.usedBackup
                ? `The main engine failed, and ${label(result.engine)} found ${result.count} results instead.`
                : `${label(result.engine)} found ${result.count} results.`}
            </p>
          </Notice>
        )}
        {result && !result.ok && <Notice tone="error">{result.message}</Notice>}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack} later={onLater}>
        <Button variant="primary" onClick={save} busy={busy === 'save'}>
          {inSettings ? 'Save' : 'Save and continue'}
        </Button>
      </StepFooter>
    </div>
  );
}
