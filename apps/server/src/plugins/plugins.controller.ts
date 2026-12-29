import { createHash } from 'node:crypto';
import {
  AccountAddSchema,
  AccountKeySchema,
  AccountRenameSchema,
  GitHubAddressSchema,
  GitHubAddSchema,
  type GitHubList,
  type GitHubPreview,
  ManagedChangeSchema,
  type ManagedInstallation,
  ManagedInstallSchema,
  type ManagedOverview,
  ManagedPairSchema,
  OwnPluginSchema,
  type PluginAccountGrants,
  PluginAskSchema,
  PluginAssignmentSchema,
  type PluginCatalog,
  type PluginProgram,
  type PluginUpdate,
  PluginUpdateSchema,
  type PluginView,
  type PluginViewData,
  ProgramAddSchema,
  type ProgramPreview,
  type ProgramRead,
  ProgramReadSchema,
  ServerAcceptSchema,
  ServerAddSchema,
  type ServerCheck,
  type ServerPreview,
  SignInAgainSchema,
  SignInPasteSchema,
  type SignInReturn,
  type SignInStart,
  SignInStartSchema,
  type SignInStatus,
  ToolRuleSchema,
  type ViewCallAnswer,
  ViewCallSchema,
} from '@app/contracts';
import { type Client, ProtocolError } from '@modelcontextprotocol/client';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Auth } from '../auth';
import { ComputerServiceError } from '../computers/client';
import type { Config } from '../config';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { GITHUB_KEY, SettingsStore } from '../settings/settings-store';
import { AUTH, CONFIG } from '../tokens';
import { PluginCatalogService } from './catalog';
import { type GitHubAddress, GitHubProblem, gitHubAddress, gitHubFetch, previewGitHub, readGitHub } from './github';
import { ManagedService, managedView, serving } from './managed.service';
import { ManagedPairing } from './managed-pairing';
import { checkManagedStatus } from './managed-status';
import {
  type Access,
  connect,
  MCP_TIMEOUT_MS,
  problemOf,
  readServer,
  ServerProblem,
  type ServerTool,
  serverAddress,
  signInOf,
  toolChanges,
} from './mcp';
import { type AccountResult, PluginsService, savedPlugin } from './plugins.service';
import { endedOf, programProblem } from './program';
import { ProgramsService, programPage, secretsIn } from './programs.service';
import type { Reached } from './server-tools';
import { type SignedIn, SignInService } from './sign-in';
import { packageChanges } from './update';
import { fitsView, viewPolicy } from './views';

const GONE = 'plugins.gone';
const VIEW_GONE = 'plugins.viewGone';

const SIGN_IN_ENDED = 'plugins.signInEnded';

// A server's problem as the answer to a request: 400 with its words.
function asRequestError(error: unknown): unknown {
  return error instanceof ServerProblem ? new BadRequestException(error.said) : error;
}

// What an account change gives: the plugin, or why it was refused.
function accountAnswer(result: AccountResult): PluginView {
  if ('plugin' in result) return result.plugin;
  switch (result.error) {
    case 'gone':
      throw new NotFoundException('plugins.accountGone');
    case 'full':
      throw new ConflictException('plugins.accountsFull');
    case 'firstLabel':
      throw new BadRequestException('plugins.firstLabel');
    case 'taken':
      throw new ConflictException('plugins.labelTaken');
    case 'last':
      throw new ConflictException('plugins.lastAccount');
    case 'signedIn':
      throw new ConflictException('plugins.signedInNoKey');
  }
}

// A tool as a preview shows it.
const toolView = ({ name, description, readOnly, callers }: ServerTool) => ({
  name,
  description,
  readOnly,
  ...(callers === 'views' && { onlyViews: true as const }),
});

