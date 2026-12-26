import {
  type OwnPluginInput,
  PLUGIN_NAME_MAX,
  type PluginView,
  readSkillFile,
  SKILL_DESCRIPTION_MAX,
  SKILL_INSTRUCTIONS_MAX,
  SKILL_NAME,
  SKILL_NAME_MAX,
  type SkillDraft,
  skillNameOf,
} from '@app/contracts';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../api';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { usePluginActions } from './data';

// Writes a new skill, or changes one: a plugin of the person's own with one skill. `plugin`: the one to change.
// `draft`: one that an assistant wrote on a card, which `save` saves.
export function SkillDialog({
  plugin,
  draft,
  onClose,
  onSaved,
}: {
  plugin?: PluginView;
  draft?: { skill: SkillDraft; save: (input: OwnPluginInput) => Promise<void> };
  onClose: () => void;
  onSaved?: (plugin: PluginView) => void;
}) {
  const { t } = useTranslation();
  const actions = usePluginActions();
  const skill = draft?.skill ?? plugin?.skills[0];
  const existing = Boolean(plugin || draft);
  const [name, setName] = useState(draft?.skill.title ?? plugin?.name ?? '');
  // The skill's own name follows the name until the person changes it.
  const [skillName, setSkillName] = useState(skill?.name ?? '');
  const [ownSkillName, setOwnSkillName] = useState(Boolean(skill));
  const [description, setDescription] = useState(skill?.description ?? '');
  const [instructions, setInstructions] = useState(skill?.instructions ?? '');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const shownSkillName = ownSkillName ? skillName : skillNameOf(name);
  const missing = (value: string) => (checked && !value.trim() ? t('plugins.skill.required') : null);
  const nameProblem = !checked
    ? null
    : !shownSkillName
      ? t('plugins.skill.required')
      : SKILL_NAME.test(shownSkillName) && shownSkillName.length <= SKILL_NAME_MAX
        ? null
        : t('plugins.skill.skillNameWrong');

  const submit = async () => {
    setChecked(true);
    if (
      !name.trim() ||
      !description.trim() ||
      !instructions.trim() ||
      !SKILL_NAME.test(shownSkillName) ||
      shownSkillName.length > SKILL_NAME_MAX
    ) {
      // The first field with a problem, once its error shows.
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true);
    setFailed(null);
    const input = {
      name: name.trim(),
      skills: [{ name: shownSkillName, description: description.trim(), instructions: instructions.trim() }],
    };
    try {
      if (draft) {
        await draft.save(input);
        onClose();
      } else onSaved?.(plugin ? await actions.update(plugin.id, input) : await actions.create(input));
    } catch (error) {
      setFailed(errorText(error));
      setBusy(false);
    }
  };

  return (
    <Dialog open busy={busy} title={t(existing ? 'plugins.skill.editTitle' : 'plugins.skill.title')} onClose={onClose}>
      <form
        ref={form}
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!draft && (
          <div className="card skill-file">
            <Field
              label={t(plugin ? 'plugins.skill.file' : 'plugins.skill.startFile')}
              hint={t('plugins.skill.fileHint')}
              error={fileProblem}
            >
              {(props) => (
                <input
                  {...props}
                  type="file"
                  accept=".md,.txt,text/markdown,text/plain"
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    const read = readSkillFile(await file.text());
                    // A file longer than a skill may be changes nothing: half a skill would be saved without a word.
                    if (
                      read.instructions.length > SKILL_INSTRUCTIONS_MAX ||
                      (read.description?.length ?? 0) > SKILL_DESCRIPTION_MAX
                    ) {
                      setFileProblem(t('plugins.skill.fileTooLong', { count: SKILL_INSTRUCTIONS_MAX }));
                      return;
                    }
                    setFileProblem(null);
                    setInstructions(read.instructions);
                    if (read.description) setDescription(read.description);
                    const fileName = file.name.replace(/\.[^.]+$/, '');
                    if (!name.trim())
                      setName(
                        (read.name ?? (fileName.toUpperCase() === 'SKILL' ? '' : fileName)).slice(0, PLUGIN_NAME_MAX),
                      );
                    if (read.name) {
                      setOwnSkillName(true);
                      setSkillName(read.name.slice(0, SKILL_NAME_MAX));
                    }
                  }}
                />
              )}
            </Field>
          </div>
        )}
        <Field label={t('plugins.skill.name')} error={missing(name)}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={64}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('plugins.skill.skillName')} hint={t('plugins.skill.skillNameHint')} error={nameProblem}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="ltr"
              maxLength={64}
              spellCheck={false}
              autoCapitalize="none"
              value={shownSkillName}
              onChange={(event) => {
                setOwnSkillName(true);
                setSkillName(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('plugins.skill.when')} hint={t('plugins.skill.whenHint')} error={missing(description)}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={SKILL_DESCRIPTION_MAX}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('plugins.skill.instructions')} error={missing(instructions)}>
          {(props) => (
            <textarea
              {...props}
              className="textarea"
              dir="auto"
              rows={10}
              maxLength={SKILL_INSTRUCTIONS_MAX}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          )}
        </Field>
        {failed && (
          <Notice tone="error">
            <p dir="auto">{failed}</p>
          </Notice>
        )}
        <div className="row spread">
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" busy={busy}>
            {t(existing ? 'common.save' : 'plugins.skill.add')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
