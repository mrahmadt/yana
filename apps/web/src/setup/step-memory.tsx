import type { AiDefaultsView, MemorySettings, ModelRef } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';
import { ModelFields, ModelSelect, useConnections } from './step-ai';

// Embedding models that work well for memory, first choice first.
const PREFERRED_EMBEDDINGS = ['text-embedding-3-small', 'gemini-embedding-001', 'gemini-embedding-2'];

type Mode = 'off' | 'basic' | 'advanced';

const OFF = {
  id: 'off' as const,
  title: 'Off',
  text: 'Assistants remember nothing between conversations, apart from their instructions and About you.',
};

const MODES: { id: Mode; title: string; text: string }[] = [
  {
    id: 'basic',
    title: 'Basic',
    text: 'Each assistant keeps short notes about what matters to you. You can read and edit them. Works with any AI.',
  },
  {
    id: 'advanced',
    title: 'Advanced',
    text: 'Assistants remember facts and find them by meaning. Needs a memory model and an embedding model.',
  },
];

export function MemoryStep({ onNext, onBack, onLater, inSettings }: StepProps) {
  const queryClient = useQueryClient();
  const connections = useConnections();
  const saved = useQuery({
    queryKey: ['settings', 'memory'],
    queryFn: () => api<{ memory: MemorySettings | null }>('GET', '/api/settings/memory'),
  });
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
    const offers = connections.data.flatMap((connection) =>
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

  const list = connections.data ?? [];
  const hasEmbeddings = list.some((connection) => connection.embeddingModels.length > 0);
  const ready = mode === 'basic' || mode === 'off' || (mode === 'advanced' && memoryModel && embeddingModel);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'advanced' ? { mode, memoryModel, embeddingModel } : { mode };
      await api('PUT', '/api/settings/memory', body);
      // Whether the assistants' Memory pages show follows the mode.
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (saved.isPending || connections.isPending || defaults.isPending)
    return <Loading label="Loading memory settings…" page />;

  return (
    <div className="stack-24">
      <p className="supporting">How assistants remember what matters across conversations. You can change it later.</p>
      <fieldset className="plain-fieldset stack-8">
        <legend className="visually-hidden">Memory</legend>
        {(inSettings ? [...MODES, OFF] : MODES).map((item) => (
          <label key={item.id} className="choice">
            <input type="radio" name="memory" checked={mode === item.id} onChange={() => setMode(item.id)} />
            <span className="stack-8">
              <span className="label">{item.title}</span>
              <span className="supporting">{item.text}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {mode === 'advanced' &&
        (list.length === 0 ? (
          <Notice tone="warning">Connect an AI first. Advanced memory uses models from your AI connections.</Notice>
        ) : (
          <div className="stack">
            <ModelFields
              label="Memory model"
              hint="Picks out the facts worth keeping. A small, fast model is enough."
              empty="Choose a model"
              connections={list}
              value={memoryModel}
              onChange={setMemoryModel}
            />
            {hasEmbeddings ? (
              <Field label="Embedding model" hint="Finds remembered facts by meaning. Tested when you save.">
                {(props) => (
                  <ModelSelect
                    {...props}
                    connections={list}
                    list="embeddingModels"
                    value={embeddingModel}
                    empty="Choose a model"
                    onChange={setEmbeddingModel}
                  />
                )}
              </Field>
            ) : (
              <Notice tone="warning">
                None of your AI connections offers an embedding model. Add a connection that does, such as OpenAI or
                Google, or choose Basic.
              </Notice>
            )}
          </div>
        ))}

      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack} later={onLater}>
        <Button variant="primary" onClick={save} busy={busy} disabled={!ready}>
          {mode === 'basic'
            ? inSettings
              ? 'Save'
              : 'Save and continue'
            : inSettings
              ? 'Test and save'
              : 'Test and continue'}
        </Button>
      </StepFooter>
    </div>
  );
}
