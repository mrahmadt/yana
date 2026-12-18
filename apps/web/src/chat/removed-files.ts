// Files deleted on this page, told to every open chat at once: their cards turn to "File removed" in all the messages
// the chat has loaded, also those older than a reload returns.
type Listener = (fileId: string) => void;

const listeners = new Set<Listener>();

export function fileRemoved(fileId: string): void {
  for (const listener of [...listeners]) listener(fileId);
}

export function onFileRemoved(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
