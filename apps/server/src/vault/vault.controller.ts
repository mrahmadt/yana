import { randomUUID } from 'node:crypto';
import {
  ApiKeyInputSchema,
  apiKeyProblems,
  keyAddress,
  VAULT_LIMIT,
  type VaultItem,
  type VaultList,
  type VaultProblem,
} from '@app/contracts';
import { isPublicAddress } from '@app/search';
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
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, count, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { spaces, vaultItems } from '../db/schema';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import type { SecretBox } from '../secret-box';
import { DB, SECRET_BOX } from '../tokens';
import { sealValue } from './seal';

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
  createdAt: vaultItems.createdAt,
  updatedAt: vaultItems.updatedAt,
};
type Row = Omit<typeof vaultItems.$inferSelect, 'userId' | 'spaceId' | 'sealed'>;

function view(row: Row): VaultItem {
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
    return { items: rows.map(view), limit: VAULT_LIMIT };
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
    return view(row);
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
    const [row] = await this.db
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
    if (!row) throw new NotFoundException('This item is no longer in the vault');
    return view(row);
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
}
