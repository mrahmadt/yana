import { isOffice, type OfficeKind } from '@app/contracts';
import type { TextKey } from '@app/text';
import { Logger } from '@nestjs/common';
import { type ComputerClient, ComputerServiceError } from '../computers/client';
import { BadRequestException, ServiceUnavailableException } from '../errors';

// Word, Excel and PowerPoint files among the assistants' files: known by their bytes, and read by the computer service
// in a container (nothing here opens them).

export const OFFICE_PASSWORD = 'files.officePassword';
export const OFFICE_BROKEN = 'files.officeBroken';
export const OFFICE_OFF = 'files.officeOff';
export const OFFICE_AWAY = 'files.officeAway';

export const OFFICE_MEDIA: Record<OfficeKind, string> = {
  word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  powerpoint: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const PROGRAMS: Record<OfficeKind, { extension: string; key: string }> = {
  word: { extension: '.docx', key: 'Word' },
  excel: { extension: '.xlsx', key: 'Excel' },
  powerpoint: { extension: '.pptx', key: 'Powerpoint' },
};
// A file of one kind with the name of another: files.wordNamedExcel.
type Misnamed = Extract<TextKey, `files.${OfficeKind}Named${string}`>;
const kindByName = (name: string) =>
  (Object.keys(PROGRAMS) as OfficeKind[]).find((kind) => name.toLowerCase().endsWith(PROGRAMS[kind].extension));

// The old Office format, which also holds a new file that has a password.
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP = Buffer.from('PK\x03\x04');

// What bytes that are no text, picture or PDF may be: an Office file to read, one with a password, or a broken one
// (by its name only); null for anything else.
export function officeHint(name: string, bytes: Buffer): 'office' | 'locked' | 'broken' | null {
  if (bytes.subarray(0, 8).equals(OLE) && bytes.includes('EncryptedPackage', 0, 'utf16le')) return 'locked';
  if (bytes.subarray(0, 4).equals(ZIP) && bytes.includes('[Content_Types].xml')) return 'office';
  return kindByName(name) ? 'broken' : null;
}

// An Office file with the ending of another kind of Office file.
export class WrongEnding extends BadRequestException<Misnamed> {}

const logger = new Logger('Office');

// Its kind and text. `notOffice`: the line for a ZIP file of another kind, as a template or a file with macros.
export async function readOffice(
  client: ComputerClient | null,
  name: string,
  bytes: Buffer,
  notOffice: 'files.notText',
): Promise<{ kind: OfficeKind; text: string }> {
  if (!client) throw new BadRequestException(OFFICE_OFF);
  const read = await client.readOffice(bytes).catch((error) => {
    const code = error instanceof ComputerServiceError ? error.code : '';
    if (code === 'office-kind') throw new BadRequestException(notOffice);
    if (code === 'office-broken') throw new BadRequestException(OFFICE_BROKEN);
    logger.warn(`An Office file could not be read: ${error instanceof Error ? error.message : error}`);
    throw new ServiceUnavailableException(OFFICE_AWAY);
  });
  if (!isOffice(read.kind)) throw new BadRequestException(notOffice);
  const named = kindByName(name);
  if (named && named !== read.kind) {
    throw new WrongEnding(`files.${read.kind}Named${PROGRAMS[named].key}` as Misnamed);
  }
  // PostgreSQL refuses NUL characters.
  return { kind: read.kind, text: read.text.replaceAll('\u0000', '') };
}
