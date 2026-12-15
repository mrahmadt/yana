import { type FirstAssistant, PERSONALITIES, type Personality } from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { Button, Field, Loading, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

const PERSONALITY_TEXT: Record<Personality, string> = {
  warm: 'Warm: friendly and encouraging',
  calm: 'Calm: steady and reassuring',
  playful: 'Playful: light and good-humoured',
  direct: 'Direct: brief and to the point',
  thoughtful: 'Thoughtful: careful and considered',
};

export function AssistantStep({ onNext, onBack, onLater }: StepProps) {
  const saved = useQuery({
    queryKey: ['setup', 'assistant'],
    queryFn: () => api<{ assistant: FirstAssistant | null }>('GET', '/api/setup/assistant'),
  });
  const [name, setName] = useState('');
  const [personality, setPersonality] = useState<Personality | ''>('warm');
  const [about, setAbout] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const assistant = saved.data?.assistant;
    if (!assistant) return;
    setName(assistant.name);
    setPersonality(assistant.personality ?? '');
    setAbout(assistant.about);
  }, [saved.data]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/setup/assistant', {
        name: name.trim(),
        personality: personality || null,
        about: about.trim(),
      });
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (saved.isPending) return <Loading />;

  return (
    <form className="stack-24" onSubmit={submit} noValidate>
      <p className="supporting">
        Your first assistant is the main assistant of your space, Personal. It helps with anything, and later it hands
        work to other assistants you add there.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="stack">
        <Field label="Name">
          {(props) => (
            <input
              {...props}
              className="input"
              maxLength={60}
              placeholder="For example, Sam"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Personality">
          {(props) => (
            <select
              {...props}
              className="select"
              value={personality}
              onChange={(event) => setPersonality(event.target.value as Personality | '')}
            >
              {PERSONALITIES.map((item) => (
                <option key={item} value={item}>
                  {PERSONALITY_TEXT[item]}
                </option>
              ))}
              <option value="">None</option>
            </select>
          )}
        </Field>
        <Field
          label="What would you like help with?"
          hint="For example: plan my week, keep track of bills, research trips."
        >
          {(props) => (
            <textarea
              {...props}
              className="textarea"
              rows={4}
              maxLength={2000}
              value={about}
              onChange={(event) => setAbout(event.target.value)}
            />
          )}
        </Field>
      </div>
      <StepFooter onBack={onBack} later={onLater}>
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
          {saved.data?.assistant ? 'Save and continue' : 'Create assistant'}
        </Button>
      </StepFooter>
    </form>
  );
}
