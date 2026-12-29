import {
  type ConfigurationField,
  type ConfigurationFields,
  type ConfigurationScope,
  type ConfigurationValue,
  type ConfigurationValues,
  type ConfigurationView,
  type ManagedInstallation,
  validConfiguration,
} from '@app/contracts';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../api';
import { Loading } from '../components/loading';
import { Dialog } from '../components/overlay';
import { LoadProblem } from '../components/page-state';
import { Button, Field, Notice } from '../components/ui';
import { commaList, formatNumber, isolate } from '../i18n/format';

const adminPath = '/api/plugins/configuration';
type Listing = { plugin: string; name: string; image: string; fields: ConfigurationFields };

export function AdminConfiguration() {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ['plugin-catalog', 'configuration'],
    queryFn: () => api<Listing[]>('GET', adminPath),
  });
  if (list.isError)
    return <LoadProblem error={list.error} busy={list.isFetching} onRetry={() => void list.refetch()} />;
  if (list.isPending) return <Loading label={t('plugins.settings.loading')} />;
  if (!list.data.length) return null;
  return (
    <section className="stack-8">
      <h2>{t('plugins.configuration.heading')}</h2>
      <div className="row">
        {list.data.map(({ plugin, image, name }) => (
          <Options
            key={image + plugin}
            name={name}
            image={image}
            scope="admin"
            path={`${adminPath}/${encodeURIComponent(plugin)}/${image.split('@sha256:')[1]}`}
          />
        ))}
      </div>
    </section>
  );
}

export function ManagedConfiguration({
  row,
  name,
  ...target
}: {
  row: ManagedInstallation | undefined;
  name: string;
} & ({ scope: 'installation' } | { scope: 'assistant' | 'account'; id: string })) {
  if (
    row?.state !== 'running' ||
    row.desired !== 'running' ||
    !Object.values(row.policy?.configuration ?? {}).some((field) => field.scope === target.scope)
  )
    return null;
  const path = `/api/plugins/managed/${row.id}/configuration/${target.scope}/${target.scope === 'installation' ? 'self' : target.id}`;
  return <Options key={`${path}:${row.image}`} path={path} name={name} scope={target.scope} image={row.image} />;
}

type Target = { scope: ConfigurationScope; name: string; image: string; path: string };
function Options({ scope, name, image, path }: Target) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const title = t(`plugins.configuration.${scope}`, { name: isolate(name) });
  return (
    <>
      <Button variant="tonal" aria-label={title} onClick={() => setOpen(true)}>
        {scope === 'admin' ? <bdi>{name}</bdi> : t(`plugins.configuration.button.${scope}`)}
      </Button>
      {open && <Editor path={path} scope={scope} image={image} title={title} close={() => setOpen(false)} />}
    </>
  );
}

