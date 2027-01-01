import { Upload } from 'lucide-react';
import { type DragEvent as ReactDragEvent, useState } from 'react';

// Dropping files from the computer on the chat or the Files page.

type Transfer = Pick<DataTransfer, 'types' | 'items'>;

// Whether something of the page itself is dragged, such as a picture in the chat: browsers offer that as a file too.
let ownDrag = false;

const carriesFiles = (transfer: Pick<DataTransfer, 'types'> | null) =>
  !ownDrag && transfer?.types.includes('Files') === true;

// What was dropped. A folder comes as an item that looks like a file but cannot be read: only its name is taken.
export function readDrop({ items }: Pick<Transfer, 'items'>): { files: File[]; folders: string[] } {
  const files: File[] = [];
  const folders: string[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry();
    const file = item.getAsFile();
    if (entry?.isDirectory) folders.push(entry.name);
    else if (file) files.push(file);
  }
  return { files, folders };
}

// A file dropped beside the places that take it does nothing: the browser would open it in place of Yana.
export function guardDrops() {
  window.addEventListener('dragstart', () => {
    ownDrag = true;
  });
  // The pointer does not move during a drag. No `dragend` comes when what was dragged has left the page meanwhile.
  for (const over of ['dragend', 'pointermove', 'pointerdown'])
    window.addEventListener(over, () => {
      ownDrag = false;
    });
  const refuse = (event: DragEvent) => {
    if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) return;
    // The browser's own file fields take files by themselves.
    if (event.target instanceof HTMLInputElement && event.target.type === 'file') return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  };
  window.addEventListener('dragover', refuse);
  window.addEventListener('drop', refuse);
}

// `zone` goes on the element that takes files, and `over` says that some are held over it. While a dialog is open over
// the page, nothing is taken.
export function useFileDrop(onDrop: (files: File[], folders: string[]) => void, disabled: boolean) {
  const [over, setOver] = useState(false);
  const takes = (event: ReactDragEvent) =>
    !disabled && carriesFiles(event.dataTransfer) && !(event.target as Element).closest('dialog');
  return {
    over: over && !disabled,
    zone: {
      onDragOver: (event: ReactDragEvent) => {
        if (!takes(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave: (event: ReactDragEvent) => {
        // Also sent for each step between elements inside.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event: ReactDragEvent) => {
        setOver(false);
        if (!takes(event)) return;
        event.preventDefault();
        const { files, folders } = readDrop(event.dataTransfer);
        onDrop(files, folders);
      },
    },
  };
}

// Lies over the whole place while files are held over it.
export function DropHint({ text }: { text: string }) {
  return (
    <div className="drop-hint" aria-hidden="true">
      <p>
        <Upload size={18} />
        {text}
      </p>
    </div>
  );
}
