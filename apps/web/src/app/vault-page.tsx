import {
  type ApiKeyInput,
  ApiKeyInputSchema,
  type ApiKeyItem,
  type AssistantView,
  apiKeyProblems,
  DOCUMENT_SEALED,
  type SpaceView,
  VAULT_HEADERS,
  type VaultAccess,
  type VaultEvent,
  type VaultItem,
  type VaultList,
  type VaultProblems,
  type VaultSentAs,
} from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  ArrowLeft,
  Bot,
  ChevronDown,
  Copy,
  CopyPlus,
  CreditCard,
  Eye,
  EyeOff,
  FileUp,
  Hand,
  KeyRound,
  Pencil,
  PlugZap,
  Plus,
  Search,
  SearchX,
  ShieldCheck,
  Trash2,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { ApiError, api, errorText } from '../api';
import { FilterChips } from '../components/filter-chips';
import { AssistantMark, AssistantStack } from '../components/kite';
import { Loading } from '../components/loading';
import { MoreOptions } from '../components/more-options';
import { ConfirmDialog, Dialog, Disclosure, MenuButton, RowMenu } from '../components/overlay';
import { PageHead } from '../components/page-head';
import { LoadProblem, PageState } from '../components/page-state';
import { Button, Notice } from '../components/ui';
import { formatDate, formatNumber, isolate } from '../i18n/format';
import { ModeNote } from './approvals-page';
import { useAssistants } from './data';
import { SettingsPage } from './settings-pages';
import type { ShellContext } from './shell';
import { CardDetails, CardForm, ContactDetails, ContactForm, countryName, Foot, Note, TextField } from './vault-card';
import { CopyDialog, ExpiresField, type Mark, useExpiryMark } from './vault-copy';
import { DocumentDetails, DocumentEnd, DocumentForm, DocumentKind } from './vault-document';
import { ImportDialog } from './vault-import';
import { bare, LoginDetails, LoginForm } from './vault-login';
import { NoteDetails, NoteForm, VariableDetails, VariableForm, variableTaken } from './vault-note';
import {
  Detail,
  ItemTile,
  KIND_ICON,
  KindTile,
  NO_FILL,
  SecretDetail,
  showProblems,
  siteName,
  Unlocked,
  useName,
  VaultPromise,
} from './vault-parts';
import { Payments, usePayments } from './vault-payments';
import { SshConnection, SshDetails, SshForm, serverOf } from './vault-ssh';

type Flash =
  | { notice: 'saved' | 'removed'; title: string }
  | { notice: 'copied'; title: string; space: string; to: string };

// What was just done, said once at the top.
function FlashNotice({ flash }: { flash: Flash }) {
  const { t } = useTranslation();
  return (
    <Notice tone="success">
      {flash.notice === 'copied' ? (
        <p>
          {t('vault.copy.done', { title: flash.title, space: flash.space })}{' '}
          <Link to={flash.to}>{t('vault.copy.open')}</Link>
        </p>
      ) : (
        <p>{t(flash.notice === 'saved' ? 'vault.saved' : 'vault.removed', { title: flash.title })}</p>
      )}
    </Notice>
  );
}

// Where a copy lands, and the notice that says so.
const copiedFlash = (copy: VaultItem, space: SpaceView): Flash => ({
  notice: 'copied',
  title: copy.title,
  space: space.name,
  to: `/settings/space/${space.id}/vault/${copy.id}`,
});

// `payments`: its second tab.
export function VaultRoute({ payments = false }: { payments?: boolean }) {
  const { me } = useOutletContext<ShellContext>();
  const { spaceId, itemId } = useParams();
  const space = me.spaces.find((item) => item.id === spaceId);
  if (!space) return <Navigate to="/" replace />;
  return <VaultPage key={space.id} spaceId={space.id} spaceName={space.name} itemId={itemId} payments={payments} />;
}

