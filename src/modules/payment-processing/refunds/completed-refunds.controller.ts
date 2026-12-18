import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  type ActorRequest,
  WalletActorGuard,
} from '../../accounts-wallet/adapters/wallet-actor.guard.js';
import { CompletedRefundsService } from './completed-refunds.service.js';
import { refundResponse } from './refund-record.js';

const reason = z.string().trim().min(1);
const requestSchema = z.strictObject({ reason });
const decisionSchema = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  reason,
});

function actorId(request: ActorRequest): string {
  if (!request.walletActor) throw new UnauthorizedException();
  return request.walletActor.id;
}

@Controller()
@UseGuards(WalletActorGuard)
export class CompletedRefundsController {
  constructor(private readonly refunds: CompletedRefundsService) {}

  @Post('payments/:reference/refunds')
  async request(
    @Req() request: ActorRequest,
    @Param('reference') reference: string,
    @Body() body: unknown,
  ) {
    const input = requestSchema.safeParse(body);
    if (!input.success) throw new BadRequestException('Supply a refund reason');
    return refundResponse(
      await this.refunds.request(
        actorId(request),
        reference,
        input.data.reason,
      ),
    );
  }

  @Get('refunds/:id')
  async get(
    @Req() request: ActorRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return refundResponse(await this.refunds.get(actorId(request), id));
  }

  @Get('support/refunds')
  async pending(@Req() request: ActorRequest) {
    return (await this.refunds.pending(actorId(request))).map(refundResponse);
  }

  @Patch('support/refunds/:id/decision')
  async decide(
    @Req() request: ActorRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const input = decisionSchema.safeParse(body);
    if (!input.success)
      throw new BadRequestException('Supply approve or reject and a reason');
    return refundResponse(
      await this.refunds.decide(
        actorId(request),
        id,
        input.data.decision === 'approve' ? 'Approved' : 'Rejected',
        input.data.reason,
      ),
    );
  }
}
