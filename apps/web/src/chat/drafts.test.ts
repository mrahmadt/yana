import { type FileView, MESSAGE_IMAGES_MAX } from '@app/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import {
  type Attachment,
  addIdea,
  addPicked,
  addReady,
  afterRefusal,
  type Draft,
  draftOf,
  emptyDraft,
  holdDropped,
  ideasAt,
  isUploading,
  keepDraft,
  readyFiles,
  runLimited,
  settleUpload,
  takeOff,
  uploadEnded,
  uploadQueue,
  watchAttached,
} from './drafts';

vi.mock('../api', () => ({ api: vi.fn(async () => undefined) }));

const texts = (names: string[]) => names.map((name) => ({ name, image: false }));
const file = { id: 'f1', name: 'car-policy.txt', kind: 'text' as const };
const ready = (id: string, name = `${id}.txt`): Attachment => ({
  key: `k-${id}`,
  name,
  file: { id, name, kind: 'text' },
  error: null,
});
const waiting = (key: string): Attachment => ({ key, name: `${key}.txt`, file: null, error: null });
const sent: Draft = { text: 'When does it end?', attached: [ready('f1', file.name)] };
const view = (id: string, name: string): FileView => ({
  id,
  name,
  kind: 'text',
  size: 10,
  createdAt: '2026-12-18T10:00:00Z',
  folder: null,
  description: null,
  lastUsedAt: null,
});

describe('afterRefusal', () => {
  it('brings back the words and the files of the refused send together', () => {
    expect(afterRefusal(emptyDraft, sent)).toEqual(sent);
  });

  it('keeps what was typed meanwhile, without the old files', () => {
    const now: Draft = { text: 'Something else', attached: [] };
    expect(afterRefusal(now, sent)).toBe(now);
  });

  it('keeps files attached meanwhile, also while they upload, without the old words', () => {
    const now: Draft = { text: '', attached: [{ key: 'x', name: 'other.txt', file: null, error: null }] };
    expect(afterRefusal(now, sent)).toBe(now);
  });
});

describe('addIdea', () => {
  const idea = { id: 'i1', message: 'List the steps to renew my passport, and show me first.' };
  const other = { id: 'i2', message: 'Draft the notice for my landlord.' };

  it('puts the idea’s message in an empty box', () => {
    expect(addIdea(emptyDraft, idea)).toEqual({ text: idea.message, attached: [], ideas: ['i1'] });
  });

  it('keeps the words and the files that are in the box, with the message under them', () => {
    const now: Draft = { text: 'Before I forget:  \n', attached: sent.attached };
    expect(addIdea(now, idea)).toEqual({
      text: `Before I forget:\n${idea.message}`,
      attached: sent.attached,
      ideas: ['i1'],
    });
  });

  it('holds two ideas in one box, and each one once', () => {
    const both = addIdea(addIdea(emptyDraft, idea), other);
    expect(both).toEqual({ text: `${idea.message}\n${other.message}`, attached: [], ideas: ['i1', 'i2'] });
    // The same button again changes nothing.
    expect(addIdea(both, idea)).toBe(both);
    // Its message was deleted from the box meanwhile: it comes back, and the idea is held once.
    const without: Draft = { ...both, text: other.message };
    expect(addIdea(without, idea)).toEqual({
      text: `${other.message}\n${idea.message}`,
      attached: [],
      ideas: ['i1', 'i2'],
    });
  });

  it('goes with the box to another page and back, through a refused send too, and leaves an emptied box', () => {
    const held = addIdea(emptyDraft, idea);
    keepDraft('a9', held);
    expect(draftOf('a9')).toEqual(held);
    expect(afterRefusal(emptyDraft, held)).toBe(held);
    keepDraft('a9', { ...held, text: '  ', attached: sent.attached });
    expect(draftOf('a9').ideas).toBeUndefined();
    keepDraft('a9', emptyDraft);
  });
});

