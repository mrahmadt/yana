import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { COMPUTER_APPS, type ComputerFileSaved, type ComputerFiles, type ComputerView } from '@app/contracts';
import { say, untranslated } from '@app/text';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { Db } from '../db';
import { assistants } from '../db/schema';
import {
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  NotFoundException,
  ServiceUnavailableException,
} from '../errors';
import { disposition } from '../files/files.controller';
import { FilesService } from '../files/files.service';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { DB } from '../tokens';
import { ComputerServiceError, computerSaid } from './client';
import { ComputersService } from './computers.service';
import { ScreenService } from './screen.service';

// An assistant's computer in its settings: its state, Start, Stop, Restart and Rebuild computer. Only the assistant's own person.
@Controller('api/assistants/:id/computer')
@UseGuards(SignedInGuard)
export class ComputersController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ComputersService) private readonly computers: ComputersService,
    @Inject(ScreenService) private readonly screens: ScreenService,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}

  @Get()
  async view(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ComputerView> {
    const row = await this.own(request, id);
    return this.computers.view(row.id, row.computer);
  }

  @Post('start')
  @HttpCode(204)
  async start(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.own(request, id);
    await this.computers.start(row.id).catch(problem);
  }

  @Post('stop')
  @HttpCode(204)
  async stop(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.own(request, id);
    await this.computers.stop(row.id).catch(problem);
  }

  @Post('restart')
  @HttpCode(204)
  async restart(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.own(request, id);
    await this.computers.restart(row.id).catch(problem);
  }

  @Post('rebuild')
  @HttpCode(204)
  async rebuild(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.own(request, id);
    await this.computers.rebuild(row.id).catch(problem);
  }

  // A link that opens the screen once, within 60 seconds, for this signed-in session, with the password of its mode.
  // A computer that is not running is started first.
  @Post('screen')
  async screen(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const row = await this.own(request, id);
    const mode = (body as { mode?: unknown } | null)?.mode;
    if (mode !== 'watch' && mode !== 'control')
      throw new BadRequestException(untranslated('Send mode: watch or control'));
    if (!row.computer) throw new BadRequestException('computers.turnOnFirst');
    const view = await this.computers.view(row.id, true);
    if (view.state === 'problem')
      throw new ConflictException(view.problem ? computerSaid(view.problem) : say('computers.problem'));
    if (view.state !== 'ready') await this.computers.start(row.id).catch(problem);
    return this.screens
      .link(request.headers, request.user?.id ?? '', row.id, mode)
      .catch((error) =>
        problem(
          error instanceof Error && !(error instanceof ComputerServiceError)
            ? new ComputerServiceError('unreachable', error.message)
            : error,
        ),
      );
  }

  // Opens an app on the screen that the person controls, or brings it to the front.
  @Post('app')
  @HttpCode(204)
  async app(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const row = await this.withComputer(request, id);
    const app = COMPUTER_APPS.find((each) => each === (body as { app?: unknown } | null)?.app);
    if (!app) throw new BadRequestException(untranslated('Send app: browser, files, editor or terminal'));
    await this.computers.openApp(row.id, app).catch(problem);
  }

  // The computer's newest files, for the person to take without the assistant. A computer that is not running is started.
  @Get('files')
  async recent(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ComputerFiles> {
    const row = await this.withComputer(request, id);
    return this.computers.recentFiles(row.id).catch(problem);
  }

  // One of them, of any size: always a download, never opened as a page.
  @Get('files/content')
  async content(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') path: unknown,
    @Res() reply: FastifyReply,
  ) {
    const row = await this.withComputer(request, id);
    const wanted = pathOf(path);
    const gone = new AbortController();
    reply.raw.once('close', () => gone.abort());
    await this.computers
      .takeForPerson(
        row.id,
        wanted,
        async (content, size) => {
          reply
            .header('content-type', 'application/octet-stream')
            .header('content-length', size)
            .header('content-disposition', disposition(basename(wanted)))
            .header('x-content-type-options', 'nosniff')
            .header('cache-control', 'private, no-store')
            .send(Readable.from(content, { objectMode: false }));
          // The computer stays awake until all of it is sent, or the person left.
          await finished(reply.raw).catch(() => undefined);
        },
        gone.signal,
        true,
      )
      .catch((error) => {
        if (!gone.signal.aborted) problem(error);
      });
  }

  // Keeps a copy in the assistant's Files, as deliveries are: any kind, up to 100 MB.
  @Post('files/save')
  async save(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ComputerFileSaved> {
    const row = await this.withComputer(request, id);
    const path = pathOf((body as { path?: unknown } | null)?.path);
    const received = await this.computers
      .takeForPerson(row.id, path, (content) => this.files.receive(content), AbortSignal.timeout(310_000), false)
      .catch(problem);
    return this.files.saveReceived(request.user?.id ?? '', { assistantId: row.id }, basename(path), received);
  }

  private async withComputer(request: AuthedRequest, id: string) {
    const row = await this.own(request, id);
    if (!row.computer) throw new BadRequestException('computers.turnOnFirst');
    return row;
  }

  private async own(request: AuthedRequest, id: string) {
    const [row] = await this.db
      .select({ id: assistants.id, computer: assistants.computer })
      .from(assistants)
      .where(and(eq(assistants.id, id), eq(assistants.userId, request.user?.id ?? '')));
    if (!row) throw new NotFoundException('assistants.gone');
    return row;
  }
}

function pathOf(path: unknown): string {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096 || path.includes('\0'))
    throw new BadRequestException(untranslated('Send the path of a file'));
  return path;
}

// The service's failure as the answer people see.
function problem(error: unknown): never {
  if (!(error instanceof ComputerServiceError)) throw error;
  if (error.code === 'disabled') throw new BadRequestException(error.said);
  // Why a file did not come is in words for the assistant.
  if (error.code === 'file') throw new NotFoundException('computers.fileGone');
  if (error.code === 'gone') throw new NotFoundException(error.said);
  if (error.code === 'no-room' || error.code === 'busy') throw new ConflictException(error.said);
  if (error.code === 'not-ready') throw new GatewayTimeoutException(error.said);
  throw new ServiceUnavailableException(error.said);
}
