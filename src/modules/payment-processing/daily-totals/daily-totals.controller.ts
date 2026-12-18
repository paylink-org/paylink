import {
  Controller,
  Get,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  type ActorRequest,
  WalletActorGuard,
} from '../../accounts-wallet/adapters/wallet-actor.guard.js';
import {
  DailyTotalsService,
  type DailyTotalsResponse,
} from './daily-totals.service.js';

@Controller('admin/reports')
@UseGuards(WalletActorGuard)
export class DailyTotalsController {
  constructor(private readonly totals: DailyTotalsService) {}

  @Get('daily')
  getDaily(
    @Req() request: ActorRequest,
    @Query('date') date: unknown,
  ): Promise<DailyTotalsResponse> {
    if (!request.walletActor) throw new UnauthorizedException();
    return this.totals.forDay(request.walletActor, date);
  }
}
