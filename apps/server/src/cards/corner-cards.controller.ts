import { CloseCardSchema, type CornerCard } from '@app/contracts';
import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, UseGuards } from '@nestjs/common';
import { UnauthorizedException } from '../errors';
import { type AuthedRequest, SignedInGuard } from '../guards';
import { parseBody } from '../http';
import { CornerCards } from './corner-cards';

@Controller('api/me/card')
@UseGuards(SignedInGuard)
export class CornerCardsController {
  constructor(@Inject(CornerCards) private readonly cards: CornerCards) {}

  @Get()
  async card(@Req() { user }: AuthedRequest, @Query('app') app?: string): Promise<{ card: CornerCard | null }> {
    if (!user) throw new UnauthorizedException('signIn.continue');
    return { card: await this.cards.card({ id: user.id, role: user.role, inPhoneApp: app === 'phone' }) };
  }

  @Post('close')
  @HttpCode(204)
  async close(@Req() { user }: AuthedRequest, @Body() body: unknown): Promise<void> {
    if (!user) throw new UnauthorizedException('signIn.continue');
    await this.cards.close(user.id, parseBody(CloseCardSchema, body));
  }
}
