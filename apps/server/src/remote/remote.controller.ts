import { CloudEnabledSchema, RemoteModeSchema } from '@app/contracts';
import { Body, Controller, Get, Inject, Post, Put, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../guards';
import { parseBody } from '../http';
import { RemoteAccessService } from './remote.service';

@Controller('api/remote')
@UseGuards(AdminGuard)
export class RemoteAccessController {
  constructor(@Inject(RemoteAccessService) private readonly remote: RemoteAccessService) {}

  @Get()
  state() {
    return this.remote.state();
  }

  @Put()
  set(@Body() body: unknown) {
    const input = parseBody(RemoteModeSchema, body);
    return input.mode === 'local' ? this.remote.useLocal() : this.remote.useCustom(input.customUrl);
  }

  @Post('cloud')
  useCloud() {
    return this.remote.useCloud();
  }

  @Post('cloud/link')
  startLink() {
    return this.remote.startCloudLink();
  }

  @Post('cloud/poll')
  poll() {
    return this.remote.pollCloudLink();
  }

  @Post('cloud/cancel')
  cancel() {
    return this.remote.cancelCloudLink();
  }

  @Post('cloud/enabled')
  enabled(@Body() body: unknown) {
    return this.remote.setCloudEnabled(parseBody(CloudEnabledSchema, body).enabled);
  }

  @Post('cloud/disconnect')
  disconnect() {
    return this.remote.disconnectCloud();
  }
}
