import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { RuntimeRulesService } from '../../fees-commissions/runtime-rules.service.js';
import { AccountsService } from '../application/accounts.service.js';
import { type ActorRequest, WalletActorGuard } from './wallet-actor.guard.js';

function actor(request: ActorRequest) {
  if (!request.walletActor) throw new UnauthorizedException();
  return request.walletActor;
}

@Controller('admin')
@UseGuards(WalletActorGuard)
export class AdminRulesController {
  constructor(
    private readonly rules: RuntimeRulesService,
    private readonly accounts: AccountsService,
  ) {}

  @Get('rules')
  list(@Req() request: ActorRequest) {
    return this.rules.list(actor(request));
  }

  @Patch('rules/:rule')
  update(
    @Req() request: ActorRequest,
    @Param('rule') rule: string,
    @Body() body: unknown,
  ) {
    if (
      !body ||
      typeof body !== 'object' ||
      !Object.hasOwn(body, 'value') ||
      Object.keys(body).length !== 1
    ) {
      throw new BadRequestException('Supply a single value field');
    }
    return this.rules.update(
      actor(request),
      rule,
      (body as { value: unknown }).value,
    );
  }

  @Patch('customers/:id/verification')
  verify(
    @Req() request: ActorRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.accounts.upgradeVerification(id, actor(request).id, reason);
  }
}