function VaultPage({
  spaceId,
  spaceName,
  itemId,
  payments,
}: {
  spaceId: string;
  spaceName: string;
  itemId?: string;
  payments: boolean;
}) {
  const { t } = useTranslation();
  const path = `/api/spaces/${spaceId}/vault`;
  const base = `/settings/space/${spaceId}/vault`;
  const vault = useQuery({
    queryKey: ['vault', spaceId],
    queryFn: () => api<VaultList>('GET', path),
    // While Yana looks for the websites' icons, they show as they come.
    refetchInterval: ({ state }) => (state.data?.finding ? 3000 : false),
  });
  const team = useAssistants(spaceId);
  const assistants = team.data ?? [];
  const [editing, setEditing] = useState<VaultItem | AddableKind | null>(null);
  const [importing, setImporting] = useState(false);
  const location = useLocation();
  const flash = (location.state as { flash?: Flash } | null)?.flash;

  const page = (children: ReactNode, action?: ReactNode) => (
    <SettingsPage
      group="space"
      groupName={spaceName}
      title={t('vault.title')}
      intro={t('vault.intro', { name: spaceName })}
      action={action}
    >
      {children}
    </SettingsPage>
  );

  if (vault.isPending || team.isPending) return page(<Loading shape="rows" label={t('vault.loading')} page />);
  if (!vault.data)
    return page(
      <LoadProblem
        error={vault.error}
        title={t('vault.loadFailed')}
        busy={vault.isFetching}
        onRetry={() => void vault.refetch()}
      />,
    );

  const { items, limit } = vault.data;
  const full = items.length >= limit;
  const close = () => setEditing(null);
  const form =
    editing === 'login' || (typeof editing === 'object' && editing?.kind === 'login') ? (
      <LoginForm path={path} spaceId={spaceId} item={typeof editing === 'object' ? editing : null} onClose={close} />
    ) : editing === 'apiKey' || (typeof editing === 'object' && editing?.kind === 'apiKey') ? (
      <KeyForm
        path={path}
        spaceId={spaceId}
        item={typeof editing === 'object' ? editing : null}
        items={items}
        onClose={close}
      />
    ) : editing === 'ssh' || (typeof editing === 'object' && editing?.kind === 'ssh') ? (
      <SshForm path={path} spaceId={spaceId} item={typeof editing === 'object' ? editing : null} onClose={close} />
    ) : editing === 'card' || (typeof editing === 'object' && editing?.kind === 'card') ? (
      <CardForm
        path={path}
        spaceId={spaceId}
        item={typeof editing === 'object' ? editing : null}
        items={items}
        onClose={close}
      />
    ) : editing === 'document' || (typeof editing === 'object' && editing?.kind === 'document') ? (
      <DocumentForm path={path} spaceId={spaceId} item={typeof editing === 'object' ? editing : null} onClose={close} />
    ) : editing === 'contact' || (typeof editing === 'object' && editing?.kind === 'contact') ? (
      <ContactForm path={path} spaceId={spaceId} item={typeof editing === 'object' ? editing : null} onClose={close} />
    ) : editing === 'variable' || (typeof editing === 'object' && editing?.kind === 'variable') ? (
      <VariableForm
        path={path}
        spaceId={spaceId}
        item={typeof editing === 'object' ? editing : null}
        items={items}
        onClose={close}
      />
    ) : editing === 'note' || (typeof editing === 'object' && editing?.kind === 'note') ? (
      <NoteForm path={path} spaceId={spaceId} item={typeof editing === 'object' ? editing : null} onClose={close} />
    ) : null;

  if (itemId) {
    const item = items.find((one) => one.id === itemId);
    return (
      <>
        <ItemPage
          item={item}
          path={path}
          base={base}
          spaceId={spaceId}
          spaceName={spaceName}
          flash={flash}
          assistants={assistants}
          items={items}
          onEdit={() => item && setEditing(item)}
        />
        {form}
      </>
    );
  }

  return (
    <>
      {page(
        <>
          <VaultTabs base={base} spaceId={spaceId} items={items.length} />
          {full && (
            <Notice tone="warning">
              <p>{t('vault.full', { count: limit })}</p>
            </Notice>
          )}
          {flash && <FlashNotice flash={flash} />}
          {payments ? (
            <Payments spaceId={spaceId} assistants={assistants} />
          ) : (
            <>
              {items.length === 0 ? (
                <Empty onAdd={setEditing} onImport={() => setImporting(true)} />
              ) : (
                <List
                  items={items}
                  assistants={assistants}
                  base={base}
                  path={path}
                  spaceId={spaceId}
                  onEdit={setEditing}
                />
              )}
              <Protects />
            </>
          )}
        </>,
        (items.length > 0 || payments) && !full && (
          <MenuButton
            label={t('vault.add')}
            className="button primary"
            placement="down"
            trigger={
              <>
                <Plus size={16} aria-hidden="true" />
                {t('vault.add')}
                <ChevronDown size={16} aria-hidden="true" />
              </>
            }
          >
            {(closeMenu) =>
              (['everyday', 'services'] as const)
                .map((group) => (
                  // biome-ignore lint/a11y/useSemanticElements: a group of a menu is no fieldset.
                  <div key={group} role="group" aria-label={t(`vault.groups.${group}`)}>
                    <p className="menu-label" aria-hidden="true">
                      {t(`vault.groups.${group}`)}
                    </p>
                    {KIND_GROUPS[group].map((kind) => {
                      const Icon = KIND_ICON[kind];
                      return (
                        <button
                          key={kind}
                          type="button"
                          role="menuitem"
                          className="menu-item"
                          onClick={() => {
                            closeMenu();
                            setEditing(kind);
                          }}
                        >
                          <Icon size={16} className={kind === 'login' ? 'flip-rtl' : undefined} aria-hidden="true" />
                          {t(`vault.kinds.${kind}.one`)}
                        </button>
                      );
                    })}
                  </div>
                ))
                .concat(
                  <hr key="rule" className="menu-separator" />,
                  <button
                    key="import"
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      closeMenu();
                      setImporting(true);
                    }}
                  >
                    <FileUp size={16} aria-hidden="true" />
                    {t('vault.import.title')}
                  </button>,
                )
            }
          </MenuButton>
        ),
      )}
      {form}
      {importing && (
        <ImportDialog
          path={path}
          spaceId={spaceId}
          spaceName={spaceName}
          items={items}
          limit={limit}
          onClose={() => setImporting(false)}
        />
      )}
    </>
  );
}

