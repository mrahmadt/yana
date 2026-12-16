import {
  type AiDefaultsView,
  type AssistantDraft,
  type FirstAssistant,
  PERSONALITIES,
  type Personality,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api';
import { AssistantMark, Kite, KitePicker, kiteName } from '../components/kite';
import { Loading, Waiting } from '../components/loading';
import { Dialog } from '../components/overlay';
import { PhotoSheet } from '../components/photo-picker';
import { Button, Field, Notice } from '../components/ui';
import { StepFooter, type StepProps } from './footer';

export const PERSONALITY: Record<Personality, { name: string; about: string; example: string }> = {
  warm: {
    name: 'Nora',
    about: 'Warm and encouraging',
    example: '“Two bills to keep track of this week: internet on Tuesday and electricity on Friday. You’ve got this.”',
  },
  calm: {
    name: 'Adam',
    about: 'Calm and precise',
    example: '“Two bills are due this week: internet on Tuesday and electricity on Friday.”',
  },
  playful: {
    name: 'Lina',
    about: 'Playful and curious',
    example: '“Two bills in the lineup: internet on Tuesday, electricity on Friday. Want to tackle the first one?”',
  },
  direct: {
    name: 'Omar',
    about: 'Straight to the point',
    example: '“Pay internet by Tuesday and electricity by Friday.”',
  },
  thoughtful: {
    name: 'Maya',
    about: 'Thoughtful and patient',
    example: '“Let’s start with the internet bill on Tuesday. After that, the next one is electricity on Friday.”',
  },
};

const STARTERS = [
  {
    label: 'Plan my week',
    text: 'Help me plan my week: keep track of what is coming up, suggest when to do things and remind me before they are due.',
  },
  {
    label: 'Handle my inbox',
    text: 'Help me keep my email under control: sort what matters, draft replies for me to check and remind me about anything I still need to answer.',
  },
  {
    label: 'Help me study',
    text: 'Help me study: explain things simply, quiz me on what I am learning and keep me on track for my exams.',
  },
  {
    label: 'Run family life',
    text: 'Help me run family life: school dates, appointments, shopping lists and who needs to be where.',
  },
  {
    label: 'Keep on top of bills',
    text: 'Help me keep on top of bills and spending, and remind me before payments are due.',
  },
  {
    label: 'Plan trips',
    text: 'Help me plan trips: find options, compare prices and keep all the details in one place.',
  },
];

type Saved = FirstAssistant & { id: string };

export function AssistantStep({ onNext, onBack, onLater }: StepProps) {
  const saved = useQuery({
    queryKey: ['setup', 'assistant'],
    queryFn: () => api<{ assistant: Saved | null }>('GET', '/api/setup/assistant'),
  });
  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  if (saved.isPending || defaults.isPending) return <Loading label="Loading your assistant…" page />;
  return (
    <MeetForm
      saved={saved.data?.assistant ?? null}
      aiReady={Boolean(defaults.data?.defaults)}
      save={(body) => api('PUT', '/api/setup/assistant', body)}
      intro="Your first assistant is the main assistant of your space, Personal. It helps with anything, and later it hands work to other assistants you add there."
      submitLabel={saved.data?.assistant ? 'Save and continue' : 'Create assistant'}
      onNext={onNext}
      onBack={onBack}
      onLater={onLater}
    />
  );
}

export function MeetForm({
  saved,
  aiReady,
  save,
  intro,
  submitLabel,
  suggestName = true,
  onNext,
  onBack,
  onLater,
}: StepProps & {
  saved: Saved | null;
  aiReady: boolean;
  save: (body: FirstAssistant) => Promise<unknown>;
  intro: string;
  submitLabel: string;
  // false: the name starts empty, so a new assistant does not take the name of one the space already has.
  suggestName?: boolean;
}) {
  const [instructions, setInstructions] = useState(saved?.instructions ?? '');
  const [personality, setPersonality] = useState<Personality | null>(saved ? saved.personality : 'warm');
  const [kite, setKite] = useState<string | null>(saved?.kite ?? null);
  const [photo, setPhoto] = useState<string | null>(saved?.photo ?? null);
  const [photoSheet, setPhotoSheet] = useState(false);
  // What the person typed as the name, or null while the field holds the personality's name.
  const [typedName, setTypedName] = useState<string | null>(saved?.name ?? null);
  // What the person typed as the About, or null while it follows the AI's.
  const [typedAbout, setTypedAbout] = useState<string | null>(saved?.about || null);
  const [aiAbout, setAiAbout] = useState<{ for: string; about: string } | null>(null);
  const [aboutBusy, setAboutBusy] = useState(false);
  const [picker, setPicker] = useState<'personality' | 'kite' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = typedName ?? (suggestName && personality ? PERSONALITY[personality].name : '');
  const about = typedAbout ?? aiAbout?.about ?? null;

  // The AI writes the About for the answer once the person leaves the field.
  const writeAbout = async (text = instructions) => {
    const goal = text.trim();
    if (!aiReady || typedAbout !== null || !goal || aiAbout?.for === goal) return;
    setAboutBusy(true);
    try {
      const draft = await api<AssistantDraft>('POST', '/api/assistants/draft', {
        mode: 'about',
        goal,
        name: name || undefined,
        personality,
      });
      setAiAbout({ for: goal, about: draft.about });
    } catch {
      // The About is written again at Create.
    } finally {
      setAboutBusy(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save({
        name: name.trim(),
        personality,
        kite,
        photo,
        instructions: instructions.trim(),
        about: (about ?? '').trim(),
      });
      onNext();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack-24" onSubmit={submit} noValidate>
      <p className="supporting">{intro}</p>
      {!aiReady && (
        <Notice>
          <p>Writing help needs an AI connection. You can still create your assistant now and connect an AI later.</p>
        </Notice>
      )}

      <div className="stack">
        <Field
          label="What should this assistant help you with?"
          hint="For example, planning your week and writing emails. You can change these instructions later."
        >
          {(props) => (
            <textarea
              {...props}
              className="textarea"
              rows={instructions.includes('\n') ? 8 : 3}
              maxLength={20000}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              onBlur={() => writeAbout()}
            />
          )}
        </Field>
        {instructions.trim() === '' ? (
          <div className="stack-8">
            <p className="supporting">Or start from one of these</p>
            <div className="row">
              {STARTERS.map((starter) => (
                <button
                  key={starter.label}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setInstructions(starter.text);
                    void writeAbout(starter.text);
                  }}
                >
                  {starter.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          aiReady && (
            <WritingHelp
              text={instructions}
              name={name}
              personality={personality}
              onText={setInstructions}
              onAbout={(value, written) => setAiAbout({ for: written, about: value })}
            />
          )
        )}
      </div>

      <Field
        label="Name"
        hint={typedName === null && name ? 'Suggested for the personality. Type your own if you like.' : undefined}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            maxLength={80}
            value={name}
            onChange={(event) => setTypedName(event.target.value)}
          />
        )}
      </Field>

      {instructions.trim() !== '' &&
        (typedAbout === null ? (
          <div className="about-preview stack-8">
            <div className="row spread">
              <span className="label">How your other assistants will see {name.trim() || 'this assistant'}</span>
              <Button variant="quiet" onClick={() => setTypedAbout(about ?? '')}>
                Edit
              </Button>
            </div>
            {aboutBusy ? (
              <Waiting label="Writing…" />
            ) : (
              <p>{about ?? (aiReady ? 'Written by the AI when you leave the answer above.' : '')}</p>
            )}
            <p className="supporting">Your other assistants read this to choose who helps.</p>
          </div>
        ) : (
          <Field label="About" hint="Your other assistants read this to choose who helps.">
            {(props) => (
              <textarea
                {...props}
                className="textarea"
                rows={3}
                maxLength={1000}
                value={typedAbout}
                onChange={(event) => setTypedAbout(event.target.value)}
              />
            )}
          </Field>
        ))}

      <section className="stack-8" aria-labelledby="identity-title">
        <div className="row spread">
          <h2 id="identity-title">Personality and look</h2>
          <span className="supporting">Optional</span>
        </div>
        <div className="identity-rows">
          <div className="identity-row">
            <div className="stack-8">
              <span className="label">Personality</span>
              <span className="supporting" id="personality-summary">
                {personality ? PERSONALITY[personality].about : 'None'}
              </span>
            </div>
            <Button aria-describedby="personality-summary" onClick={() => setPicker('personality')}>
              Change personality
            </Button>
          </div>
          <div className="identity-row">
            <div className="row">
              {kite && <Kite kite={kite} size="small" />}
              <div className="stack-8">
                <span className="label">Kite</span>
                <span className="supporting" id="kite-summary">
                  {kiteName(kite)}
                </span>
              </div>
            </div>
            <Button aria-describedby="kite-summary" onClick={() => setPicker('kite')}>
              {kite ? 'Change kite' : 'Choose kite'}
            </Button>
          </div>
          <div className="identity-row">
            <div className="row">
              {photo && <AssistantMark assistant={{ id: '', kite: kite ?? '', photo, newest: null }} size="small" />}
              <div className="stack-8">
                <span className="label">Photo</span>
                <span className="supporting" id="photo-summary">
                  {photo ? 'Shown instead of the kite' : 'None: the kite shows'}
                </span>
              </div>
            </div>
            <Button aria-describedby="photo-summary" onClick={() => setPhotoSheet(true)}>
              {photo ? 'Change photo' : 'Add a photo'}
            </Button>
          </div>
        </div>
        {kite === null && <p className="supporting">A kite will be chosen when you create your assistant.</p>}
      </section>

      <PersonalityDialog
        open={picker === 'personality'}
        value={personality}
        onClose={() => setPicker(null)}
        onPick={(id) => {
          setPersonality(id);
          if (typedName?.trim() === '') setTypedName(null);
          setPicker(null);
        }}
      />
      <PhotoSheet
        open={photoSheet}
        onClose={() => setPhotoSheet(false)}
        photo={photo}
        onChange={setPhoto}
        title="Assistant photo"
      />
      <Dialog open={picker === 'kite'} title="Choose a kite" onClose={() => setPicker(null)}>
        <KitePicker
          value={kite}
          onPick={(value) => {
            setKite(value);
            setPicker(null);
          }}
        />
      </Dialog>

      {error && <Notice tone="error">{error}</Notice>}
      <StepFooter onBack={onBack} later={onLater}>
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
          {submitLabel}
        </Button>
      </StepFooter>
    </form>
  );
}

// The list of personalities with an example of each, and None.
export function PersonalityDialog({
  open,
  value,
  onPick,
  onClose,
}: {
  open: boolean;
  value: Personality | null;
  onPick: (value: Personality | null) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} title="Choose a personality" onClose={onClose}>
      <p className="supporting">How would it tell you about this week’s bills?</p>
      <div className="stack-8">
        {[...PERSONALITIES, null].map((id) => (
          <button
            key={id ?? 'none'}
            type="button"
            className="pick-option"
            aria-current={id === value || undefined}
            onClick={() => onPick(id)}
          >
            <span className="pick-check">{id === value && <Check size={16} aria-hidden="true" />}</span>
            <span className="stack-8">
              <span className="label">{id ? PERSONALITY[id].about : 'None'}</span>
              <span className="supporting">
                {id ? PERSONALITY[id].example : 'No set personality. It still keeps a warm, honest tone.'}
              </span>
            </span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}

type Item =
  | { kind: 'question'; question: AssistantDraft['questions'][number] }
  | { kind: 'idea'; idea: AssistantDraft['ideas'][number] }
  | { kind: 'tip'; tip: AssistantDraft['tips'][number] };

const addLine = (text: string, line: string) => `${text.trimEnd()}\n${line}`;

// "Help me write this": the AI rewrites the answer, then its questions, ideas and tips come one at a time.
export function WritingHelp({
  text,
  name,
  personality,
  onText,
  onAbout,
  improving = false,
}: {
  text: string;
  name: string;
  personality: Personality | null;
  onText: (text: string) => void;
  onAbout: (about: string, instructions: string) => void;
  // true: the text is already the assistant's instructions, so the button offers to improve them from the start.
  improving?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [step, setStep] = useState(0);
  const [choice, setChoice] = useState(0);
  const [own, setOwn] = useState('');
  const textRef = useRef(text);
  textRef.current = text;
  const item = items[step];

  useEffect(() => {
    if (item?.kind === 'question') setChoice(Math.max(item.question.suggested, 0));
    setOwn('');
  }, [item]);

  const write = async () => {
    setBusy(true);
    setError(null);
    try {
      const draft = await api<AssistantDraft>('POST', '/api/assistants/draft', {
        mode: 'write',
        goal: text.trim(),
        name: name || undefined,
        personality,
      });
      setBefore(text);
      onText(draft.instructions);
      onAbout(draft.about, draft.instructions.trim());
      setItems([
        ...draft.questions.map((question) => ({ kind: 'question' as const, question })),
        ...draft.ideas.map((idea) => ({ kind: 'idea' as const, idea })),
        ...draft.tips.map((tip) => ({ kind: 'tip' as const, tip })),
      ]);
      setStep(0);
    } catch (cause) {
      setError(errorText(cause) || 'Couldn’t write a draft just now. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const next = () => setStep(step + 1);
  const answer = () => {
    if (item?.kind !== 'question') return;
    const { options, suggested } = item.question;
    const current = textRef.current;
    const old = suggested >= 0 ? options[suggested]?.line : undefined;
    const line = choice === options.length ? own.trim() : options[choice]?.line;
    if (line && line !== old)
      onText(old && current.includes(old) ? current.replace(old, line) : addLine(current, line));
    next();
  };

  if (before !== null && step < items.length && item) {
    return (
      <div className="help-card stack">
        <div className="row spread">
          <span className="label">
            {items.length === 1
              ? 'I rewrote your words. One quick thing to check.'
              : `I rewrote your words. ${items.length} quick things to check.`}
          </span>
          <Button
            variant="quiet"
            onClick={() => {
              onText(before);
              setBefore(null);
              setItems([]);
            }}
          >
            Undo
          </Button>
        </div>
        <span className="supporting">
          {item.kind === 'question' ? 'A question' : item.kind === 'idea' ? 'An idea' : 'Good to know'} · {step + 1} of{' '}
          {items.length}
        </span>
        {item.kind === 'question' && (
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{item.question.question}</legend>
            {item.question.options.map((option, index) => (
              <label key={option.label} className="choice">
                <input
                  type="radio"
                  name="draft-question"
                  checked={choice === index}
                  onChange={() => setChoice(index)}
                />
                <span>
                  {option.label}
                  {index === item.question.suggested && <span className="supporting"> · Suggested</span>}
                </span>
              </label>
            ))}
            <label className="choice">
              <input
                type="radio"
                name="draft-question"
                checked={choice === item.question.options.length}
                onChange={() => setChoice(item.question.options.length)}
              />
              <span>Something else…</span>
            </label>
            {choice === item.question.options.length && (
              <Field label="In your own words">
                {(props) => (
                  <input {...props} className="input" value={own} onChange={(event) => setOwn(event.target.value)} />
                )}
              </Field>
            )}
            <p className="supporting">Your answer changes the instructions above.</p>
            <div className="row">
              <Button variant="primary" onClick={answer}>
                {step === items.length - 1 ? 'Done' : 'Next'}
              </Button>
              <Button variant="quiet" onClick={next}>
                Skip
              </Button>
            </div>
          </fieldset>
        )}
        {item.kind === 'idea' && (
          <div className="stack-8">
            <p className="label">Should it also do this?</p>
            <p>{item.idea.label}</p>
            <p className="supporting">Yes adds one line to the instructions above.</p>
            <div className="row">
              <Button
                variant="primary"
                onClick={() => {
                  onText(addLine(textRef.current, item.idea.line));
                  next();
                }}
              >
                Yes, add it
              </Button>
              <Button variant="quiet" onClick={next}>
                No thanks
              </Button>
            </div>
          </div>
        )}
        {item.kind === 'tip' && (
          <div className="stack-8">
            <p>{item.tip.text}</p>
            <p className="supporting">
              {item.tip.fix.label
                ? 'This is a note for you. The button adds one line to the instructions above.'
                : 'This is a note for you. It is not added to the instructions.'}
            </p>
            <div className="row">
              {item.tip.fix.label && (
                <Button
                  onClick={() => {
                    const { line, replaces } = item.tip.fix;
                    const current = textRef.current;
                    onText(
                      replaces && current.includes(replaces) ? current.replace(replaces, line) : addLine(current, line),
                    );
                    next();
                  }}
                >
                  {item.tip.fix.label}
                </Button>
              )}
              <Button variant="primary" onClick={next}>
                {step === items.length - 1 ? 'Done' : 'Next'}
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="stack-8">
      {before !== null && (
        <div className="row spread">
          <span className="supporting">Rewritten from your words. Change anything you like.</span>
          <Button
            variant="quiet"
            onClick={() => {
              onText(before);
              setBefore(null);
            }}
          >
            Undo
          </Button>
        </div>
      )}
      <div>
        <Button variant="tonal" busy={busy} onClick={write}>
          {before === null && !improving ? 'Help me write this' : 'Help me improve this'}
        </Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
