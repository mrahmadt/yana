import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Notice } from '../components/ui';

export type Variable = { name: string; value: string; own?: true };

// What the program gets: the variables that have a name and a value.
export const envOf = (variables: Variable[]) =>
  Object.fromEntries(
    variables.flatMap(({ name, value }) => (name.trim() && value.trim() ? [[name.trim(), value.trim()]] : [])),
  );

const SECRET = /key|token|secret|pass|pwd|auth|credential/i;

// A program's variables (its keys and settings): a field for each that it names, others that the person adds, and what
// it means to give a key to a program on an assistant's computer.
export function ProgramVariables({
  variables,
  busy,
  required = false,
  onChange,
}: {
  variables: Variable[];
  busy: boolean;
  // Marks a variable that the program names and that has no value.
  required?: boolean;
  onChange: (variables: Variable[]) => void;
}) {
  const { t } = useTranslation();
  const set = (n: number, change: Partial<Variable>) =>
    onChange(variables.map((each, m) => (m === n ? { ...each, ...change } : each)));
  const value = (each: Variable, n: number, label: string) => (
    <Field label={label} error={required && !each.own && !each.value.trim() ? t('plugins.skill.required') : null}>
      {(props) => (
        <input
          {...props}
          className="input"
          dir="ltr"
          type={SECRET.test(each.name) ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          maxLength={4000}
          disabled={busy}
          value={each.value}
          onChange={(event) => set(n, { value: event.target.value })}
        />
      )}
    </Field>
  );
  return (
    <section className="stack">
      <div className="stack-8">
        <h3>{t('plugins.program.variables')}</h3>
        <p className="supporting">{t('plugins.program.variablesText')}</p>
      </div>
      {variables.map((each, n) =>
        each.own ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are only added at the end.
          <div key={n} className="stack-8">
            <Field label={t('plugins.program.variableName')}>
              {(props) => (
                <input
                  {...props}
                  className="input"
                  dir="ltr"
                  spellCheck={false}
                  autoCapitalize="none"
                  maxLength={100}
                  disabled={busy}
                  value={each.name}
                  onChange={(event) => set(n, { name: event.target.value })}
                />
              )}
            </Field>
            {value(each, n, t('plugins.program.variableValue'))}
          </div>
        ) : (
          <div key={each.name}>{value(each, n, each.name)}</div>
        ),
      )}
      <div>
        <Button disabled={busy} onClick={() => onChange([...variables, { name: '', value: '', own: true }])}>
          <Plus size={16} aria-hidden="true" />
          {t('plugins.program.addVariable')}
        </Button>
      </div>
      {variables.length > 0 && (
        <Notice tone="warning">
          <p>{t('plugins.program.keyWarning')}</p>
        </Notice>
      )}
    </section>
  );
}
