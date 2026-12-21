import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../components/overlay';
import { Button, Field, Notice } from '../components/ui';
import { type CatalogPlugin, catalog } from './catalog';
import { addOwn } from './library';
import { Contents, type Update } from './parts';

// The three ways a person adds a plugin of their own. Each makes a plugin marked "Not reviewed" and installs it.

type Props = { update: Update; onClose: () => void; onAdded: (plugin: CatalogPlugin) => void };

const today = () => new Date().toISOString().slice(0, 10);

const own = (plugin: Omit<CatalogPlugin, 'id' | 'tier' | 'category' | 'updated'>): CatalogPlugin => ({
  ...plugin,
  id: `own-${crypto.randomUUID()}`,
  tier: 'own',
  category: '',
  updated: today(),
});

function Actions({ submitLabel, onClose }: { submitLabel: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="row spread">
      <Button variant="quiet" onClick={onClose}>
        {t('common.cancel')}
      </Button>
      <Button variant="primary" type="submit">
        {submitLabel}
      </Button>
    </div>
  );
}

const GITHUB = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(\/.*)?$/;

// From GitHub: an address, a preview of what was found, then Add. The preview shows the same sample for any address.
export function GitHubDialog({ update, onClose, onAdded }: Props) {
  const { t } = useTranslation();
  const [address, setAddress] = useState('');
  const [checked, setChecked] = useState(false);
  const [found, setFound] = useState<CatalogPlugin | null>(null);
  const match = GITHUB.exec(address.trim());
  return (
    <Dialog open title={t('plugins.add.github')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!match) return;
          if (!found) {
            const { summary, description, version, license, commit, skills, servers, unused } = catalog.fromGitHub;
            setFound(
              own({
                name: match[2] ?? '',
                publisher: match[1] ?? '',
                source: address.trim(),
                summary,
                description,
                version,
                license,
                commit,
                skills,
                servers,
                unused,
              }),
            );
            return;
          }
          update((library) => addOwn(library, found));
          onAdded(found);
        }}
      >
        <Field
          label={t('plugins.add.githubAddress')}
          hint={t('plugins.add.githubHint')}
          error={checked && !match ? t('plugins.add.githubWrong') : null}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              dir="ltr"
              inputMode="url"
              spellCheck={false}
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                setFound(null);
              }}
            />
          )}
        </Field>
        <div role="status">
          {found && (
            <div className="stack-8">
              <h3 className="label">{t('plugins.add.found', { name: found.name })}</h3>
              <p className="supporting">
                <Contents plugin={found} />
              </p>
              {found.unused && (
                <p className="supporting">
                  {t('plugins.includes.unused', {
                    parts: found.unused.map((part) => t(`plugins.parts.${part}`)).join(t('sidebar.listSeparator')),
                  })}
                </p>
              )}
              <p className="supporting">{t('plugins.add.pinned', { commit: found.commit ?? '' })}</p>
              <Notice tone="warning">{t('plugins.tierText.own')}</Notice>
            </div>
          )}
        </div>
        <Actions submitLabel={found ? t('plugins.add.add') : t('plugins.add.preview')} onClose={onClose} />
      </form>
    </Dialog>
  );
}

// A server by its address. Its account is added on the plugin's page afterwards.
export function AddressDialog({ update, onClose, onAdded }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [checked, setChecked] = useState(false);
  const valid = /^https:\/\/[^\s/]+\.[^\s/]+/.test(address.trim());
  return (
    <Dialog open title={t('plugins.add.address')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!valid || !name.trim()) return;
          const { summary, description, signIn, tools } = catalog.byAddress;
          const plugin = own({
            name: name.trim(),
            publisher: new URL(address.trim()).hostname,
            source: address.trim(),
            summary,
            description,
            version: '',
            license: '',
            skills: [],
            servers: [{ id: 'server', name: name.trim(), runs: 'remote', signIn, tools }],
          });
          update((library) => addOwn(library, plugin));
          onAdded(plugin);
        }}
      >
        <Field label={t('plugins.add.name')} error={checked && !name.trim() ? t('plugins.account.required') : null}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field
          label={t('plugins.add.serverAddress')}
          hint={t('plugins.add.serverHint')}
          error={checked && !valid ? t('plugins.add.serverWrong') : null}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              dir="ltr"
              inputMode="url"
              spellCheck={false}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          )}
        </Field>
        <Notice tone="warning">{t('plugins.tierText.own')}</Notice>
        <Actions submitLabel={t('plugins.add.add')} onClose={onClose} />
      </form>
    </Dialog>
  );
}

// A skill the person writes, or uploads as a text file.
export function SkillDialog({ author, update, onClose, onAdded }: Props & { author: string }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [checked, setChecked] = useState(false);
  const missing = (value: string) => (checked && !value.trim() ? t('plugins.account.required') : null);
  return (
    <Dialog open title={t('plugins.add.skill')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!name.trim() || !description.trim() || !instructions.trim()) return;
          const plugin = own({
            name: name.trim(),
            publisher: author,
            source: '',
            summary: description.trim(),
            description: description.trim(),
            version: '',
            license: '',
            skills: [{ name: name.trim(), description: description.trim(), instructions: instructions.trim() }],
            servers: [],
          });
          update((library) => addOwn(library, plugin));
          onAdded(plugin);
        }}
      >
        <Field label={t('plugins.add.name')} error={missing(name)}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('plugins.add.skillWhen')} hint={t('plugins.add.skillWhenHint')} error={missing(description)}>
          {(props) => (
            <input
              {...props}
              className="input"
              dir="auto"
              maxLength={200}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('plugins.add.skillInstructions')} error={missing(instructions)}>
          {(props) => (
            <textarea
              {...props}
              className="textarea"
              dir="auto"
              rows={8}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          )}
        </Field>
        <Field label={t('plugins.add.skillFile')} hint={t('plugins.add.skillFileHint')}>
          {(props) => (
            <input
              {...props}
              type="file"
              accept=".md,.txt,text/markdown,text/plain"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                setInstructions(await file.text());
                if (!name.trim()) setName(file.name.replace(/\.[^.]+$/, ''));
              }}
            />
          )}
        </Field>
        <Actions submitLabel={t('plugins.add.add')} onClose={onClose} />
      </form>
    </Dialog>
  );
}
