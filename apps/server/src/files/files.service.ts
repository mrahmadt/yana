import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, type ReadStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VIDEO_MAX_BYTES } from '@app/ai';
import {
  COMPUTER_OFF,
  type ComputerUse,
  FILE_MAX_BYTES,
  type FileKind,
  type FileNotice,
  type FileText,
  type FileVersion,
  type FileVersions,
  type FileView,
  isOffice,
  isUnreadable,
  type MessageFile,
  OFFICE_KINDS,
  PAGE_MAX_CHARS,
  PREVIEW_MAX_CHARS,
  SAVED_MAX_BYTES,
  type SpaceFileView,
} from '@app/contracts';
import { type Said, say, text, untranslated } from '@app/text';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { More } from '../chat/attachments';
import { ChatEvents } from '../chat/events';
import { type ComputerClient, computerClient } from '../computers/client';
import type { Config } from '../config';
import type { Db } from '../db';
import {
  assistants,
  fileNotices,
  files,
  fileTexts,
  fileVersions,
  groupMembers,
  groups,
  messageFiles,
  spaces,
} from '../db/schema';
import { BadRequestException, ConflictException, GoneException, NotFoundException } from '../errors';
import { noteError } from '../quiet-errors';
import { CONFIG, DB } from '../tokens';
import {
  asJpeg,
  BUSY,
  HEIC,
  heavy,
  imageTypeOf,
  isHeic,
  makeCopies,
  SIZED_JPEG,
  SIZED_PNG,
  THUMBNAIL,
  TOO_MANY_PIXELS,
  UNREADABLE,
} from './images';
import { OFFICE_BROKEN, OFFICE_MEDIA, OFFICE_PASSWORD, officeHint, readOffice, WrongEnding } from './office';
import { isPdf, keptText, PDF_TOO_LONG, readPdf, shownPdf } from './pdf';
import { cleanName, diskName, kindOf, mediaTypeOf, textOf } from './text';

type FileRow = typeof files.$inferSelect;
type KeptRow = typeof fileVersions.$inferSelect;
// A file as one of its versions has it: `kept`, its text, when that is not the present one.
type VersionRow = FileRow & { kept?: { text: string | null; pages: number[] | null } };
// The assistant that writes a file, and the reply it writes it in: all that one reply writes counts as one change.
// `replyId`: a reply, or a routine's run.
export type Writer = { assistantId: string; replyId: string };
// What a file holds, as it is kept: its columns, its text (a PDF's with where its pages start), and its copies.
type Content = {
  columns: Pick<FileRow, 'kind' | 'mediaType' | 'size' | 'sha256' | 'chars' | 'width' | 'height' | 'pages'>;
  // `path`: they are on the files volume already, and move from there.
  bytes: Buffer | { path: string };
  text: string | null;
  pages: number[] | null;
  copies: { name: string; bytes: Buffer }[];
};
// A file that came from a computer, in a folder of its own on the files volume until it is kept.
export type Received = { folder: string; path: string; size: number; sha256: string };
// The bytes of a text that an assistant wrote. A CSV file gets a byte order mark, so that a spreadsheet program reads
// its letters right, Arabic too; the decoder drops it again.
const writtenBytes = (name: string, text: string) =>
  kindOf(name) === 'csv'
    ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])
    : Buffer.from(text, 'utf8');
// Whose a file is: an assistant's, or a group's, which every member of the group reads.
export type FileOwner = { assistantId: string } | { groupId: string };
const ownerOf = (owner: string | FileOwner): FileOwner => (typeof owner === 'string' ? { assistantId: owner } : owner);
const ownedBy = (owner: string | FileOwner) => {
  const whose = ownerOf(owner);
  return 'groupId' in whose ? eq(files.groupId, whose.groupId) : eq(files.assistantId, whose.assistantId);
};
// The owner that a row (a file, a notice) names.
const ownerIn = (row: { assistantId: string | null; groupId: string | null }): FileOwner | null =>
  row.groupId ? { groupId: row.groupId } : row.assistantId ? { assistantId: row.assistantId } : null;
const idOf = (owner: FileOwner) => ('groupId' in owner ? owner.groupId : owner.assistantId);
const noticeOf = (owner: FileOwner) =>
  'groupId' in owner ? eq(fileNotices.groupId, owner.groupId) : eq(fileNotices.assistantId, owner.assistantId);
// What changes to an owner's files lock on.
const lockOf = (row: { assistantId: string | null; groupId: string | null }) => row.assistantId ?? row.groupId ?? '';
// What reads a file (and keeps its text the first time): the service's own connection, or a caller's transaction.
export type Reader = Pick<Db, 'select' | 'insert'>;

export const NOT_TEXT = 'files.notText';
// An MP4 begins with the size of its first box, then the box's name.
const isMp4 = (bytes: Buffer) => bytes.toString('latin1', 4, 8) === 'ftyp';
const BUSY_FILES = 'files.busy';
const NOT_PDF = 'files.notPdf';
const NOT_VIDEO = 'files.notVideo';
const NO_TEXT = 'files.pictureNoText';
export const NO_OTHER_TEXT = 'files.notReadable';
const NO_VIDEO_TEXT = 'files.videoNotReadable';
export const NOT_UTF8 = 'files.notUtf8';
export const TOO_LARGE = 'files.tooLarge';
const TOO_LARGE_TO_SAVE = 'files.tooLargeToSave';
// Why a whole and unlocked file cannot be read here: an assistant can open it on its computer.
const WHOLE_BUT_UNREAD = new Set([
  text(NOT_TEXT),
  text(NOT_UTF8),
  text(HEIC),
  text(TOO_MANY_PIXELS),
  text(PDF_TOO_LONG),
]);
const isTooLarge = (error: unknown) => error instanceof BadRequestException && error.message === text(TOO_LARGE);
// The same refusal, for the page to offer to turn the assistant's computer on.
const computerOff = (said: Said) => new BadRequestException({ ...said, error: COMPUTER_OFF });
const BROKE_OFF = 'files.brokeOff';
const NO_ROOM = 'files.noRoom';
const GONE = 'files.gone';
export const NOT_REWRITTEN = 'Only a text file can be changed: not a picture, a PDF or an Office file.';
// Whether a file is a text that an assistant can write again.
export const isWritten = (kind: string) => !['image', 'pdf', 'video', 'other'].includes(kind) && !isOffice(kind);
const VERSION_GONE = 'files.versionGone';
const NOT_AS_SHOWN = 'files.notAsShown';
const RESTORE_SAME = 'files.restoreSame';
export const RESTORED =
  'The person restored another version of this file since it was last changed, so your copy may hold what they undid. Work from the file as it is in Files now: read it with file_read if you have not since, then save again.';
const NO_LONGER_UNUSED = 'files.noLongerUnused';
// Folders without a row are deleted when they are older than this: an upload in progress has no row yet.
const SWEEP_AFTER_MS = 60 * 60_000;
const SWEEP_EVERY_MS = 60 * 60_000;
// How long a file added in the message box waits there for its message.
const UNSENT_KEPT = sql`interval '7 days'`;
// The total of an assistant's files that brings the notice (a notice, not a block), and the most files a card of
// unused files lists.
export const STORAGE_NOTICE = 1024 * 1024 * 1024;
const UNUSED_SHOWN = 20;

// The name a file is shown with: the one it was renamed to, or the upload's.
export const shownName = (row: { name: string; displayName: string | null }) => row.displayName ?? row.name;

export const fileView = (row: FileRow): FileView => ({
  id: row.id,
  name: shownName(row),
  folder: row.folder ?? null,
  kind: row.kind as FileKind,
  size: row.size,
  createdAt: row.createdAt.toISOString(),
  description: row.description ?? null,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  width: row.width ?? null,
  height: row.height ?? null,
  pages: row.pages ?? null,
  descriptionBy: row.description ? (row.descriptionBy ?? 'person') : null,
  version: row.version,
  changed: hasKept(row),
});

