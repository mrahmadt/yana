import { OwnPluginSchema, PLUGINS_MAX, type PluginView } from '@app/contracts';
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { type Clash, type PluginResult, PluginsService } from './plugins.service';

const GONE = 'This plugin no longer exists';

const clashText = (clash: Clash) =>
  `The skill ${clash.skill} is also in ${clash.plugin}, which this assistant uses. Rename one of them, or take ${clash.plugin} away from the assistant first.`;

function answer(result: PluginResult): PluginView {
  if ('plugin' in result) return result.plugin;
  if (result.error === 'full') throw new ConflictException(`You can have at most ${PLUGINS_MAX} plugins.`);
  throw new ConflictException(clashText(result.clash));
}

// The signed-in person's own plugins, and which of their assistants use each. Nobody else reaches them, the admin
// neither.
@Controller('api/plugins')
@UseGuards(SignedInGuard)
export class PluginsController {
  constructor(@Inject(PluginsService) private readonly plugins: PluginsService) {}

  @Get()
  list(@Req() request: AuthedRequest): Promise<PluginView[]> {
    return this.plugins.list(userOf(request));
  }

  // A plugin the person writes.
  @Post()
  async create(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    return answer(await this.plugins.create(userOf(request), parseBody(OwnPluginSchema, body)));
  }

  @Put(':id')
  async update(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const result = await this.plugins.update(userOf(request), id, parseBody(OwnPluginSchema, body));
    if (!result) throw new NotFoundException(GONE);
    return answer(result);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    if (!(await this.plugins.remove(userOf(request), id))) throw new NotFoundException(GONE);
  }

  // An assistant of the person uses the plugin from now on.
  @Put(':id/assistants/:assistantId')
  @HttpCode(204)
  async give(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assistantId', ParseUUIDPipe) assistantId: string,
  ) {
    await this.assign(request, id, assistantId, true);
  }

  @Delete(':id/assistants/:assistantId')
  @HttpCode(204)
  async take(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assistantId', ParseUUIDPipe) assistantId: string,
  ) {
    await this.assign(request, id, assistantId, false);
  }

  private async assign(request: AuthedRequest, id: string, assistantId: string, on: boolean) {
    const result = await this.plugins.assign(userOf(request), id, assistantId, on);
    if (!result) throw new NotFoundException('This plugin or assistant no longer exists');
    if ('error' in result) throw new ConflictException(clashText(result.clash));
  }
}

const userOf = (request: AuthedRequest) => request.user?.id ?? '';
