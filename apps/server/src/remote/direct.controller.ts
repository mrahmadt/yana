import type { DirectAccess } from '@app/contracts';
import { Controller, Get, Inject, Req, UseGuards } from '@nestjs/common';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { DirectService } from './direct.service';

// What the apps need for the direct way at home (direct.service.ts).
@Controller('api/direct')
@UseGuards(SignedInGuard)
export class DirectController {
  constructor(@Inject(DirectService) private readonly direct: DirectService) {}

  // Asked through Yana Cloud: a request that came the direct way gets no new token.
  @Get()
  access(@Req() request: AuthedRequest): DirectAccess {
    if (this.direct.owns(request.raw.socket)) return { url: null };
    return this.direct.access(request.headers.cookie ?? '');
  }

  // The apps' check that the direct way works.
  @Get('ping')
  ping() {
    return { ok: true };
  }
}