describe('ideasAt', () => {
  const message = 'Draft the notice for my landlord.';
  // The box as the chat keeps it: an idea is put under the words, and then the words change, typed or with Undo and
  // Redo (`back`).
  const box = (text: string) => {
    const known = new Map<string, string[]>();
    let now: Draft = { text, attached: [], ideas: [] };
    const put = (idea: { id: string; message: string }) => {
      const next = addIdea(now, idea);
      known.set(now.text, now.ideas ?? []);
      known.set(next.text, next.ideas ?? []);
      now = next;
      return next.text;
    };
    const change = (back: boolean) => (next: string) => {
      now = { ...now, text: next, ideas: ideasAt(known, now.ideas ?? [], now.text, next, back) };
      return now.ideas;
    };
    return { put, type: change(false), back: change(true) };
  };

  it('takes the idea out with Undo of its message, and brings it back with Redo', () => {
    const { put, type, back } = box('Before I forget:');
    const after = put({ id: 'i1', message });
    expect(type(`${after} Thanks.`)).toEqual(['i1']);
    expect(back(after)).toEqual(['i1']);
    // Undo: the words as they were. They can be sent without ending the idea.
    expect(back('Before I forget:')).toEqual([]);
    expect(type('Before I forget: hello')).toEqual([]);
    expect(back('Before I forget:')).toEqual([]);
    // Redo.
    expect(back(after)).toEqual(['i1']);
  });

  it('holds none in an empty box, and the idea again when Undo brings its words back', () => {
    const { put, type, back } = box('');
    const after = put({ id: 'i1', message });
    expect(type(`${after} By Friday.`)).toEqual(['i1']);
    expect(type('')).toEqual([]);
    expect(back(`${after} By Friday.`)).toEqual(['i1']);
    expect(back('')).toEqual([]);
    expect(back(after)).toEqual(['i1']);
  });

  it('brings no idea back for words that are typed, also the same words', () => {
    const { put, type } = box('');
    const after = put({ id: 'i1', message });
    // Erased letter by letter, and another message that starts alike.
    expect(type('D')).toEqual(['i1']);
    expect(type('')).toEqual([]);
    expect(type('D')).toEqual([]);
    expect(type('Do you have time on Friday?')).toEqual([]);
    expect(type(after)).toEqual([]);
  });

  it('takes the second of two ideas out alone', () => {
    const { put, type, back } = box('');
    const one = put({ id: 'i1', message });
    const two = put({ id: 'i2', message: 'Compare the movers.' });
    expect(back(one)).toEqual(['i1']);
    expect(back(two)).toEqual(['i1', 'i2']);
    expect(type('')).toEqual([]);
  });
});

describe('keepDraft', () => {
  it('takes a message that was refused after the person left the chat, unless they wrote there since', () => {
    const refused: Draft = { text: 'Plan the recital.', attached: [], ideas: ['i1'] };
    keepDraft('a7', afterRefusal(draftOf('a7'), refused));
    expect(draftOf('a7')).toEqual(refused);
    keepDraft('a7', { text: 'Something else', attached: [] });
    keepDraft('a7', afterRefusal(draftOf('a7'), refused));
    expect(draftOf('a7')).toEqual({ text: 'Something else', attached: [] });
    keepDraft('a7', emptyDraft);
  });

  it('keeps each assistant’s box, and forgets an empty one', () => {
    keepDraft('a1', sent);
    keepDraft('a2', { text: 'hello', attached: [] });
    expect(draftOf('a1')).toEqual(sent);
    expect(draftOf('a2').text).toBe('hello');
    keepDraft('a1', emptyDraft);
    expect(draftOf('a1')).toBe(emptyDraft);
  });

  it('gives the uploads that end while the person is on another page to the box, in order', () => {
    keepDraft('a3', { text: 'x', attached: [waiting('one'), ready('f1'), waiting('two'), waiting('bad')] });
    uploadEnded('a3', 'two', view('f2', 'two.txt'));
    uploadEnded('a3', 'bad', { error: 'This file is larger than 10 MB.' });
    // The chat is open again, and hears of the upload that is still under way.
    const told = vi.fn();
    const stop = watchAttached('a3', told);
    expect(isUploading(draftOf('a3').attached)).toBe(true);
    uploadEnded('a3', 'one', view('f0', 'one.txt'));
    expect(told).toHaveBeenCalledTimes(1);
    stop();
    expect(draftOf('a3').attached.map((item) => item.file?.id ?? item.error)).toEqual([
      'f0',
      'f1',
      'f2',
      'This file is larger than 10 MB.',
    ]);
    keepDraft('a3', emptyDraft);
  });
});