// Whether another version of it is kept: always, once it was changed.
const hasKept = (row: FileRow) => row.changedAt !== null || row.restoredAt !== null;
const isOriginal = (row: { origin: string }, version: number) => version === 1 && row.origin !== 'assistant';
// The name of a file with the content of `kept`: the file's own, with that content's ending.
const nameWith = (row: FileRow, kept: { name: string }) =>
  kept.name === row.name || extensionOf(shownName(row)) === extensionOf(kept.name)
    ? shownName(row)
    : `${shownName(row).replace(/\.[^./\\]+$/, '')}${extensionOf(kept.name)}`;
// The columns that a change of the content replaces.
const contentOf = (row: FileRow | KeptRow) => {
  const { version, storedIn, name, kind, mediaType, size, sha256, chars, width, height, pages } = row;
  const { description, descriptionBy, changedAt, changedBy } = row;
  return {
    ...{ version, storedIn, name, kind, mediaType, size, sha256, chars, width, height, pages },
    ...{ description, descriptionBy, changedAt, changedBy },
  };
};

const extensionOf = (name: string) => /\.[^./\\]+$/.exec(name)?.[0].toLowerCase() ?? '';

// Another of the owner's files has the name of the file that an assistant delivers.
export class NameTaken extends Error {
  constructor(
    readonly fileId: string,
    readonly fileName: string,
  ) {
    super(`${fileName} is already in Files`);
  }
}

// What files_find gives for one file. `matchAt`: where in its text a word of the query first occurs; `page`: on which
// page of a PDF.
export type FoundFile = FileView & { chars: number; matchAt: number | null; page?: number };

