import type { PluginProgram, PluginView, ProgramPreview, ProgramRead } from '@app/contracts';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { useAssistants } from '../app/data';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { OutLink } from '../i18n/links';
import { usePluginActions } from './data';
import { AddStep, AddTitle, PluginIcon, ToolSummary } from './parts';
import { envOf, ProgramVariables, type Variable } from './program-variables';

// Adds a program that runs on an assistant's computer: first the command or settings that its page gives, which Yana reads
// without running anything; then its variables and the assistant, whose computer runs it to read its tools; then Add.
// `named`: the program that a package names, with its settings text, which is read at once.
export function ProgramDialog({
  spaceId,
  named,
  onClose,
  onAdded,
}: {
  spaceId: string;
  named?: { name: string; text: string };
  onClose: () => void;
  onAdded: (plugin: PluginView) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const assistants = useAssistants(spaceId);
  const able = assistants.data?.filter((assistant) => assistant.computerOn);
  const [text, setText] = useState(named?.text ?? '');
  const [read, setRead] = useState<ProgramRead | null>(null);
  const [readText, setReadText] = useState('');
  const [variables, setVariables] = useState<Variable[]>([]);
  const [chosen, setChosen] = useState('');
  const [preview, setPreview] = useState<ProgramPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const assistantId = able?.length === 1 ? (able[0]?.id ?? '') : chosen;
  const name = able?.find((assistant) => assistant.id === assistantId)?.name;

  const submit = async () => {
    setChecked(true);
    if (!text.trim() || (read && !assistantId)) return;
    setBusy(true);
    setFailed(null);
    try {
      if (!read) {
        const found = await actions.readProgram(text);
        setRead(found);
        // Back and Read again with the same text keeps what was typed.
        if (text !== readText) setVariables(found.variables);
        setReadText(text);
        setChecked(false);
        return;
      }
      const input = { program: read.program, env: envOf(variables), assistantId };
      if (preview) await onAdded(await actions.addProgram(input));
      else setPreview(await actions.previewProgram(input));
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const begun = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the dialog opens.
  useEffect(() => {
    if (!named || begun.current) return;
    begun.current = true;
    void submit();
  }, []);

  return (
    <Dialog
      open
      busy={busy}
      title={
        preview ? (
          <AddTitle name={preview.name} />
        ) : named ? (
          t('plugins.package.connectLabel', { name: named.name })
        ) : (
          t('plugins.program.title')
        )
      }
      intro={
        preview &&
        read && <bdi dir="ltr">{[read.program.package, read.program.version, ...read.program.args].join(' ')}</bdi>
      }
      icon={preview && <PluginIcon plugin={{ id: preview.name, name: preview.name }} />}
      onClose={onClose}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!read ? (
          <Field
            label={t('plugins.program.command')}
            hint={t('plugins.program.commandHint')}
            error={checked && !text.trim() ? t('plugins.skill.required') : null}
          >
            {(props) => (
              <textarea
                {...props}
                className="textarea"
                dir="ltr"
                rows={5}
                spellCheck={false}
                autoCapitalize="none"
                maxLength={10_000}
                disabled={busy}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </Field>
        ) : !preview ? (
          <>
            <div className="stack-8">
              <dl className="plugin-facts">
                <ProgramFacts program={read.program} page={read.page} />
              </dl>
              {read.program.args.length > 0 && <p className="supporting">{t('plugins.program.argsText')}</p>}
            </div>
            {able?.length === 0 ? (
              <Notice tone="warning">
                <p>{t('plugins.program.noComputer')}</p>
              </Notice>
            ) : (
              <Field
                label={t('plugins.program.assistant')}
                hint={t('plugins.program.assistantHint')}
                error={checked && !assistantId ? t('plugins.program.assistantNeeded') : null}
              >
                {(props) => (
                  <select
                    {...props}
                    className="select"
                    disabled={busy}
                    value={assistantId}
                    onChange={(event) => {
                      setChosen(event.target.value);
                      setPreview(null);
                    }}
                  >
                    {able?.length !== 1 && <option value="">{t('plugins.program.choose')}</option>}
                    {able?.map((assistant) => (
                      <option key={assistant.id} value={assistant.id}>
                        {assistant.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            <ProgramVariables
              variables={variables}
              busy={busy}
              onChange={(changed) => {
                setVariables(changed);
                setPreview(null);
              }}
            />
            {able?.length !== 0 && (
              <Notice>
                <p>{t('plugins.program.runs')}</p>
              </Notice>
            )}
          </>
        ) : null}
        {busy && read && !preview && <p role="status">{t('plugins.program.starting', { name: name ?? '' })}</p>}
        {preview && (
          <AddStep>
            <ToolSummary tools={preview.tools} />
            {preview.more && <p className="supporting">{t('plugins.server.more', { count: preview.tools.length })}</p>}
            <Notice>
              <p>{t('plugins.program.notReviewed')}</p>
            </Notice>
          </AddStep>
        )}
        {failed && (
          <Notice tone="error">
            <p dir="auto">{failed}</p>
          </Notice>
        )}
        <div className="row spread vault-foot">
          <Button
            variant="quiet"
            disabled={busy}
            onClick={() => {
              if (preview) setPreview(null);
              else if (read) setRead(null);
              else onClose();
              setFailed(null);
            }}
          >
            {t(read ? 'plugins.program.back' : 'common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={busy} disabled={Boolean(read) && !able?.length}>
            {preview
              ? t('plugins.tools.add', { name: preview.name })
              : t(read ? 'plugins.program.try' : 'plugins.github.read')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// The package, its exact version, and what it is run with: the rows of a list of facts.
export function ProgramFacts({ program, page }: { program: PluginProgram; page: string }) {
  const { t } = useTranslation();
  return (
    <>
      <dt>{t('plugins.program.package')}</dt>
      <dd>
        <OutLink href={page}>
          <Trans
            i18nKey="plugins.about.sourceLink"
            values={{ address: program.package }}
            components={{ address: <bdi /> }}
          />
        </OutLink>
      </dd>
      <dt>{t('plugins.program.version')}</dt>
      <dd>
        <code>{program.version}</code>
      </dd>
      {program.bin && (
        <>
          <dt>{t('plugins.program.bin')}</dt>
          <dd>
            <code dir="ltr">{program.bin}</code>
          </dd>
        </>
      )}
      {program.args.length > 0 && (
        <>
          <dt>{t('plugins.program.args')}</dt>
          <dd>
            <code dir="ltr">{program.args.map((each) => (/^\S+$/.test(each) ? each : `"${each}"`)).join(' ')}</code>
          </dd>
        </>
      )}
    </>
  );
}