describe('a file that the box lets go of', () => {
  const deleted = () => vi.mocked(api).mock.calls.map(([method, path]) => `${method} ${path}`);
  beforeEach(() => vi.mocked(api).mockClear());

  it('is deleted on ×, and after its upload when × came first', () => {
    keepDraft('b1', { text: 'x', attached: [ready('f1'), waiting('late')] });
    takeOff('b1', ready('f1'));
    expect(deleted()).toEqual(['DELETE /api/files/f1/unsent']);
    const end = holdDropped('b1');
    takeOff('b1', waiting('late'));
    uploadEnded('b1', 'late', view('f2', 'late.txt'));
    end();
    expect(deleted().slice(1)).toEqual(['DELETE /api/files/f2/unsent']);
    expect(draftOf('b1').attached).toEqual([]);
  });

  it('stays while another upload may give the same file to another chip', () => {
    keepDraft('b2', { text: 'x', attached: [waiting('first'), waiting('again')] });
    const end = holdDropped('b2');
    takeOff('b2', waiting('first'));
    uploadEnded('b2', 'first', view('f1', 'same.txt'));
    expect(deleted()).toEqual([]);
    uploadEnded('b2', 'again', view('f1', 'same.txt'));
    end();
    expect(deleted()).toEqual([]);
    expect(readyFiles(draftOf('b2').attached).map((item) => item.id)).toEqual(['f1']);
  });

  it('stays while a message that may carry it is being sent, and when that message comes back', () => {
    keepDraft('b4', { text: 'x', attached: [ready('f1'), waiting('again')] });
    const uploaded = holdDropped('b4');
    takeOff('b4', waiting('again'));
    const now = draftOf('b4');
    const settled = holdDropped('b4');
    keepDraft('b4', emptyDraft);
    uploadEnded('b4', 'again', view('f1', 'same.txt'));
    uploaded();
    expect(deleted()).toEqual([]);
    keepDraft('b4', afterRefusal(draftOf('b4'), now));
    settled();
    expect(deleted()).toEqual([]);
    keepDraft('b4', emptyDraft);
  });

  it('is deleted when it was a picture too many', () => {
    const pictures = Array.from({ length: MESSAGE_IMAGES_MAX }, (_, at) => ({ ...ready(`p${at}`), image: true }));
    for (const each of pictures) each.file = { ...file, id: each.key, kind: 'image' };
    keepDraft('b3', { text: 'x', attached: [...pictures, waiting('ninth')] });
    const end = holdDropped('b3');
    uploadEnded('b3', 'ninth', { ...view('f9', 'ninth'), kind: 'image' });
    end();
    expect(deleted()).toEqual(['DELETE /api/files/f9/unsent']);
    expect(draftOf('b3').attached.at(-1)).toMatchObject({ file: null, error: expect.any(String) });
  });
});

