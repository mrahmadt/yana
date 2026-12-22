import {
  type AnswerValue,
  type QuestionField,
  questionProblems,
  type ServerQuestion,
  type ToolCall,
} from '@app/contracts';
import { ExternalLink, MessageCircleQuestion } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, errorText } from '../api';
import { NO_FILL } from '../app/vault-parts';
import { Button, Field } from '../components/ui';

type Typed = Record<string, string | boolean | string[]>;

// A time as its input shows it: in the person's own zone, without one.
const localTime = (text: string) => {
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) return '';
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function firstOf({ kind, format, initial }: QuestionField): Typed[string] {
  if (kind === 'yesno') return initial === true;
  if (kind === 'choices') return Array.isArray(initial) ? initial : [];
  return format === 'date-time' && typeof initial === 'string' ? localTime(initial) : String(initial ?? '');
}

// What the form holds as the server takes it: numbers as numbers, a local time with its zone, and nothing for a field
// left empty.
export function contentOf(fields: QuestionField[], typed: Typed): Record<string, AnswerValue> {
  return Object.fromEntries(
    fields.flatMap((field): [string, AnswerValue][] => {
      const value = typed[field.name];
      if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) return [];
      if (field.kind === 'number') return [[field.name, Number(value)]];
      if (field.format === 'date-time' && typeof value === 'string') {
        const at = new Date(value);
        return [[field.name, Number.isNaN(at.getTime()) ? value : at.toISOString()]];
      }
      return [[field.name, value]];
    }),
  );
}

const INPUT_TYPES = { email: 'email', uri: 'url', date: 'date', 'date-time': 'datetime-local' } as const;

// A call that waits because its server asks the person: the server's message with a short form, or a page to open. The
// answers go to the server, never into the chat.
export function QuestionCard({
  call,
  reload,
}: {
  call: ToolCall & { approval: NonNullable<ToolCall['approval']> & { question: ServerQuestion } };
  reload: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const { question } = call.approval;
  const fields = question.fields ?? [];
  const [typed, setTyped] = useState<Typed>(() =>
    Object.fromEntries(fields.map((field) => [field.name, firstOf(field)])),
  );
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'decline' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const content = contentOf(fields, typed);
  const problems = checked ? questionProblems(fields, content) : {};
  const set = (name: string, value: Typed[string]) => setTyped((now) => ({ ...now, [name]: value }));

  const answer = async (action: 'accept' | 'decline' | 'cancel') => {
    setBusy(action);
    setError(null);
    try {
      await api('POST', `/api/approvals/${call.approval.id}/question`, {
        action,
        ...(action === 'accept' && question.fields && { content }),
      });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : errorText(cause));
      setBusy(null);
    }
    reload();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (Object.keys(questionProblems(fields, content)).length === 0) void answer('accept');
  };
  const problemOf = (field: QuestionField) => {
    const problem = problems[field.name];
    if (!problem) return null;
    return problem === 'missing' ? t('chat.question.missing') : t('chat.question.invalid');
  };

  return (
    <li className="tool-line approval">
      <section className="approval-card" aria-labelledby={`${ids}-title`}>
        <form className="stack" onSubmit={submit} noValidate autoComplete="off">
          <div className="approval-head">
            <MessageCircleQuestion size={18} className="approval-icon" aria-hidden="true" />
            <div className="approval-text">
              <p className="approval-title" id={`${ids}-title`}>
                <Trans
                  i18nKey="chat.question.title"
                  values={{ server: question.server }}
                  components={{ server: <bdi /> }}
                />
              </p>
              {question.message && <p dir="auto">{question.message}</p>}
              <p className="supporting">{t(question.url ? 'chat.question.pageText' : 'chat.question.formText')}</p>
              <p className="supporting">{t('chat.question.noPasswords')}</p>
              <p className="supporting">
                {t(question.held ? 'chat.question.waitsShort' : 'chat.question.messageCounts')}
              </p>
            </div>
          </div>
          {question.url && (
            <p>
              <a className="button" href={question.url} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={16} aria-hidden="true" />
                {t('chat.question.open', { host: URL.parse(question.url)?.host ?? question.url })}
              </a>
            </p>
          )}
          {fields.map((field) => {
            const value = typed[field.name];
            const label = field.required ? field.label : t('chat.question.optional', { label: field.label });
            const problem = problemOf(field);
            if (field.kind === 'yesno')
              return (
                <div key={field.name} className="field">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={value === true}
                      disabled={busy !== null}
                      onChange={(event) => set(field.name, event.target.checked)}
                    />
                    <bdi>{field.label}</bdi>
                  </label>
                  {field.hint && <p className="supporting">{field.hint}</p>}
                </div>
              );
            if (field.kind === 'choices')
              return (
                <fieldset key={field.name} className="plain-fieldset stack-8" disabled={busy !== null}>
                  <legend className="label">{label}</legend>
                  {field.options?.map((option) => (
                    <label key={option.value} className="check">
                      <input
                        type="checkbox"
                        checked={Array.isArray(value) && value.includes(option.value)}
                        onChange={(event) =>
                          set(
                            field.name,
                            (field.options ?? [])
                              .map((each) => each.value)
                              .filter((each) =>
                                each === option.value
                                  ? event.target.checked
                                  : Array.isArray(value) && value.includes(each),
                              ),
                          )
                        }
                      />
                      <bdi>{option.label}</bdi>
                    </label>
                  ))}
                  {field.hint && <p className="supporting">{field.hint}</p>}
                  {problem && <p className="field-error">{problem}</p>}
                </fieldset>
              );
            return (
              <Field key={field.name} label={label} hint={field.hint} error={problem}>
                {(props) =>
                  field.kind === 'choice' ? (
                    <select
                      {...props}
                      className="select"
                      disabled={busy !== null}
                      value={String(value ?? '')}
                      onChange={(event) => set(field.name, event.target.value)}
                    >
                      <option value="">{t('chat.question.choose')}</option>
                      {field.options?.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      {...props}
                      {...NO_FILL}
                      className="input"
                      dir="auto"
                      type={field.kind === 'number' ? 'number' : field.format ? INPUT_TYPES[field.format] : 'text'}
                      step={field.kind === 'number' && !field.integer ? 'any' : undefined}
                      maxLength={5_000}
                      disabled={busy !== null}
                      value={String(value ?? '')}
                      onChange={(event) => set(field.name, event.target.value)}
                    />
                  )
                }
              </Field>
            );
          })}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="approval-actions">
            <Button variant="primary" type="submit" busy={busy === 'accept'} disabled={busy !== null}>
              {t(question.url ? 'chat.question.done' : 'chat.question.send')}
            </Button>
            <Button busy={busy === 'decline'} disabled={busy !== null} onClick={() => void answer('decline')}>
              {t('chat.question.decline')}
            </Button>
            {question.fields && (
              <Button
                variant="quiet"
                busy={busy === 'cancel'}
                disabled={busy !== null}
                onClick={() => void answer('cancel')}
              >
                {t('common.cancel')}
              </Button>
            )}
          </div>
        </form>
      </section>
    </li>
  );
}
