import { randomUUID } from 'node:crypto';
import {
  type SshTest,
  SshTrustSchema,
  siteAddress,
  VAULT_HISTORY,
  VAULT_LIMIT,
  VAULT_USES,
  VaultAccessSchema,
  VaultCopySchema,
  type VaultEvent,
  VaultExpirySchema,
  type VaultImportResult,
  VaultImportSchema,
  type VaultItem,
  VaultKeyAnswerSchema,
  type VaultList,
  type VaultValue,
  VaultValueSchema,
} from '@app/contracts';
import { untranslated } from '@app/text';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { ChatService } from '../chat/chat.service';
import type { Config } from '../config';
import type { Db } from '../db';
import {
  approvals,
  assistants,
  chats,
  messages,
  spaces,
  vaultAsks,
  vaultEvents,
  vaultItemAllows,
  vaultItemExclusions,
  vaultItems,
  writerId,
} from '../db/schema';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody, sayOf } from '../http';
import type { SecretBox } from '../secret-box';
import { CONFIG, DB, SECRET_BOX } from '../tokens';
import { addItem, columns, contactOf, sameLogin, usableBy, variableFree, variableTaken } from './add';
import { recordEvent } from './events';
import { type Prepared, pick, prepare, type Row, type SshDetails, view } from './kinds';
import { openValue, sealValue } from './seal';
import { SiteIcons } from './site-icons';
import { openSsh } from './ssh';
import { VaultUnlocks } from './unlock.controller';

const KINDS = ['apiKey', 'ssh', 'login', 'card', 'document', 'contact', 'variable', 'note'] as const;

