import { FirstAssistantSchema, LaterSchema, SetupServerSchema } from '@app/contracts';
import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, type AuthedRequest, SetupTokenOrAdminGuard } from '../guards';
import { parseBody } from '../http';
import { SetupService } from './setup.service';

@Controller('api/setup')
export class SetupController {
  constructor(@Inject(SetupService) private readonly setup: SetupService) {}

  @Get('status')
  status() {
    return this.setup.status();
  }

  @Get('checks')
  @UseGuards(SetupTokenOrAdminGuard)
  checks() {
    return this.setup.checks();
  }

  @Get('progress')
  @UseGuards(AdminGuard)
  progress() {
    return this.setup.progress();
  }

  @Put('server')
  @UseGuards(AdminGuard)
  @HttpCode(204)
  async server(@Body() body: unknown) {
    await this.setup.saveServer(parseBody(SetupServerSchema, body));
  }

  @Post('later')
  @UseGuards(AdminGuard)
  @HttpCode(204)
  async later(@Body() body: unknown) {
    await this.setup.later(parseBody(LaterSchema, body).step);
  }

  // The admin's first assistant, made from this when there is none yet.
  @Post('assistant')
  @UseGuards(AdminGuard)
  @HttpCode(200)
  async assistant(@Req() request: AuthedRequest, @Body() body: unknown) {
    return this.setup.firstAssistant(request.user?.id ?? '', parseBody(FirstAssistantSchema, body));
  }

  @Post('finish')
  @UseGuards(AdminGuard)
  @HttpCode(204)
  async finish() {
    await this.setup.finish();
  }
}
