import type { CatalogPlugin, PluginToolView, PluginView, ToolRule } from '@app/contracts';
import {
  ArrowLeft,
  BadgeCheck,
  ChevronDown,
  ChevronUp,
  Eye,
  GitBranch,
  Pencil,
  Server,
  Terminal,
  Users,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { errorText } from '../api';
import { SpaceMark } from '../app/sidebar';
import { TextToggle } from '../components/overlay';
import { commaList } from '../i18n/format';

// What a link to a plugin's page hands on, for the back link there: what the list shows now.
export function useListState() {
  const { search, state } = useLocation();
  return search ? { search } : state;
}

// Back to the list of plugins, as it was when one of its plugins was opened.
export function BackToPlugins({ base }: { base: string }) {
  const { t } = useTranslation();
  const search = (useLocation().state as { search?: string } | null)?.search ?? '';
  return (
    <Link className="icon-button" to={`${base}${search}`} aria-label={t('plugins.back')} title={t('plugins.back')}>
      <ArrowLeft size={18} className="flip-rtl" aria-hidden="true" />
    </Link>
  );
}

const SIDE = 32;

// Whether a picture reaches all four sides of its square, as one with a background of its own does. `data` is its
// SIDE × SIDE pixels, four bytes each, the last one how solid it is.
export function reachesSides(data: ArrayLike<number>): boolean {
  const solid = (x: number, y: number) => (data[(y * SIDE + x) * 4 + 3] ?? 0) > 200;
  const middle = SIDE / 2;
  const last = SIDE - 2;
  return solid(middle, 1) && solid(middle, last) && solid(1, middle) && solid(last, middle);
}

// What is known of each picture, by its name, which changes with the picture.
const fills = new Map<string, boolean>();

function look(name: string, image: HTMLImageElement): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = SIDE;
  canvas.height = SIDE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  // An SVG may name no size.
  const { naturalWidth: width, naturalHeight: height } = image;
  const scale = width && height ? SIDE / Math.max(width, height) : 0;
  const [across, down] = scale ? [width * scale, height * scale] : [SIDE, SIDE];
  let full = false;
  try {
    context?.drawImage(image, (SIDE - across) / 2, (SIDE - down) / 2, across, down);
    full = !!context && reachesSides(context.getImageData(0, 0, SIDE, SIDE).data);
  } catch {
    // A browser that does not let the pixels be read: the picture keeps its margin.
  }
  fills.set(name, full);
  return full;
}

// A plugin's picture from the catalog: one with a background of its own fills the tile, any other has a margin. One
// without a picture, or whose picture cannot be had, shows its first letter on a soft colour chosen from its id.
export function PluginIcon({
  plugin,
  small,
}: {
  plugin: { id: string; name: string; icon?: string | undefined };
  small?: boolean;
}) {
  const [missing, setMissing] = useState<string>();
  const [full, setFull] = useState<string>();
  const { icon } = plugin;
  if (icon && icon !== missing)
    return (
      <span
        className={`space-mark plugin-logo ${small ? '' : 'large'} ${full === icon || fills.get(icon) ? 'full' : ''}`}
        aria-hidden="true"
      >
        <img
          src={`/api/plugins/icons/${icon}`}
          alt=""
          loading="lazy"
          onLoad={(event) => {
            // Another copy on the page may have looked already, after this one was drawn.
            if (fills.get(icon) ?? look(icon, event.currentTarget)) setFull(icon);
          }}
          onError={() => setMissing(icon)}
        />
      </span>
    );
  return <SpaceMark space={{ id: plugin.id, name: plugin.name, photo: null }} large={!small} />;
}

export const TIER_ICON = {
  verified: BadgeCheck,
  community: Users,
  own: Pencil,
  github: GitBranch,
  server: Server,
  program: Terminal,
} as const;