// The words of a search: at most 10 different ones of two letters or more, in lower case.
export function searchWords(query: string): string[] {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}._-]*/gu) ?? []).filter(
    (word) => [...word].length >= 2,
  );
  return [...new Set(words)].slice(0, 10);
}
const likeOf = (word: string) => `%${word.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

// The assistants' files, and the groups': originals on the files volume, one folder per file named by its id, and a row each. Every
// question is asked for one person, and every file is reached through its owner.
@Injectable()
export class FilesService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Files');
  private sweeper: NodeJS.Timeout | null = null;
  private checking = false;
  // Reads Office files; null on a server without computers.
  private readonly computers: ComputerClient | null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ChatEvents) private readonly events: ChatEvents,
  ) {
    this.computers = config.COMPUTERS_SECRET ? computerClient(config.COMPUTERS_URL, config.COMPUTERS_SECRET) : null;
  }

  onApplicationBootstrap(): void {
    void this.sweep();
    void this.fillTexts();
    void this.checkUnused();
    this.sweeper = setInterval(() => {
      void this.sweep();
      void this.checkUnused();
    }, SWEEP_EVERY_MS);
    this.sweeper.unref();
  }

  beforeApplicationShutdown(): void {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  private folderOf(id: string): string {
    return join(this.config.FILES_DIR, id);
  }

  // Where the content of a version is: the file's folder, or one inside it.
  private placeOf(row: { id: string; storedIn: string | null }): string {
    return row.storedIn ? join(this.folderOf(row.id), row.storedIn) : this.folderOf(row.id);
  }

  private pathOf(row: { id: string; storedIn: string | null; name: string }): string {
    return join(this.placeOf(row), diskName(row.name));
  }

  private async assistantOf(userId: string, assistantId: string): Promise<{ describeFiles: boolean }> {
    const [found] = await this.db
      .select({ describeFiles: assistants.describeFiles })
      .from(assistants)
      .where(and(eq(assistants.id, assistantId), eq(assistants.userId, userId)));
    if (!found) throw new NotFoundException('assistants.gone');
    return found;
  }

  // A group of this person. Its files are described while one of its members describes files.
  private async groupOf(userId: string, groupId: string): Promise<{ describeFiles: boolean }> {
    const [found] = await this.db
      .select({ id: groups.id })
      .from(groups)
      .where(and(eq(groups.id, groupId), eq(groups.userId, userId)));
    if (!found) throw new NotFoundException('groups.gone');
    const [describes] = await this.db
      .select({ id: assistants.id })
      .from(groupMembers)
      .innerJoin(assistants, eq(assistants.id, groupMembers.assistantId))
      .where(and(eq(groupMembers.groupId, groupId), eq(assistants.describeFiles, true)))
      .limit(1);
    return { describeFiles: Boolean(describes) };
  }

  // Told when a file of an owner waits to be described (the describer, once it exists).
  onWaiting: ((owner: FileOwner) => void) | null = null;

  // Tells the pages that an owner's files changed: an open Files page reads its list again.
  private changed(userId: string, row: { assistantId: string | null; groupId: string | null }): void {
    if (row.assistantId) this.events.publish(userId, { type: 'notices', assistantId: row.assistantId, files: true });
    else if (row.groupId) this.events.publish(userId, { type: 'group-files', groupId: row.groupId });
  }

  // A file of this person: of the assistant (or the group) when one is named.
  async row(userId: string, fileId: string, owner?: string | FileOwner, db: Reader = this.db): Promise<FileRow> {
    const [row] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, fileId), eq(files.userId, userId), owner === undefined ? undefined : ownedBy(owner)));
    if (!row) throw new NotFoundException(GONE);
    return row;
  }

  async list(userId: string, owner: string | FileOwner): Promise<FileView[]> {
    const whose = ownerOf(owner);
    if ('groupId' in whose) await this.groupOf(userId, whose.groupId);
    else await this.assistantOf(userId, whose.assistantId);
    const rows = await this.db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), ownedBy(whose), eq(files.unsent, false)))
      .orderBy(desc(files.createdAt));
    return rows.map(fileView);
  }

  // The files of all the assistants and groups of a space, newest first. For the person only: an assistant finds and
  // reads those of its own chat.
  async listOfSpace(userId: string, spaceId: string): Promise<SpaceFileView[]> {
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, userId)));
    if (!space) throw new NotFoundException('spaces.gone');
    const rows = await this.db
      .select()
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          eq(files.unsent, false),
          or(
            inArray(
              files.assistantId,
              this.db.select({ id: assistants.id }).from(assistants).where(eq(assistants.spaceId, spaceId)),
            ),
            inArray(files.groupId, this.db.select({ id: groups.id }).from(groups).where(eq(groups.spaceId, spaceId))),
          ),
        ),
      )
      .orderBy(desc(files.createdAt));
    return rows.map((row) => ({ ...fileView(row), assistantId: row.assistantId, groupId: row.groupId }));
  }

  // Keeps a file that the person adds, as it comes: written to the disk first, so that a large one is never held in
  // memory. The same bytes under the same name give back the file kept before, so an upload that is retried makes no
  // second one. `origin`: added in Files, or in the chat's message box, where it is in Files, and described, only once
  // a message carries it. `computer`: whether the assistant can open one that Yana cannot read, or one larger than Yana reads.
  async upload(
    userId: string,
    owner: FileOwner,
    rawName: string,
    content: Readable,
    origin: 'files' | 'chat',
    computer: ComputerUse,
  ): Promise<FileView> {
    const name = cleanName(rawName);
    let received: Received;
    try {
      received = await this.receive(
        content.iterator({ destroyOnReturn: false }),
        computer === 'yes' ? SAVED_MAX_BYTES : FILE_MAX_BYTES,
      );
    } catch (error) {
      if (content.errored) throw new BadRequestException(BROKE_OFF);
      // The rest is read and dropped, so that the browser gets the answer.
      content.resume();
      throw computer === 'off' && isTooLarge(error) ? computerOff(say(TOO_LARGE)) : error;
    }
    try {
      const read = () => this.readUploaded(name, received, computer);
      const kept = await this.keep(userId, owner, name, received.sha256, read, { origin });
      // Kept before, when the computer was on.
      if (computer === 'off' && isUnreadable(kept.kind)) throw computerOff(say(NOT_TEXT));
      return kept;
    } finally {
      await rm(received.folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Keeps a file that an assistant wrote, from its bytes.
  private async keepWritten(
    userId: string,
    owner: string | FileOwner,
    rawName: string,
    bytes: Buffer,
    writer?: Writer,
  ): Promise<FileView> {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const name = cleanName(rawName);
    return this.keep(userId, owner, name, sha256, () => this.read(name, bytes, sha256, true), {
      origin: 'assistant',
      writer,
    });
  }

  private async keep(
    userId: string,
    owner: string | FileOwner,
    name: string,
    sha256: string,
    read: () => Promise<Content>,
    { origin, writer }: { origin: 'files' | 'chat' | 'assistant'; writer?: Writer },
  ): Promise<FileView> {
    const whose = ownerOf(owner);
    const assistant =
      'groupId' in whose
        ? await this.groupOf(userId, whose.groupId)
        : await this.assistantOf(userId, whose.assistantId);
    const stateOf = (kind: string) =>
      // One that an assistant wrote comes with its description.
      assistant.describeFiles && origin !== 'assistant' && !isUnreadable(kind)
        ? origin === 'chat'
          ? 'draft'
          : 'waiting'
        : 'done';
    // The file when it is there already. One that waits in the message box waits on from now, or, added in any other
    // way, is in Files from now. Undefined when there is none, also when it was just sent or taken off the message.
    const again = async (): Promise<FileRow | undefined> => {
      const same = await this.same(userId, whose, name, sha256);
      if (!same?.unsent) return same;
      const [row] = await this.db
        .update(files)
        .set({
          createdAt: new Date(),
          ...(origin !== 'chat' && {
            unsent: false,
            origin,
            changedIn: writer?.replyId,
            descriptionState: stateOf(same.kind),
          }),
        })
        .where(and(eq(files.id, same.id), eq(files.unsent, true)))
        .returning();
      if (row && !row.unsent) await this.added(userId, whose, row);
      return row;
    };
    const same = await again();
    if (same) return fileView(same);
    const content = await read();
    const id = randomUUID();
    const folder = this.folderOf(id);
    let saved: FileRow | undefined;
    try {
      await this.store(folder, name, content);
      saved = await this.db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(files)
          .values({
            id,
            userId,
            ...whose,
            name,
            ...content.columns,
            origin,
            unsent: origin === 'chat',
            changedIn: writer?.replyId,
            descriptionState: stateOf(content.columns.kind),
          })
          .onConflictDoNothing()
          .returning();
        if (inserted && content.text !== null)
          await tx.insert(fileTexts).values({ fileId: inserted.id, text: content.text, pages: content.pages });
        return inserted;
      });
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
    if (saved) {
      if (!saved.unsent) await this.added(userId, whose, saved);
      return fileView(saved);
    }
    // The same upload, at the same moment, won.
    await rm(folder, { recursive: true, force: true });
    const won = await again();
    if (!won) throw new NotFoundException(GONE);
    return fileView(won);
  }

  // After a file came into Files. It is kept: a failure of the notice is logged, never undone into the upload.
  private async added(userId: string, owner: FileOwner, row?: FileRow): Promise<void> {
    await this.checkStorage(userId, owner).catch((error) => {
      noteError('files', error);
      this.logger.warn(`The storage notice could not be checked: ${error instanceof Error ? error.message : error}`);
    });
    if (row?.descriptionState === 'waiting') this.onWaiting?.(owner);
  }

  // After a message put the files of its box in Files: an open Files page reads its list again.
  async sent(userId: string, owner: FileOwner): Promise<void> {
    this.changed(userId, { assistantId: null, groupId: null, ...owner });
    await this.added(userId, owner);
  }

  // What a file holds, read and checked: a picture and a PDF by their bytes, whatever the name. It throws, in words for
  // the person, for one that Yana does not keep. An MP4 is kept only where `videos` says so.
  private async read(name: string, bytes: Buffer, sha256: string, videos: boolean): Promise<Content> {
    // Its name says so too: pictures as AVIF, and sound, begin the same way.
    const video = videos && isMp4(bytes) && extensionOf(name) === '.mp4';
    if (bytes.length > (video ? VIDEO_MAX_BYTES : FILE_MAX_BYTES)) throw new BadRequestException(TOO_LARGE);
    const imageType = imageTypeOf(bytes);
    const pdf = !imageType && isPdf(bytes);
    const decoded = imageType || pdf || video ? null : textOf(bytes);
    const hint = imageType || pdf || video || decoded || isHeic(bytes) ? null : officeHint(name, bytes);
    if (hint === 'locked') throw new BadRequestException(OFFICE_PASSWORD);
    if (hint === 'broken') throw new BadRequestException(OFFICE_BROKEN);
    if (!imageType && !pdf && !video && !decoded && !hint)
      throw new BadRequestException(isHeic(bytes) ? HEIC : looksLikeText(bytes) ? NOT_UTF8 : NOT_TEXT);
    const made = imageType ? await makeCopies(bytes) : null;
    // A PDF: its text by page and its thumbnail, read from a copy of the bytes (the original stays as it came).
    const read = pdf ? await heavy((hold) => readPdf(bytes, {}, hold), say(BUSY_FILES)) : null;
    const kept = read && keptText(read.pages);
    const office = hint ? await heavy(() => readOffice(this.computers, name, bytes, NOT_TEXT), say(BUSY_FILES)) : null;
    // What the model reads of it, as it is kept (a PDF's text is kept by its pages).
    const text = kept?.text ?? office?.text ?? decoded?.text ?? null;
    const textKind = kindOf(name);
    const officeMedia = office && OFFICE_MEDIA[office.kind];
    return {
      columns: {
        kind: imageType ? 'image' : pdf ? 'pdf' : video ? 'video' : (office?.kind ?? textKind),
        mediaType:
          imageType ??
          (pdf
            ? 'application/pdf'
            : video
              ? 'video/mp4'
              : (officeMedia ?? mediaTypeOf(textKind, decoded?.encoding ?? 'utf-8'))),
        size: bytes.length,
        sha256,
        chars: kept ? shownPdf(kept.text, kept.starts).text.length : (text?.length ?? 0),
        width: made?.width ?? null,
        height: made?.height ?? null,
        pages: read?.pages.length ?? null,
      },
      bytes,
      text,
      pages: kept?.starts ?? null,
      copies: [
        ...(made
          ? [
              { name: made.sizedName, bytes: made.sized },
              { name: THUMBNAIL, bytes: made.thumb },
            ]
          : []),
        ...(read?.thumb ? [{ name: THUMBNAIL, bytes: read.thumb }] : []),
      ],
    };
  }

  // A file as it comes, from a computer or from the person: written to the files volume, never held in memory. What is not kept in the end
  // goes with its folder, by the sweep at the latest.
  async receive(content: AsyncIterable<Uint8Array>, max = SAVED_MAX_BYTES): Promise<Received> {
    const folder = this.folderOf(randomUUID());
    const path = join(folder, '.part');
    const hash = createHash('sha256');
    let size = 0;
    try {
      await mkdir(folder, { recursive: true });
      await pipeline(
        content,
        async function* (parts: AsyncIterable<Uint8Array>) {
          for await (const part of parts) {
            size += part.length;
            if (size > max) throw new BadRequestException(max === FILE_MAX_BYTES ? TOO_LARGE : TOO_LARGE_TO_SAVE);
            hash.update(part);
            yield part;
          }
        },
        createWriteStream(path),
      );
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw (error as NodeJS.ErrnoException).code === 'ENOSPC' ? new BadRequestException(NO_ROOM) : error;
    }
    return { folder, path, size, sha256: hash.digest('hex') };
  }

  // What a file from the person holds. One that Yana cannot read, or is too large to read, is kept as it is only where
  // the assistant can open it on its computer; one that is locked or damaged is refused, with what to do.
  private async readUploaded(name: string, received: Received, computer: ComputerUse): Promise<Content> {
    if (received.size <= FILE_MAX_BYTES)
      try {
        const bytes = await readFile(received.path);
        return {
          ...(await this.read(name, bytes, received.sha256, computer === 'yes')),
          bytes: { path: received.path },
        };
      } catch (error) {
        if (!(error instanceof BadRequestException) || !WHOLE_BUT_UNREAD.has(error.message)) throw error;
        if (computer === 'off') throw computerOff(error.getResponse() as Said);
        if (computer === 'no') throw error;
      }
    return this.unread(name, received);
  }

  // What a file from a computer holds: read as an uploaded one when Yana can, else kept as it is.
  private async readReceived(name: string, received: Received): Promise<Content> {
    const { path, size, sha256 } = received;
    if (size <= FILE_MAX_BYTES)
      try {
        return { ...(await this.read(name, await readFile(path), sha256, true)), bytes: { path } };
      } catch (error) {
        // Busy, or away: tried again. A wrong name is put right by the assistant.
        if (!(error instanceof BadRequestException) || error instanceof WrongEnding) throw error;
      }
    return this.unread(name, received);
  }

  // A file kept without being read; a video that is too large to be read whole still plays.
  private async unread(name: string, { path, size, sha256 }: Received): Promise<Content> {
    let video = false;
    if (size > FILE_MAX_BYTES) {
      const file = await open(path);
      const { buffer } = await file.read(Buffer.alloc(12), 0, 12, 0).finally(() => file.close());
      video = isMp4(buffer) && extensionOf(name) === '.mp4';
    }
    return {
      columns: {
        ...(video
          ? { kind: 'video', mediaType: 'video/mp4' }
          : { kind: 'other', mediaType: 'application/octet-stream' }),
        size,
        sha256,
        chars: 0,
        width: null,
        height: null,
        pages: null,
      },
      bytes: { path },
      text: null,
      pages: null,
      copies: [],
    };
  }

  // Writes a content into a new folder of its own.
  private async store(folder: string, name: string, content: Content): Promise<void> {
    await mkdir(folder, { recursive: true });
    const part = 'path' in content.bytes ? content.bytes.path : join(folder, '.part');
    if (!('path' in content.bytes)) await writeFile(part, content.bytes);
    await rename(part, join(folder, diskName(name)));
    for (const copy of content.copies) await writeFile(join(folder, copy.name), copy.bytes);
  }

  // Puts a new content in the place of a file's, which is kept as its other version: under the owner's lock, all or
  // nothing. What one reply writes counts as one change, and the person's original is never the one that goes.
  private async change(
    userId: string,
    fileId: string,
    owner: FileOwner,
    content: Content,
    writer: Writer,
    // `fromNow`: made from the content that the file has now, so nothing that the person undid comes back.
    to: { name?: string; description?: string; fromNow?: boolean } = {},
  ): Promise<FileRow> {
    const current = await this.row(userId, fileId, owner);
    const storedIn = randomUUID();
    const place = join(this.folderOf(fileId), storedIn);
    let done: { row: FileRow; dropped?: { storedIn: string | null } } | { restored: true };
    try {
      await this.store(place, to.name ?? current.name, content);
      done = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${idOf(owner)}))`);
        const row = await this.row(userId, fileId, owner, tx);
        if (row.restoreUntold && !to.fromNow) {
          await tx.update(files).set({ restoreUntold: false }).where(eq(files.id, fileId));
          return { restored: true as const };
        }
        const [kept] = await tx.select().from(fileVersions).where(eq(fileVersions.fileId, fileId));
        const again = row.changedIn === writer.replyId;
        const stays = again || (kept && isOriginal(row, kept.version));
        if (!stays) {
          const [text] = await tx.select().from(fileTexts).where(eq(fileTexts.fileId, fileId));
          const values = { ...contentOf(row), text: text?.text ?? null, textPages: text?.pages ?? null };
          await tx
            .insert(fileVersions)
            .values({ fileId, ...values })
            .onConflictDoUpdate({ target: fileVersions.fileId, set: values });
        }
        const [updated] = await tx
          .update(files)
          .set({
            ...content.columns,
            ...(to.name !== undefined && { name: to.name, displayName: null }),
            ...(to.description !== undefined && {
              description: to.description,
              descriptionBy: 'assistant' as const,
              descriptionState: 'done' as const,
              descriptionClaimedAt: null,
            }),
            storedIn,
            ...(!again && {
              version: Math.max(row.version, kept?.version ?? 0) + 1,
              changedAt: new Date(),
              changedBy: writer.assistantId,
              changedIn: writer.replyId,
              restoredAt: null,
            }),
            lastUsedAt: new Date(),
          })
          .where(eq(files.id, fileId))
          .returning();
        if (!updated) throw new NotFoundException(GONE);
        await this.keepText(tx, fileId, content.text, content.pages);
        return { row: updated, dropped: stays ? row : kept };
      });
    } catch (error) {
      await rm(place, { recursive: true, force: true });
      throw error;
    }
    if ('restored' in done) {
      await rm(place, { recursive: true, force: true });
      throw new ConflictException(untranslated(RESTORED));
    }
    // What is no longer kept goes last: a failure here leaves only a folder, which goes with the file.
    if (done.dropped) await this.drop(fileId, done.dropped.storedIn).catch(() => undefined);
    // The hidden copy that a change made before versions were kept.
    await rm(join(this.folderOf(fileId), '.before'), { force: true }).catch(() => undefined);
    await this.checkStorage(userId, owner).catch(() => undefined);
    this.changed(userId, done.row);
    return done.row;
  }

  // The text of a file's present content, in the place of the one before.
  private async keepText(
    db: Pick<Db, 'insert' | 'delete'>,
    fileId: string,
    text: string | null,
    pages: number[] | null,
  ) {
    if (text === null) await db.delete(fileTexts).where(eq(fileTexts.fileId, fileId));
    else
      await db
        .insert(fileTexts)
        .values({ fileId, text, pages })
        .onConflictDoUpdate({ target: fileTexts.fileId, set: { text, pages } });
  }

  // Deletes a content: its folder, or its files in the file's own folder, which can hold the folder of another.
  private async drop(id: string, storedIn: string | null): Promise<void> {
    const place = this.placeOf({ id, storedIn });
    if (storedIn) return rm(place, { recursive: true, force: true });
    for (const entry of await readdir(place, { withFileTypes: true }))
      if (!entry.isDirectory()) await rm(join(place, entry.name), { force: true });
  }

  // The versions of a file, for its preview.
  async versions(userId: string, fileId: string): Promise<FileVersions> {
    const row = await this.row(userId, fileId);
    const [kept] = await this.db.select().from(fileVersions).where(eq(fileVersions.fileId, fileId));
    const by = [row.changedBy, kept?.changedBy].filter((id) => typeof id === 'string');
    const names = new Map(
      by.length > 0
        ? (
            await this.db
              .select({ id: assistants.id, name: assistants.name })
              .from(assistants)
              .where(inArray(assistants.id, by))
          ).map((each) => [each.id, each.name])
        : [],
    );
    const view = (of: FileRow | KeptRow, name: string, restoredAt: Date | null): FileVersion => ({
      version: of.version,
      name,
      kind: of.kind as FileKind,
      size: of.size,
      original: isOriginal(row, of.version),
      changedAt: of.changedAt?.toISOString() ?? null,
      changedBy: (of.changedBy && names.get(of.changedBy)) ?? null,
      restoredAt: restoredAt?.toISOString() ?? null,
    });
    return {
      id: row.id,
      now: view(row, shownName(row), row.restoredAt),
      kept: kept ? view(kept, nameWith(row, kept), null) : null,
    };
  }

  // Goes back to the kept version, which changes places with the present one: Restore again undoes it. `version`: the
  // one that the person saw as kept.
  async restore(userId: string, fileId: string, version: number): Promise<FileVersions> {
    const { assistantId, groupId } = await this.row(userId, fileId);
    let row: FileRow;
    try {
      row = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockOf({ assistantId, groupId })}))`);
        const current = await this.row(userId, fileId, undefined, tx);
        const [kept] = await tx.select().from(fileVersions).where(eq(fileVersions.fileId, fileId));
        if (kept?.version !== version) throw new ConflictException(NOT_AS_SHOWN);
        const [text] = await tx.select().from(fileTexts).where(eq(fileTexts.fileId, fileId));
        const shown = nameWith(current, kept);
        await tx
          .update(fileVersions)
          .set({ ...contentOf(current), text: text?.text ?? null, textPages: text?.pages ?? null })
          .where(eq(fileVersions.fileId, fileId));
        const [updated] = await tx
          .update(files)
          .set({
            ...contentOf(kept),
            displayName: shown === kept.name ? null : shown,
            changedIn: null,
            restoredAt: new Date(),
            restoreUntold: true,
            lastUsedAt: new Date(),
          })
          .where(eq(files.id, fileId))
          .returning();
        if (!updated) throw new NotFoundException(GONE);
        await this.keepText(tx, fileId, kept.text, kept.textPages);
        return updated;
      });
    } catch (error) {
      if (isTaken(error)) throw new ConflictException(RESTORE_SAME);
      throw error;
    }
    this.changed(userId, row);
    return this.versions(userId, fileId);
  }

  // A file as this version of it was: the present one, or the kept one. Another is no longer kept (410).
  private async at(userId: string, fileId: string, version?: number): Promise<VersionRow> {
    const row = await this.row(userId, fileId);
    if (version === undefined || version === row.version) return row;
    const [kept] = await this.db.select().from(fileVersions).where(eq(fileVersions.fileId, fileId));
    if (kept?.version !== version) throw new GoneException(VERSION_GONE);
    return {
      ...row,
      ...contentOf(kept),
      displayName: nameWith(row, kept),
      kept: { text: kept.text, pages: kept.textPages },
    };
  }

  // A text file that an assistant wrote for the person, with its description: a new file of the owner. A name that
  // one of the owner's files has gets a number, so that nothing is replaced by its name alone.
  async write(
    userId: string,
    owner: FileOwner,
    rawName: string,
    text: string,
    description: string,
    writer?: Writer,
  ): Promise<FileView> {
    const name = await this.freeName(userId, owner, rawName);
    const saved = await this.keepWritten(userId, owner, name, writtenBytes(name, text), writer);
    return this.update(userId, saved.id, { description }, owner, 'assistant');
  }

  // A picture that an assistant made, the same way, with the ending of its type. One too large to keep becomes a JPEG.
  async keepPicture(
    userId: string,
    owner: FileOwner,
    rawName: string,
    made: Buffer,
    description: string,
    writer?: Writer,
  ): Promise<FileView> {
    const bytes = made.length > FILE_MAX_BYTES ? await heavy(() => asJpeg(made), say(BUSY)) : made;
    const type = imageTypeOf(bytes);
    if (!type) throw new BadRequestException(UNREADABLE);
    const stem = rawName.replace(/\.(png|jpe?g|webp|gif|svg)$/i, '');
    const name = await this.freeName(userId, owner, `${stem}.${type === 'image/jpeg' ? 'jpg' : type.slice(6)}`);
    const saved = await this.keepWritten(userId, owner, name, bytes, writer);
    return this.update(userId, saved.id, { description }, owner, 'assistant');
  }

  // A video that an assistant made, the same way.
  async keepVideo(
    userId: string,
    owner: FileOwner,
    rawName: string,
    bytes: Buffer,
    description: string,
  ): Promise<FileView> {
    if (!isMp4(bytes)) throw new BadRequestException(NOT_VIDEO);
    const name = await this.freeName(userId, owner, `${rawName.replace(/\.(mp4|mov|webm)$/i, '')}.mp4`);
    const saved = await this.keepWritten(userId, owner, name, bytes);
    return this.update(userId, saved.id, { description }, owner, 'assistant');
  }

  // A file that an assistant made or downloaded on its computer, with its description: a new file, or, with `replaces`,
  // the new content of one of the owner's files (`change`), which keeps its id, folder and name (with the
  // ending of the new content). `NameTaken` when another file has the name; the same bytes under it are that file again.
  async deliver(
    userId: string,
    owner: FileOwner,
    rawName: string,
    received: Received,
    description: string,
    writer: Writer,
    replaces?: string,
  ): Promise<{ file: FileView; result: 'saved' | 'same' | 'replaced' }> {
    try {
      return await this.deliverReceived(userId, owner, rawName, received, description, writer, replaces);
    } finally {
      await rm(received.folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // A file of the assistant's computer that the person saves: kept as one that the person added, under a name that is free.
  // One that is there already, also under a number, is not kept twice.
  async saveReceived(
    userId: string,
    owner: FileOwner,
    rawName: string,
    received: Received,
  ): Promise<{ name: string; result: 'saved' | 'same' }> {
    try {
      const { sha256 } = received;
      const wanted = cleanName(rawName);
      const plain = (name: string) => name.replace(/ \(\d+\)(\.[^.]*)?$/, '$1').toLowerCase();
      const alike = await this.db
        .select()
        .from(files)
        .where(and(eq(files.userId, userId), ownedBy(owner), eq(files.sha256, sha256), eq(files.unsent, false)));
      const same = alike.find((row) => plain(shownName(row)) === plain(wanted));
      if (same) return { name: shownName(same), result: 'same' };
      const name = await this.freeName(userId, owner, wanted);
      const saved = await this.keep(userId, owner, name, sha256, () => this.readReceived(name, received), {
        origin: 'files',
      });
      return { name: saved.name, result: 'saved' };
    } finally {
      await rm(received.folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async deliverReceived(
    userId: string,
    owner: FileOwner,
    rawName: string,
    received: Received,
    description: string,
    writer: Writer,
    replaces?: string,
  ): Promise<{ file: FileView; result: 'saved' | 'same' | 'replaced' }> {
    const { sha256 } = received;
    const current = replaces === undefined ? null : await this.row(userId, replaces, owner);
    const wanted = cleanName(rawName);
    const name = current ? nameWith(current, { name: wanted }) : wanted;
    if (current?.sha256 === sha256 && name === shownName(current)) return { file: fileView(current), result: 'same' };
    const taken = current ? undefined : await this.named(userId, owner, name);
    if (taken?.sha256 === sha256) return { file: fileView(taken), result: 'same' };
    if (taken) throw new NameTaken(taken.id, shownName(taken));
    if (!current) {
      const read = () => this.readReceived(name, received);
      const saved = await this.keep(userId, owner, name, sha256, read, { origin: 'assistant', writer });
      return { file: await this.update(userId, saved.id, { description }, owner, 'assistant'), result: 'saved' };
    }
    const content = await this.readReceived(name, received);
    const row = await this.change(userId, current.id, owner, content, writer, { name, description });
    return { file: fileView(row), result: 'replaced' };
  }

  // Another file of the owner that is shown with this name.
  private async named(userId: string, owner: FileOwner, name: string): Promise<FileRow | undefined> {
    const [row] = await this.db
      .select()
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          ownedBy(owner),
          eq(files.unsent, false),
          sql`lower(coalesce(${files.displayName}, ${files.name})) = lower(${name})`,
        ),
      )
      .limit(1);
    return row;
  }

  private async freeName(userId: string, owner: FileOwner, rawName: string): Promise<string> {
    const wanted = cleanName(rawName);
    const taken = new Set(
      (
        await this.db
          .select({ name: files.name, displayName: files.displayName })
          .from(files)
          .where(and(eq(files.userId, userId), ownedBy(owner), eq(files.unsent, false)))
      ).map((row) => shownName(row).toLowerCase()),
    );
    const [, stem = wanted, extension = ''] = /^(.*?)(\.[^.]*)?$/.exec(wanted) ?? [];
    let name = wanted;
    for (let count = 2; taken.has(name.toLowerCase()) && count < 1000; count += 1)
      name = `${stem} (${count})${extension}`;
    return name;
  }

  // New content for one of the owner's text files, written by an assistant: the same file, with its name, folder
  // and description.
  async rewrite(
    userId: string,
    fileId: string,
    owner: FileOwner,
    text: string,
    writer: Writer,
    fromNow = false,
  ): Promise<FileView> {
    const current = await this.row(userId, fileId, owner);
    if (!isWritten(current.kind)) throw new BadRequestException(untranslated(NOT_REWRITTEN));
    if (text.includes('\0')) throw new BadRequestException(NOT_TEXT);
    const bytes = writtenBytes(current.name, text);
    if (bytes.length > FILE_MAX_BYTES) throw new BadRequestException(TOO_LARGE);
    // The same words again are no change.
    if ((await this.textOf(current)) === text) return fileView(current);
    const row = await this.change(
      userId,
      fileId,
      owner,
      {
        columns: {
          kind: current.kind,
          mediaType: mediaTypeOf(kindOf(current.name), 'utf-8'),
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          chars: text.length,
          width: null,
          height: null,
          pages: null,
        },
        bytes,
        text,
        pages: null,
        copies: [],
      },
      writer,
      { fromNow },
    );
    return fileView(row);
  }

  private async same(userId: string, owner: FileOwner, name: string, sha256: string) {
    const [row] = await this.db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), ownedBy(owner), eq(files.name, name), eq(files.sha256, sha256)));
    return row;
  }

  // The original, for a download: read from the disk as it is sent.
  async original(
    userId: string,
    fileId: string,
    version?: number,
  ): Promise<{ row: FileRow; size: number; content: ReadStream }> {
    const row = await this.at(userId, fileId, version);
    const file = await open(this.pathOf(row)).catch(() => null);
    if (!file) throw new NotFoundException(GONE);
    const { size } = await file.stat();
    return { row, size, content: file.createReadStream() };
  }

  // A PDF's original, to open in the browser's own viewer. Not found for a file that is not a PDF.
  async pdf(userId: string, fileId: string, version?: number): Promise<{ row: FileRow; bytes: Buffer }> {
    const row = await this.at(userId, fileId, version);
    if (row.kind !== 'pdf') throw new NotFoundException(NOT_PDF);
    return { row, bytes: await this.bytesOf(row) };
  }

  // Where a video's file is, and its size, to play it in parts.
  async video(userId: string, fileId: string, version?: number): Promise<{ path: string; size: number }> {
    const row = await this.at(userId, fileId, version);
    if (row.kind !== 'video') throw new NotFoundException(NOT_VIDEO);
    const path = this.pathOf(row);
    const found = await stat(path).catch(() => null);
    if (!found) throw new NotFoundException(GONE);
    return { path, size: found.size };
  }

  // A PDF's original for a model, or null when it can no longer be read, as a file deleted meanwhile.
  async pdfBytes(row: FileRow): Promise<Buffer | null> {
    return row.kind === 'pdf' ? this.bytesOf(row).catch(() => null) : null;
  }

  // A picture's resized copy (`sized`) or thumbnail, or a PDF's thumbnail (page 1), with its type. Not found for any
  // other file, and for a PDF whose page 1 could not be drawn.
  async copy(
    userId: string,
    fileId: string,
    which: 'sized' | 'thumbnail',
    version?: number,
  ): Promise<{ bytes: Buffer; type: string }> {
    const row = await this.at(userId, fileId, version);
    const found =
      row.kind === 'image' || (row.kind === 'pdf' && which === 'thumbnail') ? await this.copyOf(row, which) : null;
    if (!found) throw new NotFoundException(GONE);
    return found;
  }

  // The same for a row in hand: null when it is not there, as for a file deleted meanwhile.
  async copyOf(row: FileRow, which: 'sized' | 'thumbnail'): Promise<{ bytes: Buffer; type: string } | null> {
    const names: [string, string][] =
      which === 'thumbnail'
        ? [[THUMBNAIL, 'image/jpeg']]
        : [
            [SIZED_JPEG, 'image/jpeg'],
            [SIZED_PNG, 'image/png'],
          ];
    for (const [name, type] of names) {
      const bytes = await readFile(join(this.placeOf(row), name)).catch(() => null);
      if (bytes) return { bytes, type };
    }
    return null;
  }

  private async bytesOf(row: FileRow): Promise<Buffer> {
    try {
      return await readFile(this.pathOf(row));
    } catch {
      throw new NotFoundException(GONE);
    }
  }

  // A file's whole text, as the model reads it: kept in the database, read from the original when it is not yet.
  // A PDF's is its pages, each under its line (`[Page N]`).
  async textOf(row: VersionRow, db: Reader = this.db): Promise<string> {
    if (row.kind === 'image') throw new BadRequestException(NO_TEXT);
    if (row.kind === 'video') throw new BadRequestException(NO_VIDEO_TEXT);
    if (row.kind === 'other') throw new BadRequestException(NO_OTHER_TEXT);
    if (row.kind === 'pdf') return (await this.pdfText(row, db)).text;
    if (typeof row.kept?.text === 'string') return row.kept.text;
    const [kept] = row.kept
      ? []
      : await db.select({ text: fileTexts.text }).from(fileTexts).where(eq(fileTexts.fileId, row.id));
    if (kept) return kept.text;
    if (isOffice(row.kind)) throw new NotFoundException(GONE);
    const decoded = textOf(await this.bytesOf(row));
    if (!decoded) throw new NotFoundException(GONE);
    if (!row.kept) await db.insert(fileTexts).values({ fileId: row.id, text: decoded.text }).onConflictDoNothing();
    return decoded.text;
  }

  // A PDF's text as the model reads it, with each page's text and where each starts in it (`starts`, `pageAt`).
  async pdfText(row: VersionRow, db: Reader = this.db) {
    const [kept] = row.kept
      ? [row.kept]
      : await db
          .select({ text: fileTexts.text, pages: fileTexts.pages })
          .from(fileTexts)
          .where(eq(fileTexts.fileId, row.id));
    if (!kept?.pages || kept.text === null) throw new NotFoundException(GONE);
    return shownPdf(kept.text, kept.pages);
  }

  // What follows a part of a file's text that ends at `next`: for a PDF, the page it goes on from (and where in it,
  // when the part ends inside a page).
  async goesOn(row: FileRow, next: number, total: number): Promise<More> {
    if (row.kind !== 'pdf') return { id: row.id, next, total };
    const shown = await this.pdfText(row);
    // The blank line before a page belongs to it; a part that ends inside a page goes on from where it ends.
    const from = shown.pageAt(next + 2);
    const inside = next > (shown.starts[from - 1] ?? 0);
    return { id: row.id, next, total, pages: { from, of: shown.pages.length, ...(inside && { offset: next }) } };
  }

  // Keeps the text of files that were uploaded before it was kept (step 1).
  async fillTexts(): Promise<void> {
    try {
      const missing = await this.db
        .select()
        .from(files)
        .leftJoin(fileTexts, eq(fileTexts.fileId, files.id))
        .where(
          and(isNull(fileTexts.fileId), notInArray(files.kind, ['image', 'pdf', 'video', 'other', ...OFFICE_KINDS])),
        );
      for (const { files: row } of missing) await this.textOf(row).catch(() => undefined);
    } catch (error) {
      noteError('files', error);
      this.logger.warn(
        `The texts of earlier files could not be kept: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  // A change that the person (or the assistant, for a name and a folder) makes to a file. A folder that differs from
  // one in use only by letter case is that folder: its spelling is resolved under a lock of its owner, so two at
  // once cannot make two spellings.
  async update(
    userId: string,
    fileId: string,
    changes: { description?: string; name?: string; folder?: string; keep?: true },
    owner?: string | FileOwner,
    // Who writes the description: the person (in Files), or the assistant (with file_organize). Either way the file
    // is then described, and an assistant's description that waits gives way.
    describedBy: 'person' | 'assistant' = 'person',
  ): Promise<FileView> {
    const current = await this.row(userId, fileId, owner);
    const whose: FileOwner = current.groupId
      ? { groupId: current.groupId }
      : { assistantId: current.assistantId ?? '' };
    const row = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockOf(current)}))`);
      let folder: string | null | undefined;
      if (changes.folder !== undefined) {
        const wanted = changes.folder.trim();
        if (wanted === '') folder = null;
        else {
          const [same] = await tx
            .selectDistinct({ folder: files.folder })
            .from(files)
            .where(and(eq(files.userId, userId), ownedBy(whose), sql`lower(${files.folder}) = lower(${wanted})`))
            .limit(1);
          folder = same?.folder ?? wanted;
        }
      }
      const [updated] = await tx
        .update(files)
        .set({
          ...(changes.description !== undefined && {
            description: changes.description || null,
            descriptionBy: changes.description ? describedBy : null,
            descriptionState: 'done' as const,
            descriptionClaimedAt: null,
          }),
          ...(changes.name !== undefined && {
            displayName: cleanName(changes.name) === current.name ? null : cleanName(changes.name),
          }),
          ...(folder !== undefined && { folder }),
          ...(changes.keep && { keep: true }),
        })
        .where(and(eq(files.id, fileId), eq(files.userId, userId)))
        .returning();
      return updated;
    });
    if (!row) throw new NotFoundException(GONE);
    const its = ownerIn(row);
    if (changes.keep && its) await this.refreshUnused(userId, its);
    // Written by the assistant: an open Files page reads its list again, as after a description it wrote by itself.
    if (changes.description !== undefined && describedBy === 'assistant') this.changed(userId, row);
    return fileView(row);
  }

  // Whether the assistant (or the group) has any file: its file tools are offered only then.
  async any(userId: string, owner: string | FileOwner): Promise<boolean> {
    const [row] = await this.db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.userId, userId), ownedBy(owner), eq(files.unsent, false)))
      .limit(1);
    return Boolean(row);
  }

  // The assistant's files that match the words, best first: a word in the name or the description counts more than
  // one in the text. Without words, or when nothing matches, the newest. `matched` says which it is.
  async find(
    userId: string,
    owner: string | FileOwner,
    query: string,
    limit: number,
  ): Promise<{ matched: boolean; files: FoundFile[] }> {
    const words = searchWords(query);
    const own = and(eq(files.userId, userId), ownedBy(owner), eq(files.unsent, false));
    const found = (rows: { row: FileRow; matchAt: number | null; page?: number }[]) =>
      rows.map(({ row, matchAt, page }) => ({ ...fileView(row), chars: row.chars, matchAt, ...(page && { page }) }));
    if (words.length > 0) {
      const scores = words.map(
        (
          word,
        ) => sql`(case when coalesce(${files.displayName}, ${files.name}) ilike ${likeOf(word)} or coalesce(${files.description}, '') ilike ${likeOf(word)} or coalesce(${files.folder}, '') ilike ${likeOf(word)} then 2
          when ${fileTexts.text} ilike ${likeOf(word)} then 1 else 0 end)`,
      );
      const score = sql.join(scores, sql` + `);
      const rows = await this.db
        .select({ row: files, score: sql<number>`(${score})`, text: fileTexts.text, pages: fileTexts.pages })
        .from(files)
        .leftJoin(fileTexts, eq(fileTexts.fileId, files.id))
        .where(and(own, sql`(${score}) > 0`))
        .orderBy(sql`(${score}) desc`, desc(files.createdAt))
        .limit(limit);
      if (rows.length > 0)
        return {
          matched: true,
          // Where a word first occurs, in the units that a read's offset uses (JavaScript's), not PostgreSQL's.
          files: found(
            rows.map(({ row, text, pages }) => {
              const lower = (text ?? '').toLowerCase();
              const at = words.map((word) => lower.indexOf(word)).filter((index) => index >= 0);
              const first = at.length > 0 ? Math.min(...at) : null;
              // A PDF's text is searched without its page lines; the match is given in the text the model reads.
              if (first === null || !pages || !text) return { row, matchAt: first };
              const shown = shownPdf(text, pages);
              const matchAt = shown.at(first);
              return { row, matchAt, page: shown.pageAt(matchAt) };
            }),
          ),
        };
    }
    const newest = await this.db.select().from(files).where(own).orderBy(desc(files.createdAt)).limit(limit);
    return { matched: false, files: found(newest.map((row) => ({ row, matchAt: null }))) };
  }

  // Its text for the preview: the start of a long one.
  async preview(userId: string, fileId: string, version?: number): Promise<FileText> {
    const row = await this.at(userId, fileId, version);
    const text = await this.textOf(row);
    const most = row.kind === 'code' && /\.html?$/i.test(shownName(row)) ? PAGE_MAX_CHARS : PREVIEW_MAX_CHARS;
    return {
      id: row.id,
      name: shownName(row),
      kind: row.kind as FileKind,
      text: text.slice(0, most),
      truncated: text.length > most,
    };
  }

  // Deletes the row, then the folder. The cards of its messages keep the name, without the file.
  async remove(userId: string, fileId: string): Promise<void> {
    const [row] = await this.db
      .delete(files)
      .where(and(eq(files.id, fileId), eq(files.userId, userId)))
      .returning({ id: files.id, assistantId: files.assistantId, groupId: files.groupId });
    if (!row) throw new NotFoundException(GONE);
    await rm(this.folderOf(row.id), { recursive: true, force: true });
    const owner = ownerIn(row);
    if (owner) await this.refreshUnused(userId, owner);
  }

  // Deletes a file that was taken off the message before it was sent. One that is in Files stays.
  async removeUnsent(userId: string, fileId: string): Promise<void> {
    const [row] = await this.db
      .delete(files)
      .where(and(eq(files.id, fileId), eq(files.userId, userId), eq(files.unsent, true)))
      .returning({ id: files.id });
    if (row) await rm(this.folderOf(row.id), { recursive: true, force: true });
  }

  // Which of these files still exist.
  async existing(fileIds: string[]): Promise<Set<string>> {
    if (fileIds.length === 0) return new Set();
    const rows = await this.db
      .select({ id: files.id })
      .from(files)
      .where(inArray(files.id, [...new Set(fileIds)]));
    return new Set(rows.map((row) => row.id));
  }

  // The card of a file as it is now, by what the file holds since: see `MessageFile`.
  async asNow(ids: string[]): Promise<(file: MessageFile) => MessageFile> {
    const wanted = [...new Set(ids)];
    const rows =
      wanted.length === 0
        ? []
        : await this.db
            .select({ id: files.id, version: files.version, kind: files.kind, kept: fileVersions.version })
            .from(files)
            .leftJoin(fileVersions, eq(fileVersions.fileId, files.id))
            .where(inArray(files.id, wanted));
    const now = new Map(rows.map((row) => [row.id, row]));
    return (file) => {
      if (file.id === null) return file;
      const row = now.get(file.id);
      if (!row) return { ...file, id: null };
      // A card from before versions were kept is of the content that the file had then: its first.
      const version = file.version ?? 1;
      if (version === row.version) return { ...file, version };
      if (version === row.kept) return { ...file, version, was: version < row.version ? 'earlier' : 'undone' };
      return { ...file, version: row.version, kind: row.kind as FileKind, was: 'gone' };
    };
  }

  // The cards of these messages.
  async cards(messageIds: string[]): Promise<Map<string, MessageFile[]>> {
    const cards = new Map<string, MessageFile[]>();
    if (messageIds.length === 0) return cards;
    const rows = await this.db
      .select()
      .from(messageFiles)
      .where(inArray(messageFiles.messageId, messageIds))
      .orderBy(messageFiles.messageId, messageFiles.position);
    const asNow = await this.asNow(rows.flatMap((row) => row.fileId ?? []));
    for (const { messageId, fileId: id, name, version, ...row } of rows)
      cards.set(messageId, [...(cards.get(messageId) ?? []), asNow({ id, name, kind: row.kind as FileKind, version })]);
    return cards;
  }

  // Tells the pages that an owner's notices changed: its open chat reads them again.
  private noticed(userId: string, owner: FileOwner): void {
    this.events.publish(
      userId,
      'groupId' in owner
        ? { type: 'group-files', groupId: owner.groupId }
        : { type: 'notices', assistantId: owner.assistantId },
    );
  }

  // Whether the owner's files reached STORAGE_NOTICE bytes: then a notice, unless one was made within a month.
  // Under a lock of the owner, so uploads at the same moment make one notice.
  private async checkStorage(userId: string, owner: FileOwner): Promise<void> {
    const made = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${idOf(owner)}))`);
      const [total] = await tx
        .select({ bytes: sql<string>`coalesce(sum(${files.size} + coalesce(${fileVersions.size}, 0)), 0)` })
        .from(files)
        .leftJoin(fileVersions, eq(fileVersions.fileId, files.id))
        .where(and(eq(files.userId, userId), ownedBy(owner), eq(files.unsent, false)));
      if (Number(total?.bytes ?? 0) < STORAGE_NOTICE) return false;
      const [recent] = await tx
        .select({ id: fileNotices.id })
        .from(fileNotices)
        .where(
          and(
            noticeOf(owner),
            eq(fileNotices.kind, 'storage'),
            sql`${fileNotices.createdAt} > now() - interval '1 month'`,
          ),
        )
        .limit(1);
      if (recent) return false;
      const inserted = await tx
        .insert(fileNotices)
        .values({ userId, ...owner, kind: 'storage' })
        .onConflictDoNothing()
        .returning({ id: fileNotices.id });
      return inserted.length > 0;
    });
    if (made) this.noticed(userId, owner);
  }

  // The files of the owner that no assistant has used for 3 months (a file never used counts from the day it was
  // added), that the person did not keep.
  private async unusedFiles(userId: string, owner: FileOwner, ids?: string[]): Promise<FileRow[]> {
    return this.db
      .select()
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          ownedBy(owner),
          eq(files.keep, false),
          sql`coalesce(${files.lastUsedAt}, ${files.createdAt}) < now() - interval '3 months'`,
          ids === undefined ? undefined : ids.length === 0 ? sql`false` : inArray(files.id, ids),
        ),
      )
      .orderBy(sql`coalesce(${files.lastUsedAt}, ${files.createdAt})`)
      .limit(UNUSED_SHOWN);
  }

  // Once an hour (and at start-up): a card of unused files for each assistant and group that has some, unless one was
  // made within a month. Plain SQL, no AI call.
  async checkUnused(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const owners = await this.db
        .selectDistinct({ userId: files.userId, assistantId: files.assistantId, groupId: files.groupId })
        .from(files)
        .where(
          and(
            eq(files.keep, false),
            sql`coalesce(${files.lastUsedAt}, ${files.createdAt}) < now() - interval '3 months'`,
          ),
        );
      for (const { userId, ...row } of owners) {
        const owner = ownerIn(row);
        if (!owner) continue;
        const made = await this.db.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${idOf(owner)}))`);
          const [recent] = await tx
            .select({ id: fileNotices.id })
            .from(fileNotices)
            .where(
              and(
                noticeOf(owner),
                eq(fileNotices.kind, 'unused'),
                sql`${fileNotices.createdAt} > now() - interval '1 month'`,
              ),
            )
            .limit(1);
          if (recent) return false;
          const unused = await this.unusedFiles(userId, owner);
          if (unused.length === 0) return false;
          const inserted = await tx
            .insert(fileNotices)
            .values({ userId, ...owner, kind: 'unused', fileIds: unused.map((file) => file.id) })
            .onConflictDoNothing()
            .returning({ id: fileNotices.id });
          return inserted.length > 0;
        });
        if (made) this.noticed(userId, owner);
      }
    } catch (error) {
      noteError('files', error);
      this.logger.warn(`The check of unused files failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.checking = false;
    }
  }

  // The open notices of the owner (an assistant, or a group). A card of unused files shows its files as they are now:
  // those used, kept or deleted since drop off, and a card with none left closes.
  async notices(userId: string, of: string | FileOwner): Promise<FileNotice[]> {
    const owner = ownerOf(of);
    if ('groupId' in owner) await this.groupOf(userId, owner.groupId);
    else await this.assistantOf(userId, owner.assistantId);
    const rows = await this.db
      .select()
      .from(fileNotices)
      .where(and(eq(fileNotices.userId, userId), noticeOf(owner), isNull(fileNotices.closedAt)))
      .orderBy(fileNotices.createdAt);
    const shown: FileNotice[] = [];
    for (const row of rows) {
      if (row.kind === 'storage') {
        shown.push({ id: row.id, kind: 'storage', createdAt: row.createdAt.toISOString() });
        continue;
      }
      const still = await this.unusedFiles(userId, owner, row.fileIds as string[]);
      if (still.length === 0) {
        await this.db.update(fileNotices).set({ closedAt: new Date() }).where(eq(fileNotices.id, row.id));
        continue;
      }
      shown.push({ id: row.id, kind: 'unused', createdAt: row.createdAt.toISOString(), files: still.map(fileView) });
    }
    return shown;
  }

  // Deletes a file from a card of unused files: only while it is on the card and still unused and not kept, checked
  // under the owner's lock with the delete. Else 409, and the page reads the card again.
  async deleteUnused(userId: string, noticeId: string, fileId: string): Promise<void> {
    const [notice] = await this.db
      .select()
      .from(fileNotices)
      .where(and(eq(fileNotices.id, noticeId), eq(fileNotices.userId, userId), eq(fileNotices.kind, 'unused')));
    const owner = notice && ownerIn(notice);
    if (!notice || !owner || notice.closedAt || !(notice.fileIds as string[]).includes(fileId))
      throw new ConflictException(NO_LONGER_UNUSED);
    const deleted = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${idOf(owner)}))`);
      const [open] = await tx
        .select({ id: fileNotices.id })
        .from(fileNotices)
        .where(and(eq(fileNotices.id, noticeId), isNull(fileNotices.closedAt)));
      if (!open) return [];
      return tx
        .delete(files)
        .where(
          and(
            eq(files.id, fileId),
            eq(files.userId, userId),
            ownedBy(owner),
            eq(files.keep, false),
            sql`coalesce(${files.lastUsedAt}, ${files.createdAt}) < now() - interval '3 months'`,
          ),
        )
        .returning({ id: files.id });
    });
    if (deleted.length === 0) throw new ConflictException(NO_LONGER_UNUSED);
    await rm(this.folderOf(fileId), { recursive: true, force: true });
    await this.refreshUnused(userId, owner);
  }

  async closeNotice(userId: string, noticeId: string): Promise<void> {
    const [found] = await this.db
      .select({ assistantId: fileNotices.assistantId, groupId: fileNotices.groupId })
      .from(fileNotices)
      .where(and(eq(fileNotices.id, noticeId), eq(fileNotices.userId, userId)));
    const owner = found && ownerIn(found);
    if (!owner) return;
    // Under the owner's lock, so that a close and a delete from the card are one after the other.
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${idOf(owner)}))`);
      return tx
        .update(fileNotices)
        .set({ closedAt: new Date() })
        .where(and(eq(fileNotices.id, noticeId), eq(fileNotices.userId, userId), isNull(fileNotices.closedAt)))
        .returning({ id: fileNotices.id });
    });
    if (row) this.noticed(userId, owner);
  }

  // A card of unused files after a keep or a delete: told to the pages, which read it again (and it closes when empty).
  async refreshUnused(userId: string, of: string | FileOwner): Promise<void> {
    const owner = ownerOf(of);
    // Only a hint to the pages: a failure is logged and never stops what called it.
    try {
      const [open] = await this.db
        .select({ id: fileNotices.id })
        .from(fileNotices)
        .where(and(noticeOf(owner), eq(fileNotices.kind, 'unused'), isNull(fileNotices.closedAt)))
        .limit(1);
      if (open) this.noticed(userId, owner);
    } catch (error) {
      noteError('files', error);
      this.logger.warn(
        `The pages could not be told about the files' notices: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  // Deletes the files that waited too long for their message, and the folders that no file has any more: theirs, those
  // of an assistant, space or account that was deleted (their rows go with them), and of an upload that broke off.
  async sweep(): Promise<void> {
    try {
      await this.db.delete(files).where(and(eq(files.unsent, true), sql`${files.createdAt} < now() - ${UNSENT_KEPT}`));
      const names = await readdir(this.config.FILES_DIR).catch(() => [] as string[]);
      const ids = names.filter((name) => /^[0-9a-f-]{36}$/.test(name));
      if (ids.length === 0) return;
      const kept = new Set<string>();
      for (let at = 0; at < ids.length; at += 500) {
        const rows = await this.db
          .select({ id: files.id })
          .from(files)
          .where(inArray(files.id, ids.slice(at, at + 500)));
        for (const row of rows) kept.add(row.id);
      }
      for (const id of ids) {
        if (kept.has(id)) continue;
        const folder = this.folderOf(id);
        const changed = await stat(folder).then(
          (found) => found.mtimeMs,
          () => Date.now(),
        );
        if (Date.now() - changed >= SWEEP_AFTER_MS) await rm(folder, { recursive: true, force: true });
      }
    } catch (error) {
      noteError('files', error);
      this.logger.warn(`The sweep of the files volume failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}

// Bytes that are text in another encoding, as Windows-1256 Arabic: no NUL in them, so not a binary file.
function looksLikeText(bytes: Buffer): boolean {
  return !bytes.subarray(0, 8192).includes(0);
}

// Whether a write failed because another file of the owner has the same name and bytes.
function isTaken(error: unknown): boolean {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  return (cause as { code?: unknown } | null)?.code === '23505';
}
