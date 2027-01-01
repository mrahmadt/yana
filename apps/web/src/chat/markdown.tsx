import { Check, CircleAlert, Copy } from 'lucide-react';
import {
  Children,
  type ComponentProps,
  createContext,
  isValidElement,
  lazy,
  memo,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { TextToggle } from '../components/overlay';
import { copyText } from './clipboard';
import { textDirection } from './direction';
import { MentionChip } from './mention-chip';
import { type Mentionable, Mentionables, mentionPieces } from './mentions';

// Where a link in a reply may lead: the web and mail. Anything else is shown as the text it was written with. A mail
// link keeps only its recipients: a subject or a message filled in by the reply could carry what the person wrote.
function safeAddress(address: string | undefined): string | null {
  const url = URL.parse(address ?? '');
  if (url?.protocol === 'mailto:') return url.pathname.includes('@') ? `mailto:${url.pathname}` : null;
  return url?.protocol === 'http:' || url?.protocol === 'https:' ? url.href : null;
}

// Where a link leads, as the person reads it: the site, or the mail recipients (as written when they do not decode).
function destinationOf(address: string): string {
  const url = new URL(address);
  if (url.protocol !== 'mailto:') return url.hostname.replace(/^www\./, '');
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return url.pathname;
  }
}

// The words of a link, as text.
function linkWords(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(linkWords).join('');
  return isValidElement<{ children?: ReactNode }>(node) ? linkWords(node.props.children) : '';
}

