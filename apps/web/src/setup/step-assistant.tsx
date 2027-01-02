import {
  type AiDefaultsView,
  type AssistantDraft,
  type AssistantView,
  defaultKite,
  type FirstAssistant,
  type Personality,
  type PluginSuggestion,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, GraduationCap, Mail, Plane, ReceiptText, Users } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { freeKite, LookChoice, PersonalityChoice } from '../components/assistant-look';
import { AssistantMark } from '../components/kite';
import { Loading, Waiting } from '../components/loading';
import { Button, Field, Notice } from '../components/ui';
import { ChooseSuggested, SetUpSuggested } from '../plugins/suggested';
import { StepFooter, type StepProps } from './footer';

// The suggested names are names, not text.
const SUGGESTED_NAMES: Record<Personality, string> = {
  warm: 'Felix',
  calm: 'Adam',
  playful: 'Lina',
  direct: 'Omar',
  thoughtful: 'Maya',
};

// The starting points offered for the instructions; their words are under setup.assistant.starters.
const STARTERS = [
  { id: 'week', Icon: CalendarDays },
  { id: 'inbox', Icon: Mail },
  { id: 'study', Icon: GraduationCap },
  { id: 'family', Icon: Users },
  { id: 'bills', Icon: ReceiptText },
  { id: 'trips', Icon: Plane },
] as const;

type Saved = FirstAssistant & { id: string };

export const useFirstAssistant = (enabled = true) =>
  useQuery({
    queryKey: ['setup', 'assistant'],
    queryFn: () => api<{ assistant: Saved | null }>('GET', '/api/setup/assistant'),
    enabled,
  });

export function AssistantStep({ onNext, onBack, onLater }: StepProps) {
  const { t } = useTranslation();
  const saved = useFirstAssistant();
  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  // What to set up for the assistant once it is saved.
  const [setUp, setSetUp] = useState<{ chosen: PluginSuggestion[]; assistant: Saved }>();
  if (setUp)
    return (
      <SetUpSuggested
        {...setUp}
        doneLabel={t('plugins.suggested.continue')}
        heading={(title, intro) => (
          <div className="stack-8">
            <h2>{title}</h2>
            <p className="supporting">{intro}</p>
          </div>
        )}
        onDone={onNext}
      />
    );
  if (saved.isPending || defaults.isPending) return <Loading label={t('setup.assistant.loading')} page />;
  return (
    <MeetForm
      saved={saved.data?.assistant ?? null}
      aiReady={Boolean(defaults.data?.defaults)}
      save={(body) => api('PUT', '/api/setup/assistant', body)}
      intro={t('setup.assistant.intro')}
      submitLabel={saved.data?.assistant ? t('setup.assistant.saveAndContinue') : t('setup.assistant.create')}
      onNext={async (chosen) => {
        const assistant =
          chosen.length > 0 ? (await api<{ assistant: Saved | null }>('GET', '/api/setup/assistant')).assistant : null;
        if (assistant) setSetUp({ chosen, assistant });
        else onNext();
      }}
      onBack={onBack}
      onLater={onLater}
    />
  );
}