describe('several files in the box', () => {
  it('adds the files picked up to 10 in all, and counts the rest', () => {
    const before = [ready('f1'), ready('f2')];
    const names = Array.from({ length: 10 }, (_, index) => `n${index}.txt`);
    const { attached, added, left } = addPicked(before, texts(names));
    expect(attached).toHaveLength(10);
    expect(added.map((item) => item.name)).toEqual(names.slice(0, 8));
    expect(left).toBe(2);
    expect(new Set(attached.map((item) => item.key)).size).toBe(10);
    expect(isUploading(attached)).toBe(true);
  });

  it('settles uploads that end in any order, keeps their order, and shows a refusal on its own chip', () => {
    const { attached, added } = addPicked([], texts(['a.txt', 'scan.jpg', 'c.txt']));
    const [a, b, c] = added.map((item) => item.key) as [string, string, string];
    let list = settleUpload(attached, c, view('fc', 'c.txt'));
    list = settleUpload(list, b, { error: 'Only text files can be attached for now.' });
    expect(isUploading(list)).toBe(true);
    list = settleUpload(list, a, view('fa', 'a.txt'));
    expect(isUploading(list)).toBe(false);
    expect(readyFiles(list).map((item) => item.id)).toEqual(['fa', 'fc']);
    expect(list[1]).toMatchObject({ name: 'scan.jpg', file: null, error: 'Only text files can be attached for now.' });
  });

  it('keeps one chip when the same file comes back twice, and ignores a chip removed meanwhile', () => {
    const { attached, added } = addPicked([], texts(['a.txt', 'a copy.txt', 'gone.txt']));
    const [a, copy, gone] = added.map((item) => item.key) as [string, string, string];
    let list = settleUpload(attached, a, view('fa', 'a.txt'));
    list = settleUpload(list, copy, view('fa', 'a.txt'));
    const removed = list.filter((item) => item.key !== gone);
    expect(settleUpload(removed, gone, view('fg', 'gone.txt'))).toBe(removed);
    expect(readyFiles(list).map((item) => item.id)).toEqual(['fa']);
  });

  it('keeps a duplicate at the place it was first picked, whichever upload ends first', () => {
    const { attached, added } = addPicked([], texts(['a.txt', 'b.txt', 'a.txt']));
    const [first, b, again] = added.map((item) => item.key) as [string, string, string];
    let list = settleUpload(attached, again, view('fa', 'a.txt'));
    list = settleUpload(list, b, view('fb', 'b.txt'));
    list = settleUpload(list, first, view('fa', 'a.txt'));
    expect(readyFiles(list).map((item) => item.id)).toEqual(['fa', 'fb']);
    expect(list.map((item) => item.key)).toEqual([first, b]);
    expect(isUploading(list)).toBe(false);
  });

  it('puts a file from Files on the message once', () => {
    const list = addReady([ready('f1')], file);
    expect(list).toHaveLength(1);
    expect(addReady(list, { ...file, id: 'f9' })).toHaveLength(2);
  });
});

describe('uploadQueue', () => {
  it('runs at most three at a time across batches picked one after the other', async () => {
    const queue = uploadQueue(3);
    let most = 0;
    const done: string[] = [];
    const task = (name: string) => async () => {
      most = Math.max(most, queue.running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      done.push(name);
    };
    const one = queue.add(['a', 'b', 'c'].map(task));
    const two = queue.add(['d', 'e', 'f'].map(task));
    expect(queue.running).toBe(3);
    await Promise.all([one, two]);
    expect(most).toBe(3);
    expect(done.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('goes on after a task fails', async () => {
    const queue = uploadQueue(1);
    const done: string[] = [];
    await queue.add([
      async () => {
        throw new Error('refused');
      },
      async () => {
        done.push('next');
      },
    ]);
    expect(done).toEqual(['next']);
  });
});

describe('runLimited', () => {
  it('runs at most three at a time and runs them all', async () => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    const tasks = Array.from({ length: 7 }, (_, index) => async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 7 - index));
      running -= 1;
      done.push(index);
    });
    await runLimited(tasks, 3);
    expect(most).toBe(3);
    expect(done.sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});
