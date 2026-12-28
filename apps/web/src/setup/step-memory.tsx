import type { AiDefaultsView, MemorySettings, ModelRef } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { same } from '../components/same';
import { SaveBar } from '../components/save-bar';
import { Button, Field, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';
import { ModelFields, ModelSelect, useConnections } from './step-ai';

// Embedding models that work well for memory, first choice first.
const PREFERRED_EMBEDDINGS = ['text-embedding-3-small', 'gemini-embedding-001', 'gemini-embedding-2'];

type Mode = 'off' | 'basic' | 'advanced';

// The choices; their words are under setup.memory.modes.
const OFF = 'off' as const;

const MODES: Mode[] = ['basic', 'advanced'];

export function MemoryStep({ onNext, onBack, onLater, inSettings, justSaved = false }: StepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const connections = useConnections();
  const saved = useQuery({
    queryKey: ['settings', 'memory'],
    queryFn: () => api<{ memory: MemorySettings | null }>('GET', '/api/settings/memory'),
  });
  // A choice made here; until then the page shows what is saved, or what is suggested.
  const [touched, setTouched] = useState(false);
  const [mode, setMode] = useState<Mode>('basic');
  const [memoryModel, setMemoryModel] = useState<ModelRef | null>(null);
  const [embeddingModel, setEmbeddingModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  const memory = saved.data?.memory;
  // Nothing saved yet: Advanced is suggested when a connection offers an embedding model.
  useEffect(() => {
    if (memory || !connections.data || !defaults.data) return;
    const offers = connections.data
      .filter((connection) => connection.enabled)
      .flatMap((connection) =>
        connection.embeddingModels.map((model) => ({ connectionId: connection.id, model: model.id })),
      );
    const embedding =
      PREFERRED_EMBEDDINGS.map((id) => offers.find((offer) => offer.model === id)).find(Boolean) ?? offers[0];
    if (!embedding) return;
    setMode('advanced');
    setEmbeddingModel(embedding);
    const chat = defaults.data.defaults;
    setMemoryModel(chat?.backgroundModel ?? chat?.assistantModel ?? null);
  }, [memory, connections.data, defaults.data]);
  useEffect(() => {
    if (!memory) return;
    if (memory.mode === 'off') setMode('off');
    else if (memory.mode === 'advanced') {
      setMode('advanced');
      setMemoryModel(memory.memoryModel);
      setEmbeddingModel(memory.embeddingModel);
    }
  }, [memory]);

  const list = (connections.data ?? []).filter((connection) => connection.enabled);
  const hasEmbeddings = list.some((connection) => connection.embeddingModels.length > 0);
  const ready = mode === 'basic' || mode === 'off' || (mode === 'advanced' && memoryModel && embeddingModel);

  const body = mode === 'advanced' ? { mode, memoryModel, embeddingModel } : { mode };
  const differs = !same(body, memory);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/settings/memory', body);
      // Whether the assistants' Memory pages show follows the mode.
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      await queryClient.invalidateQueries({ queryKey: ['settings', 'memory'] });
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (saved.isPending || connections.isPending || defaults.isPending)
    return <Loading label={t('setup.memory.loading')} page />;

  return (
    <div className="stack-24" onChange={() => setTouched(true)}>
      <p className="supporting">{t(inSettings ? 'setup.memory.intro' : 'setup.memory.explain')}</p>
      <fieldset className="plain-fieldset stack-8">
        <legend className="visually-hidden">{t('setup.memory.legend')}</legend>
        {(inSettings ? [...MODES, OFF] : MODES).map((item) => (
          <label key={item} className="choice">
            <input type="radio" name="memory" checked={mode === item} onChange={() => setMode(item)} />
            <span className="stack-8">
              <span className="label">{t(`setup.memory.modes.${item}.title`)}</span>
              <span className="supporting">{t(`setup.memory.modes.${item}.text`)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {mode === 'advanced' &&
        (list.length === 0 ? (
          <Notice tone="warning">{t('setup.memory.connectFirst')}</Notice>
        ) : (
          <div className="stack">
            <ModelFields
              label={t('setup.memory.memoryModel')}
              hint={t('setup.memory.memoryModelHint')}
              empty={t('setup.memory.chooseModel')}
              connections={list}
              value={memoryModel}
              onChange={setMemoryModel}
            />
            {hasEmbeddings ? (
              <Field label={t('setup.memory.embeddingModel')} hint={t('setup.memory.embeddingModelHint')}>
                {(props) => (
                  <ModelSelect
                    {...props}
                    connections={list}
                    list="embeddingModels"
                    value={embeddingModel}
                    empty={t('setup.memory.chooseModel')}
                    onChange={setEmbeddingModel}
                  />
                )}
              </Field>
            ) : (
              <Notice tone="warning">{t('setup.memory.noEmbeddings')}</Notice>
            )}
          </div>
        ))}

      {inSettings ? (
        <SaveBar
          dirty={touched && differs}
          saved={justSaved}
          busy={busy}
          error={error}
          disabled={!differs || !ready}
          label={mode === 'advanced' ? t('setup.memory.testAndSave') : undefined}
          onSave={save}
        />
      ) : (
        <>
          {error && <Notice tone="error">{error}</Notice>}
          <StepFooter onBack={onBack} later={onLater}>
            <Button variant="primary" onClick={save} busy={busy} disabled={!ready}>
              {mode === 'basic' ? t('setup.memory.saveAndContinue') : t('setup.memory.testAndContinue')}
            </Button>
          </StepFooter>
        </>
      )}
    </div>
  );
}