// Meeting a new assistant: a start to pick and what it helps with, and beside them the assistant as it takes shape.
// `others`: the space's assistants, when it is made in the app and not in the first-time setup. Then no name is
// suggested, so that it does not take the name of one the space has, and Create is with the assistant itself.
// `onNext` gets the suggested plugins that the person chose, to set up now that the assistant is there.
export function MeetForm({
  saved,
  aiReady,
  save,
  intro,
  submitLabel,
  others,
  onNext,
  onBack,
  onLater,
}: Omit<StepProps, 'onNext'> & {
  onNext: (chosen: PluginSuggestion[]) => void | Promise<void>;
  saved: Saved | null;
  aiReady: boolean;
  save: (body: FirstAssistant) => Promise<unknown>;
  intro?: string;
  submitLabel?: string;
  others?: AssistantView[];
}) {
  const { t } = useTranslation();
  const [instructions, setInstructions] = useState(saved?.instructions ?? '');
  // The start that was picked last, until the person types; and how many were, so that each begins its help again.
  const [starter, setStarter] = useState<string | null>(null);
  const [starts, setStarts] = useState(0);
  // The person's own text that a start took the place of.
  const [replaced, setReplaced] = useState<string | null>(null);
  const [personality, setPersonality] = useState<Personality | null>(saved ? saved.personality : 'warm');
  const [automatic] = useState(() =>
    saved ? defaultKite(saved.id) : freeKite((others ?? []).map((assistant) => assistant.kite)),
  );
  const [look, setLook] = useState({ kite: saved?.kite ?? automatic, photo: saved?.photo ?? null });
  // What the person typed as the name, or null while the field holds the personality's name.
  const [typedName, setTypedName] = useState<string | null>(saved?.name ?? null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [nameMissing, setNameMissing] = useState(false);
  // What the person typed as the About, or null while it follows the AI's.
  const [typedAbout, setTypedAbout] = useState<string | null>(saved?.about || null);
  const [aiAbout, setAiAbout] = useState<{ for: string; about: string } | null>(null);
  // The About being written, and the text it is for.
  const writing = useRef<{ for: string; about: Promise<string | null> } | null>(null);
  const [aboutBusy, setAboutBusy] = useState<string | null>(null);
  // Plugins that fit the text, which come with its About; and those the person chose.
  const [suggested, setSuggested] = useState<PluginSuggestion[]>([]);
  const [chosen, setChosen] = useState<PluginSuggestion[]>([]);
  // The text whose plugins were last asked for alone.
  const askedFor = useRef('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = typedName ?? (!others && personality ? SUGGESTED_NAMES[personality] : '');
  // An About written for another text is not this assistant's.
  const about = typedAbout ?? (aiAbout?.for === instructions.trim() ? aiAbout.about : null);

  // The AI writes the About for the answer once the person leaves the field or picks a start, and at Create if it is
  // still missing. Null: it could not.
  const writeAbout = (text = instructions): Promise<string | null> => {
    const goal = text.trim();
    if (!aiReady || !goal) return Promise.resolve(null);
    if (typedAbout !== null) {
      // The person wrote the About: only the plugins are asked for.
      if (askedFor.current !== goal) {
        askedFor.current = goal;
        void api<AssistantDraft>('POST', '/api/assistants/draft', { mode: 'plugins', goal, assistantId: saved?.id })
          .then((draft) => {
            if (askedFor.current === goal) setSuggested(draft.plugins);
          })
          .catch(() => {});
      }
      return Promise.resolve(null);
    }
    if (aiAbout?.for === goal) return Promise.resolve(aiAbout.about);
    if (writing.current?.for === goal) return writing.current.about;
    const request = api<AssistantDraft>('POST', '/api/assistants/draft', {
      mode: 'about',
      suggest: true,
      assistantId: saved?.id,
      goal,
      name: name || undefined,
      personality,
    })
      .then((draft) => {
        if (writing.current?.for === goal) {
          setAiAbout({ for: goal, about: draft.about });
          setSuggested(draft.plugins);
        }
        return draft.about;
      })
      .catch(() => null)
      .finally(() => {
        if (writing.current?.for !== goal) return;
        writing.current = null;
        setAboutBusy(null);
      });
    writing.current = { for: goal, about: request };
    setAboutBusy(goal);
    return request;
  };

  const starterText = (id: (typeof STARTERS)[number]['id']) => t(`setup.assistant.starters.${id}.text`);
  const pickStart = (id: (typeof STARTERS)[number]['id']) => {
    const text = starterText(id);
    const own = instructions.trim() !== '' && !STARTERS.some((item) => starterText(item.id) === instructions);
    if (own) setReplaced(instructions);
    setStarter(id);
    setStarts(starts + 1);
    setInstructions(text);
    void writeAbout(text);
  };
  const write = (text: string) => {
    setInstructions(text);
    setStarter(null);
    setReplaced(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setNameMissing(true);
      nameInput.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await save({
        name: name.trim(),
        personality,
        ...look,
        instructions: instructions.trim(),
        about: (about ?? (await writeAbout()) ?? '').trim(),
      });
      await onNext(chosen);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="meet stack-24" onSubmit={submit} noValidate>
      {intro && <p className="supporting">{intro}</p>}
      {!aiReady && (
        <Notice>
          <p>{t('setup.assistant.noAi')}</p>
        </Notice>
      )}
      <div className="meet-columns">
        <div className="stack-24">
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('setup.assistant.startFrom')}</legend>
            <div className="start-cards">
              {STARTERS.map(({ id, Icon }) => (
                <button
                  key={id}
                  type="button"
                  className="start-card"
                  aria-pressed={starter === id}
                  onClick={() => pickStart(id)}
                >
                  <span className="card-icon">
                    <Icon size={18} aria-hidden="true" />
                  </span>
                  <span className="label">{t(`setup.assistant.starters.${id}.label`)}</span>
                  <span className="supporting">{t(`setup.assistant.starters.${id}.about`)}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="stack">
            <Field label={t('setup.assistant.instructions')} hint={t('setup.assistant.instructionsHint')}>
              {(props) => (
                <textarea
                  {...props}
                  className="textarea"
                  rows={instructions.includes('\n') ? 8 : 4}
                  maxLength={20000}
                  value={instructions}
                  onChange={(event) => write(event.target.value)}
                  onBlur={() => void writeAbout()}
                />
              )}
            </Field>
            {replaced !== null && (
              <div className="row" role="status">
                <span className="supporting">{t('setup.assistant.putBack')}</span>
                <Button
                  variant="tonal"
                  onClick={() => {
                    write(replaced);
                    setStarts(starts + 1);
                    void writeAbout(replaced);
                  }}
                >
                  {t('setup.assistant.putBackAction')}
                </Button>
              </div>
            )}
            {instructions.trim() !== '' && aiReady && (
              <WritingHelp
                key={starts}
                text={instructions}
                name={name}
                personality={personality}
                onText={setInstructions}
                assistantId={saved?.id}
                onAbout={(value, written) => {
                  // An About still being written is for the words before.
                  writing.current = null;
                  setAboutBusy(null);
                  setAiAbout({ for: written, about: value });
                }}
                onPlugins={(plugins, written) => {
                  askedFor.current = written;
                  setSuggested(plugins);
                }}
                onSettled={(settled) => void writeAbout(settled)}
              />
            )}
          </div>

          {instructions.trim() !== '' && (
            <ChooseSuggested suggestions={suggested} chosen={chosen} onChange={setChosen} />
          )}

          {instructions.trim() !== '' &&
            (typedAbout === null ? (
              <div className="about-preview stack-8">
                <div className="row spread">
                  <span className="label">
                    {t('setup.assistant.aboutPreview', { name: name.trim() || t('setup.assistant.thisAssistant') })}
                  </span>
                  <Button variant="quiet" onClick={() => setTypedAbout(about ?? '')}>
                    {t('setup.assistant.edit')}
                  </Button>
                </div>
                {aboutBusy === instructions.trim() ? (
                  <Waiting label={t('setup.assistant.writing')} />
                ) : (
                  <p>{about ?? (aiReady ? t('setup.assistant.aboutLater') : '')}</p>
                )}
                <p className="supporting">{t('setup.assistant.aboutHint')}</p>
              </div>
            ) : (
              <Field label={t('setup.assistant.about')} hint={t('setup.assistant.aboutHint')}>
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
        </div>

        <section className="meet-preview stack" aria-label={t('setup.assistant.preview')}>
          <AssistantMark assistant={{ id: '', ...look, newest: null }} size="large" />
          <Field
            label={t('setup.assistant.name')}
            hint={!others && typedName === null && name ? t('setup.assistant.nameHint') : undefined}
            error={nameMissing && !name.trim() ? t('setup.assistant.nameMissing') : undefined}
          >
            {(props) => (
              <input
                {...props}
                ref={nameInput}
                className="input"
                maxLength={80}
                value={name}
                onChange={(event) => setTypedName(event.target.value)}
              />
            )}
          </Field>
          <PersonalityChoice
            value={personality}
            onChange={(id) => {
              setPersonality(id);
              if (typedName?.trim() === '') setTypedName(null);
            }}
          />
          <LookChoice {...look} automatic={automatic} photoTitle={t('setup.assistant.photoTitle')} onChange={setLook} />
          {others && (
            <>
              {error && <Notice tone="error">{error}</Notice>}
              <Button type="submit" variant="primary" busy={busy}>
                {name.trim() ? t('setup.assistant.createNamed', { name: name.trim() }) : t('setup.assistant.create')}
              </Button>
              <Button variant="quiet" onClick={onBack}>
                {t('common.cancel')}
              </Button>
            </>
          )}
        </section>
      </div>
      {!others && (
        <>
          {error && <Notice tone="error">{error}</Notice>}
          <StepFooter onBack={onBack} later={onLater}>
            <Button type="submit" variant="primary" busy={busy}>
              {submitLabel}
            </Button>
          </StepFooter>
        </>
      )}
    </form>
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
  assistantId,
  onText,
  onAbout,
  onPlugins,
  onSettled,
  improving = false,
}: {
  text: string;
  name: string;
  personality: Personality | null;
  // Once the assistant is made: it is not offered a plugin that it has.
  assistantId?: string;
  onText: (text: string) => void;
  onAbout: (about: string, instructions: string) => void;
  // The plugins that fit the instructions as they were written.
  onPlugins: (plugins: PluginSuggestion[], instructions: string) => void;
  // The instructions after the last question, idea or tip, or after Undo: the About may be for other words by then.
  onSettled?: (instructions: string) => void;
  // true: the text is already the assistant's instructions, so the button offers to improve them from the start.
  improving?: boolean;
}) {
  const { t } = useTranslation();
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
  // False once another start took the place of the text that this help is for.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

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
        suggest: true,
        assistantId,
        goal: text.trim(),
        name: name || undefined,
        personality,
      });
      if (!here.current) return;
      setBefore(text);
      onText(draft.instructions);
      onAbout(draft.about, draft.instructions.trim());
      onPlugins(draft.plugins, draft.instructions.trim());
      setItems([
        ...draft.questions.map((question) => ({ kind: 'question' as const, question })),
        ...draft.ideas.map((idea) => ({ kind: 'idea' as const, idea })),
        ...draft.tips.map((tip) => ({ kind: 'tip' as const, tip })),
      ]);
      setStep(0);
    } catch (cause) {
      setError(errorText(cause) || t('setup.assistant.help.failed'));
    } finally {
      setBusy(false);
    }
  };

  const change = (changed: string) => {
    textRef.current = changed;
    onText(changed);
  };
  const next = () => {
    setStep(step + 1);
    if (step === items.length - 1) onSettled?.(textRef.current);
  };
  const undo = (original: string) => {
    change(original);
    setBefore(null);
    setItems([]);
    onSettled?.(original);
  };
  const answer = () => {
    if (item?.kind !== 'question') return;
    const { options, suggested } = item.question;
    const current = textRef.current;
    const old = suggested >= 0 ? options[suggested]?.line : undefined;
    const line = choice === options.length ? own.trim() : options[choice]?.line;
    if (line && line !== old)
      change(old && current.includes(old) ? current.replace(old, line) : addLine(current, line));
    next();
  };

  if (before !== null && step < items.length && item) {
    return (
      <div className="help-card stack">
        <div className="row spread">
          <span className="label">{t('setup.assistant.help.rewrote', { count: items.length })}</span>
          <Button variant="quiet" onClick={() => undo(before)}>
            {t('setup.assistant.help.undo')}
          </Button>
        </div>
        <span className="supporting">
          {t('setup.assistant.help.progress', {
            kind:
              item.kind === 'question'
                ? t('setup.assistant.help.question')
                : item.kind === 'idea'
                  ? t('setup.assistant.help.idea')
                  : t('setup.assistant.help.tip'),
            step: step + 1,
            total: items.length,
          })}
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
                  {index === item.question.suggested && (
                    <span className="supporting">{t('setup.assistant.help.suggested')}</span>
                  )}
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
              <span>{t('setup.assistant.help.somethingElse')}</span>
            </label>
            {choice === item.question.options.length && (
              <Field label={t('setup.assistant.help.ownWords')}>
                {(props) => (
                  <input {...props} className="input" value={own} onChange={(event) => setOwn(event.target.value)} />
                )}
              </Field>
            )}
            <p className="supporting">{t('setup.assistant.help.answerChanges')}</p>
            <div className="row">
              <Button variant="primary" onClick={answer}>
                {step === items.length - 1 ? t('setup.assistant.help.done') : t('setup.assistant.help.next')}
              </Button>
              <Button variant="quiet" onClick={next}>
                {t('setup.assistant.help.skip')}
              </Button>
            </div>
          </fieldset>
        )}
        {item.kind === 'idea' && (
          <div className="stack-8">
            <p className="label">{t('setup.assistant.help.ideaQuestion')}</p>
            <p>{item.idea.label}</p>
            <p className="supporting">{t('setup.assistant.help.ideaHint')}</p>
            <div className="row">
              <Button
                variant="primary"
                onClick={() => {
                  change(addLine(textRef.current, item.idea.line));
                  next();
                }}
              >
                {t('setup.assistant.help.addIt')}
              </Button>
              <Button variant="quiet" onClick={next}>
                {t('setup.assistant.help.noThanks')}
              </Button>
            </div>
          </div>
        )}
        {item.kind === 'tip' && (
          <div className="stack-8">
            <p>{item.tip.text}</p>
            <p className="supporting">
              {item.tip.fix.label ? t('setup.assistant.help.tipWithFix') : t('setup.assistant.help.tipNote')}
            </p>
            <div className="row">
              {item.tip.fix.label && (
                <Button
                  onClick={() => {
                    const { line, replaces } = item.tip.fix;
                    const current = textRef.current;
                    change(
                      replaces && current.includes(replaces) ? current.replace(replaces, line) : addLine(current, line),
                    );
                    next();
                  }}
                >
                  {item.tip.fix.label}
                </Button>
              )}
              <Button variant="primary" onClick={next}>
                {step === items.length - 1 ? t('setup.assistant.help.done') : t('setup.assistant.help.next')}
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
          <span className="supporting">{t('setup.assistant.help.rewritten')}</span>
          <Button variant="quiet" onClick={() => undo(before)}>
            {t('setup.assistant.help.undo')}
          </Button>
        </div>
      )}
      <div>
        <Button variant="tonal" busy={busy} onClick={write}>
          {before === null && !improving ? t('setup.assistant.help.write') : t('setup.assistant.help.improve')}
        </Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
