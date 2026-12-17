import type { ComponentProps } from 'react';

// A link that leaves the app, for a sentence shown with `Trans`: the translation gives its words.
export function OutLink(props: ComponentProps<'a'>) {
  return <a target="_blank" rel="noreferrer" {...props} />;
}
