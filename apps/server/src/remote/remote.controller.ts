import { CloudEnabledSchema, CloudLinkCancelSchema, RemoteDirectSchema, RemoteModeSchema } from '@app/contracts';
import { Body, Controller, Get, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, type AuthedRequest } from '../guards';
import { parseBody } from '../http';
import { RemoteAccessService } from './remote.service';

// The connector and the direct way reach us on loopback. Only the actual socket can identify the channel carrying
// this reply.
const replyPort = ({ socket }: AuthedRequest) => (socket.remoteAddress === '127.0.0.1' ? socket.remotePort : undefined);

@Controller('api/remote')
@UseGuards(AdminGuard)
export class RemoteAccessController {
  constructor(@Inject(RemoteAccessService) private readonly remote: RemoteAccessService) {}

  @Get()
  state() {
    return this.remote.state();
  }

  @Put()
  set(@Body() body: unknown, @Req() request: AuthedRequest) {
    const input = parseBody(RemoteModeSchema, body);
    const port = replyPort(request);
    return input.mode === 'local' ? this.remote.useLocal(port) : this.remote.useCustom(input.customUrl, port);
  }

  @Put('direct')
  setDirect(@Body() body: unknown, @Req() request: AuthedRequest) {
    return this.remote.setDirect(parseBody(RemoteDirectSchema, body).direct, replyPort(request));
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
  cancel(@Body() body: unknown) {
    return this.remote.cancelCloudLink(parseBody(CloudLinkCancelSchema, body).userCode);
  }

  @Post('cloud/enabled')
  enabled(@Body() body: unknown) {
    return this.remote.setCloudEnabled(parseBody(CloudEnabledSchema, body).enabled);
  }

  @Post('cloud/disconnect')
  disconnect(@Req() request: AuthedRequest) {
    return this.remote.disconnectCloud(replyPort(request));
  }
}