@Controller('api/spaces/:spaceId/vault')
@UseGuards(SignedInGuard)
export class VaultController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(VaultUnlocks) private readonly unlocks: VaultUnlocks,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SiteIcons) private readonly icons: SiteIcons,
  ) {}

  // The person's own space, or 404: nobody else, the admin included, learns that a vault exists.
  private async owner(request: AuthedRequest, spaceId: string) {
    const userId = request.user?.id ?? '';
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, userId)));
    if (!space) throw new NotFoundException('spaces.gone');
    return userId;
  }

  // The assistants kept from each of the items, by item.
  private async exclusions(itemIds: string[]) {
    const kept = new Map<string, string[]>();
    if (!itemIds.length) return kept;
    const rows = await this.db
      .select()
      .from(vaultItemExclusions)
      .where(inArray(vaultItemExclusions.itemId, itemIds))
      .orderBy(asc(vaultItemExclusions.assistantId));
    for (const row of rows) kept.set(row.itemId, [...(kept.get(row.itemId) ?? []), row.assistantId]);
    return kept;
  }

  // What Always allow on a card covers, by item.
  private async allowed(itemIds: string[]) {
    const given = new Map<string, VaultItem['always']>();
    if (!itemIds.length) return given;
    const rows = await this.db
      .select()
      .from(vaultItemAllows)
      .where(inArray(vaultItemAllows.itemId, itemIds))
      .orderBy(asc(vaultItemAllows.assistantId), desc(vaultItemAllows.use));
    for (const { itemId, ...row } of rows) given.set(itemId, [...(given.get(itemId) ?? []), row]);
    return given;
  }

  private async viewed(row: Row) {
    return view(row, (await this.exclusions([row.id])).get(row.id), (await this.allowed([row.id])).get(row.id));
  }

  // The body's expiry, or the one the kind sets; undefined keeps the saved one.
  private expiry(prepared: Prepared, body: unknown) {
    return prepared.expires !== undefined ? prepared.expires : parseBody(VaultExpirySchema, body).expires;
  }

  private mine(userId: string, spaceId: string, id: string) {
    return and(eq(vaultItems.id, id), eq(vaultItems.spaceId, spaceId), eq(vaultItems.userId, userId));
  }

  @Get()
  async list(@Req() request: AuthedRequest, @Param('spaceId', ParseUUIDPipe) spaceId: string): Promise<VaultList> {
    const userId = await this.owner(request, spaceId);
    const rows = await this.db
      .select(columns)
      .from(vaultItems)
      .where(and(eq(vaultItems.spaceId, spaceId), eq(vaultItems.userId, userId)))
      .orderBy(asc(vaultItems.kind), asc(vaultItems.title));
    const ids = rows.map((row) => row.id);
    const kept = await this.exclusions(ids);
    const given = await this.allowed(ids);
    const { icons, finding } = await this.icons.known(rows);
    return {
      items: rows.map((row) => ({ ...view(row, kept.get(row.id), given.get(row.id)), icon: icons.get(row.id) })),
      limit: VAULT_LIMIT,
      finding,
    };
  }

  // The icon of the item's website, as the list said that there is one.
  @Get(':id/icon')
  async icon(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() reply: FastifyReply,
  ) {
    const userId = await this.owner(request, spaceId);
    const [row] = await this.db
      .select(columns)
      .from(vaultItems)
      .where(this.mine(userId, spaceId, id));
    const png = row && (await this.icons.png(row));
    if (!png) throw new NotFoundException('vault.itemGone');
    return reply
      .header('content-type', 'image/png')
      .header('cache-control', 'private, max-age=2592000, immutable')
      .header('x-content-type-options', 'nosniff')
      .send(png);
  }

  @Get(':id')
  async one(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const [row] = await this.db
      .select(columns)
      .from(vaultItems)
      .where(this.mine(userId, spaceId, id));
    if (!row) throw new NotFoundException('vault.itemGone');
    return this.viewed(row);
  }

  @Post()
  async add(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: unknown,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const asked = (body as { kind?: unknown } | null)?.kind ?? 'apiKey';
    const kind = KINDS.find((one) => one === asked);
    if (!kind) throw new BadRequestException(untranslated('kind: This kind of item cannot be added yet.'));
    const prepared = prepare(kind, body, null);
    const row = await addItem(this.db, this.box, {
      userId,
      spaceId,
      kind,
      prepared,
      expires: this.expiry(prepared, body),
    });
    return view(row);
  }

  // Logins from a password manager's file, read in the browser. Each is checked again; a login whose site and user name
  // the vault already has, or that comes twice, is skipped. All or none: the vault must have room for every new one.
  @Post('import')
  async import(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: unknown,
  ): Promise<VaultImportResult> {
    const userId = await this.owner(request, spaceId);
    const { logins } = parseBody(VaultImportSchema, body);
    const prepared: Prepared[] = [];
    let failed = 0;
    for (const login of logins) {
      try {
        prepared.push(prepare('login', login, null));
      } catch {
        failed++;
      }
    }
    return this.db.transaction(async (tx) => {
      await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for('update');
      const saved = await tx
        .select({ kind: vaultItems.kind, address: vaultItems.address, details: vaultItems.details })
        .from(vaultItems)
        .where(eq(vaultItems.spaceId, spaceId));
      const key = (address: string, username: string) => `${address}\n${username.trim().toLowerCase()}`;
      const seen = new Set(
        saved
          .filter((row) => row.kind === 'login')
          .map((row) => key(row.address ?? '', (row.details as { username?: string }).username ?? '')),
      );
      const fresh = prepared.filter((one) => {
        const id = key(one.address, (one.details as { username: string }).username);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      const duplicates = prepared.length - fresh.length;
      if (saved.length + fresh.length > VAULT_LIMIT)
        throw new ConflictException('vault.importTooMany', {
          count: Math.max(0, VAULT_LIMIT - saved.length),
          wanted: fresh.length,
        });
      if (fresh.length) {
        const rows = fresh.map((one) => {
          const id = randomUUID();
          return {
            id,
            userId,
            spaceId,
            kind: 'login' as const,
            title: one.title,
            note: one.note,
            address: one.address,
            details: one.details,
            sealed: sealValue(this.box, id, one.value(null) ?? ''),
            hint: '',
          };
        });
        await tx.insert(vaultItems).values(rows);
        await tx.insert(vaultEvents).values(rows.map((row) => ({ itemId: row.id, what: 'imported' as const })));
      }
      return { added: fresh.length, duplicates, failed };
    });
  }

  @Patch(':id')
  async change(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const row = await this.db.transaction(async (tx) => {
      const [old] = await tx
        .select({
          kind: vaultItems.kind,
          address: vaultItems.address,
          details: vaultItems.details,
          sealed: vaultItems.sealed,
        })
        .from(vaultItems)
        .where(this.mine(userId, spaceId, id))
        .for('update');
      const kind = KINDS.find((one) => one === old?.kind);
      if (!old || !kind) throw new NotFoundException('vault.itemGone');
      const prepared = prepare(kind, body, old);
      const expires = this.expiry(prepared, body);
      await contactOf(tx, spaceId, prepared);
      await variableFree(tx, spaceId, prepared, id);
      // Logins, cards and documents seal several values together, so the saved ones are opened to keep what is not replaced.
      const several = kind === 'login' || kind === 'card' || kind === 'document';
      const value = prepared.value(several ? openValue(this.box, id, old.sealed) : null);
      const [changed] = await tx
        .update(vaultItems)
        .set({
          title: prepared.title,
          note: prepared.note,
          address: prepared.address,
          details: prepared.details,
          ...(value !== null && { sealed: sealValue(this.box, id, value) }),
          ...(prepared.hint && { hint: prepared.hint }),
          ...(expires !== undefined && { expiresOn: expires }),
          updatedAt: new Date(),
        })
        .where(this.mine(userId, spaceId, id))
        .returning(columns);
      if (!changed) throw new NotFoundException('vault.itemGone');
      await recordEvent(tx, id, prepared.replaced ? 'keyReplaced' : 'changed');
      return changed;
    });
    return this.viewed(row);
  }

  // The answer on a card where an assistant of this space asked for an API key or a login: a new one, saved here as any
  // is, or a saved key. Then the card is allowed and the reply goes on with the key's id. Nothing of it enters the chat.
  @Post('asks/:approvalId')
  @HttpCode(200)
  async answerAsk(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
    @Body() body: unknown,
  ): Promise<{ itemId: string }> {
    const userId = await this.owner(request, spaceId);
    const answer = parseBody(VaultKeyAnswerSchema, body);
    const [ask] = await this.db
      .select({ id: approvals.id, tool: approvals.tool, assistantId: assistants.id })
      .from(approvals)
      .innerJoin(messages, eq(messages.id, approvals.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(assistants, eq(assistants.id, writerId))
      .where(
        and(
          eq(approvals.id, approvalId),
          inArray(approvals.tool, ['vault_ask_key', 'vault_ask_login']),
          eq(approvals.state, 'waiting'),
          eq(chats.userId, userId),
          eq(assistants.spaceId, spaceId),
        ),
      );
    if (!ask) throw new ConflictException('vault.noLongerWaits');
    const forLogin = ask.tool === 'vault_ask_login';
    if ('key' in answer ? forLogin : 'login' in answer && !forLogin)
      throw new BadRequestException(untranslated('This is not what the card asks for.'));
    let itemId: string;
    if ('login' in answer) {
      const address = siteAddress(answer.login.address) ?? answer.login.address;
      const saved = await sameLogin(this.db, spaceId, address, answer.login.username);
      if (saved) throw new ConflictException('vault.sameLogin', { title: saved.title });
      itemId = (await this.add(request, spaceId, { ...answer.login, kind: 'login' })).id;
    } else if ('use' in answer) {
      const [found] = await this.db
        .select({ id: vaultItems.id })
        .from(vaultItems)
        .where(
          and(
            this.mine(userId, spaceId, answer.use),
            eq(vaultItems.kind, forLogin ? 'login' : 'apiKey'),
            forLogin ? usableBy(this.db, ask.assistantId) : undefined,
          ),
        );
      if (!found && forLogin) throw new ConflictException('vault.loginKept');
      if (!found) throw new NotFoundException('vault.itemGone');
      itemId = found.id;
    } else itemId = (await this.add(request, spaceId, { ...answer.key, kind: 'apiKey' })).id;
    await this.db
      .insert(vaultAsks)
      .values({ approvalId, itemId })
      .onConflictDoUpdate({ target: vaultAsks.approvalId, set: { itemId } });
    await this.chat.answerApproval(userId, approvalId, 'allow', true);
    return { itemId };
  }

  // A copy in another of the person's spaces: the same kind, words and value, sealed again for the copy. There every
  // assistant may use it until the person changes that; a card's billing contact stays behind. Both histories say so.
  @Post(':id/copy')
  async copy(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const { spaceId: toId } = parseBody(VaultCopySchema, body);
    if (toId === spaceId) throw new BadRequestException(sayOf('spaceId', 'vault.anotherSpace'));
    const row = await this.db.transaction(async (tx) => {
      const [from] = await tx.select({ name: spaces.name }).from(spaces).where(eq(spaces.id, spaceId));
      // The other space's lock also keeps two copies at once from passing its limit or sharing a variable name.
      const [to] = await tx
        .select({ name: spaces.name })
        .from(spaces)
        .where(and(eq(spaces.id, toId), eq(spaces.userId, userId)))
        .for('update');
      if (!to) throw new BadRequestException(sayOf('spaceId', 'vault.ownSpace'));
      const [old] = await tx
        .select({ ...columns, sealed: vaultItems.sealed })
        .from(vaultItems)
        .where(this.mine(userId, spaceId, id));
      if (!old) throw new NotFoundException('vault.itemGone');
      const [counted] = await tx.select({ n: count() }).from(vaultItems).where(eq(vaultItems.spaceId, toId));
      if ((counted?.n ?? 0) >= VAULT_LIMIT)
        throw new ConflictException('vault.otherFull', { name: to.name, count: VAULT_LIMIT });
      const details = old.details as { name?: string; commandVar?: string | null; contactId?: string | null };
      const variable = old.kind === 'variable' ? details.name : old.kind === 'apiKey' ? details.commandVar : null;
      const copyId = randomUUID();
      if (variable && (await variableTaken(tx, toId, variable, copyId)))
        throw new ConflictException('vault.otherHasVariable', { name: to.name, variable });
      const [added] = await tx
        .insert(vaultItems)
        .values({
          id: copyId,
          userId,
          spaceId: toId,
          kind: old.kind,
          title: old.title,
          note: old.note,
          address: old.address,
          details: old.kind === 'card' ? { ...details, contactId: null } : old.details,
          sealed: sealValue(this.box, copyId, openValue(this.box, id, old.sealed)),
          hint: old.hint,
          expiresOn: old.expiresOn,
        })
        .returning(columns);
      if (!added) throw new Error('The copy was not saved');
      await recordEvent(tx, copyId, 'copiedFrom', from?.name ?? null);
      await recordEvent(tx, id, 'copiedTo', to.name);
      return added;
    });
    return view(row);
  }

  // Who may use the item: every assistant of the space but the ones kept from it, and whether they ask first.
  @Put(':id/access')
  async access(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const input = parseBody(VaultAccessSchema, body);
    const except = [...new Set(input.except)];
    const row = await this.db.transaction(async (tx) => {
      const [item] = await tx
        .update(vaultItems)
        .set({ ask: input.ask, updatedAt: new Date() })
        .where(and(this.mine(userId, spaceId, id), ne(vaultItems.kind, 'note')))
        .returning(columns);
      if (!item) {
        const [note] = await tx
          .select({ id: vaultItems.id })
          .from(vaultItems)
          .where(this.mine(userId, spaceId, id));
        if (note) throw new BadRequestException(untranslated('except: No assistant sees or uses a secure note.'));
        throw new NotFoundException('vault.itemGone');
      }
      const found = except.length
        ? await tx
            .select({ id: assistants.id })
            .from(assistants)
            .where(and(inArray(assistants.id, except), eq(assistants.spaceId, spaceId)))
        : [];
      if (found.length !== except.length) throw new BadRequestException(sayOf('except', 'vault.assistantsOfSpace'));
      await tx.delete(vaultItemExclusions).where(eq(vaultItemExclusions.itemId, id));
      if (except.length)
        await tx.insert(vaultItemExclusions).values(except.map((assistantId) => ({ itemId: id, assistantId })));
      // An assistant kept from the item, or an item that no longer asks, starts anew: later it asks again.
      if (except.length)
        await tx
          .delete(vaultItemAllows)
          .where(and(eq(vaultItemAllows.itemId, id), inArray(vaultItemAllows.assistantId, except)));
      if (!input.ask)
        await tx
          .delete(vaultItemAllows)
          .where(and(eq(vaultItemAllows.itemId, id), notInArray(vaultItemAllows.use, ['change', 'run'])));
      await recordEvent(tx, id, 'access');
      return item;
    });
    return this.viewed(row);
  }

  // Takes back Always allow: the assistant asks for this use again, from its next reply.
  @Delete(':id/always/:assistantId/:use')
  async askAgain(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assistantId', ParseUUIDPipe) assistantId: string,
    @Param('use') asked: string,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const use = VAULT_USES.find((one) => one === asked);
    const [row] = await this.db
      .select(columns)
      .from(vaultItems)
      .where(this.mine(userId, spaceId, id));
    if (!row || !use) throw new NotFoundException('vault.itemGone');
    const gone = await this.db
      .delete(vaultItemAllows)
      .where(
        and(eq(vaultItemAllows.itemId, id), eq(vaultItemAllows.assistantId, assistantId), eq(vaultItemAllows.use, use)),
      )
      .returning({ use: vaultItemAllows.use });
    if (gone.length) await recordEvent(this.db, id, 'access');
    return this.viewed(row);
  }

  // Connects to the server of an SSH key and signs in, without running anything.
  @Post(':id/test')
  @HttpCode(200)
  async test(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<SshTest> {
    const userId = await this.owner(request, spaceId);
    const [row] = await this.db
      .select({ address: vaultItems.address, details: vaultItems.details, sealed: vaultItems.sealed })
      .from(vaultItems)
      .where(and(this.mine(userId, spaceId, id), eq(vaultItems.kind, 'ssh')));
    if (!row) throw new NotFoundException('vault.itemGone');
    const opened = await openSsh(
      { ...(row.details as SshDetails), host: row.address ?? '' },
      JSON.parse(openValue(this.box, id, row.sealed)),
      this.config.WEB_ALLOW_LOOPBACK === true,
    );
    if (opened.client) opened.close();
    return opened.test;
  }

  // The person confirms that this is the identity of their server. From then on Yana signs in to no other.
  @Put(':id/fingerprint')
  async trust(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const trusted = parseBody(SshTrustSchema, body);
    const [row] = await this.db
      .update(vaultItems)
      .set({ details: sql`${vaultItems.details} || ${JSON.stringify(trusted)}::jsonb`, updatedAt: new Date() })
      .where(and(this.mine(userId, spaceId, id), eq(vaultItems.kind, 'ssh')))
      .returning(columns);
    if (!row) throw new NotFoundException('vault.itemGone');
    await recordEvent(this.db, id, 'trusted');
    return this.viewed(row);
  }

  // The value is erased with its row at once; nothing keeps a copy.
  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    const userId = await this.owner(request, spaceId);
    const gone = await this.db
      .delete(vaultItems)
      .where(this.mine(userId, spaceId, id))
      .returning({ id: vaultItems.id });
    if (!gone.length) throw new NotFoundException('vault.itemGone');
  }

  // The saved value, to show or copy, after Confirm it's you. A POST, so that no cache or address log keeps it.
  @Post(':id/value')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  async value(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<VaultValue> {
    const userId = await this.owner(request, spaceId);
    const { for: purpose, field, again } = parseBody(VaultValueSchema, body);
    const [row] = await this.db
      .select({ ...columns, sealed: vaultItems.sealed })
      .from(vaultItems)
      .where(this.mine(userId, spaceId, id));
    if (!row) throw new NotFoundException('vault.itemGone');
    if (!(await this.unlocks.until(request))) throw new ForbiddenException(sayOf('locked', 'vault.confirmFirst'));
    const { value, label, left } = pick(row, openValue(this.box, id, row.sealed), field);
    if (!again) await recordEvent(this.db, id, purpose === 'show' ? 'shown' : 'copied', label);
    return { value, ...(left !== undefined && { left }) };
  }

  @Get(':id/history')
  @Header('cache-control', 'no-store')
  async history(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<VaultEvent[]> {
    const userId = await this.owner(request, spaceId);
    const [item] = await this.db
      .select({ id: vaultItems.id })
      .from(vaultItems)
      .where(this.mine(userId, spaceId, id));
    if (!item) throw new NotFoundException('vault.itemGone');
    const rows = await this.db
      .select({ id: vaultEvents.id, what: vaultEvents.what, field: vaultEvents.field, at: vaultEvents.at })
      .from(vaultEvents)
      .where(eq(vaultEvents.itemId, id))
      .orderBy(desc(vaultEvents.at), desc(vaultEvents.id))
      .limit(VAULT_HISTORY);
    return rows.map((row) => ({ ...row, at: row.at.toISOString() }));
  }
}