// The signed-in person's own plugins, and which of their assistants use each. Nobody else reaches them, the admin
// neither.
@Controller('api/plugins')
@UseGuards(SignedInGuard)
export class PluginsController {
  constructor(
    @Inject(PluginsService) private readonly plugins: PluginsService,
    @Inject(ProgramsService) private readonly programs: ProgramsService,
    @Inject(SignInService) private readonly signIns: SignInService,
    @Inject(PluginCatalogService) private readonly catalog: PluginCatalogService,
    @Inject(ManagedService) private readonly managed: ManagedService,
    @Inject(ManagedPairing) private readonly pairing: ManagedPairing,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private readonly gitHub = gitHubFetch(() => this.settings.secret(GITHUB_KEY));

  private get loopback() {
    return this.config.WEB_ALLOW_LOOPBACK === true;
  }

  // What a server holds, before it is added: its name and tools. A server that refuses Yana and takes a sign-in says
  // so instead, and its tools are read once the person signed in.
  @Post('servers/preview')
  @HttpCode(200)
  async serverPreview(@Req() request: AuthedRequest, @Body() body: unknown): Promise<ServerPreview> {
    const input = parseBody(ServerAddSchema, body);
    const url = this.addressOf(input.address);
    try {
      const read = await this.readServer(userOf(request), url, input);
      const name = this.catalog.serverName(url) ?? read.name;
      // A server may list its tools to anybody and ask for a sign-in only when one is used: the catalog knows.
      const kind = !input.header && !input.signIn && this.catalog.signIn(url)?.kind;
      if (kind === 'self' || kind === 'app')
        return { name, address: url, tools: [], more: false, signIn: { selfRegister: kind === 'self' } };
      return {
        name,
        address: url,
        more: read.more,
        tools: read.tools.map(toolView),
      };
    } catch (error) {
      if (error instanceof ServerProblem && error.kind === 'refused' && !input.header && !input.signIn) {
        const signIn = await signInOf(url, this.loopback);
        // The catalog knows a service that offers registration and then refuses it.
        if (signIn && this.catalog.signIn(url)?.kind === 'app') signIn.selfRegister = false;
        if (signIn)
          return {
            name: this.catalog.serverName(url) ?? URL.parse(url)?.host ?? url,
            address: url,
            tools: [],
            more: false,
            signIn,
          };
      }
      throw asRequestError(error);
    }
  }

  // Adds a server, with its tools as they are now: replies offer these, not the server's later ones. With a sign-in,
  // the server's first account holds it.
  @Post('servers')
  async serverAdd(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    const input = parseBody(ServerAddSchema, body);
    const url = this.addressOf(input.address);
    const read = await this.readServer(userOf(request), url, input).catch((error) => {
      throw asRequestError(error);
    });
    const name = this.catalog.serverName(url) ?? read.name;
    const added = savedPlugin(
      await this.plugins.addServer(userOf(request), { ...read, name, serverName: read.name, address: url }),
    );
    // Used up once a server holds it.
    if (input.signIn) await this.signIns.signedIn(userOf(request), input.signIn, true);
    return added;
  }

  // The program that a pasted command or settings text names. Nothing runs.
  @Post('programs/read')
  @HttpCode(200)
  async programRead(@Body() body: unknown): Promise<ProgramRead> {
    const read = await this.programs.read(parseBody(ProgramReadSchema, body).text);
    this.plugins.refuseBlocked({ server: read.page });
    return read;
  }

  // Runs a program on an assistant's computer to read its tools, before it is added.
  @Post('programs/preview')
  @HttpCode(200)
  async programPreview(@Req() request: AuthedRequest, @Body() body: unknown): Promise<ProgramPreview> {
    const { read } = await this.tryProgram(userOf(request), body);
    return { name: read.name, more: read.more, tools: read.tools.map(toolView) };
  }

  // Adds a program, with its tools as they are now, and gives it to the assistant whose computer ran it.
  @Post('programs')
  async programAdd(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    const { read, input, address } = await this.tryProgram(userOf(request), body);
    return savedPlugin(
      await this.plugins.addServer(userOf(request), {
        ...read,
        address,
        headers: Object.keys(input.env).length > 0 ? input.env : null,
        program: input.program,
        assistantId: input.assistantId,
      }),
    );
  }

  private async tryProgram(userId: string, body: unknown) {
    const input = parseBody(ProgramAddSchema, body);
    const address = programPage(input.program);
    this.plugins.refuseBlocked({ server: address });
    if (!(await this.plugins.hasComputer(userId, input.assistantId)))
      throw new BadRequestException('plugins.needsComputer');
    return { input, address, read: await this.programTools(input.assistantId, input.program, input.env) };
  }

  private async programTools(...[assistantId, program, env]: Parameters<ProgramsService['tools']>) {
    try {
      return await this.programs.tools(assistantId, program, env);
    } catch (error) {
      throw asRequestError(programProblem(error, program.package, undefined, secretsIn(env, program.args)));
    }
  }

  // A saved program's tools, read on the computer of an assistant that uses it.
  private async savedProgramTools(
    userId: string,
    id: string,
    program: PluginProgram,
    env: Record<string, string>,
    accountId?: string,
  ) {
    const host = await this.plugins.programHost(userId, id, accountId);
    if (!host) throw new BadRequestException('plugins.giveComputerFirst');
    return this.programTools(host, program, env);
  }

  private addressOf(text: string): string {
    const url = serverAddress(text, this.loopback);
    if (!url) throw new BadRequestException('plugins.enterAddress');
    this.plugins.refuseBlocked({ server: url.href });
    return url.href;
  }

  // Reads a server with the key or the finished sign-in given. Throws a ServerProblem.
  private async readServer(
    userId: string,
    address: string,
    input: { header?: { name: string; value: string }; signIn?: string },
  ) {
    if (input.signIn) {
      const found = await this.signIns.signedIn(userId, input.signIn);
      if (!found || found.address !== address) throw new BadRequestException(SIGN_IN_ENDED);
      const read = await readServer(address, this.signIns.readAccess(found.signedIn), this.loopback);
      return { ...read, headers: null, signIn: found.signedIn };
    }
    const headers = input.header ? { [input.header.name]: input.header.value } : null;
    const read = await readServer(address, { headers: headers ?? {} }, this.loopback);
    return { ...read, headers, signIn: undefined as SignedIn | undefined };
  }

  private async read(address: string, access: Access) {
    try {
      return await readServer(address, access, this.loopback);
    } catch (error) {
      throw asRequestError(error);
    }
  }

  // Where services send the person back, to register in their own app, and the apps they can use again for a server.
  @Get('sign-in/return')
  async signInReturn(
    @Req() request: AuthedRequest,
    @Query('address') server?: string,
    @Query('account') account?: string,
  ): Promise<SignInReturn> {
    const back = await this.signIns.returnAddress();
    const address = server ? this.addressOf(server) : null;
    return {
      address: back.url,
      paste: back.paste,
      apps: address ? await this.signIns.savedApps(userOf(request), address, account) : [],
      needsApp: address !== null && this.catalog.signIn(address)?.kind === 'app',
    };
  }

  // Starts a sign-in to a server: the page to open.
  @Post('sign-in')
  async signInStart(@Req() request: AuthedRequest, @Body() body: unknown): Promise<SignInStart> {
    const input = parseBody(SignInStartSchema, body);
    try {
      return await this.signIns.start(userOf(request), this.addressOf(input.address), input.client, input.appOf);
    } catch (error) {
      throw asRequestError(error);
    }
  }

  @Get('sign-in/:signInId')
  signInStatus(
    @Req() request: AuthedRequest,
    @Param('signInId', ParseUUIDPipe) signInId: string,
  ): Promise<SignInStatus> {
    return this.signIns.status(userOf(request), signInId);
  }

  // The address the sign-in ended on, pasted when the service could not send the person back to Yana. Only over
  // https or on this computer, so that the code does not cross the network unencrypted.
  @Post('sign-in/:signInId/paste')
  @HttpCode(204)
  async signInPaste(
    @Req() request: AuthedRequest,
    @Param('signInId', ParseUUIDPipe) signInId: string,
    @Body() body: unknown,
  ): Promise<void> {
    const local = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(request.hostname.replace(/:\d+$/, ''));
    if (request.protocol !== 'https' && !local) throw new BadRequestException('plugins.pasteSafely');
    const back = URL.parse(parseBody(SignInPasteSchema, body).address);
    if (!back || back.searchParams.get('state') !== signInId) throw new BadRequestException('plugins.pasteWhole');
    const { error } = await this.signIns.finish(back, userOf(request));
    if (error) throw new BadRequestException({ message: error });
  }

  // A saved server read again, with what changed against its saved tools.
  private async readAgain(userId: string, id: string) {
    const server = await this.plugins.ownServer(userId, id);
    if (!server) {
      // Installation discovery is owner-only and never carries a personal key.
      const row = await this.managed.get(userId, id);
      if (row?.policy.access !== 'installation') throw new NotFoundException(GONE);
      const image = serving(row);
      if (!image) throw new ConflictException('plugins.managedChanged');
      const access = this.managed.discoveryAccess(userId, id);
      const read = await this.read(`managed:${id}`, access);
      if (read.more || new Set(read.tools.map((tool) => tool.name)).size !== read.tools.length)
        throw new ConflictException('plugins.managedChanged');
      const { seen, changes } = toolChanges(await this.plugins.savedTools(id), read.tools);
      return {
        read: { ...read, release: { revision: row.revision, image } },
        changes,
        seen: createHash('sha256').update(`${row.revision}:${image}:${seen}`).digest('hex'),
      };
    }
    const read = server.program
      ? await this.savedProgramTools(userId, id, server.program, server.access.headers, server.accountId)
      : await this.read(server.address, server.access);
    return { read, ...toolChanges(await this.plugins.savedTools(id), read.tools) };
  }

  // The newest version of a saved program when it is another one; it does not run before the person accepts it.
  private async otherVersion(userId: string, id: string) {
    const server = await this.plugins.ownServer(userId, id);
    if (!server?.program) return null;
    const version = await this.programs.version(server.program);
    if (version === server.program.version) return null;
    const program = { ...server.program, version };
    const address = programPage(program);
    this.plugins.refuseBlocked({ server: address });
    return { program, address, server, seen: createHash('sha256').update(address).digest('hex') };
  }

  // What changed on a server since its tools were saved: nothing is saved.
  @Post(':id/check')
  @HttpCode(200)
  async check(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<ServerCheck> {
    const other = await this.otherVersion(userOf(request), id);
    if (other) return { changes: [], seen: other.seen, version: other.program.version };
    const { changes, seen } = await this.readAgain(userOf(request), id);
    return { changes, seen };
  }

  // Saves a server's tools as the check showed them; refused when the server changed again since.
  @Post(':id/accept')
  async accept(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const { seen } = parseBody(ServerAcceptSchema, body);
    const other = await this.otherVersion(userOf(request), id);
    const { seen: now, ...read } = other
      ? {
          seen: other.seen,
          program: other.program,
          address: other.address,
          ...(other.seen === seen
            ? await this.savedProgramTools(
                userOf(request),
                id,
                other.program,
                other.server.access.headers,
                other.server.accountId,
              )
            : { name: '', tools: [] }),
        }
      : await this.readAgain(userOf(request), id).then((again) => ({ seen: again.seen, ...again.read }));
    if (now !== seen) throw new ConflictException('plugins.changedAgain');
    const plugin = await this.plugins.acceptTools(userOf(request), id, read);
    if (!plugin) throw new NotFoundException(GONE);
    return plugin;
  }

  // What a call of a server's tool does: Ask, Allow or Block.
  @Put(':id/tools/:toolId')
  @HttpCode(204)
  async rule(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('toolId', ParseUUIDPipe) toolId: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { rule, accountId } = parseBody(ToolRuleSchema, body);
    if (!(await this.plugins.setRule(userOf(request), id, toolId, accountId, rule))) throw new NotFoundException(GONE);
  }

  // Another account of a server: its key is tried on the server before it is saved.
  @Post(':id/accounts')
  async addAccount(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const input = parseBody(AccountAddSchema, body);
    const server = await this.plugins.ownServer(userOf(request), id);
    if (!server) throw new NotFoundException(GONE);
    if (server.address.startsWith('managed:')) throw new ConflictException('plugins.managedChanged');
    const env = input.env ?? {};
    if (server.program) await this.savedProgramTools(userOf(request), id, server.program, env);
    const read = server.program
      ? { headers: Object.keys(env).length > 0 ? env : null, signIn: undefined }
      : await this.readServer(userOf(request), server.address, input).catch((error) => {
          throw asRequestError(error);
        });
    const added = accountAnswer(
      await this.plugins.addAccount(userOf(request), id, {
        label: input.label,
        headers: read.headers,
        ...(read.signIn && { signIn: read.signIn }),
        ...(input.firstLabel && { firstLabel: input.firstLabel }),
      }),
    );
    if (input.signIn) await this.signIns.signedIn(userOf(request), input.signIn, true);
    return added;
  }

  // Signs an account in again, with a finished sign-in to the same server.
  @Put(':id/accounts/:accountId/sign-in')
  async signInAgain(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const { signIn } = parseBody(SignInAgainSchema, body);
    const server = await this.plugins.ownServer(userOf(request), id);
    if (!server) throw new NotFoundException(GONE);
    if (server.address.startsWith('managed:')) throw new ConflictException('plugins.managedChanged');
    const read = await this.readServer(userOf(request), server.address, { signIn }).catch((error) => {
      throw asRequestError(error);
    });
    if (!read.signIn) throw new BadRequestException(SIGN_IN_ENDED);
    const renewed = accountAnswer(await this.plugins.signInAgain(userOf(request), id, accountId, read.signIn));
    await this.signIns.signedIn(userOf(request), signIn, true);
    return renewed;
  }

  // Another key for an account, tried on the server (a program: started with it) before it takes the place of the old one.
  @Put(':id/accounts/:accountId/key')
  async changeKey(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const { header, env = {} } = parseBody(AccountKeySchema, body);
    const server = await this.plugins.ownServer(userOf(request), id);
    if (!server) throw new NotFoundException(GONE);
    if (server.address.startsWith('managed:')) throw new ConflictException('plugins.managedChanged');
    if (!server.program && !header) throw new BadRequestException('plugins.giveHeader');
    const view = await this.plugins.one(userOf(request), id);
    if (view?.server?.accounts.find((account) => account.id === accountId)?.signIn)
      accountAnswer({ error: 'signedIn' });
    if (server.program) await this.savedProgramTools(userOf(request), id, server.program, env);
    else
      await this.readServer(userOf(request), server.address, { header }).catch((error) => {
        throw asRequestError(error);
      });
    const headers = server.program ? env : header ? { [header.name]: header.value } : {};
    return accountAnswer(
      await this.plugins.changeKey(userOf(request), id, accountId, Object.keys(headers).length > 0 ? headers : null),
    );
  }

  @Put(':id/accounts/:accountId')
  async renameAccount(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const { label } = parseBody(AccountRenameSchema, body);
    return accountAnswer(await this.plugins.renameAccount(userOf(request), id, accountId, label));
  }

  @Delete(':id/accounts/:accountId')
  async removeAccount(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
  ): Promise<PluginView> {
    const owner = userOf(request);
    return accountAnswer(
      await this.plugins.removeAccount(owner, id, accountId, () => this.pairing.cancelAccount(id, accountId)),
    );
  }

  @Get()
  list(@Req() request: AuthedRequest): Promise<PluginView[]> {
    return this.plugins.list(userOf(request));
  }

  @Get('managed/:id/status-support')
  async statusSupport(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const result = await this.managed.statusSupport(userOf(request), id);
    if (!result) throw new NotFoundException('plugins.gone');
    return result;
  }

  @Post('managed/:id/accounts/:accountId/status')
  @HttpCode(200)
  async managedStatus(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
  ) {
    const owner = userOf(request);
    const account = () => this.plugins.managedCredential(owner, id, accountId);
    if (!(await account())) throw new NotFoundException('plugins.accountGone');
    return checkManagedStatus(
      this.managed,
      owner,
      id,
      () => this.signIns.monitoringCredential(owner, id, accountId),
      account,
    );
  }

  @Post('managed/:id/pair')
  pair(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.pairing.start(userOf(request), id, parseBody(ManagedPairSchema, body));
  }
  @Get('managed/pair/:id')
  async pairPage(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const html = await this.pairing.page(userOf(request), id);
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('x-content-type-options', 'nosniff')
      .header(
        'content-security-policy',
        "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
      )
      .send(html);
  }
  @Post('managed/pair/:id')
  @HttpCode(200)
  pairStatus(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.pairing.poll(userOf(request), id);
  }
  @Delete('managed/pair/:id')
  @HttpCode(204)
  cancelPair(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    this.pairing.cancel(userOf(request), id);
  }

  @Get('managed')
  managedOverview(@Req() request: AuthedRequest): Promise<ManagedOverview> {
    return this.managed.overview(userOf(request));
  }

  @Post('managed')
  async installManaged(@Req() request: AuthedRequest, @Body() body: unknown): Promise<ManagedInstallation> {
    const { plugin, image, reviewed } = parseBody(ManagedInstallSchema, body);
    const row = await this.managed.install(userOf(request), plugin, image, reviewed);
    if (!row) throw new ConflictException('plugins.managedChanged');
    return managedView(row);
  }

  @Post('managed/preview')
  @HttpCode(200)
  async previewManaged(@Body() body: unknown) {
    const { plugin, image } = parseBody(ManagedInstallSchema.pick({ plugin: true, image: true }), body);
    const preview = await this.managed.preview(plugin, image);
    if (!preview) throw new ConflictException('plugins.managedChanged');
    return preview;
  }

  @Put('managed/:id/key')
  @HttpCode(204)
  async managedKey(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { revision, credentialRevision, value } = parseBody(
      z.strictObject({
        revision: z.int().nonnegative(),
        credentialRevision: z.int().nonnegative(),
        value: z
          .string()
          .min(1)
          .max(4096)
          .regex(/^[!-~]+$/)
          .nullable(),
      }),
      body,
    );
    if (!(await this.plugins.saveManagedKey(userOf(request), id, revision, credentialRevision, value)))
      throw new ConflictException('plugins.managedChanged');
  }

  @Post('managed/:id')
  @HttpCode(200)
  async changeManaged(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ManagedInstallation> {
    const owner = userOf(request);
    const change = parseBody(ManagedChangeSchema, body);
    const row = await this.managed.change(owner, id, change).catch((error) => {
      if (error instanceof ComputerServiceError) throw new ServiceUnavailableException('plugins.managedUnavailable');
      throw error;
    });
    if (row) return managedView(row);
    if (!(await this.managed.get(owner, id))) throw new NotFoundException('plugins.gone');
    throw new ConflictException('plugins.managedChanged');
  }

  // The plugins that Browse shows.
  @Get('catalog')
  catalogRead(): Promise<PluginCatalog> {
    return this.catalog.read();
  }

  @Post('ask')
  @HttpCode(204)
  async ask(@Body() body: unknown): Promise<void> {
    const { name } = parseBody(PluginAskSchema, body);
    if (!(await this.catalog.ask(name))) throw new ServiceUnavailableException('plugins.notAsked');
  }

  // The picture of a plugin of the catalog. Its name changes with it, so a browser keeps it.
  @Get('icons/:name')
  async icon(@Param('name') name: string, @Res() reply: FastifyReply) {
    const icon = await this.catalog.icon(name);
    if (!icon) throw new NotFoundException(GONE);
    return reply
      .header('content-type', icon.type)
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=31536000, immutable')
      .send(icon.bytes);
  }

  // A view of a server's tool in one of the person's chats.
  @Get('views/:viewId')
  async view(@Req() request: AuthedRequest, @Param('viewId', ParseUUIDPipe) id: string): Promise<PluginViewData> {
    const view = await this.plugins.shownView(userOf(request), id);
    if (!view) throw new NotFoundException(VIEW_GONE);
    const { plugin, tool, input, result } = view;
    return { plugin, tool, input, result };
  }

  // Its page, sealed also when it is opened by itself.
  @Get('views/:viewId/page')
  async viewPage(
    @Req() request: AuthedRequest,
    @Param('viewId', ParseUUIDPipe) id: string,
    @Res() reply: FastifyReply,
  ) {
    const page = await this.plugins.viewPage(userOf(request), id);
    if (!page) throw new NotFoundException(VIEW_GONE);
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', viewPolicy(page.csp))
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      .header('cache-control', 'private, no-store')
      .send(page.html);
  }

  // A call from a view, under the rules of the assistant's calls: Block refuses, Ask first asks, Allow runs. An allowed
  // tool that can change something also asks when nobody pressed, since a view runs again whenever its chat is opened.
  @Post('views/:viewId/call')
  @HttpCode(200)
  async viewCall(
    @Req() request: AuthedRequest,
    @Param('viewId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ViewCallAnswer> {
    const input = parseBody(ViewCallSchema, body);
    const tool = await this.plugins.viewTool(userOf(request), id, input.tool);
    if (tool?.rule === 'block') throw new ForbiddenException('plugins.toolBlocked');
    // Null too when the assistant no longer uses the plugin, or the catalog blocks it.
    const server =
      tool?.assistantId &&
      (await this.plugins.accountFor(
        userOf(request),
        tool.assistantId,
        tool.pluginId,
        tool.accountId,
        tool,
        tool,
        'view',
      ));
    if (!tool || !server) throw new NotFoundException('plugins.viewNoTool');
    if (input.allow && input.configurationVersion !== server.configurationVersion)
      throw new ConflictException('plugins.managedChanged');
    const allowed = tool.rule === 'allow';
    if (!input.allow && !(allowed && (tool.readOnly || input.pressed)))
      return {
        ask: {
          ...(server.configurationVersion && { configurationVersion: server.configurationVersion }),
          ...(tool.account && { account: tool.account }),
          ...(allowed && { again: true as const }),
          ...(tool.onceOnly && { onceOnly: true as const }),
          ...(tool.callers === 'views' && { onlyViews: true as const }),
        },
      };
    if (input.allow === 'always' && tool.onceOnly) throw new ForbiddenException('plugins.toolBlocked');
    if (input.allow === 'always') {
      const saved = await this.plugins.setRule(
        userOf(request),
        tool.pluginId,
        tool.toolId,
        tool.accountId,
        'allow',
        server.configurationVersion && tool.assistantId
          ? { assistant: tool.assistantId, version: server.configurationVersion }
          : undefined,
      );
      if (!saved) throw new ConflictException('plugins.accessChanged');
    }
    const who = tool.account ? `${tool.plugin} (${tool.account})` : tool.plugin;
    let client: Client | undefined;
    try {
      client = await this.open(tool.assistantId ?? '', server, who);
      try {
        const { content, structuredContent, _meta, isError } = await client.callTool(
          { name: input.tool, arguments: input.arguments },
          { timeout: MCP_TIMEOUT_MS },
        );
        await this.plugins.noteServer(tool.pluginId, null, tool.account ? who : undefined, { id: tool.accountId });
        const result = { content, structuredContent, _meta, isError };
        if (!fitsView(result)) throw new BadRequestException('plugins.viewTooLarge');
        return { result };
      } finally {
        await client.close().catch(() => {});
      }
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      const problem = server.program
        ? programProblem(error, who, endedOf(client), secretsIn(server.access.headers, server.program.args))
        : problemOf(error, server.address, Boolean(server.access.auth || server.access.managed));
      const message = server.program ? problem.message : problem.message.replace(/^\S+/, who);
      // Shown on the plugin, as after an assistant's call; not when the server only refused this call.
      if (!(error instanceof ProtocolError))
        await this.plugins.noteServer(tool.pluginId, message, undefined, {
          id: tool.accountId,
          badKey: problem.badKey,
        });
      throw new BadRequestException({ message });
    }
  }

  private open(assistantId: string, { address, access, program }: Reached, name: string): Promise<Client> {
    return program
      ? this.programs.connect(assistantId, program, access.headers, name)
      : connect(address, access, this.loopback);
  }

  // A plugin the person writes.
  @Post()
  async create(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    return savedPlugin(await this.plugins.create(userOf(request), parseBody(OwnPluginSchema, body)));
  }

  // What a GitHub address holds, read at its newest commit, before it is added.
  @Post('github/preview')
  @HttpCode(200)
  async gitHubPreview(@Body() body: unknown): Promise<GitHubPreview | GitHubList> {
    const { address, ...at } = parseBody(GitHubAddressSchema, body);
    // A plugin picked from a list is read as one, also when its repository has a list too.
    const picked = at.commit || at.name ? at : null;
    const read = await fromGitHub(address, (parsed) => previewGitHub(parsed, picked, this.gitHub));
    if ('plugins' in read) return read;
    this.plugins.refuseBlocked({ source: read.source });
    return {
      ...read,
      skills: read.skills.map((skill) => ({
        name: skill.name,
        description: skill.description,
        files: Object.keys(skill.files).sort(),
      })),
    };
  }

  // Adds the skills of a GitHub address, and the servers it names (none is connected), at the commit and folder its preview read, pinned there.
  @Post('github')
  async gitHubAdd(@Req() request: AuthedRequest, @Body() body: unknown): Promise<PluginView> {
    const input = parseBody(GitHubAddSchema, body);
    const read = await fromGitHub(input.address, (parsed) => readGitHub(parsed, input, this.gitHub));
    this.plugins.refuseBlocked({ source: read.source });
    return savedPlugin(
      await this.plugins.create(
        userOf(request),
        { name: read.name, skills: read.skills },
        {
          source: read.source,
          commit: read.commit,
          servers: read.servers,
          origin: this.originOf(read.source, read.commit, input.only),
        },
      ),
    );
  }

  // One that is at the catalog's commit follows the catalog from now on.
  private originOf(source: string, commit: string, only?: string[]) {
    return {
      ...(only?.length && { only }),
      ...(this.catalog.package(source)?.commit === commit && { listed: true as const }),
    };
  }

  // What a newer version of a package changes: the catalog's version for one that follows it, else the newest on GitHub.
  @Post(':id/update/preview')
  @HttpCode(200)
  async updatePreview(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): Promise<PluginUpdate> {
    const own = await this.plugins.packageOf(userOf(request), id);
    if (!own) throw new NotFoundException(GONE);
    this.plugins.refuseBlocked({ source: own.source });
    const { only, listed } = own.origin;
    const at = listed ? this.catalog.package(own.source) : undefined;
    const read = await fromGitHub(own.source, (parsed) =>
      readGitHub(parsed, { commit: at?.commit, folder: at?.folder, only }, this.gitHub),
    );
    return {
      commit: read.commit,
      folder: read.folder,
      listed: at !== undefined,
      ...packageChanges(own, read),
      problems: read.problems,
    };
  }

  // Takes the version that was shown.
  @Post(':id/update')
  @HttpCode(200)
  async updatePackage(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const input = parseBody(PluginUpdateSchema, body);
    const own = await this.plugins.packageOf(userOf(request), id);
    if (!own) throw new NotFoundException(GONE);
    this.plugins.refuseBlocked({ source: own.source });
    const { only } = own.origin;
    const read = await fromGitHub(own.source, (parsed) => readGitHub(parsed, { ...input, only }, this.gitHub));
    const origin = this.originOf(own.source, read.commit, only);
    const result = await this.plugins.updatePackage(userOf(request), id, read, origin);
    if (!result) throw new NotFoundException(GONE);
    return savedPlugin(result);
  }

  @Put(':id')
  async update(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PluginView> {
    const result = await this.plugins.update(userOf(request), id, parseBody(OwnPluginSchema, body));
    if (!result) throw new NotFoundException(GONE);
    return savedPlugin(result);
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
    @Body() body: unknown,
  ) {
    const input = parseBody(PluginAssignmentSchema, body ?? {});
    await this.assign(request, id, assistantId, input.accounts ?? true, input.installation);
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

  private async assign(
    request: AuthedRequest,
    id: string,
    assistantId: string,
    selection: boolean | PluginAccountGrants,
    installation?: { image: string; skills: string[] },
  ) {
    const result = await this.plugins.assign(userOf(request), id, assistantId, selection, undefined, installation);
    if (!result) throw new NotFoundException('plugins.goneOrAssistant');
    if ('error' in result) throw new ConflictException('plugins.skillClash', result.clash);
  }
}

const userOf = (request: AuthedRequest) => request.user?.id ?? '';

async function fromGitHub<T>(text: string, read: (address: GitHubAddress) => Promise<T>): Promise<T> {
  const address = gitHubAddress(text);
  if (!address) throw new BadRequestException('plugins.enterGitHub');
  try {
    return await read(address);
  } catch (error) {
    if (error instanceof GitHubProblem) throw new BadRequestException({ message: error.message });
    throw error;
  }
}

// Where a service sends the person back after they signed in: no session is needed (they may come back on another
// address than they started on); the sign-in is found by its `state`, used once. Then the page that says how it went.
@Controller('api/plugins/oauth')
export class SignInBackController {
  constructor(
    @Inject(SignInService) private readonly signIns: SignInService,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  // A browser signed in to Yana finishes only its own person's sign-in, so that a link sent by someone else does not
  // put another account into theirs.
  @Get('callback')
  async back(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const session = await this.auth.api
      .getSession({ headers: fromNodeHeaders(request.headers), query: { disableRefresh: true } })
      .catch(() => null);
    const { error, host } = await this.signIns.finish(
      new URL(request.url, 'http://yana.invalid'),
      session?.user.id ?? null,
    );
    const shown = new URLSearchParams({ result: error ? 'failed' : 'done', ...(host && { host }) });
    await reply.redirect(`/plugin-sign-in?${shown}`, 302);
  }
}
