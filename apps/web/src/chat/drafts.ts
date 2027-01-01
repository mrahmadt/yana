import { type FileView, MESSAGE_FILES_MAX, MESSAGE_IMAGES_MAX } from '@app/contracts';
import { api } from '../api';
import type { FileRef } from '../files/files';
import { i18n } from '../i18n';

// A file in the message box: uploading (`file` and `error` null), ready (`file`), or refused (`error`). `key` tells
// the chips apart while they upload; `image`: a picture, which counts toward MESSAGE_IMAGES_MAX.
// `computerOff`: refused, but taken once the assistant's computer is on.
export type Attachment = {
  key: string;
  name: string;
  file: FileRef | null;
  error: string | null;
  image?: boolean;
  computerOff?: boolean;
};

// The pictures that a box holds or uploads; refused ones do not count.
// Once the server answered, its kind decides; before, the browser's guess holds a place.
const imagesIn = (list: Attachment[]) =>
  list.filter((item) => item.error === null && (item.file ? item.file.kind === 'image' : item.image)).length;

// What the person has in an assistant's message box: the words and the files waiting to go with them, in order.
// `ideas`: the ideas of the Ideas page whose message is among the words; they are done when the message is sent.
export type Draft = { text: string; attached: Attachment[]; ideas?: string[] };

export const emptyDraft: Draft = { text: '', attached: [] };

// Each assistant's message box while the app is open, so that visiting its Files and coming back keeps it, with the
// files that upload meanwhile. Not kept across a reload.
const drafts = new Map<string, Draft>();
// The open chats, told when the files of their box change.
const watching = new Map<string, Set<() => void>>();

export const draftOf = (assistantId: string): Draft => drafts.get(assistantId) ?? emptyDraft;

export function keepDraft(assistantId: string, draft: Draft): void {
  const before = draftOf(assistantId).attached;
  // A box without words holds no idea.
  const ideas = draft.text.trim() === '' ? [] : (draft.ideas ?? []);
  const kept: Draft = {
    text: draft.text,
    attached: draft.attached,
    ...(ideas.length > 0 && { ideas }),
  };
  if (kept.text === '' && kept.attached.length === 0) drafts.delete(assistantId);
  else drafts.set(assistantId, kept);
  if (draftOf(assistantId).attached !== before) for (const told of watching.get(assistantId) ?? []) told();
}

export function watchAttached(assistantId: string, told: () => void): () => void {
  const all = watching.get(assistantId) ?? new Set();
  watching.set(assistantId, all.add(told));
  return () => void all.delete(told);
}

// Changes the files of a box, whether its chat is open or not.
export function changeAttached(assistantId: string, change: (list: Attachment[]) => Attachment[]): void {
  const now = draftOf(assistantId);
  const attached = change(now.attached);
  if (attached !== now.attached) keepDraft(assistantId, { ...now, attached });
}

// The box after a send was refused: the words and the files of that send come back together, but only into a box that
// is still as the send left it. Anything typed or attached since stays as it is.
export function afterRefusal(now: Draft, sent: Draft): Draft {
  return now.text === '' && now.attached.length === 0 ? sent : now;
}

// An idea's message put in the box, not sent: under the words that are there, and once. The idea goes with the draft.
export function addIdea(now: Draft, idea: { id: string; message: string }): Draft {
  const ideas = now.ideas ?? [];
  if (ideas.includes(idea.id) && now.text.includes(idea.message)) return now;
  return {
    ...now,
    text: now.text.trim() ? `${now.text.trimEnd()}\n${idea.message}` : idea.message,
    ideas: ideas.includes(idea.id) ? ideas : [...ideas, idea.id],
  };
}

// The ideas that a box holds when its words become `text`: they follow the words through Undo and Redo (`back`).
// `known`: the words at which the ideas changed, with the ideas held there. Undo that takes an idea's message out
// takes the idea too, and Redo brings both back; a box without words holds none, and `was`, its words before, are
// remembered. Words that are typed bring no idea back, whatever they are.
export function ideasAt(
  known: Map<string, string[]>,
  held: string[],
  was: string,
  text: string,
  back: boolean,
): string[] {
  if (text.trim() === '') {
    if (held.length === 0) return held;
    known.set(was, held);
    return [];
  }
  const there = back ? known.get(text) : undefined;
  return !there || (there.length === held.length && there.every((id, at) => id === held[at])) ? held : there;
}

let counter = 0;
const nextKey = () => {
  counter += 1;
  return `a${counter}`;
};

// Files picked, added after those in the box, up to MESSAGE_FILES_MAX files and MESSAGE_IMAGES_MAX pictures in all.
// `added` are the new chips, which upload, and `from` the place of each among those picked. `left` counts the files
// that did not fit, and `imagesLeft` the pictures beyond the pictures' limit.
export function addPicked(
  list: Attachment[],
  picked: { name: string; image: boolean }[],
): { attached: Attachment[]; added: Attachment[]; from: number[]; left: number; imagesLeft: number } {
  const added: Attachment[] = [];
  const from: number[] = [];
  let images = imagesIn(list);
  let left = 0;
  let imagesLeft = 0;
  picked.forEach((item, index) => {
    if (list.length + added.length >= MESSAGE_FILES_MAX) left += 1;
    else if (item.image && images >= MESSAGE_IMAGES_MAX) imagesLeft += 1;
    else {
      if (item.image) images += 1;
      added.push({ key: nextKey(), name: item.name, file: null, error: null, image: item.image });
      from.push(index);
    }
  });
  return { attached: [...list, ...added], added, from, left, imagesLeft };
}

