import {
  type IdeasNow,
  type IdeasPage,
  IdeasSeenSchema,
  type IdeasServerSettings,
  IdeasServerSettingsSchema,
  IdeasSettingsSchema,
  type IdeasSettingsView,
} from '@app/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard, type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { IdeasService } from './ideas.service';
import { IdeaRounds } from './rounds';

const idOf = (request: AuthedRequest) => request.user?.id ?? '';

// The Ideas page of a space.
@Controller('api/spaces/:spaceId/ideas')
@UseGuards(SignedInGuard)
export class IdeasController {
  constructor(
    @Inject(IdeasService) private readonly ideas: IdeasService,
    @Inject(IdeaRounds) private readonly rounds: IdeaRounds,
  ) {}

  @Get()
  page(@Req() request: AuthedRequest, @Param('spaceId', ParseUUIDPipe) spaceId: string): Promise<IdeasPage> {
    return this.ideas.page(idOf(request), spaceId);
  }

  @Get('fresh')
  async fresh(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
  ): Promise<{ count: number }> {
    return { count: await this.ideas.fresh(idOf(request), spaceId) };
  }

  @Post('seen')
  @HttpCode(204)
  async seen(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.ideas.seen(idOf(request), spaceId, parseBody(IdeasSeenSchema, body).ids);
    // The next ideas waited for this: a round that is due is made now, not waited for.
    void this.rounds.sweep(true, { userId: idOf(request), spaceId });
  }

  // The settings of the space for its ideas.
  @Get('settings')
  settings(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
  ): Promise<IdeasSettingsView> {
    return this.ideas.view(idOf(request), spaceId);
  }

  @Put('settings')
  @HttpCode(204)
  async save(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.ideas.save(idOf(request), spaceId, parseBody(IdeasSettingsSchema, body));
  }

  // Get ideas now: a round is started, whatever the setting for how often says. The settings say when it has ended.
  @Post('now')
  @HttpCode(200)
  async now(@Req() request: AuthedRequest, @Param('spaceId', ParseUUIDPipe) spaceId: string): Promise<IdeasNow> {
    return { result: await this.rounds.now(idOf(request), spaceId) };
  }

  @Post(':id/refuse')
  @HttpCode(204)
  async refuse(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.ideas.refuse(idOf(request), spaceId, id);
  }
}

// The admin's setting: ideas for everyone on this server, or for nobody.
@Controller('api/settings/ideas')
@UseGuards(AdminGuard)
export class IdeasServerController {
  constructor(@Inject(IdeasService) private readonly ideas: IdeasService) {}

  @Get()
  view(): Promise<IdeasServerSettings> {
    return this.ideas.server();
  }

  @Put()
  @HttpCode(204)
  async save(@Body() body: unknown): Promise<void> {
    await this.ideas.saveServer(parseBody(IdeasServerSettingsSchema, body));
  }
}