function VaultTabs({ base, spaceId, items }: { base: string; spaceId: string; items: number }) {
  const { t } = useTranslation();
  const payments = usePayments(spaceId).data?.payments.length;
  const tabs = [
    { to: base, label: t('vault.items'), Icon: KeyRound, count: items },
    { to: `${base}/payments`, label: t('vault.payments.title'), Icon: CreditCard, count: payments },
  ];
  return (
    <nav className="page-tabs vault-tabs" aria-label={t('vault.title')}>
      {tabs.map(({ to, label, Icon, count }) => (
        <NavLink key={to} to={to} end className="page-tab">
          <Icon size={16} aria-hidden="true" />
          {label}
          {Boolean(count) && <span className="page-tab-count">{formatNumber(count ?? 0)}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

function Empty({ onAdd, onImport }: { onAdd: (kind: AddableKind) => void; onImport: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="vault-empty stack-8" role="status">
        <KeyRound className="vault-empty-icon" size={32} aria-hidden="true" />
        <h2>{t('vault.emptyTitle')}</h2>
        <p className="supporting">{t('vault.emptyText')}</p>
      </div>
      <ul className="vault-kinds">
        {KINDS.map((kind) => {
          const Icon = KIND_ICON[kind];
          return (
            <li key={kind}>
              <button type="button" className="vault-kind" onClick={() => onAdd(kind)}>
                <Icon size={20} className={kind === 'login' ? 'flip-rtl' : undefined} aria-hidden="true" />
                <span className="tight">
                  <span className="label">{t(`vault.kinds.${kind}.one`)}</span>
                  <span className="supporting">{t(`vault.kinds.${kind}.hint`)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div>
        <Button onClick={onImport}>
          <FileUp size={16} aria-hidden="true" />
          {t('vault.import.title')}
        </Button>
      </div>
    </>
  );
}

function Protects() {
  const { t } = useTranslation();
  return (
    <Disclosure label={t('vault.protects.title')}>
      <ul className="stack-8 vault-protects-list">
        <li>{t('vault.protects.uses')}</li>
        <li>{t('vault.protects.sealed')}</li>
        <li>{t('vault.protects.names')}</li>
        <li>{t('vault.protects.private')}</li>
        <li>{t('vault.protects.erased')}</li>
        <li>{t('vault.protects.limits')}</li>
      </ul>
    </Disclosure>
  );
}

// What search looks in: never a sealed value.
const searched = (item: VaultItem) => {
  if (item.kind === 'login') return [item.address, item.username, ...item.more];
  if (item.kind === 'ssh') return [item.address, item.username];
  if (item.kind === 'card') return [item.name, item.hint];
  if (item.kind === 'contact') return [item.name, item.email, item.phone, item.city, item.street];
  if (item.kind === 'variable' || item.kind === 'note' || item.kind === 'document') return [];
  return [item.address, item.commandVar ?? ''];
};
const matches = (item: VaultItem, query: string) =>
  [item.title, item.note, ...searched(item)].join('\n').toLowerCase().includes(query.trim().toLowerCase());

// The kinds that can be added so far, in the order of the list and the Add menu.
// Most people need the first group; the second is for services and servers.
const KIND_GROUPS = {
  everyday: ['login', 'card', 'document', 'contact', 'note'],
  services: ['apiKey', 'ssh', 'variable'],
} as const;
const KINDS = [...KIND_GROUPS.everyday, ...KIND_GROUPS.services] as const;
type AddableKind = (typeof KINDS)[number];

// The second line of a row in the list.
function RowDetail({ item }: { item: VaultItem }) {
  const { t, i18n } = useTranslation();
  if (item.kind === 'apiKey') return t('vault.keyDetail', { address: hostOf(item.address), hint: item.hint });
  if (item.kind === 'ssh') return serverOf(item);
  if (item.kind === 'card') return t('vault.card.detail', { hint: item.hint, expiry: item.expiry });
  if (item.kind === 'document') {
    const type = t(`vault.document.types.${item.type}`);
    const country = countryName(item.country, i18n.language);
    // The name is often the type itself: said once.
    return [type === item.title && country ? '' : type, country].filter(Boolean).join(' · ');
  }
  if (item.kind === 'contact')
    return [item.name, item.city || countryName(item.country, i18n.language)].filter(Boolean).join(' · ');
  if (item.kind === 'variable') return t('vault.variable.detail');
  if (item.kind === 'note') return t('vault.kinds.note.one');
  return item.username
    ? t('vault.loginDetail', { user: item.username, address: hostOf(item.address) })
    : hostOf(item.address);
}

function List({
  items,
  assistants,
  base,
  path,
  spaceId,
  onEdit,
}: {
  items: VaultItem[];
  assistants: AssistantView[];
  base: string;
  path: string;
  spaceId: string;
  onEdit: (item: VaultItem) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [removing, setRemoving] = useState<VaultItem | null>(null);
  const [copying, setCopying] = useState<VaultItem | null>(null);
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<AddableKind | 'all'>('all');
  const kinds = KINDS.filter((each) => items.some((item) => item.kind === each));
  // The last item of a kind was removed: its chip is gone.
  const chosen = kind === 'all' || kinds.includes(kind) ? kind : 'all';
  const shown = items
    .filter((item) => (chosen === 'all' || item.kind === chosen) && matches(item, search))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.title.localeCompare(b.title));
  return (
    <>
      <div className="stack-8">
        <div className="saved-search">
          <Search className="saved-search-icon" size={18} aria-hidden="true" />
          <input
            {...NO_FILL}
            ref={input}
            type="search"
            className="input"
            aria-label={t('vault.search')}
            placeholder={t('vault.searchHint')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search && (
            <button
              type="button"
              className="icon-button"
              aria-label={t('vault.clearSearch')}
              title={t('vault.clearSearch')}
              onClick={() => {
                setSearch('');
                input.current?.focus();
              }}
            >
              <X size={18} aria-hidden="true" />
            </button>
          )}
        </div>
        {kinds.length > 1 && (
          <FilterChips
            label={t('vault.kind')}
            chips={[
              { id: 'all' as const, label: t('vault.all'), count: items.length },
              ...kinds.map((id) => ({
                id,
                label: t(`vault.kinds.${id}.many`),
                count: items.filter((item) => item.kind === id).length,
              })),
            ]}
            chosen={chosen}
            onChoose={setKind}
          />
        )}
      </div>
      {shown.length === 0 ? (
        <div className="vault-empty stack-8" role="status">
          <h2>{t('vault.noMatches')}</h2>
          <p className="supporting">{t('vault.noMatchesHint')}</p>
        </div>
      ) : (
        <ul className="card list vault-list">
          {shown.map((item) => {
            return (
              <li key={item.id}>
                <Link className="vault-row" to={`${base}/${item.id}`}>
                  <ItemTile item={item} path={path} />
                  <span className="vault-row-text">
                    <span className="label">
                      <bdi>{item.title}</bdi>
                    </span>
                    <span className="supporting">
                      <bdi>
                        <RowDetail item={item} />
                      </bdi>
                    </span>
                    <Marks item={item} />
                  </span>
                  <MayUse item={item} assistants={assistants} />
                </Link>
                <RowMenu
                  label={t('vault.more', { title: item.title })}
                  items={[
                    {
                      label: t('vault.edit'),
                      icon: <Pencil size={16} aria-hidden="true" />,
                      onSelect: () => onEdit(item),
                    },
                    {
                      label: t('vault.copy.action'),
                      icon: <CopyPlus size={16} aria-hidden="true" />,
                      onSelect: () => setCopying(item),
                    },
                    {
                      label: t('vault.remove'),
                      icon: <Trash2 size={16} aria-hidden="true" />,
                      danger: true,
                      onSelect: () => setRemoving(item),
                    },
                  ]}
                />
              </li>
            );
          })}
        </ul>
      )}
      <Remove item={removing} path={path} spaceId={spaceId} onClose={() => setRemoving(null)} />
      {copying && (
        <CopyDialog
          item={copying}
          path={path}
          spaceId={spaceId}
          onClose={() => setCopying(null)}
          onCopied={(copy, space) => {
            setCopying(null);
            navigate(base, { replace: true, state: { flash: copiedFlash(copy, space) } });
          }}
        />
      )}
    </>
  );
}

const hostOf = (address: string) => URL.parse(address)?.host ?? address;

function KeyDetails({ item, path }: { item: ApiKeyItem; path: string }) {
  const { t } = useTranslation();
  const sent =
    item.sentAs === 'bearer'
      ? t('vault.sent.bearer')
      : item.sentAs === 'header'
        ? t('vault.sent.header', { name: item.headerName ?? '' })
        : t('vault.sent.basic', { name: item.basicUser ?? '' });
  return (
    <>
      <Detail label={t('vault.fields.address')} copy={item.address}>
        {bare(item.address)}
      </Detail>
      <SecretDetail
        label={t('vault.fields.key')}
        what={t('vault.fields.theKey')}
        mask={t('vault.masked', { hint: item.hint })}
        item={item}
        path={path}
      />
      <Detail label={t('vault.fields.sent')}>{sent}</Detail>
      <Detail label={t('vault.variable.forCommands')} mono={Boolean(item.commandVar)}>
        {item.commandVar ?? t('vault.variable.notForCommands')}
      </Detail>
      {item.headers.map(([name, value]) => (
        <Detail key={name} label={t('vault.fields.header', { name })} mono>
          {value}
        </Detail>
      ))}
    </>
  );
}

function ItemPage({
  item,
  path,
  base,
  spaceId,
  spaceName,
  flash,
  assistants,
  items,
  onEdit,
}: {
  item: VaultItem | undefined;
  path: string;
  base: string;
  spaceId: string;
  spaceName: string;
  flash?: Flash;
  assistants: AssistantView[];
  items: VaultItem[];
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [removing, setRemoving] = useState(false);
  const [access, setAccess] = useState(false);
  const [copying, setCopying] = useState(false);
  const back = (
    <Link className="icon-button" to={base} aria-label={t('vault.back')} title={t('vault.back')}>
      <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
    </Link>
  );
  if (!item)
    return (
      <div className="page stack-24 vault-page">
        <PageHead back={back} title={t('vault.title')} />
        <PageState icon={SearchX} title={t('vault.missing')} text={t('pageState.gone')}>
          <Link className="button primary" to={base}>
            {t('vault.back')}
          </Link>
        </PageState>
      </div>
    );
  const mayUse = (
    <section className="stack-8">
      <h2>{t('vault.access.title')}</h2>
      {item.kind === 'note' ? (
        <div className="card vault-who">
          <EyeOff size={18} aria-hidden="true" />
          <p>{t('vault.note.forYou')}</p>
        </div>
      ) : (
        <>
          <Who item={item} assistants={assistants} onChange={() => setAccess(true)} />
          <AlwaysAllowed item={item} assistants={assistants} path={path} spaceId={spaceId} />
        </>
      )}
    </section>
  );
  return (
    <div className="page stack-24 vault-page">
      <div className="stack-8">
        <PageHead
          back={
            <>
              {back}
              <ItemTile item={item} path={path} />
            </>
          }
          title={<bdi>{item.title}</bdi>}
          intro={
            <>
              {item.kind === 'document' ? <DocumentKind item={item} /> : t(`vault.kinds.${item.kind}.one`)}
              {item.kind === 'ssh' && (
                <>
                  {' · '}
                  <bdi>{serverOf(item)}</bdi>
                </>
              )}
              {item.note && (
                <>
                  {' · '}
                  <bdi>{item.note}</bdi>
                </>
              )}
            </>
          }
          action={
            <div className="row">
              <Button onClick={onEdit}>
                <Pencil size={16} aria-hidden="true" />
                <span className="vault-edit-word">{t('vault.edit')}</span>
              </Button>
              <RowMenu
                label={t('vault.more', { title: item.title })}
                items={[
                  {
                    label: t('vault.copy.action'),
                    icon: <CopyPlus size={16} aria-hidden="true" />,
                    onSelect: () => setCopying(true),
                  },
                  {
                    label: t('vault.remove'),
                    icon: <Trash2 size={16} aria-hidden="true" />,
                    danger: true,
                    onSelect: () => setRemoving(true),
                  },
                ]}
              />
            </div>
          }
        />
        {item.kind !== 'document' && <Marks item={item} all />}
      </div>
      {flash && flash.notice !== 'removed' && <FlashNotice flash={flash} />}
      {item.kind === 'document' && <DocumentEnd item={item} />}
      {item.kind === 'ssh' && <SshConnection item={item} path={path} spaceId={spaceId} />}
      {item.kind === 'ssh' && mayUse}
      <section className="stack-8">
        <h2 className={item.kind === 'ssh' ? undefined : 'visually-hidden'}>{t('vault.details')}</h2>
        {item.kind !== 'contact' && <Unlocked />}
        <dl className={`card vault-fields ${item.kind === 'ssh' || item.kind === 'document' ? 'lines' : ''}`}>
          {item.kind === 'apiKey' ? (
            <KeyDetails item={item} path={path} />
          ) : item.kind === 'ssh' ? (
            <SshDetails item={item} path={path} />
          ) : item.kind === 'card' ? (
            <CardDetails item={item} path={path} base={base} items={items} />
          ) : item.kind === 'document' ? (
            <DocumentDetails item={item} path={path} />
          ) : item.kind === 'contact' ? (
            <ContactDetails item={item} />
          ) : item.kind === 'variable' ? (
            <VariableDetails item={item} path={path} />
          ) : item.kind === 'note' ? (
            <NoteDetails item={item} path={path} />
          ) : (
            <LoginDetails item={item} path={path} />
          )}
        </dl>
      </section>
      {item.kind !== 'ssh' && mayUse}
      <History item={item} path={path} />
      {access && (
        <AccessDialog
          item={item}
          assistants={assistants}
          spaceName={spaceName}
          path={path}
          spaceId={spaceId}
          onClose={() => setAccess(false)}
        />
      )}
      <Remove
        item={removing ? item : null}
        path={path}
        spaceId={spaceId}
        onClose={() => setRemoving(false)}
        onRemoved={() => navigate(base, { replace: true, state: { flash: { notice: 'removed', title: item.title } } })}
      />
      {copying && (
        <CopyDialog
          item={item}
          path={path}
          spaceId={spaceId}
          onClose={() => setCopying(false)}
          onCopied={(copy, space) => {
            setCopying(false);
            navigate(`${base}/${item.id}`, { replace: true, state: { flash: copiedFlash(copy, space) } });
          }}
        />
      )}
    </div>
  );
}

function Remove({
  item,
  path,
  spaceId,
  onClose,
  onRemoved,
}: {
  item: VaultItem | null;
  path: string;
  spaceId: string;
  onClose: () => void;
  onRemoved?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    if (!item) return;
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `${path}/${item.id}`).catch((cause) => {
        // Already gone counts as removed.
        if (!(cause instanceof ApiError && cause.status === 404)) throw cause;
      });
      onRemoved?.();
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open={item !== null}
      title={t('vault.removeTitle', { title: item?.title ?? '' })}
      body={
        <>
          <p>{item?.kind === 'note' ? t('vault.removeNoteBody') : t('vault.removeBody')}</p>
          {error && <Notice tone="error">{error}</Notice>}
        </>
      }
      confirmLabel={t('vault.remove')}
      busy={busy}
      onClose={onClose}
      onConfirm={() => void remove()}
    />
  );
}

type Draft = {
  note: string;
  address: string;
  key: string;
  sentAs: VaultSentAs;
  headerName: string;
  basicUser: string;
  headers: [string, string][];
  toCommands: boolean;
  commandVar: string;
};

function KeyForm({
  path,
  spaceId,
  item,
  items,
  onClose,
}: {
  path: string;
  spaceId: string;
  item: ApiKeyItem | null;
  items: VaultItem[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const ids = useId();
  const [expires, setExpires] = useState(item?.expires ?? '');
  const [draft, setDraft] = useState<Draft>({
    note: item?.note ?? '',
    address: item?.address ?? '',
    key: '',
    sentAs: item?.sentAs ?? 'bearer',
    headerName: item?.headerName ?? '',
    basicUser: item?.basicUser ?? '',
    headers: item?.headers.map(([name, value]) => [name, value] as [string, string]) ?? [],
    toCommands: Boolean(item?.commandVar),
    commandVar: item?.commandVar ?? '',
  });
  const name = useName(item, siteName(draft.address));
  const [problems, setProblems] = useState<VaultProblems>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [peek, setPeek] = useState(false);
  const set = (change: Partial<Draft>) => setDraft((old) => ({ ...old, ...change }));
  const problem = (field: keyof VaultProblems) => (problems[field] ? t(`vault.problems.${problems[field]}`) : null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const body: ApiKeyInput = {
      title: name.saved,
      note: draft.note,
      address: draft.address,
      ...(draft.key ? { key: draft.key } : {}),
      sentAs: draft.sentAs,
      headerName: draft.sentAs === 'header' ? draft.headerName : null,
      basicUser: draft.sentAs === 'basic' ? draft.basicUser : null,
      headers: draft.headers.filter(([name, value]) => name.trim() || value.trim()),
      commandVar: draft.toCommands ? draft.commandVar.trim() : null,
    };
    const found = apiKeyProblems(ApiKeyInputSchema.parse(body), item !== null);
    // The name comes from the address: one problem, not two.
    if (found.address) delete found.title;
    if (!found.commandVar && body.commandVar && variableTaken(items, body.commandVar, item?.id))
      found.commandVar = 'variableTaken';
    setFailed(null);
    if (Object.keys(found).length) return showProblems(event.currentTarget, () => setProblems(found));
    setProblems(found);
    setBusy(true);
    try {
      const saved = item
        ? await api<VaultItem>('PATCH', `${path}/${item.id}`, { ...body, expires: expires || null })
        : await api<VaultItem>('POST', path, { kind: 'apiKey', ...body, expires: expires || null });
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['vault-history', saved.id] });
      onClose();
      navigate(location.pathname, { replace: true, state: { flash: { notice: 'saved', title: saved.title } } });
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const id = (field: string) => `${ids}-${field}`;
  const described = (field: keyof VaultProblems, hint = true) =>
    [hint ? `${id(field)}-hint` : '', problems[field] ? `${id(field)}-error` : ''].filter(Boolean).join(' ') ||
    undefined;
  const fieldError = (field: keyof VaultProblems) =>
    problems[field] && (
      <p id={`${id(field)}-error`} className="field-error">
        {problem(field)}
      </p>
    );

  return (
    <Dialog
      open
      busy={busy}
      icon={<KindTile kind="apiKey" />}
      title={item ? t('vault.form.editTitle', { title: item.title }) : t('vault.form.addTitle')}
      onClose={onClose}
    >
      <form className="stack vault-form" onSubmit={save} noValidate autoComplete="off">
        {failed && <Notice tone="error">{failed}</Notice>}
        <div className="field">
          <label className="label" htmlFor={id('address')}>
            {t('vault.form.address')}
          </label>
          <input
            id={id('address')}
            className="input vault-mono"
            type="url"
            inputMode="url"
            dir="ltr"
            {...NO_FILL}
            placeholder={t('vault.form.addressPlaceholder')}
            value={draft.address}
            aria-invalid={problems.address ? true : undefined}
            aria-describedby={described('address')}
            onChange={(event) => set({ address: event.target.value })}
          />
          <p id={`${id('address')}-hint`} className="supporting">
            {t('vault.form.addressHint')}
          </p>
          {fieldError('address')}
        </div>
        <div className="field">
          <label className="label" htmlFor={id('key')}>
            {item ? t('vault.form.keyKeep') : t('vault.form.key')}
          </label>
          <div className="vault-secret-input">
            <input
              id={id('key')}
              className="input vault-mono"
              type={peek ? 'text' : 'password'}
              dir="ltr"
              {...NO_FILL}
              spellCheck={false}
              value={draft.key}
              aria-invalid={problems.key ? true : undefined}
              aria-describedby={described('key')}
              onChange={(event) => set({ key: event.target.value })}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={peek ? t('vault.form.hide') : t('vault.form.peek')}
              title={peek ? t('vault.form.hide') : t('vault.form.peek')}
              aria-pressed={peek}
              onClick={() => setPeek(!peek)}
            >
              {peek ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          <p id={`${id('key')}-hint`} className="supporting">
            {item ? t('vault.form.keyKeepHint', { hint: item.hint }) : t('vault.form.keyHint')}
          </p>
          {fieldError('key')}
        </div>
        <TextField
          id={id('title')}
          label={t('vault.form.title')}
          hint={t('vault.form.titleHint')}
          problem={problem('title')}
          value={name.shown}
          onChange={name.set}
          input={{ placeholder: name.saved || t('vault.form.titleFrom') }}
        />
        <MoreOptions
          what={t('vault.form.moreWhat')}
          startOpen={Boolean(
            item && (item.sentAs !== 'bearer' || item.headers.length || item.commandVar || item.note || item.expires),
          )}
          problems={problems}
          fields={['headerName', 'basicUser', 'headers', 'commandVar']}
        >
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.form.sentAs')}</legend>
            {(['bearer', 'header', 'basic'] as const).map((way) => (
              <label key={way} className="choice">
                <input
                  type="radio"
                  name={id('sent')}
                  value={way}
                  checked={draft.sentAs === way}
                  onChange={() => set({ sentAs: way })}
                />
                <span className="tight">
                  <span className="label">{t(`vault.form.${way}`)}</span>
                  <span className="supporting">{t(`vault.form.${way}Hint`)}</span>
                </span>
              </label>
            ))}
            {draft.sentAs === 'header' && (
              <div className="field">
                <label className="label" htmlFor={id('headerName')}>
                  {t('vault.form.headerName')}
                </label>
                <input
                  id={id('headerName')}
                  className="input vault-mono"
                  dir="ltr"
                  {...NO_FILL}
                  placeholder={t('vault.form.headerNamePlaceholder')}
                  value={draft.headerName}
                  aria-invalid={problems.headerName ? true : undefined}
                  aria-describedby={described('headerName', false)}
                  onChange={(event) => set({ headerName: event.target.value })}
                />
                {fieldError('headerName')}
              </div>
            )}
            {draft.sentAs === 'basic' && (
              <div className="field">
                <label className="label" htmlFor={id('basicUser')}>
                  {t('vault.form.basicUser')}
                </label>
                <input
                  id={id('basicUser')}
                  className="input"
                  dir="ltr"
                  {...NO_FILL}
                  value={draft.basicUser}
                  aria-invalid={problems.basicUser ? true : undefined}
                  aria-describedby={described('basicUser', false)}
                  onChange={(event) => set({ basicUser: event.target.value })}
                />
                {fieldError('basicUser')}
              </div>
            )}
          </fieldset>
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.form.headers')}</legend>
            <p id={`${id('headers')}-hint`} className="supporting">
              {t('vault.form.headersHint')}
            </p>
            {draft.headers.map(([name, value], n) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
              <div key={n} className="vault-pair">
                <input
                  className="input vault-mono"
                  dir={name ? 'ltr' : undefined}
                  {...NO_FILL}
                  aria-label={t('vault.form.headerNameN', { n: n + 1 })}
                  placeholder={t('vault.form.name')}
                  value={name}
                  aria-invalid={problems.headers ? true : undefined}
                  onChange={(event) =>
                    set({ headers: draft.headers.map((row, k) => (k === n ? [event.target.value, row[1]] : row)) })
                  }
                />
                <input
                  className="input vault-mono"
                  dir={value ? 'ltr' : undefined}
                  {...NO_FILL}
                  aria-label={t('vault.form.headerValueN', { n: n + 1 })}
                  placeholder={t('vault.form.value')}
                  value={value}
                  aria-invalid={problems.headers ? true : undefined}
                  onChange={(event) =>
                    set({ headers: draft.headers.map((row, k) => (k === n ? [row[0], event.target.value] : row)) })
                  }
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('vault.form.removeHeader', { n: n + 1 })}
                  title={t('vault.form.removeHeader', { n: n + 1 })}
                  onClick={() => set({ headers: draft.headers.filter((_, k) => k !== n) })}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            ))}
            {fieldError('headers')}
            <div>
              <Button
                variant="tonal"
                disabled={draft.headers.length >= VAULT_HEADERS}
                onClick={() => set({ headers: [...draft.headers, ['', '']] })}
              >
                <Plus size={16} aria-hidden="true" />
                {t('vault.form.addHeader')}
              </Button>
            </div>
          </fieldset>
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.variable.onComputer')}</legend>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.toCommands}
                onChange={(event) => set({ toCommands: event.target.checked })}
              />
              {t('vault.variable.keyToCommands')}
            </label>
            {draft.toCommands ? (
              <div className="field">
                <label className="label" htmlFor={id('commandVar')}>
                  {t('vault.variable.name')}
                </label>
                <input
                  id={id('commandVar')}
                  className="input vault-mono"
                  dir="ltr"
                  autoCapitalize="characters"
                  spellCheck={false}
                  {...NO_FILL}
                  placeholder={t('vault.variable.keyPlaceholder')}
                  value={draft.commandVar}
                  aria-invalid={problems.commandVar ? true : undefined}
                  aria-describedby={described('commandVar')}
                  onChange={(event) => set({ commandVar: event.target.value })}
                />
                <p id={`${id('commandVar')}-hint`} className="supporting">
                  {t('vault.variable.keyOnHint')}
                </p>
                {fieldError('commandVar')}
              </div>
            ) : (
              <p className="supporting">{t('vault.variable.keyOff')}</p>
            )}
          </fieldset>
          <Note value={draft.note} onChange={(note) => set({ note })} />
          <ExpiresField value={expires} onChange={setExpires} />
        </MoreOptions>
        <VaultPromise>{t(draft.toCommands ? 'vault.form.promiseCommands' : 'vault.form.promise')}</VaultPromise>
        <Foot busy={busy} onClose={onClose} />
      </form>
    </Dialog>
  );
}

// The names of a list of assistants, joined in the interface's language.
function useNames() {
  const { i18n } = useTranslation();
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  return (people: AssistantView[]) => list.format(people.map((one) => isolate(one.name)));
}

function split(item: VaultItem, assistants: AssistantView[]) {
  const kept = assistants.filter((one) => item.except.includes(one.id));
  const allowed = assistants.filter((one) => !item.except.includes(one.id));
  return { kept, allowed };
}

// At the end of a row: the assistants that may use the item, or that none can.
function MayUse({ item, assistants }: { item: VaultItem; assistants: AssistantView[] }) {
  const { t } = useTranslation();
  const { allowed } = split(item, assistants);
  if (item.kind !== 'note' && assistants.length === 0) return null;
  if (item.kind !== 'note' && allowed.length > 0) return <AssistantStack assistants={allowed} />;
  return (
    <span className="supporting vault-only">
      <EyeOff size={14} aria-hidden="true" />
      {t(item.kind === 'note' ? 'vault.marks.onlyYou' : 'vault.marks.none')}
    </span>
  );
}

// When the item ends (`all`, on its page: also a later date), and in the list whether it asks; its page says that in words.
function Marks({ item, all = false }: { item: VaultItem; all?: boolean }) {
  const { t } = useTranslation();
  const expiry = useExpiryMark(item, all);
  const marks: Mark[] = expiry ? [expiry] : [];
  if (item.kind === 'ssh' && !item.fingerprint && !all)
    marks.push({
      key: 'untested',
      tone: 'warning',
      icon: <PlugZap size={14} aria-hidden="true" />,
      words: t('vault.ssh.untested'),
    });
  if (item.ask && item.kind !== 'variable' && !all)
    marks.push({ key: 'ask', icon: <Hand size={14} aria-hidden="true" />, words: t('vault.marks.ask') });
  if (!marks.length) return null;
  return (
    <span className="vault-marks">
      {marks.map((mark) => (
        <span key={mark.key} className={`pill vault-mark${mark.tone ? ` ${mark.tone}` : ''}`}>
          {mark.icon}
          <bdi>{mark.words}</bdi>
        </span>
      ))}
    </span>
  );
}

// These ask every time, so there is nothing to choose.
const ALWAYS_ASKS: VaultItem['kind'][] = ['card', 'ssh', 'document'];

// Commands on an assistant's computer get the item's value, always without a card.
const forCommands = (item: VaultItem) => item.kind === 'variable' || (item.kind === 'apiKey' && !!item.commandVar);

// Who may use the item and whether they ask, in one line.
function Who({ item, assistants, onChange }: { item: VaultItem; assistants: AssistantView[]; onChange: () => void }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const names = useNames();
  const { kept, allowed } = split(item, assistants);
  const nobody = kept.length > 0 && !allowed.length;
  const asks =
    item.kind === 'variable'
      ? 'free'
      : item.ask || ALWAYS_ASKS.includes(item.kind)
        ? 'ask'
        : item.kind === 'apiKey'
          ? 'key'
          : 'free';
  // Never ask and Auto overrule the item, but not a card: it asks unless Never ask has a limit for all payments.
  const how =
    asks === 'free' || item.kind === 'card' || me.user.approvalMode === 'ask'
      ? asks
      : me.user.approvalMode === 'auto'
        ? asks === 'key'
          ? 'autoKey'
          : 'auto'
        : 'free';
  const trusted = item.always.some(
    (one) => how === 'ask' || ((how === 'key' || how === 'autoKey') && one.use === 'change'),
  );
  const more = [
    t('vault.access.later'),
    ...(how === 'key' || how === 'autoKey' ? [t('vault.access.freeKey')] : []),
    ...(trusted ? [t('vault.access.askExcept')] : []),
    ...(forCommands(item) ? [t('vault.access.commands')] : []),
  ];
  return (
    <>
      <div className="card vault-who">
        {allowed.length > 0 ? <AssistantStack assistants={allowed} /> : <UserX size={18} aria-hidden="true" />}
        <div className="stack-4">
          <p className="label">
            {nobody
              ? t('vault.access.none')
              : kept.length
                ? t(`vault.access.except.${how}`, { names: names(kept) })
                : t(`vault.access.all.${how}`)}
          </p>
          {(nobody ? [] : more).map((line) => (
            <p key={line} className="supporting">
              {line}
            </p>
          ))}
        </div>
        <Button aria-label={t('vault.access.changeWho')} onClick={onChange}>
          {t('vault.access.change')}
        </Button>
      </div>
      {!nobody && asks !== 'free' && <ModeNote mode={me.user.approvalMode} card={item.kind === 'card'} />}
    </>
  );
}

// The assistants that no longer ask for a use of the item, after Always allow on its card, and taking that back.
function AlwaysAllowed({
  item,
  assistants,
  path,
  spaceId,
}: {
  item: VaultItem;
  assistants: AssistantView[];
  path: string;
  spaceId: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const rows = item.always.flatMap(({ assistantId, use }) => {
    const assistant = assistants.find((one) => one.id === assistantId);
    return assistant ? [{ key: `${assistantId}/${use}`, assistant, use }] : [];
  });
  if (!rows.length) return null;
  const askAgain = async (key: string) => {
    setBusy(key);
    setFailed(null);
    try {
      await api<VaultItem>('DELETE', `${path}/${item.id}/always/${key}`);
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['vault-history', item.id] });
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="card stack-8 vault-always">
      <h3 className="label">{t('vault.always.title')}</h3>
      {failed && <Notice tone="error">{failed}</Notice>}
      <ul className="list">
        {rows.map(({ key, assistant, use }) => (
          <li key={key}>
            <AssistantMark assistant={assistant} size="small" />
            <span className="tight vault-always-text">
              <span className="label">
                <bdi>{assistant.name}</bdi>
              </span>
              <span className="supporting">{t(`vault.always.${use}`)}</span>
            </span>
            <Button
              busy={busy === key}
              disabled={busy !== null}
              aria-label={t('vault.always.askAgainFor', { name: assistant.name, use: t(`vault.always.${use}`) })}
              onClick={() => void askAgain(key)}
            >
              {t('vault.always.askAgain')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AccessDialog({
  item,
  assistants,
  spaceName,
  path,
  spaceId,
  onClose,
}: {
  item: VaultItem;
  assistants: AssistantView[];
  spaceName: string;
  path: string;
  spaceId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const ids = useId();
  const [except, setExcept] = useState<string[]>(item.except);
  const [mode, setMode] = useState<'all' | 'except'>(item.except.length ? 'except' : 'all');
  const [ask, setAsk] = useState(item.ask);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFailed(null);
    try {
      const body: VaultAccess = { except: mode === 'all' ? [] : except, ask };
      await api<VaultItem>('PUT', `${path}/${item.id}/access`, body);
      await queryClient.invalidateQueries({ queryKey: ['vault', spaceId] });
      void queryClient.invalidateQueries({ queryKey: ['vault-history', item.id] });
      onClose();
    } catch (cause) {
      setFailed(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open busy={busy} title={t('vault.access.title')} onClose={onClose}>
      <form className="stack vault-form" onSubmit={save} noValidate>
        {failed && <Notice tone="error">{failed}</Notice>}
        <fieldset className="plain-fieldset stack-8">
          <legend className="label">{t('vault.access.assistantsIn', { space: spaceName })}</legend>
          <label className="choice">
            <input type="radio" name={`${ids}-mode`} checked={mode === 'all'} onChange={() => setMode('all')} />
            <span className="tight">
              <span className="label">{t('vault.access.allOption')}</span>
              <span className="supporting">{t('vault.access.allHint')}</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={`${ids}-mode`} checked={mode === 'except'} onChange={() => setMode('except')} />
            <span className="tight">
              <span className="label">{t('vault.access.exceptOption')}</span>
              <span className="supporting">{t('vault.access.exceptHint')}</span>
            </span>
          </label>
          {mode === 'except' && (
            <fieldset className="plain-fieldset stack-8 vault-except">
              <legend className="label">{t('vault.access.keepFrom')}</legend>
              <ul className="list-plain stack-8">
                {assistants.map((assistant) => (
                  <li key={assistant.id}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={except.includes(assistant.id)}
                        onChange={(event) =>
                          setExcept((old) =>
                            event.target.checked ? [...old, assistant.id] : old.filter((one) => one !== assistant.id),
                          )
                        }
                      />
                      <AssistantMark assistant={assistant} size="small" />
                      <span className="tight">
                        <span className="label">
                          <bdi>{assistant.name}</bdi>
                        </span>
                        {assistant.about && (
                          <span className="supporting" dir="auto">
                            {assistant.about}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
        </fieldset>
        {!ALWAYS_ASKS.includes(item.kind) && item.kind !== 'variable' && (
          <fieldset className="plain-fieldset stack-8">
            <legend className="label">{t('vault.access.when')}</legend>
            <label className="choice">
              <input type="radio" name={`${ids}-ask`} checked={!ask} onChange={() => setAsk(false)} />
              <span className="tight">
                <span className="label">{t('vault.access.free')}</span>
                <span className="supporting">{t('vault.access.freeHint')}</span>
              </span>
            </label>
            <label className="choice">
              <input type="radio" name={`${ids}-ask`} checked={ask} onChange={() => setAsk(true)} />
              <span className="tight">
                <span className="label">{t('vault.access.ask')}</span>
                <span className="supporting">{t('vault.access.askHint')}</span>
              </span>
            </label>
          </fieldset>
        )}
        {forCommands(item) && <p className="supporting">{t('vault.access.commands')}</p>}
        <div className="row spread vault-foot">
          <button type="button" className="button quiet" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <Button type="submit" variant="primary" busy={busy}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// The name of an item's own value in its history, and the words for replacing it.
const MAIN_VALUE = {
  login: 'vault.login.password',
  apiKey: 'vault.fields.key',
  ssh: 'vault.ssh.privateKey',
  card: 'vault.card.number',
  document: 'vault.document.number',
  contact: 'vault.fields.key',
  variable: 'vault.variable.value',
  note: 'vault.note.text',
} as const;
const REPLACED = {
  login: 'vault.history.passwordReplaced',
  apiKey: 'vault.history.keyReplaced',
  ssh: 'vault.history.keyReplaced',
  card: 'vault.history.numberReplaced',
  document: 'vault.history.documentReplaced',
  contact: 'vault.history.changed',
  variable: 'vault.history.valueReplaced',
  note: 'vault.history.textReplaced',
} as const;

// A document's detail, as its history names it: “@birth”.
const sealedLabel = (field: string | null, t: TFunction) => {
  const name = DOCUMENT_SEALED.find((one) => field === `@${one}`);
  return name && t(`vault.document.${name}`);
};

const HISTORY_ICON: Partial<Record<VaultEvent['what'], typeof Plus>> = {
  added: Plus,
  imported: FileUp,
  copiedFrom: CopyPlus,
  copiedTo: CopyPlus,
  shown: Eye,
  copied: Copy,
  access: Users,
  used: Bot,
  trusted: ShieldCheck,
};
function HistoryIcon({ what }: { what: VaultEvent['what'] }) {
  const Icon = HISTORY_ICON[what] ?? Pencil;
  return <Icon size={16} className="vault-history-icon" aria-hidden="true" />;
}

function History({ item, path }: { item: VaultItem; path: string }) {
  const { t } = useTranslation();
  const { me } = useOutletContext<ShellContext>();
  const timeZone = me.user.timeZone ?? me.serverTimeZone;
  const history = useQuery({
    queryKey: ['vault-history', item.id],
    queryFn: () => api<VaultEvent[]>('GET', `${path}/${item.id}/history`),
  });
  return (
    <section className="stack-8">
      <h2>{t('vault.history.title')}</h2>
      {history.isPending ? (
        <Loading shape="rows" />
      ) : !history.data ? (
        <Notice tone="error">
          <p>{t('vault.history.failed')}</p>
        </Notice>
      ) : history.data.length === 0 ? (
        <p className="supporting">{t('vault.history.none')}</p>
      ) : (
        <ul className="card list vault-history">
          {history.data.map((event) => (
            <li key={event.id}>
              <HistoryIcon what={event.what} />
              <span className="grow">
                {event.what === 'shown' || event.what === 'copied'
                  ? t(`vault.history.field.${event.what}`, {
                      field:
                        event.field === '@totp'
                          ? t('vault.login.code')
                          : event.field === '@cvc'
                            ? t('vault.card.cvc')
                            : event.field === '@passphrase'
                              ? t('vault.ssh.passphrase')
                              : event.field === '@backup'
                                ? t('vault.login.backup')
                                : (sealedLabel(event.field, t) ?? event.field ?? t(MAIN_VALUE[item.kind])),
                    })
                  : event.what === 'added' && event.field
                    ? t('vault.history.made', { detail: event.field })
                    : event.what === 'keyReplaced'
                      ? t(REPLACED[item.kind])
                      : event.what === 'used'
                        ? t('vault.history.used', { detail: event.field ?? '' })
                        : event.what === 'copiedFrom' || event.what === 'copiedTo'
                          ? t(`vault.history.${event.what}`, { space: event.field ?? '' })
                          : t(`vault.history.${event.what}`)}
              </span>
              <span className="supporting">
                {formatDate(event.at, { timeZone, dateStyle: 'medium', timeStyle: 'short' })}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="supporting">{t('vault.history.note')}</p>
    </section>
  );
}