// Who stands behind a plugin: the catalog's two kinds, the person who wrote it, or GitHub, unreviewed.
export function TierBadge({ tier }: { tier: CatalogPlugin['tier'] | 'own' | 'github' | 'server' | 'program' }) {
  const { t } = useTranslation();
  const Icon = TIER_ICON[tier];
  return (
    <span className="badge plugin-badge" title={t(`plugins.tierText.${tier}`)}>
      <Icon size={14} aria-hidden="true" />
      {t(`plugins.tier.${tier}`)}
    </span>
  );
}

// What a plugin holds: a server's tools, or "2 skills · 4 servers".
export function useHolds() {
  const { t } = useTranslation();
  const of = ({ skills, servers }: { skills: number; servers: number }) =>
    [
      skills > 0 && t('plugins.skillCount', { count: skills }),
      servers > 0 && t('plugins.serverCount', { count: servers }),
    ]
      .filter(Boolean)
      .join(' · ');
  return {
    of,
    plugin: (plugin: PluginView) =>
      plugin.tools
        ? t('plugins.toolCount', { count: plugin.tools.length })
        : of({ skills: plugin.skills.length, servers: plugin.servers?.length ?? 0 }),
  };
}

// What an account that stopped working needs, and the first such account of a plugin.
export const accountNeeds = ({ signIn }: { signIn: boolean }) =>
  signIn ? ('plugins.accounts.needsSignIn' as const) : ('plugins.accounts.needsKey' as const);
export const brokenAccount = (plugin: PluginView, assistantId?: string) =>
  plugin.server?.accounts.find(
    (account) =>
      account.needsSignIn && (assistantId === undefined || plugin.accountGrants?.[assistantId]?.[account.id]),
  );

// The tools that say they only read, and the ones that can change things.
const groupsOf = (tools: PluginToolView[]) =>
  [
    { id: 'reads' as const, Icon: Eye, tools: tools.filter((tool) => tool.readOnly) },
    { id: 'changes' as const, Icon: Pencil, tools: tools.filter((tool) => !tool.readOnly) },
  ].filter((group) => group.tools.length > 0);

// A tool's name and what it says it does. Long words show two lines until they are pressed.
function ToolAbout({ tool }: { tool: PluginToolView }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const long = tool.description.length > 120 || tool.description.includes('\n');
  return (
    <div className="stack-4 grow">
      <code className="plugin-tool">{tool.name}</code>
      {tool.description && (
        <span className={`supporting tool-words${long && !open ? ' cut' : ''}`} dir="auto">
          {tool.description}
        </span>
      )}
      {long && (
        <span className="supporting">
          <TextToggle
            label={t(open ? 'plugins.tools.less' : 'plugins.tools.more')}
            name={t(open ? 'plugins.tools.lessOf' : 'plugins.tools.moreOf', { name: tool.name })}
            expanded={open}
            onClick={() => setOpen(!open)}
          />
        </span>
      )}
      {tool.onlyViews && <span className="supporting">{t('plugins.server.onlyViews')}</span>}
    </div>
  );
}

