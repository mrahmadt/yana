import {
  NewPersonSchema,
  PasswordSchema,
  type Person,
  PersonUpdateSchema,
  type ServerDetails,
  ServerDetailsSchema,
} from '@app/contracts';
import { say } from '@app/text';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { APIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { Auth } from '../auth';
import { ChatService } from '../chat/chat.service';
import { ComputersService } from '../computers/computers.service';
import type { Db } from '../db';
import { user, watchGrants } from '../db/schema';
import { BadRequestException, NotFoundException } from '../errors';
import { AdminGuard, type AuthedRequest } from '../guards';
import { parseBody } from '../http';
import { ManualRuns } from '../routines/run';
import { SettingsStore } from '../settings/settings-store';
import { AUTH, DB } from '../tokens';

// Better Auth's errors as one sentence for the admin.
function authProblem(error: unknown): never {
  if (error instanceof APIError) {
    const code = (error.body as { code?: string } | undefined)?.code;
    if (code === 'USER_ALREADY_EXISTS' || code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL')
      throw new BadRequestException('people.emailTaken');
    // The page shows the code's text when it knows one (`auth` in packages/text).
    throw new BadRequestException(
      error.body?.message
        ? { message: error.body.message, ...(code && { textKey: `auth.${code}` }) }
        : say('people.failed'),
    );
  }
  throw error;
}

// People and the server's details, for the admin. Accounts are made and changed through Better Auth's admin plugin,
// from the server, with the admin's own session.
@Controller('api')
@UseGuards(AdminGuard)
export class PeopleController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(SettingsStore) private readonly settings: SettingsStore,
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(ManualRuns) private readonly manual: ManualRuns,
    @Inject(ComputersService) private readonly computers: ComputersService,
  ) {}

  @Get('people')
  async people(): Promise<Person[]> {
    const rows = await this.db.select().from(user).orderBy(asc(user.createdAt));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      photo: row.photo,
      role: row.role,
      twoFactorEnabled: row.twoFactorEnabled === true,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  @Post('people')
  @HttpCode(204)
  async add(@Req() request: AuthedRequest, @Body() body: unknown) {
    const input = parseBody(NewPersonSchema, body);
    await this.auth.api
      .createUser({
        body: { ...input, email: input.email.toLowerCase(), role: 'user' },
        headers: fromNodeHeaders(request.headers),
      })
      .catch(authProblem);
  }

  @Patch('people/:id')
  @HttpCode(204)
  async update(@Param('id') id: string, @Body() body: unknown) {
    const input = parseBody(PersonUpdateSchema, body);
    const email = input.email.toLowerCase();
    const [taken] = await this.db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.email, email), ne(user.id, id)));
    if (taken) throw new BadRequestException('people.emailTaken');
    const updated = await this.db
      .update(user)
      .set({ name: input.name, email })
      .where(eq(user.id, id))
      .returning({ id: user.id });
    if (updated.length === 0) throw new NotFoundException('people.gone');
  }

  // A new password signs the person out everywhere.
  @Post('people/:id/password')
  @HttpCode(204)
  async resetPassword(@Req() request: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const { password } = parseBody(PasswordSchema, body);
    const headers = fromNodeHeaders(request.headers);
    await this.auth.api.setUserPassword({ body: { userId: id, newPassword: password }, headers }).catch(authProblem);
    if (id !== request.user?.id)
      await this.auth.api.revokeUserSessions({ body: { userId: id }, headers }).catch(authProblem);
    await this.db.delete(watchGrants).where(eq(watchGrants.userId, id));
  }

  // Deleting a person removes their spaces, assistants and everything else of theirs.
  @Delete('people/:id')
  @HttpCode(204)
  async remove(@Req() request: AuthedRequest, @Param('id') id: string) {
    if (id === request.user?.id) throw new BadRequestException('people.ownAccount');
    // Their replies that wait for an approval are woken and end first.
    await this.chat.closeApprovalsOf({ userId: id });
    // Their computers, homes and shared folders go after them.
    await this.computers.recordPersonRemovals(id);
    await this.auth.api
      .removeUser({ body: { userId: id }, headers: fromNodeHeaders(request.headers) })
      .catch(authProblem);
    await this.manual.abortDeleted();
    this.computers.removeSoon();
  }

  @Get('settings/server')
  async details(): Promise<ServerDetails> {
    const row = await this.settings.get();
    return { name: row.name, timeZone: row.timeZone, mfaRequired: row.mfaRequired };
  }

  // Requiring two-step sign-in needs the admin's own first, so that the admin is not locked out.
  @Put('settings/server')
  @HttpCode(204)
  async saveDetails(@Req() request: AuthedRequest, @Body() body: unknown) {
    const input = parseBody(ServerDetailsSchema, body);
    if (input.mfaRequired && !request.user?.twoFactorEnabled) throw new BadRequestException('people.twoStepFirst');
    await this.settings.update(input);
  }
}