// Words that read as a web or mail address: "https://…", "www.…", "name@site" or "site.com/…". Names like "Next.js" and
// "README.md" are not.
const ADDRESS =
  /^(?:https?:\/\/|www\.)\S+$|^[^\s@]+@[^\s@]+\.[^\s@]+$|^(?:[\p{L}\p{N}-]+\.)+(?:com|org|net|edu|gov|info|app|dev|(?!js|md|ts|py|rs|go|sh|cs|rb)[a-z]{2})(?:[/:?#]\S*)?$/iu;

// Whether a link's words are themselves an address of where it leads.
function showsDestination(words: string, address: string): boolean {
  const shown = words.trim().replace(/^mailto:/i, '');
  if (address.startsWith('mailto:')) return shown.toLowerCase() === destinationOf(address).toLowerCase();
  const url = URL.parse(shown) ?? URL.parse(`https://${shown}`);
  return (
    url !== null && /^https?:$/.test(url.protocol) && url.hostname.replace(/^www\./, '') === destinationOf(address)
  );
}

// A link that leaves the app: it opens in a new tab and shows so with a mark (styles.css). Where it leads shows when
// the pointer rests on it, and follows its words only when they are the address of another place.
function LeavingLink({ address, words, children }: { address: string; words: string; children: ReactNode }) {
  const id = useId();
  const shown = ADDRESS.test(words.trim()) && !showsDestination(words, address);
  return (
    <>
      <a
        href={address}
        target="_blank"
        rel="noreferrer noopener"
        title={destinationOf(address)}
        aria-describedby={shown ? id : undefined}
      >
        {children}
      </a>
      {shown && (
        <span id={id} className="link-destination">
          {' · '}
          <bdi>{destinationOf(address)}</bdi>
        </span>
      )}
    </>
  );
}

// A link in a reply. One within the page (a footnote's mark and its way back) stays a link to its place.
function ExternalLink({ node: _node, href, children }: ComponentProps<'a'> & { node?: unknown }) {
  if (href?.startsWith('#')) return <a href={href}>{children}</a>;
  const address = safeAddress(href);
  if (!address) return <span>{children}</span>;
  const words = linkWords(children).trim();
  const label = words || destinationOf(address);
  return (
    <LeavingLink address={address} words={label}>
      {words ? children : label}
    </LeavingLink>
  );
}

// The addresses of the pictures that Yana's page reader found on the pages that this chat read: the only pictures that
// a reply may show. Given once around the chat's messages.
export const PictureAddresses = createContext<ReadonlySet<string>>(new Set());

// An image that a reply names. It loads only when its address is, character for character, one that Yana's page reader
// found on a page this chat read: the model only chooses among those. Any other is a link to it, which the browser
// never loads by itself: the address of an image can carry what the person wrote to another server, if a page that
// the assistant read tells it to put it there. A picture that fails to load becomes the link too.
function ImageLink({ src, alt }: ComponentProps<'img'> & { node?: unknown }) {
  const allowed = useContext(PictureAddresses);
  // The address that failed: while a reply streams, another picture can come to this place.
  const [failed, setFailed] = useState<string | null>(null);
  if (typeof src === 'string' && allowed.has(src) && failed !== src)
    return (
      <img
        className="reply-picture"
        src={src}
        alt={alt ?? ''}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(src)}
      />
    );
  const address = typeof src === 'string' ? safeAddress(src) : null;
  if (!address || address.startsWith('mailto:')) return alt ? <span>{alt}</span> : null;
  return (
    <LeavingLink address={address} words={alt || address}>
      {alt || address}
    </LeavingLink>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  const shown =
    state === 'copied' ? t('chat.copied') : state === 'failed' ? t('chat.couldNotCopy') : t('chat.copyCode');
  const Icon = state === 'copied' ? Check : state === 'failed' ? CircleAlert : Copy;
  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label={t('chat.copyCode')}
        title={shown}
        onClick={() => void copyText(text).then((copied) => setState(copied ? 'copied' : 'failed'))}
      >
        <Icon size={16} aria-hidden="true" />
      </button>
      {/* Beside the button, so that a screen reader hears it. */}
      <span role="status" className="visually-hidden">
        {state === 'idle' ? '' : shown}
      </span>
    </>
  );
}

// The colors of a block of code, loaded apart from the chat: plain text stands until they come.
const Highlighted = lazy(() => import('./code-highlight'));

// A long block folds to 16 lines (styles.css), and only well past them, so that no fold hides a line or two.
const CODE_FOLDS_OVER = 24;

// A block of code: its language, a button that copies it, and the code, which always reads left to right.
// A long block folds, and opens on request; copying always copies the whole of it.
function CodeBlock({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const id = useId();
  const [opened, setOpened] = useState(false);
  const [code] = Children.toArray(children);
  const props = isValidElement<ComponentProps<'code'>>(code) ? code.props : undefined;
  const language = props?.className?.match(/(?:^|\s)language-(\S+)/)?.[1] ?? '';
  const text = typeof props?.children === 'string' ? props.children : '';
  const lines = text.replace(/\n$/, '').split('\n').length;
  const folds = lines > CODE_FOLDS_OVER;
  return (
    <figure className="code-block">
      <figcaption>
        <span dir="ltr">{language || t('chat.code')}</span>
        <CopyButton text={text.replace(/\n$/, '')} />
      </figcaption>
      <pre dir="ltr" id={id} className={folds && !opened ? 'folded' : undefined}>
        <code>
          <Suspense fallback={text}>
            <Highlighted code={text} language={language} />
          </Suspense>
        </code>
      </pre>
      {folds && (
        <TextToggle
          label={opened ? t('chat.codeLess') : t('chat.codeAll', { count: lines })}
          expanded={opened}
          controls={id}
          onClick={() => setOpened(!opened)}
        />
      )}
    </figure>
  );
}

// A table in a scrolling frame of its own: a wide one moves sideways without taking the reply with it, and stays a
// table to a screen reader.
function TableBlock({ node: _node, ...props }: ComponentProps<'table'> & { node?: unknown }) {
  const { t } = useTranslation();
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard.
    <section className="table-scroll" aria-label={t('chat.table')} tabIndex={0}>
      <table {...props} />
    </section>
  );
}

// A node of the syntax tree (hast) that react-markdown renders.
type TreeNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: TreeNode[];
};

// Inside a link the image is its label, not another destination. Use its description before deciding the
// paragraph's direction, including when there is emphasis around the image.
function linkedImageLabels() {
  const visit = (node: TreeNode, inLink: boolean) => {
    if (!node.children) return;
    for (const [index, child] of node.children.entries()) {
      if (inLink && child.tagName === 'img') {
        node.children[index] = { type: 'text', value: String(child.properties?.alt ?? '') };
      } else visit(child, inLink || child.tagName === 'a');
    }
  };
  return (tree: TreeNode) => visit(tree, false);
}

// The blocks that take the direction of their own words. A list takes that of its items: Safari puts an item's marker
// and indent on the side of its list, not of the item.
const BLOCKS = new Set(['p', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'table', 'th', 'td']);
// Blocks that hold blocks of their own, which take their own direction. They count for the block around them only
// when it has no words of its own.
const NESTED_BLOCKS = new Set(['ul', 'ol', 'blockquote', 'table']);