// What a server brings, before it is added: how many tools only read and how many can change things. Each row opens to
// the tools themselves.
export function ToolSummary({ tools }: { tools: PluginToolView[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const id = useId();
  if (tools.length === 0) return <p className="supporting">{t('plugins.server.noTools')}</p>;
  // Few tools with short words say what they do; many are named.
  const inShort = (some: PluginToolView[]) =>
    some.length <= 5 && some.every((tool) => tool.description && tool.description.length <= 60)
      ? some.map((tool) => tool.description.replace(/[.\s]*$/, '.')).join(' ')
      : commaList(some.map((tool) => tool.name));
  return (
    <ul className="card list tool-summary">
      {groupsOf(tools).map(({ id: group, Icon, tools: some }) => (
        <li key={group}>
          <button
            type="button"
            className="tool-group"
            data-group={group}
            aria-expanded={open === group}
            aria-controls={`${id}-${group}`}
            onClick={() => setOpen(open === group ? null : group)}
          >
            <Icon size={18} aria-hidden="true" />
            <span className="tight grow">
              <span>
                <span className="label">{t(`plugins.tools.${group}`)}</span>
                <span className="supporting">
                  {' · '}
                  {t('plugins.toolCount', { count: some.length })}
                </span>
              </span>
              {open !== group && (
                <span className="supporting tool-words cut" dir="auto">
                  {inShort(some)}
                </span>
              )}
            </span>
            {open === group ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
          </button>
          <ul id={`${id}-${group}`} className="list" hidden={open !== group}>
            {some.map((tool) => (
              <li key={tool.name}>
                <ToolAbout tool={tool} />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

// More tools than this get a search box.
const SEARCH_FROM = 10;
const RULES = ['allow', 'ask', 'block'] as const satisfies readonly ToolRule[];

// A saved server's tools with the rule of each on one account: Allow, Ask or Block.
export function ToolRules({
  tools,
  account,
  narrowOnly = false,
  onRule,
}: {
  tools: PluginToolView[];
  // Not there: the server has no account, and so no rules.
  account?: { id: string };
  narrowOnly?: boolean;
  onRule: (tool: PluginToolView, accountId: string, rule: ToolRule) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  if (tools.length === 0) return <p className="supporting">{t('plugins.server.noTools')}</p>;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = tools.filter((tool) => {
    const text = `${tool.name} ${tool.description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <>
      {tools.length > SEARCH_FROM && (
        <input
          type="search"
          className="input"
          aria-label={t('plugins.tools.search', { count: tools.length })}
          placeholder={t('plugins.tools.search', { count: tools.length })}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      {found.length === 0 ? (
        <p className="supporting" role="status">
          {t('plugins.tools.none')}
        </p>
      ) : (
        <div className="card tool-rules">
          {groupsOf(found).map((group) => (
            <section key={group.id}>
              <h3 className="supporting tool-rules-group">{t(`plugins.tools.${group.id}`)}</h3>
              <ul className="list">
                {group.tools.map((tool) => (
                  <li key={tool.name}>
                    <ToolAbout tool={tool} />
                    {account && tool.rules && (
                      <RuleChoice
                        key={account.id}
                        tool={tool}
                        accountId={account.id}
                        narrowOnly={narrowOnly}
                        onRule={onRule}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

// One tool's rule on one account, saved when chosen.
function RuleChoice({
  tool,
  accountId,
  narrowOnly,
  onRule,
}: {
  tool: PluginToolView;
  accountId: string;
  narrowOnly: boolean;
  onRule: (tool: PluginToolView, accountId: string, rule: ToolRule) => Promise<void>;
}) {
  const { t } = useTranslation();
  const name = useId();
  // The rule asked for, shown until the server has answered.
  const [asked, setAsked] = useState<ToolRule | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const rule = asked ?? tool.rules?.[accountId] ?? 'ask';
  return (
    <div className="tool-rule">
      <fieldset className="plain-fieldset">
        <legend className="visually-hidden">{t('plugins.server.ruleLabel', { name: tool.name })}</legend>
        <div className="segmented">
          {RULES.map((one) => (
            <label key={one} className="segment">
              <input
                type="radio"
                className="visually-hidden"
                name={name}
                checked={rule === one}
                disabled={narrowOnly && one !== rule && (one === 'allow' || rule === 'block')}
                onChange={async () => {
                  setAsked(one);
                  setFailed(null);
                  try {
                    await onRule(tool, accountId, one);
                  } catch (error) {
                    setFailed(errorText(error));
                  } finally {
                    setAsked(null);
                  }
                }}
              />
              {t(`plugins.server.rule.${one}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {failed && (
        <p className="field-error" role="alert">
          {failed}
        </p>
      )}
    </div>
  );
}

// The second step of adding a plugin: what it brings. The focus goes to it, as the first step's fields are gone.
export function AddStep({ children }: { children: ReactNode }) {
  const step = useRef<HTMLElement>(null);
  useEffect(() => step.current?.focus({ preventScroll: true }), []);
  return (
    <section ref={step} tabIndex={-1} className="stack add-step">
      {children}
    </section>
  );
}

export const AddTitle = ({ name }: { name: string }) => (
  <Trans i18nKey="plugins.tools.addTitle" values={{ name }} components={{ name: <bdi /> }} />
);
