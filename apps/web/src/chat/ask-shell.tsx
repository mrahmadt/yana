import type { LucideIcon } from 'lucide-react';
import type { FormEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

// Every card in the chat that asks the person has this shape: a question with who asks, the facts, the buttons, and
// one quiet place under them for what else is good to know.
export function AskShell({
  id,
  icon: Icon,
  logo,
  tone,
  title,
  from,
  onSubmit,
  children,
}: {
  // Of the title, which names the card.
  id: string;
  icon?: LucideIcon;
  // Of the plugin that the card is about.
  logo?: ReactNode;
  // `pay`: money is involved.
  tone?: 'pay';
  title: ReactNode;
  from?: ReactNode;
  onSubmit?: (event: FormEvent) => void;
  children: ReactNode;
}) {
  const content = (
    <>
      <div className="approval-head">
        {Icon && (
          <span className="ask-icon" data-tone={tone}>
            <Icon size={18} aria-hidden="true" />
          </span>
        )}
        {logo}
        <div className="approval-text">
          <p className="approval-title" id={id}>
            {title}
          </p>
          {from && (
            <p className="supporting" dir="auto">
              {from}
            </p>
          )}
        </div>
      </div>
      {children}
    </>
  );
  return (
    <section className="approval-card" aria-labelledby={id}>
      {onSubmit ? (
        <form className="ask-form" onSubmit={onSubmit} noValidate autoComplete="off">
          {content}
        </form>
      ) : (
        content
      )}
    </section>
  );
}

// The end of a card: a refusal, the buttons, and the notes.
export function AskEnd({
  error,
  notes = [],
  children,
}: {
  error?: string | null;
  notes?: (string | null | undefined | false)[];
  children: ReactNode;
}) {
  const shown = notes.filter((note) => typeof note === 'string');
  return (
    <>
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
      <div className="approval-actions">{children}</div>
      {shown.length > 0 && (
        <div className="ask-notes">
          {shown.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}
    </>
  );
}

export function AskFacts({ facts }: { facts: { name: ReactNode; value: ReactNode }[] }) {
  return (
    <dl className="ask-facts">
      {facts.map((fact, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the facts of a card never change their order.
        <div key={i}>
          <dt>{fact.name}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// The usual names of what a tool gets, said in the person's language. Any other name stays as the plugin wrote it.
const FIELDS = ['to', 'cc', 'bcc', 'subject', 'message', 'title', 'description', 'location', 'date', 'time'] as const;

// The names as the card shows them. In a mail, `body` or `text` is the message itself. Two rows never read alike: names
// that would do so stay raw.
function fieldNames(names: string[], say: (field: (typeof FIELDS)[number]) => string) {
  const shown = names.map((name) => {
    const field = names.includes('to') && (name === 'body' || name === 'text') ? 'message' : name;
    const known = FIELDS.find((one) => one === field);
    return { name, word: known && say(known), reads: (known ? say(known) : name).trim().toLowerCase() };
  });
  return shown.map(({ name, word, reads }) => ({
    name,
    word: shown.filter((other) => other.reads === reads).length === 1 ? word : undefined,
  }));
}

// What a plugin's tool would get comes as JSON: each of its values is a fact, with nothing left out. Anything else is
// text as it is.
export function AskDetail({ detail }: { detail: string }) {
  const { t } = useTranslation();
  const values = objectOf(detail);
  if (!values)
    return (
      <p className="reminder-text" dir="auto">
        {detail}
      </p>
    );
  const entries = Object.entries(values);
  if (!entries.length) return null;
  const names = fieldNames(Object.keys(values), (field) => t(`chat.approval.fields.${field}`));
  return (
    <div className="stack-8">
      <p className="label">{t('chat.approval.sends')}</p>
      <AskFacts
        facts={entries.map(([name, value], index) => ({
          name: names[index]?.word ?? <bdi className="vault-mono">{name}</bdi>,
          value: (
            <span className="reminder-text" dir="auto">
              {typeof value === 'string' && value ? value : JSON.stringify(value)}
            </span>
          ),
        }))}
      />
    </div>
  );
}

function objectOf(text: string): Record<string, unknown> | null {
  if (!text.startsWith('{')) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// "create a page" as the question on a card: "Create a page?".
export const asQuestion = (action: string) => action.charAt(0).toLocaleUpperCase() + action.slice(1);
