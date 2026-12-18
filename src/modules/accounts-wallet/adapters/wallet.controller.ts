import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ForbiddenException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { egpToMinor, minorToEgp } from '../../../common/money.js';
import { AccountsService } from '../application/accounts.service.js';
import { WalletService } from '../application/wallet.service.js';
import type { TopUpRequest, WalletBalance } from '../domain/wallet.js';
import { type ActorRequest, WalletActorGuard } from './wallet-actor.guard.js';

function actorId(request: ActorRequest): string {
  if (!request.walletActor) throw new UnauthorizedException();
  return request.walletActor.id;
}

function balanceView(balance: WalletBalance) {
  return {
    currency: 'EGP',
    available: minorToEgp(balance.availableMinor),
    held: minorToEgp(balance.heldMinor),
  };
}

function topUpDetails(
  body: unknown,
  walletId: string,
  actor: string,
): TopUpRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('A top-up request body is required');
  }
  const input = body as Record<string, unknown>;
  if (typeof input.amount !== 'string') {
    throw new BadRequestException('Amount must be an exact EGP decimal string');
  }
  let amountMinor: bigint;
  try {
    amountMinor = egpToMinor(input.amount);
  } catch {
    throw new BadRequestException('Amount must be an exact EGP decimal string');
  }
  if (amountMinor <= 0n) {
    throw new BadRequestException('Top-up amount must be greater than zero');
  }
  const reference = input.reference ?? randomUUID();
  if (typeof reference !== 'string')
    throw new BadRequestException('Reference must be a string');
  const base = { walletId, actorId: actor, amountMinor, reference };

  if (input.method === 'card') {
    // Simulated card outcomes mint balance without a real charge, so they
    // are a dev/test harness only: production must explicitly opt in until
    // a payment gateway verifies the charge.
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.ALLOW_SIMULATED_CARD_TOPUP !== 'true'
    ) {
      throw new ForbiddenException(
        'Simulated card top-up is disabled in production',
      );
    }
    const cardOutcome = input.cardOutcome ?? 'accepted';
    if (cardOutcome !== 'accepted' && cardOutcome !== 'declined') {
      throw new BadRequestException(
        'Card outcome must be accepted or declined',
      );
    }
    return { ...base, method: 'card', cardOutcome };
  }
  if (input.method === 'cash' && input.cardOutcome === undefined) {
    return { ...base, method: 'cash' };
  }
  throw new BadRequestException('Method must be card or cash');
}

@ApiTags('Accounts')
@Controller('customers')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Post()
  @ApiOperation({ summary: 'Register a customer and open a wallet' })
  @ApiBody({
    schema: { type: 'object', description: 'Customer registration details' },
  })
  @ApiResponse({
    status: 201,
    description: 'Customer, account and empty wallet',
  })
  @ApiResponse({ status: 400, description: 'Invalid registration data' })
  async register(@Body() input: unknown) {
    const registration = await this.accounts.registerCustomer(input);
    return {
      ...registration,
      wallet: {
        id: registration.account.walletId,
        ...balanceView({ availableMinor: 0n, heldMinor: 0n }),
      },
    };
  }
}

@ApiTags('Wallet')
@ApiBearerAuth()
@Controller('wallets')
@UseGuards(WalletActorGuard)
export class WalletController {
  constructor(private readonly wallets: WalletService) {}

  @Get(':id/balance')
  @ApiOperation({ summary: 'Available and held balance in EGP' })
  @ApiParam({ name: 'id', description: 'Wallet UUID' })
  @ApiResponse({ status: 200, description: 'Balance' })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  @ApiResponse({ status: 403, description: 'Not your wallet' })
  async balance(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: ActorRequest,
  ) {
    return balanceView(await this.wallets.getBalance(id, actorId(request)));
  }

  @Get(':id/ledger')
  @ApiOperation({ summary: 'Wallet ledger history' })
  @ApiParam({ name: 'id', description: 'Wallet UUID' })
  @ApiResponse({ status: 200, description: 'Ledger entries' })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  @ApiResponse({ status: 403, description: 'Not your wallet' })
  async history(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: ActorRequest,
  ) {
    const entries = await this.wallets.getHistory(id, actorId(request));
    return entries.map(({ amountMinor, ...entry }) => ({
      ...entry,
      amount: minorToEgp(amountMinor),
      currency: 'EGP',
    }));
  }

  @Post(':id/top-ups')
  @ApiOperation({ summary: 'Top up a wallet by card or cash' })
  @ApiParam({ name: 'id', description: 'Wallet UUID' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['amount', 'method'],
      properties: {
        amount: { type: 'string', example: '100.00' },
        method: { type: 'string', enum: ['card', 'cash'] },
        reference: { type: 'string' },
        cardOutcome: { type: 'string', enum: ['accepted', 'declined'] },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Top-up result and new balance' })
  @ApiResponse({ status: 400, description: 'Invalid amount or method' })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  @HttpCode(HttpStatus.OK)
  async topUp(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: ActorRequest,
    @Body() body: unknown,
  ) {
    const result = await this.wallets.topUp(
      topUpDetails(body, id, actorId(request)),
    );
    return { ...result, balance: balanceView(result.balance) };
  }
}
