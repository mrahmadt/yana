import {
  GitHubAddressSchema,
  GitHubAddSchema,
  type GitHubPreview,
  OwnPluginSchema,
  PLUGINS_MAX,
  type PluginView,
  type ServerAddInput,
  ServerAddSchema,
  type ServerPreview,
} from '@app/contracts';
import {
  BadRequestException,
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
import type { Config } from '../config';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { CONFIG } from '../tokens';
import { GitHubProblem, gitHubAddress, readGitHub } from './github';
import { readServer, ServerProblem, serverAddress } from './mcp';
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
  constructor(
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  // What a server holds, before it is added: its name and tools.
  @Post('servers/preview')
  @HttpCode(200)
  async serverPreview(@Body() body: unknown): Promise<ServerPreview> {
    const read = await this.readServer(parseBody(ServerAddSchema, body));
    return {
      name: read.name,
      address: read.address,
      more: read.more,
      tools: read.tools.map(({ name, description, readOnly, leftOut }) => ({ name, description, readOnly, leftOut })),
    };
  }

  // Adds a server, with its tools as they are now: replies offer these, not the server's later ones.
  @Post('servers')
  async serverAdd(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    const read = await this.readServer(parseBody(ServerAddSchema, body));
    return answer(await this.plugins.addServer(userOf(request), read));
  }

  private async readServer(input: ServerAddInput) {
    const allow = this.config.WEB_ALLOW_LOOPBACK === true;
    const url = serverAddress(input.address, allow);
    if (!url) throw new BadRequestException('Enter the server’s address, starting with https://.');
    const headers = input.header ? { [input.header.name]: input.header.value } : null;
    try {
      const read = await readServer(url.href, headers ?? {}, allow);
      return { ...read, address: url.href, headers };
    } catch (error) {
      if (error instanceof ServerProblem) throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Get()
  list(@Req() request: AuthedRequest): Promise<PluginView[]> {
    return this.plugins.list(userOf(request));
  }

  // A plugin the person writes.
  @Post()
  async create(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    return answer(await this.plugins.create(userOf(request), parseBody(OwnPluginSchema, body)));
  }

  // What a GitHub address holds, read at its newest commit, before it is added.
  @Post('github/preview')
  @HttpCode(200)
  async gitHubPreview(@Body() body: unknown): Promise<GitHubPreview> {
    const read = await readFrom(parseBody(GitHubAddressSchema, body).address, null);
    return {
      ...read,
      skills: read.skills.map((skill) => ({
        name: skill.name,
        description: skill.description,
        files: Object.keys(skill.files).sort(),
      })),
    };
  }

  // Adds the skills of a GitHub address at the commit and folder its preview read, pinned there.
  @Post('github')
  async gitHubAdd(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    const input = parseBody(GitHubAddSchema, body);
    const read = await readFrom(input.address, { commit: input.commit, folder: input.folder });
    return answer(
      await this.plugins.create(
        userOf(request),
        { name: read.name, skills: read.skills },
        { source: read.source, commit: read.commit },
      ),
    );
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

async function readFrom(text: string, at: { commit: string; folder: string } | null) {
  const address = gitHubAddress(text);
  if (!address)
    throw new BadRequestException(
      'Enter the address of a GitHub repository or folder, as https://github.com/owner/repository.',
    );
  try {
    return await readGitHub(address, at);
  } catch (error) {
    if (error instanceof GitHubProblem) throw new BadRequestException(error.message);
    throw error;
  }
}
