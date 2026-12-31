import { common, createLowlight } from 'lowlight';
import { Fragment, type ReactNode, useMemo } from 'react';

// The colors of a block of code in a reply. Loaded apart from the chat (markdown.tsx), so the grammars are not in
// the chat's own bundle. The colors themselves come from the Clarity tokens (styles.css).

const lowlight = createLowlight(common);

// What a reply's fences call a language that highlight.js knows under another name.
const KNOWN_AS: Record<string, string> = { html: 'xml', svg: 'xml', jsonc: 'json', text: 'plaintext', zsh: 'bash' };

// A node of the tree that lowlight gives: an element with class names, or the text itself.
type Highlighted = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: string[] };
  children?: Highlighted[];
};

function spans(nodes: Highlighted[] | undefined): ReactNode {
  return nodes?.map((node, at) =>
    node.type === 'text' ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the tree is drawn whole each time.
      <Fragment key={at}>{node.value}</Fragment>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: as above.
      <span key={at} className={node.properties?.className?.join(' ')}>
        {spans(node.children)}
      </span>
    ),
  );
}

export default function CodeHighlight({ code, language }: { code: string; language: string }) {
  const name = language.toLowerCase();
  const known = lowlight.registered(name) ? name : KNOWN_AS[name];
  const tree = useMemo(
    () => (known && lowlight.registered(known) ? lowlight.highlight(known, code).children : null),
    [known, code],
  );
  return tree ? spans(tree as Highlighted[]) : code;
}
