import {
  type ApprovalAsked,
  ApprovalCheckSchema,
  deviceOf,
  type PhoneLink,
  PhoneLinkAnswerSchema,
  PhoneLinkCheckSchema,
  type PhoneLinkRead,
  PhoneLinkReadSchema,
  type PhoneLinkState,
  type SignInState,
} from '@app/contracts';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { type Auth, authHeaders, oneTimeCode } from '../auth';
import type { Config } from '../config';
import { UnauthorizedException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { RemoteAccessService } from '../remote/remote.service';
import { AUTH, CONFIG } from '../tokens';
import { PhonesService } from './phones.service';
import { SignIns } from './sign-ins';

// What a browser or phone that is not signed in yet asks. Better Auth's own cookie from the password step says whose
// sign-in it is, and Better Auth makes the session.
@Controller('api/sign-in')
export class SignInsController {
  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(SignIns) private readonly signIns: SignIns,
    @Inject(PhonesService) private readonly phones: PhonesService,
  ) {}

  @Post('approval')
  @HttpCode(200)
  async ask(@Req() request: FastifyRequest): Promise<{ asked: ApprovalAsked }> {
    const code: { userId?: string; otp?: string } = {};
    await oneTimeCode
      .run(code, () => this.auth.api.sendTwoFactorOTP({ body: {}, headers: authHeaders(request) }))
      .catch(refused);
    const { userId, otp } = code;
    if (!userId || !otp || !(await this.phones.approves(userId))) return { asked: null };
    const asked = this.signIns.ask(userId, otp, { ...deviceOf(request.headers['user-agent']), address: request.ip });
    if (!asked) return { asked: null };
    await this.phones.askSignIn(userId, asked.id);
    return { asked: { secret: asked.secret, number: asked.number } };
  }

  @Post('approval/check')
  @HttpCode(200)
  async check(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ): Promise<{ state: SignInState }> {
    const { secret, trustDevice } = parseBody(ApprovalCheckSchema, body);
    const { state, otp } = this.signIns.approval(secret);
    if (otp) {
      const done = await this.auth.api
        .verifyTwoFactorOTP({ body: { code: otp, trustDevice }, headers: authHeaders(request), returnHeaders: true })
        .catch(refused);
      reply.header('set-cookie', done.headers.getSetCookie());
    }
    return { state };
  }

  // The phone read a computer's QR code.
  @Post('phone-link')
  @HttpCode(200)
  read(@Req() request: FastifyRequest, @Body() body: unknown): { read: PhoneLinkRead } {
    const { code } = parseBody(PhoneLinkReadSchema, body);
    return { read: this.signIns.read(code, deviceOf(request.headers['user-agent'])) };
  }

  @Post('phone-link/check')
  @HttpCode(200)
  async linked(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ): Promise<{ state: SignInState }> {
    const { state, userId } = this.signIns.linked(parseBody(PhoneLinkCheckSchema, body).secret);
    if (userId) {
      const done = await this.auth.api
        .signInPhone({ body: { userId }, headers: authHeaders(request), returnHeaders: true })
        .catch(refused);
      reply.header('set-cookie', done.headers.getSetCookie());
    }
    return { state };
  }
}

const refused = (): never => {
  throw new UnauthorizedException('phones.signInEnded');
};

// The computer that shows the QR code.
@Controller('api/phone-links')
@UseGuards(SignedInGuard)
export class PhoneLinksController {
  constructor(
    @Inject(SignIns) private readonly signIns: SignIns,
    @Inject(RemoteAccessService) private readonly remote: RemoteAccessService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Post()
  @Header('cache-control', 'no-store')
  async make(@Req() request: AuthedRequest): Promise<PhoneLink> {
    return {
      ...this.signIns.link(request.user?.id ?? ''),
      address: await this.remote.anywhereAddress(),
      downloadUrl: this.config.MOBILE_DOWNLOAD_URL,
    };
  }

  @Get(':id')
  state(@Req() request: AuthedRequest, @Param('id', ParseUUIDPipe) id: string): PhoneLinkState {
    return this.signIns.linkState(request.user?.id ?? '', id);
  }

  @Post(':id/answer')
  @HttpCode(200)
  answer(
    @Req() request: AuthedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): { state: SignInState } {
    return this.signIns.answerLink(request.user?.id ?? '', id, parseBody(PhoneLinkAnswerSchema, body).allow);
  }
}
