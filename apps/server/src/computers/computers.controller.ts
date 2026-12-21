import type { ComputerView } from '@app/contracts';
import {
  BadRequestException,
  ConflictException,
  Controller,
  GatewayTimeoutException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { DB } from '../tokens';
import { ComputerServiceError } from './client';
import { ComputersService } from './computers.service';

// An assistant's computer in its settings: its state, Start, Stop, Restart and Rebuild computer. Only the assistant's own person.
@Controller('api/assistants/:id/computer')
@UseGuards(SignedInGuard)
export class ComputersController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ComputersService) private readonly computers: ComputersService,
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

  private async own(request: AuthedRequest, id: string) {
    const [row] = await this.db
      .select({ id: assistants.id, computer: assistants.computer })
      .from(assistants)
      .where(and(eq(assistants.id, id), eq(assistants.userId, request.user?.id ?? '')));
    if (!row) throw new NotFoundException('This assistant no longer exists');
    return row;
  }
}

// The service's failure as the answer people see.
function problem(error: unknown): never {
  if (!(error instanceof ComputerServiceError)) throw error;
  if (error.code === 'disabled') throw new BadRequestException(error.message);
  if (error.code === 'gone') throw new NotFoundException(error.message);
  if (error.code === 'no-room' || error.code === 'busy') throw new ConflictException(error.message);
  if (error.code === 'not-ready') throw new GatewayTimeoutException(error.message);
  throw new ServiceUnavailableException(error.message);
}
