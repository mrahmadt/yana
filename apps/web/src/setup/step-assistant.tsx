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
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { AssistantMark, Kite, KitePicker, kiteName } from '../components/kite';
import { Loading, Waiting } from '../components/loading';
import { Dialog } from '../components/overlay';
import { PhotoSheet } from '../components/photo-picker';
import { Button, Field, Notice } from '../components/ui';
import { i18n } from '../i18n';
import { StepFooter, type StepProps } from './footer';

// The suggested names are names, not text. The words come from the interface's language when they show.
const personalityText = (id: Personality, part: 'about' | 'example') =>
  i18n.t(`setup.assistant.personalities.${id}.${part}`);

export const PERSONALITY: Record<Personality, { name: string; about: () => string; example: () => string }> = {
  warm: {
    name: 'Nora',
    about: () => personalityText('warm', 'about'),
    example: () => personalityText('warm', 'example'),
  },
  calm: {
    name: 'Adam',
    about: () => personalityText('calm', 'about'),
    example: () => personalityText('calm', 'example'),
  },
  playful: {
    name: 'Lina',
    about: () => personalityText('playful', 'about'),
    example: () => personalityText('playful', 'example'),
  },
  direct: {
    name: 'Omar',
    about: () => personalityText('direct', 'about'),
    example: () => personalityText('direct', 'example'),
  },
  thoughtful: {
    name: 'Maya',
    about: () => personalityText('thoughtful', 'about'),
    example: () => personalityText('thoughtful', 'example'),
  },
};

// The starting points offered for the instructions; their words are under setup.assistant.starters.
const STARTERS = ['week', 'inbox', 'study', 'family', 'bills', 'trips'] as const;

type Saved = FirstAssistant & { id: string };

export function AssistantStep({ onNext, onBack, onLater }: StepProps) {
  const { t } = useTranslation();
  const saved = useQuery({
    queryKey: ['setup', 'assistant'],
    queryFn: () => api<{ assistant: Saved | null }>('GET', '/api/setup/assistant'),
  });
  const defaults = useQuery({
    queryKey: ['ai', 'defaults'],
    queryFn: () => api<AiDefaultsView>('GET', '/api/ai/defaults'),
  });
  if (saved.isPending || defaults.isPending) return <Loading label={t('setup.assistant.loading')} page />;
  return (
    <MeetForm
      saved={saved.data?.assistant ?? null}
      aiReady={Boolean(defaults.data?.defaults)}
      save={(body) => api('PUT', '/api/setup/assistant', body)}
      intro={t('setup.assistant.intro')}
      submitLabel={saved.data?.assistant ? t('setup.assistant.saveAndContinue') : t('setup.assistant.create')}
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
  const { t } = useTranslation();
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
          <p>{t('setup.assistant.noAi')}</p>
        </Notice>
      )}

      <div className="stack">
        <Field label={t('setup.assistant.instructions')} hint={t('setup.assistant.instructionsHint')}>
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
            <p className="supporting">{t('setup.assistant.startFrom')}</p>
            <div className="row">
              {STARTERS.map((starter) => (
                <button
                  key={starter}
                  type="button"
                  className="chip"
                  onClick={() => {
                    const text = t(`setup.assistant.starters.${starter}.text`);
                    setInstructions(text);
                    void writeAbout(text);
                  }}
                >
                  {t(`setup.assistant.starters.${starter}.label`)}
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
        label={t('setup.assistant.name')}
        hint={typedName === null && name ? t('setup.assistant.nameHint') : undefined}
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
              <span className="label">
                {t('setup.assistant.aboutPreview', { name: name.trim() || t('setup.assistant.thisAssistant') })}
              </span>
              <Button variant="quiet" onClick={() => setTypedAbout(about ?? '')}>
                {t('setup.assistant.edit')}
              </Button>
            </div>
            {aboutBusy ? (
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

      <section className="stack-8" aria-labelledby="identity-title">
        <div className="row spread">
          <h2 id="identity-title">{t('setup.assistant.identity')}</h2>
          <span className="supporting">{t('setup.assistant.optional')}</span>
        </div>
        <div className="identity-rows">
          <div className="identity-row">
            <div className="stack-8">
              <span className="label">{t('setup.assistant.personality')}</span>
              <span className="supporting" id="personality-summary">
                {personality ? PERSONALITY[personality].about() : t('setup.assistant.none')}
              </span>
            </div>
            <Button aria-describedby="personality-summary" onClick={() => setPicker('personality')}>
              {t('setup.assistant.changePersonality')}
            </Button>
          </div>
          <div className="identity-row">
            <div className="row">
              {kite && <Kite kite={kite} size="small" />}
              <div className="stack-8">
                <span className="label">{t('setup.assistant.kite')}</span>
                <span className="supporting" id="kite-summary">
                  {kiteName(kite)}
                </span>
              </div>
            </div>
            <Button aria-describedby="kite-summary" onClick={() => setPicker('kite')}>
              {kite ? t('setup.assistant.changeKite') : t('setup.assistant.chooseKite')}
            </Button>
          </div>
          <div className="identity-row">
            <div className="row">
              {photo && <AssistantMark assistant={{ id: '', kite: kite ?? '', photo, newest: null }} size="small" />}
              <div className="stack-8">
                <span className="label">{t('setup.assistant.photo')}</span>
                <span className="supporting" id="photo-summary">
                  {photo ? t('setup.assistant.photoShown') : t('setup.assistant.noPhoto')}
                </span>
              </div>
            </div>
            <Button aria-describedby="photo-summary" onClick={() => setPhotoSheet(true)}>
              {photo ? t('setup.assistant.changePhoto') : t('setup.assistant.addPhoto')}
            </Button>
          </div>
        </div>
        {kite === null && <p className="supporting">{t('setup.assistant.kiteLater')}</p>}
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
        title={t('setup.assistant.photoTitle')}
      />
      <Dialog open={picker === 'kite'} title={t('setup.assistant.kiteTitle')} onClose={() => setPicker(null)}>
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
  const { t } = useTranslation();
  return (
    <Dialog open={open} title={t('setup.assistant.personalityTitle')} onClose={onClose}>
      <p className="supporting">{t('setup.assistant.personalityIntro')}</p>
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
              <span className="label">{id ? PERSONALITY[id].about() : t('setup.assistant.none')}</span>
              <span className="supporting">{id ? PERSONALITY[id].example() : t('setup.assistant.noPersonality')}</span>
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
      setError(errorText(cause) || t('setup.assistant.help.failed'));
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
          <span className="label">{t('setup.assistant.help.rewrote', { count: items.length })}</span>
          <Button
            variant="quiet"
            onClick={() => {
              onText(before);
              setBefore(null);
              setItems([]);
            }}
          >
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
                  onText(addLine(textRef.current, item.idea.line));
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
          <Button
            variant="quiet"
            onClick={() => {
              onText(before);
              setBefore(null);
            }}
          >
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