// What counts of a block's words. Identifiers in an Arabic sentence do not make it English, so its code counts only
// when there is nothing else; and nor do the blocks inside it.
type Counted = { code: boolean; inner: boolean };

function wordsOf(node: TreeNode, counted: Counted, root = true): string {
  if (node.type === 'text') return node.value ?? '';
  // A picture's description counts as words, so that a paragraph of a picture alone takes its direction.
  if (node.type === 'element' && node.tagName === 'img') return String(node.properties?.alt ?? '');
  if (node.type === 'element' && node.tagName !== undefined) {
    if (!root && !counted.inner && NESTED_BLOCKS.has(node.tagName)) return '';
    if (!counted.code && (node.tagName === 'code' || node.tagName === 'pre')) return '';
  }
  return (node.children ?? []).map((child) => wordsOf(child, counted, false)).join(' ');
}

// Gives each block of a reply the direction of its own words, so that an Arabic paragraph after an English one, or
// the other way round, each reads the right way. A block with no words of its own takes those of the blocks inside it;
// one with no letters at all takes the direction around it. Code reads left to right, set apart from the words around
// it. Ported from the archive (`apps/web/src/features/chat/markdown.tsx`).
function directBlocks() {
  return (tree: TreeNode) => {
    const mark = (node: TreeNode, around: 'ltr' | 'rtl' | undefined) => {
      let inside = around;
      if (node.type === 'element' && node.tagName === 'code') {
        node.properties = { ...node.properties, dir: 'ltr' };
      } else if (node.type === 'element' && node.tagName !== undefined && BLOCKS.has(node.tagName)) {
        const dir =
          textDirection(wordsOf(node, { code: false, inner: false })) ??
          textDirection(wordsOf(node, { code: false, inner: true })) ??
          around ??
          textDirection(wordsOf(node, { code: true, inner: true }));
        if (dir) {
          node.properties = { ...node.properties, dir };
          inside = dir;
        }
      }
      for (const child of node.children ?? []) mark(child, inside);
    };
    mark(tree, textDirection(wordsOf(tree, { code: false, inner: true })));
  };
}

// The names after "@" of those that the chat may name, each in an element of its own; not in code or in a link.
function mentionChips(team: Mentionable[]) {
  const visit = (node: TreeNode) => {
    if (node.tagName === 'code' || node.tagName === 'pre' || node.tagName === 'a') return;
    node.children = node.children?.flatMap((child): TreeNode[] => {
      if (child.type !== 'text') {
        visit(child);
        return [child];
      }
      return mentionPieces(child.value ?? '', team).map(({ text, member }) => {
        const words = { type: 'text', value: text };
        return member
          ? { type: 'element', tagName: 'mention', properties: { member: member.id }, children: [words] }
          : words;
      });
    });
  };
  return () => visit;
}

// A phone number with its country code: 7 to 15 digits, together or in groups.
const PHONE = /(?<![\p{L}\p{N}+])(\+\d(?:[ \u00a0().-]{0,2}\d){6,14})(?!\d)/u;

// Keeps a phone number left to right: beside Arabic, its groups would change places. Not in code, which already is.
function phoneNumbers() {
  const visit = (node: TreeNode) => {
    if (node.tagName === 'code' || node.tagName === 'pre') return;
    node.children = node.children?.flatMap((child): TreeNode[] => {
      if (child.type !== 'text') {
        visit(child);
        return [child];
      }
      // The numbers are at the odd places.
      return (child.value ?? '').split(PHONE).map((value, index) => {
        const words = { type: 'text', value };
        return index % 2 ? { type: 'element', tagName: 'bdi', properties: { dir: 'ltr' }, children: [words] } : words;
      });
    });
  };
  return visit;
}

function Mention({ member, children }: { member?: string; children?: ReactNode }) {
  const named = useContext(Mentionables).find((one) => one.id === member);
  return named ? <MentionChip member={named} /> : children;
}

const components = { pre: CodeBlock, a: ExternalLink, img: ImageLink, mention: Mention, table: TableBlock };
const remarkPlugins = [remarkGfm];

// What an assistant writes, as Markdown. Raw HTML in it is shown as text, never run. Parsed again only when its text
// changes: while one reply streams, the others on the page stay as they are. The pictures it may show come from
// `PictureAddresses`.
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const team = useContext(Mentionables);
  const rehypePlugins = useMemo(() => [linkedImageLabels, directBlocks, mentionChips(team), phoneNumbers], [team]);
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