// A file from Files put on the message (Use in chat): once, and only while there is room.
export function addReady(list: Attachment[], file: FileRef): Attachment[] {
  if (list.some((item) => item.file?.id === file.id) || list.length >= MESSAGE_FILES_MAX) return list;
  if (file.kind === 'image' && imagesIn(list) >= MESSAGE_IMAGES_MAX) return list;
  return [...list, { key: nextKey(), name: file.name, file, error: null, image: file.kind === 'image' }];
}

// Whether a file from Files would be refused for being one picture too many.
export const imagesFull = (list: Attachment[], file: FileRef) =>
  file.kind === 'image' && imagesIn(list) >= MESSAGE_IMAGES_MAX && !list.some((item) => item.file?.id === file.id);

// The box once an upload ended. A chip removed meanwhile stays removed. The same file twice keeps one chip, at the
// earliest place it was picked, whichever upload ends first.
export function settleUpload(
  list: Attachment[],
  key: string,
  result: FileView | { error: string; computerOff?: boolean },
): Attachment[] {
  const index = list.findIndex((item) => item.key === key);
  if (index === -1) return list;
  if ('error' in result)
    return list.map((item) =>
      item.key === key ? { ...item, error: result.error, computerOff: result.computerOff } : item,
    );
  // A picture is known for sure by what the server found in it: one past the limit, which the browser did not name as
  // a picture, is refused on its chip as the picker would have.
  if (result.kind === 'image' && imagesIn(list.filter((item) => item.key !== key)) >= MESSAGE_IMAGES_MAX)
    return list.map((item) =>
      item.key === key
        ? { ...item, name: result.name, error: i18n.t('files.tooManyImages', { max: MESSAGE_IMAGES_MAX }) }
        : item,
    );
  const file = { id: result.id, name: result.name, kind: result.kind };
  const same = list.findIndex((item) => item.key !== key && item.file?.id === result.id);
  if (same !== -1 && same < index) return list.filter((item) => item.key !== key);
  return list
    .filter((item, at) => at === index || item.file?.id !== result.id)
    .map((item) => (item.key === key ? { ...item, name: result.name, file } : item));
}

// Each box's uploads and sends under way, and the files on the server that it let go of meanwhile. The same file picked
// twice is one file there, so none is deleted while an upload may still give it to another chip, or a message that is
// being sent may carry it.
const uploads = new Map<string, { running: number; dropped: Set<string> }>();

function uploadsOf(assistantId: string) {
  const its = uploads.get(assistantId) ?? { running: 0, dropped: new Set<string>() };
  uploads.set(assistantId, its);
  return its;
}

const holds = (assistantId: string, id: string) => draftOf(assistantId).attached.some((item) => item.file?.id === id);

// The server keeps one that is in Files. One that could not be deleted now goes by itself after a week.
function deleteDropped(assistantId: string): void {
  const { running, dropped } = uploadsOf(assistantId);
  if (running > 0) return;
  uploads.delete(assistantId);
  for (const id of dropped)
    if (!holds(assistantId, id)) void api('DELETE', `/api/files/${id}/unsent`).catch(() => undefined);
}

// Nothing that a box let go of is deleted until what is given back here is called: once a batch of uploads ended, or a
// message was sent, or is back in the box.
export function holdDropped(assistantId: string): () => void {
  const its = uploadsOf(assistantId);
  its.running += 1;
  return () => {
    its.running -= 1;
    deleteDropped(assistantId);
  };
}

// An upload of a box ended. Its file is let go of when no chip holds it: taken off meanwhile, or a picture too many.
export function uploadEnded(assistantId: string, key: string, result: Parameters<typeof settleUpload>[2]): void {
  changeAttached(assistantId, (list) => settleUpload(list, key, result));
  if (!('error' in result) && !holds(assistantId, result.id)) uploadsOf(assistantId).dropped.add(result.id);
}

// × on a chip.
export function takeOff(assistantId: string, chip: Attachment): void {
  changeAttached(assistantId, (list) => list.filter((item) => item.key !== chip.key));
  if (chip.file) uploadsOf(assistantId).dropped.add(chip.file.id);
  deleteDropped(assistantId);
}

// The ids that go with the message, in the order of the chips.
export const readyFiles = (list: Attachment[]): FileRef[] => list.flatMap((item) => (item.file ? [item.file] : []));

export const isUploading = (list: Attachment[]) => list.some((item) => item.file === null && item.error === null);

// Runs tasks at most `limit` at a time, in the order they were added, however many batches add them: one queue for
// a message box or a page.
export function uploadQueue(limit = 3) {
  const waiting: (() => Promise<void>)[] = [];
  let running = 0;
  const next = () => {
    while (running < limit && waiting.length > 0) {
      const task = waiting.shift();
      if (!task) break;
      running += 1;
      void task()
        .catch(() => {})
        .finally(() => {
          running -= 1;
          next();
        });
    }
  };
  return {
    // Resolves when these tasks have ended.
    add(tasks: (() => Promise<void>)[]): Promise<void> {
      const ended = tasks.map(
        (task) =>
          new Promise<void>((resolve) => {
            waiting.push(() => task().finally(resolve));
          }),
      );
      next();
      return Promise.all(ended).then(() => {});
    },
    get running() {
      return running;
    },
  };
}

// Runs the tasks, at most `limit` at a time.
export const runLimited = (tasks: (() => Promise<void>)[], limit = 3) => uploadQueue(limit).add(tasks);
