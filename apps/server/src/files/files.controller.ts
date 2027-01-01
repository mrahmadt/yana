import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import {
  type ComputerUse,
  type DescribingView,
  type FileNotice,
  FileRestoreSchema,
  type FileText,
  FileUpdateSchema,
  type FileVersions,
  type FileView,
  type SpaceFileView,
} from '@app/contracts';
import { untranslated } from '@app/text';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ComputersService } from '../computers/computers.service';
import { BadRequestException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { ComputerUseService } from './computer-use';
import { DescribeService } from './describe';
import { FilesService, shownName } from './files.service';

const userId = (request: AuthedRequest) => request.user?.id ?? '';

// The addresses that take a file, for the parser of its body (`app.ts`).
export const UPLOAD_PATH = /^\/api\/(?:assistants|groups)\/[0-9a-f-]{36}\/files$/;

// A name for Content-Disposition: plain ASCII for old clients, and the whole name in UTF-8 (RFC 5987).
export const disposition = (name: string) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

// The one part of a file that a Range header asks for. Null: all of it, as for a header that names several parts or
// cannot be read; 'none': the part is past the file's end.
export function partOf(range: string | undefined, size: number): { start: number; end: number } | 'none' | null {
  const [, from = '', to = ''] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? [];
  if (!from && !to) return null;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (start >= size) return 'none';
  return end < start ? null : { start, end };
}

// An uploaded file: the body as it comes, its name from X-File-Name, and where it was added. `?from=files`: on the
// Files page, described at once. Else (the message box, or a page of before that does not say) a draft, in Files and
// described only once a message carries it.
function sent(request: AuthedRequest): { name: string; content: Readable; from: 'files' | 'chat' } {
  if (!(request.body instanceof Readable))
    throw new BadRequestException(untranslated('Send the file as application/octet-stream'));
  const header = request.headers['x-file-name'];
  try {
    const name = decodeURIComponent(typeof header === 'string' ? header : '');
    const from = (request.query as Record<string, unknown> | undefined)?.from === 'files' ? 'files' : 'chat';
    return { name, content: request.body, from };
  } catch {
    throw new BadRequestException(untranslated('X-File-Name is not percent-encoded'));
  }
}

// The version of the file that an address asks for (`?version=`); none for the present one.
const versionIn = (request: AuthedRequest): number | undefined => {
  const version = (request.query as Record<string, unknown> | undefined)?.version;
  return typeof version === 'string' && /^\d{1,9}$/.test(version) ? Number(version) : undefined;
};

// The signed-in person's files of their assistants, and of their groups.
@Controller('api')
@UseGuards(SignedInGuard)
export class FilesController {
  constructor(
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(DescribeService) private readonly describer: DescribeService,
    @Inject(ComputersService) private readonly computers: ComputersService,
    @Inject(ComputerUseService) private readonly computerUse: ComputerUseService,
  ) {}

  // Whether the assistant describes new files, and the name of the model it sends them to.
  @Get('assistants/:id/describing')
  describing(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<DescribingView> {
    return this.describer.describing(userId(request), id);
  }

  @Get('assistants/:id/files')
  list(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileView[]> {
    return this.files.list(userId(request), id);
  }

  @Get('spaces/:id/files')
  listOfSpace(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<SpaceFileView[]> {
    return this.files.listOfSpace(userId(request), id);
  }

  // One file as the body (application/octet-stream), its name in X-File-Name, percent-encoded.
  @Post('assistants/:id/files')
  async upload(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileView> {
    const { name, content, from } = sent(request);
    const computer = await this.computerUse.of(userId(request), id);
    return this.files.upload(userId(request), { assistantId: id }, name, content, from, computer);
  }

  // Whether the assistant can open a file on its computer: asked before a file larger than Yana reads is sent.
  @Get('assistants/:id/computer-use')
  async usesComputer(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ use: ComputerUse }> {
    return { use: await this.computerUse.of(userId(request), id) };
  }

  // The same for a group: a file attached in its chat's message box, or added on its Files page (`?from=files`). It
  // belongs to the group.
  @Post('groups/:id/files')
  async uploadToGroup(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileView> {
    const { name, content, from } = sent(request);
    const computer = await this.computerUse.ofGroup(userId(request), id);
    return this.files.upload(userId(request), { groupId: id }, name, content, from, computer);
  }

  @Get('groups/:id/computer-use')
  async groupUsesComputer(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ use: ComputerUse }> {
    return { use: await this.computerUse.ofGroup(userId(request), id) };
  }

  @Get('groups/:id/files')
  listOfGroup(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileView[]> {
    return this.files.list(userId(request), { groupId: id });
  }

  @Get('groups/:id/describing')
  describingGroup(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<DescribingView> {
    return this.describer.describingGroup(userId(request), id);
  }

  @Get('files/:id/content')
  async content(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const { row, size, content } = await this.files.original(userId(request), id, versionIn(request));
    return reply
      .header('content-type', row.mediaType)
      .header('content-length', size)
      .header('content-disposition', disposition(shownName(row)))
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .send(content);
  }

  // A picture's thumbnail, and its resized copy for the preview: answered as `content` is.
  @Get('files/:id/thumbnail')
  thumbnail(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    return this.sendCopy(request, id, 'thumbnail', reply);
  }

  @Get('files/:id/sized')
  sized(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    return this.sendCopy(request, id, 'sized', reply);
  }

  // A PDF to open in the browser's own viewer: inline, its real type, in no other page's frame.
  @Get('files/:id/view')
  async view(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const { row, bytes } = await this.files.pdf(userId(request), id, versionIn(request));
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', disposition(shownName(row)).replace(/^attachment/, 'inline'))
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .header('content-security-policy', "frame-ancestors 'none'")
      .send(bytes);
  }

  // A video to play: inline, whole or the one part that a player asks for (Safari plays nothing without parts).
  @Get('files/:id/play')
  async play(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const { path, size } = await this.files.video(userId(request), id, versionIn(request));
    const part = partOf(request.headers.range, size);
    reply
      .header('content-type', 'video/mp4')
      .header('accept-ranges', 'bytes')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store');
    if (part === 'none') return reply.status(416).header('content-range', `bytes */${size}`).send();
    if (!part) return reply.header('content-length', size).send(createReadStream(path));
    return reply
      .status(206)
      .header('content-range', `bytes ${part.start}-${part.end}/${size}`)
      .header('content-length', part.end - part.start + 1)
      .send(createReadStream(path, part));
  }

  private async sendCopy(request: AuthedRequest, id: string, which: 'sized' | 'thumbnail', reply: FastifyReply) {
    const { bytes, type } = await this.files.copy(userId(request), id, which, versionIn(request));
    return reply
      .header('content-type', type)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .send(bytes);
  }

  @Get('files/:id/text')
  text(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileText> {
    return this.files.preview(userId(request), id, versionIn(request));
  }

  @Get('files/:id/versions')
  versions(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileVersions> {
    return this.files.versions(userId(request), id);
  }

  @Post('files/:id/restore')
  @HttpCode(200)
  restore(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<FileVersions> {
    return this.files.restore(userId(request), id, parseBody(FileRestoreSchema, body).version);
  }

  @Patch('files/:id')
  update(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<FileView> {
    return this.files.update(userId(request), id, parseBody(FileUpdateSchema, body));
  }

  @Get('assistants/:id/notices')
  notices(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileNotice[]> {
    return this.files.notices(userId(request), id);
  }

  @Get('groups/:id/notices')
  noticesOfGroup(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<FileNotice[]> {
    return this.files.notices(userId(request), { groupId: id });
  }

  @Post('notices/:id/files/:fileId/delete')
  @HttpCode(204)
  async deleteUnused(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ): Promise<void> {
    await this.files.deleteUnused(userId(request), id, fileId);
    this.computers.removeSoon();
  }

  @Post('notices/:id/close')
  @HttpCode(204)
  async close(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.files.closeNotice(userId(request), id);
  }

  // × on a file in the message box: deleted unless it is in Files.
  @Delete('files/:id/unsent')
  @HttpCode(204)
  removeUnsent(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.files.removeUnsent(userId(request), id);
  }

  @Delete('files/:id')
  @HttpCode(204)
  async remove(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.files.remove(userId(request), id);
    // Its copy on the assistant's computer goes too.
    this.computers.removeSoon();
  }
}
