import { randomUUID } from 'node:crypto';
import {
  ApiKeyInputSchema,
  apiKeyProblems,
  keyAddress,
  VAULT_HISTORY,
  VAULT_LIMIT,
  VaultAccessSchema,
  type VaultEvent,
  type VaultItem,
  type VaultList,
  type VaultProblem,
  type VaultValue,
  VaultValueSchema,
} from '@app/contracts';
import { isPublicAddress } from '@app/search';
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
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db';
import { assistants, spaces, vaultEvents, vaultItemExclusions, vaultItems } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';
import { recordEvent } from './events';
import { openValue, sealValue } from './seal';
import { VaultUnlocks } from './unlock.controller';

// The server's words for a problem; the web shows its own.
const SAID: Record<VaultProblem, string> = {
  titleMissing: 'Give it a title.',
  addressMissing: 'Enter the address of the service.',
  addressNotUrl: 'This is not a web address.',
  addressNotHttps: 'Use an address that starts with https://.',
  addressHasExtras: 'Use the address without a user name, a password, ? or #.',
  addressPrivate: 'This address is inside a network. Use the address of a service on the internet.',
  keyMissing: 'Paste the key.',
  keyLines: 'A key has no line breaks.',
  headerNameMissing: 'Enter the name of the header.',
  headerNameNotValid: 'This is not a header name.',
  headerNameNotAllowed: 'This header cannot carry a key.',
  basicUserMissing: 'Enter the user name.',
  headersNotValid: 'Check the fixed headers: each needs a name and a value, once.',
};

type Details = Pick<VaultItem, 'sentAs' | 'headerName' | 'basicUser' | 'headers'>;
const columns = {
  id: vaultItems.id,
  kind: vaultItems.kind,
  title: vaultItems.title,
  note: vaultItems.note,
  address: vaultItems.address,
  details: vaultItems.details,
  hint: vaultItems.hint,
  ask: vaultItems.ask,
  createdAt: vaultItems.createdAt,
  updatedAt: vaultItems.updatedAt,
};
type Row = Omit<typeof vaultItems.$inferSelect, 'userId' | 'spaceId' | 'sealed'>;

function view(row: Row, except: string[] = []): VaultItem {
  const details = row.details as Details;
  return {
    id: row.id,
    kind: 'apiKey',
    title: row.title,
    note: row.note,
    address: row.address ?? '',
    sentAs: details.sentAs,
    headerName: details.headerName ?? null,
    basicUser: details.basicUser ?? null,
    headers: details.headers ?? [],
    hint: row.hint,
    except,
    ask: row.ask,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// The checked input, or a 400 that names the field and says what is wrong.
function checked(body: unknown, editing: boolean) {
  const input = parseBody(ApiKeyInputSchema, body);
  input.headers = input.headers.filter(([name, value]) => name || value.trim());
  const problems = apiKeyProblems(input, editing);
  const host = URL.parse(input.address)?.hostname.replace(/^\[|\]$/g, '');
  if (!problems.address && host && /^[\d.]+$|:/.test(host) && !isPublicAddress(host))
    problems.address = 'addressPrivate';
  const first = Object.entries(problems)[0];
  if (first) throw new BadRequestException(`${first[0]}: ${SAID[first[1]]}`);
  const details: Details = {
    sentAs: input.sentAs,
    headerName: input.sentAs === 'header' ? (input.headerName ?? null) : null,
    basicUser: input.sentAs === 'basic' ? (input.basicUser ?? null) : null,
    headers: input.headers.map(([name, value]) => [name, value.trim()]),
  };
  return { input, details, address: keyAddress(input.address) ?? input.address };
}

const hintOf = (key: string) => [...key].slice(-4).join('');

@Controller('api/spaces/:spaceId/vault')
@UseGuards(SignedInGuard)
export class VaultController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    @Inject(VaultUnlocks) private readonly unlocks: VaultUnlocks,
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
    const { input, details, address } = checked(body, false);
    const key = input.key as string;
    const id = randomUUID();
    const row = await this.db.transaction(async (tx) => {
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
          kind: 'apiKey',
          title: input.title,
          note: input.note,
          address,
          details,
          sealed: sealValue(this.box, id, key),
          hint: hintOf(key),
        })
        .returning(columns);
      if (!added) throw new Error('The item was not saved');
      await recordEvent(tx, id, 'added');
      return added;
    });
    return view(row);
  }

  @Patch(':id')
  async change(
    @Req() request: AuthedRequest,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<VaultItem> {
    const userId = await this.owner(request, spaceId);
    const { input, details, address } = checked(body, true);
    const key = input.key || null;
    const row = await this.db.transaction(async (tx) => {
      const [changed] = await tx
        .update(vaultItems)
        .set({
          title: input.title,
          note: input.note,
          address,
          details,
          ...(key && { sealed: sealValue(this.box, id, key), hint: hintOf(key) }),
          updatedAt: new Date(),
        })
        .where(this.mine(userId, spaceId, id))
        .returning(columns);
      if (!changed) throw new NotFoundException('This item is no longer in the vault');
      await recordEvent(tx, id, key ? 'keyReplaced' : 'changed');
      return changed;
    });
    return this.viewed(row);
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
        .where(this.mine(userId, spaceId, id))
        .returning(columns);
      if (!item) throw new NotFoundException('This item is no longer in the vault');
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
    const { for: purpose } = parseBody(VaultValueSchema, body);
    const [row] = await this.db
      .select({ sealed: vaultItems.sealed })
      .from(vaultItems)
      .where(this.mine(userId, spaceId, id));
    if (!row) throw new NotFoundException('This item is no longer in the vault');
    if (!(await this.unlocks.until(request))) throw new ForbiddenException('locked: Confirm it’s you first.');
    const value = openValue(this.box, id, row.sealed);
    await recordEvent(this.db, id, purpose === 'show' ? 'shown' : 'copied');
    return { value };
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
      .select({ id: vaultEvents.id, what: vaultEvents.what, at: vaultEvents.at })
      .from(vaultEvents)
      .where(eq(vaultEvents.itemId, id))
      .orderBy(desc(vaultEvents.at), desc(vaultEvents.id))
      .limit(VAULT_HISTORY);
    return rows.map((row) => ({ ...row, at: row.at.toISOString() }));
  }
}
