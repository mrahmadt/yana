import { randomUUID } from 'node:crypto';
import {
  VAULT_HISTORY,
  VAULT_LIMIT,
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
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { ChatService } from '../chat/chat.service';
import type { Db } from '../db';
import {
  approvals,
  assistants,
  chats,
  messages,
  spaces,
  vaultAsks,
  vaultEvents,
  vaultItemExclusions,
  vaultItems,
} from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';
import { recordEvent } from './events';
import { type Prepared, pick, prepare, type Row, view } from './kinds';
import { openValue, sealValue } from './seal';
import { VaultUnlocks } from './unlock.controller';

const columns = {
  id: vaultItems.id,
  kind: vaultItems.kind,
  title: vaultItems.title,
  note: vaultItems.note,
  address: vaultItems.address,
  details: vaultItems.details,
  hint: vaultItems.hint,
  ask: vaultItems.ask,
  expiresOn: vaultItems.expiresOn,
  createdAt: vaultItems.createdAt,
  updatedAt: vaultItems.updatedAt,
};

const KINDS = ['apiKey', 'login', 'card', 'contact', 'variable', 'note'] as const;

@Controller('api/spaces/:spaceId/vault')
@UseGuards(SignedInGuard)
export class VaultController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(VaultUnlocks) private readonly unlocks: VaultUnlocks,
    @Inject(ChatService) private readonly chat: ChatService,
  ) {}

  // The person's own space, or 404: nobody else, the admin included, learns that a vault exists.
  private async owner(request: AuthedRequest, spaceId: string) {
    const userId = request.user?.id ?? '';
    const [space] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), eq(spaces.userId, userId)));
    if (!space) throw new NotFoundException('This space no longer exists');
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

  private async viewed(row: Row) {
    return view(row, (await this.exclusions([row.id])).get(row.id));
  }

  // A card's billing contact must be a contact of the same vault.
  private async contactOf(tx: Pick<Db, 'select'>, spaceId: string, prepared: Prepared) {
    const contactId = (prepared.details as { contactId?: string | null }).contactId;
    if (!contactId) return;
    const [found] = await tx
      .select({ id: vaultItems.id })
      .from(vaultItems)
      .where(and(eq(vaultItems.id, contactId), eq(vaultItems.spaceId, spaceId), eq(vaultItems.kind, 'contact')));
    if (!found) throw new BadRequestException('contactId: Choose a contact of this vault.');
  }

  // A name commands get must be the only one of its vault: a command variable's, or an API key's given to commands.
  // Checked under the space's lock.
  private async variableFree(tx: Pick<Db, 'select'>, spaceId: string, prepared: Prepared, id: string) {
    if (!prepared.variable) return;
    const field = prepared.details && 'sentAs' in prepared.details ? 'commandVar' : 'name';
    if (await this.variableTaken(tx, spaceId, prepared.variable, id))
      throw new BadRequestException(`${field}: This vault already gives commands a variable with this name.`);
  }

  private async variableTaken(tx: Pick<Db, 'select'>, spaceId: string, variable: string, id: string) {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for('update');
    const [taken] = await tx
      .select({ id: vaultItems.id })
      .from(vaultItems)
      .where(
        and(
          eq(vaultItems.spaceId, spaceId),
          ne(vaultItems.id, id),
          or(
            and(eq(vaultItems.kind, 'variable'), sql`${vaultItems.details}->>'name' = ${variable}`),
            and(eq(vaultItems.kind, 'apiKey'), sql`${vaultItems.details}->>'commandVar' = ${variable}`),
          ),
        ),
      )
      .limit(1);
    return Boolean(taken);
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
    const kept = await this.exclusions(rows.map((row) => row.id));
    return { items: rows.map((row) => view(row, kept.get(row.id))), limit: VAULT_LIMIT };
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
    if (!row) throw new NotFoundException('This item is no longer in the vault');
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
    if (!kind) throw new BadRequestException('kind: This kind of item cannot be added yet.');
    const prepared = prepare(kind, body, null);
    const id = randomUUID();
    const row = await this.db.transaction(async (tx) => {
      await this.contactOf(tx, spaceId, prepared);
      await this.variableFree(tx, spaceId, prepared, id);
      // Counted under the space's lock, so two adds at once cannot pass the limit.
      await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for('update');
      const [counted] = await tx.select({ n: count() }).from(vaultItems).where(eq(vaultItems.spaceId, spaceId));
      if ((counted?.n ?? 0) >= VAULT_LIMIT)
        throw new ConflictException(`This vault is full: ${VAULT_LIMIT} items. Remove an item first.`);
      const [added] = await tx
        .insert(vaultItems)
        .values({
          id,
          userId,
          spaceId,
          kind,
          title: prepared.title,
          note: prepared.note,
          address: prepared.address,
          details: prepared.details,
          sealed: sealValue(this.box, id, prepared.value(null) ?? ''),
          hint: prepared.hint,
          expiresOn: this.expiry(prepared, body) ?? null,
        })
        .returning(columns);
      if (!added) throw new Error('The item was not saved');
      await recordEvent(tx, id, 'added');
      return added;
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
        throw new ConflictException(
          `This vault has room for ${Math.max(0, VAULT_LIMIT - saved.length)} more items, not ${fresh.length}. Remove items first, or import fewer.`,
        );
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
        .select({ kind: vaultItems.kind, details: vaultItems.details, sealed: vaultItems.sealed })
        .from(vaultItems)
        .where(this.mine(userId, spaceId, id))
        .for('update');
      const kind = KINDS.find((one) => one === old?.kind);
      if (!old || !kind) throw new NotFoundException('This item is no longer in the vault');
      const prepared = prepare(kind, body, old);
      const expires = this.expiry(prepared, body);
      await this.contactOf(tx, spaceId, prepared);
      await this.variableFree(tx, spaceId, prepared, id);
      // Logins and cards seal several values together, so the saved ones are opened to keep what is not replaced.
      const value = prepared.value(kind === 'login' || kind === 'card' ? openValue(this.box, id, old.sealed) : null);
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
      if (!changed) throw new NotFoundException('This item is no longer in the vault');
      await recordEvent(tx, id, prepared.replaced ? 'keyReplaced' : 'changed');
      return changed;
    });
    return this.viewed(row);
  }

  // The answer on a card where an assistant of this space asked for an API key: a new key, saved here as any key is, or
  // a saved one. Then the card is allowed and the reply goes on with the key's id. Nothing of it enters the chat.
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
      .select({ id: approvals.id })
      .from(approvals)
      .innerJoin(messages, eq(messages.id, approvals.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(assistants, eq(assistants.id, chats.assistantId))
      .where(
        and(
          eq(approvals.id, approvalId),
          eq(approvals.tool, 'vault_ask_key'),
          eq(approvals.state, 'waiting'),
          eq(chats.userId, userId),
          eq(assistants.spaceId, spaceId),
        ),
      );
    if (!ask) throw new ConflictException('This request no longer waits for a key.');
    let itemId: string;
    if ('use' in answer) {
      const [found] = await this.db
        .select({ id: vaultItems.id })
        .from(vaultItems)
        .where(and(this.mine(userId, spaceId, answer.use), eq(vaultItems.kind, 'apiKey')));
      if (!found) throw new NotFoundException('This item is no longer in the vault');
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
    if (toId === spaceId) throw new BadRequestException('spaceId: Choose another space.');
    const row = await this.db.transaction(async (tx) => {
      const [from] = await tx.select({ name: spaces.name }).from(spaces).where(eq(spaces.id, spaceId));
      // The other space's lock also keeps two copies at once from passing its limit or sharing a variable name.
      const [to] = await tx
        .select({ name: spaces.name })
        .from(spaces)
        .where(and(eq(spaces.id, toId), eq(spaces.userId, userId)))
        .for('update');
      if (!to) throw new BadRequestException('spaceId: Choose one of your spaces.');
      const [old] = await tx
        .select({ ...columns, sealed: vaultItems.sealed })
        .from(vaultItems)
        .where(this.mine(userId, spaceId, id));
      if (!old) throw new NotFoundException('This item is no longer in the vault');
      const [counted] = await tx.select({ n: count() }).from(vaultItems).where(eq(vaultItems.spaceId, toId));
      if ((counted?.n ?? 0) >= VAULT_LIMIT)
        throw new ConflictException(
          `The vault of ${to.name} is full: ${VAULT_LIMIT} items. Remove an item there first.`,
        );
      const details = old.details as { name?: string; commandVar?: string | null; contactId?: string | null };
      const variable = old.kind === 'variable' ? details.name : old.kind === 'apiKey' ? details.commandVar : null;
      const copyId = randomUUID();
      if (variable && (await this.variableTaken(tx, toId, variable, copyId)))
        throw new ConflictException(`The vault of ${to.name} already gives commands a variable named ${variable}.`);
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
        if (note) throw new BadRequestException('except: No assistant sees or uses a secure note.');
        throw new NotFoundException('This item is no longer in the vault');
      }
      const found = except.length
        ? await tx
            .select({ id: assistants.id })
            .from(assistants)
            .where(and(inArray(assistants.id, except), eq(assistants.spaceId, spaceId)))
        : [];
      if (found.length !== except.length) throw new BadRequestException('except: Choose assistants of this space.');
      await tx.delete(vaultItemExclusions).where(eq(vaultItemExclusions.itemId, id));
      if (except.length)
        await tx.insert(vaultItemExclusions).values(except.map((assistantId) => ({ itemId: id, assistantId })));
      await recordEvent(tx, id, 'access');
      return item;
    });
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
    if (!gone.length) throw new NotFoundException('This item is no longer in the vault');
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
    if (!row) throw new NotFoundException('This item is no longer in the vault');
    if (!(await this.unlocks.until(request))) throw new ForbiddenException('locked: Confirm it’s you first.');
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
    if (!item) throw new NotFoundException('This item is no longer in the vault');
    const rows = await this.db
      .select({ id: vaultEvents.id, what: vaultEvents.what, field: vaultEvents.field, at: vaultEvents.at })
      .from(vaultEvents)
      .where(eq(vaultEvents.itemId, id))
      .orderBy(desc(vaultEvents.at), desc(vaultEvents.id))
      .limit(VAULT_HISTORY);
    return rows.map((row) => ({ ...row, at: row.at.toISOString() }));
  }
}