function Editor({ path, scope, image, title, close }: Omit<Target, 'name'> & { title: string; close: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A draft must keep the version it was opened with, even after switching tabs.
  const view = useQuery({
    queryKey: ['plugin-configuration', path, image],
    queryFn: () => api<ConfigurationView>('GET', path),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const save = async (values: ConfigurationValues) => {
    if (!view.data || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('PUT', path, { values, image, version: view.data.version });
      close();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog open title={title} busy={busy} onClose={close} intro={t(`plugins.configuration.hint.${scope}`)}>
      {view.isPending ? (
        <Loading label={t('plugins.settings.loading')} />
      ) : view.isError ? (
        <LoadProblem error={view.error} busy={view.isFetching} onRetry={() => void view.refetch()} />
      ) : view.data.image !== image || view.data.scope !== scope ? (
        <Notice tone="error">{t('plugins.configuration.changed')}</Notice>
      ) : (
        <ConfigurationForm view={view.data} save={save} busy={busy} error={error} close={close} />
      )}
    </Dialog>
  );
}

export function configurationValues(view: ConfigurationView, draft: ConfigurationValues) {
  const values: ConfigurationValues = {};
  for (const [id, field] of Object.entries(view.fields)) {
    const value = draft[id];
    if (field.scope !== view.scope || value === undefined || (typeof value === 'string' && !value.trim())) continue;
    values[id] = field.schema.type === 'integer' ? Number(value) : value;
  }
  return values;
}

export function ConfigurationForm({
  view,
  busy,
  save,
  close,
  error,
}: {
  view: ConfigurationView;
  busy: boolean;
  save: (values: ConfigurationValues) => void;
  close: () => void;
  error?: string;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(view.values);
  const [checked, setChecked] = useState(false);
  const values = configurationValues(view, draft);
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (validConfiguration(view.fields, view.scope, values)) save(values);
      }}
    >
      {Object.entries(view.fields).map(([id, field]) => {
        if (field.scope !== view.scope) return null;
        const invalid =
          checked &&
          !validConfiguration({ [id]: field }, view.scope, values[id] === undefined ? {} : { [id]: values[id] });
        return (
          <Control
            key={id}
            field={field}
            value={draft[id]}
            busy={busy}
            invalid={invalid}
            change={(value) => setDraft({ ...draft, [id]: value })}
          />
        );
      })}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="row spread">
        <Button variant="quiet" disabled={busy} onClick={close}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function Control({
  field,
  value,
  busy,
  invalid,
  change,
}: {
  field: ConfigurationField;
  value: ConfigurationValue | undefined;
  busy: boolean;
  invalid: boolean;
  change: (value: ConfigurationValue) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' || i18n.language === 'es' ? i18n.language : 'en';
  const id = useId();
  const { schema } = field;
  const required = field.required && schema.default === undefined;
  const label = required ? t('plugins.configuration.required', { label: field.label[lang] }) : field.label[lang];
  const hint = (
    <>
      {field.help[lang]} {t('plugins.configuration.tools', { tools: commaList(field.tools) })}
    </>
  );
  const error = !invalid
    ? null
    : schema.type === 'integer'
      ? t('plugins.configuration.range', { min: formatNumber(schema.minimum), max: formatNumber(schema.maximum) })
      : 'format' in schema && schema.format === 'uri'
        ? t('plugins.configuration.https')
        : t('plugins.configuration.invalid');
  if (schema.type === 'array') {
    const selected = Array.isArray(value) ? value : (schema.default ?? []);
    return (
      <fieldset className="plain-fieldset stack-8" disabled={busy} aria-describedby={id}>
        <legend className="label">{label}</legend>
        <p className="supporting" id={id}>
          {hint} {t('plugins.configuration.maximum', { limit: formatNumber(schema.maxItems) })}
        </p>
        {schema.items.enum.map((option) => (
          <label className="choice" key={option}>
            <input
              type="checkbox"
              checked={selected.includes(option)}
              disabled={selected.length >= schema.maxItems && !selected.includes(option)}
              onChange={(event) =>
                change(event.target.checked ? [...selected, option] : selected.filter((item) => item !== option))
              }
            />
            <bdi>{schema.labels[option]?.[lang]}</bdi>
          </label>
        ))}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    );
  }
  return (
    <Field label={label} hint={hint} error={error}>
      {(props) => {
        const common = { ...props, required, disabled: busy, className: 'input' };
        if (schema.type === 'boolean' || 'enum' in schema) {
          const choices = schema.type === 'boolean' ? ['true', 'false'] : schema.enum;
          const text = (option: string) =>
            schema.type === 'boolean'
              ? t(option === 'true' ? 'plugins.configuration.yes' : 'plugins.configuration.no')
              : (schema.labels[option]?.[lang] ?? option);
          return (
            <select
              {...common}
              value={String(value ?? '')}
              onChange={(event) => {
                const next = event.target.value;
                change(schema.type === 'boolean' && next !== '' ? next === 'true' : next);
              }}
            >
              <option value="">
                {schema.default === undefined
                  ? t('plugins.configuration.choose')
                  : t('plugins.configuration.default', { value: text(String(schema.default)) })}
              </option>
              {choices.map((option) => (
                <option key={option} value={option}>
                  {text(option)}
                </option>
              ))}
            </select>
          );
        }
        const input =
          schema.type === 'integer'
            ? { type: 'number', min: schema.minimum, max: schema.maximum, dir: 'ltr' }
            : {
                type: schema.format ? 'url' : 'text',
                maxLength: schema.maxLength,
                dir: schema.format ? 'ltr' : 'auto',
              };
        return (
          <input
            {...common}
            {...input}
            autoComplete="off"
            value={Number.isNaN(value) ? '' : String(value ?? '')}
            placeholder={String(schema.default ?? '')}
            onChange={(event) => change(event.target.validity.badInput ? Number.NaN : event.target.value)}
          />
        );
      }}
    </Field>
  );
}
