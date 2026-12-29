import { SpeechChoicesSchema, SpeechConsentSchema, SpeechSettingsSchema } from '@app/contracts';
import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { SpeechService } from './service-grants';

@Controller('api/ai/plugin-speech')
@UseGuards(AdminGuard)
export class SpeechAdminController {
  constructor(@Inject(SpeechService) private readonly service: SpeechService) {}
  @Get() overview() {
    return this.service.overview();
  }
  @Put() configure(@Body() body: unknown) {
    return this.service.configure(parseBody(SpeechSettingsSchema, body));
  }
}

@Controller('api/plugins/managed/:installation/accounts/:account/speech')
@UseGuards(SignedInGuard)
export class SpeechController {
  constructor(@Inject(SpeechService) private readonly service: SpeechService) {}
  @Get() account(
    @Req() r: AuthedRequest,
    @Param('installation', ParseUUIDPipe) installation: string,
    @Param('account', ParseUUIDPipe) account: string,
  ) {
    return this.service.account({ owner: r.user?.id ?? '', installation, account });
  }
  @Post('choices') choices(
    @Req() r: AuthedRequest,
    @Param('installation', ParseUUIDPipe) installation: string,
    @Param('account', ParseUUIDPipe) account: string,
    @Body() body: unknown,
  ) {
    return this.service.choices(
      { owner: r.user?.id ?? '', installation, account },
      parseBody(SpeechChoicesSchema, body),
    );
  }
  @Put() consent(
    @Req() r: AuthedRequest,
    @Param('installation', ParseUUIDPipe) installation: string,
    @Param('account', ParseUUIDPipe) account: string,
    @Body() body: unknown,
  ) {
    return this.service.consent(
      { owner: r.user?.id ?? '', installation, account },
      parseBody(SpeechConsentSchema, body),
    );
  }
}
