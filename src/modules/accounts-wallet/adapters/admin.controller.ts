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
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { RuntimeRulesService } from '../../fees-commissions/runtime-rules.service.js';
import { AccountsService } from '../application/accounts.service.js';
import { type ActorRequest, WalletActorGuard } from './wallet-actor.guard.js';

function actor(request: ActorRequest) {
  if (!request.walletActor) throw new UnauthorizedException();
  return request.walletActor;
}

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(WalletActorGuard)
export class AdminRulesController {
  constructor(
    private readonly rules: RuntimeRulesService,
    private readonly accounts: AccountsService,
  ) {}

  @Get('rules')
  @ApiOperation({ summary: 'Admin: list runtime fee and limit rules' })
  @ApiResponse({ status: 200, description: 'Rules and current values' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  list(@Req() request: ActorRequest) {
    return this.rules.list(actor(request));
  }

  @Patch('rules/:rule')
  @ApiOperation({ summary: 'Admin: change one runtime rule' })
  @ApiParam({ name: 'rule' })
  @ApiBody({
    schema: { type: 'object', required: ['value'], properties: { value: {} } },
  })
  @ApiResponse({ status: 200, description: 'Updated rule' })
  @ApiResponse({ status: 400, description: 'Supply a single value field' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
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
  @ApiOperation({ summary: 'Admin: upgrade a customer verification level' })
  @ApiParam({ name: 'id', description: 'Customer UUID' })
  @ApiBody({
    schema: { type: 'object', properties: { reason: { type: 'string' } } },
  })
  @ApiResponse({ status: 200, description: 'Customer upgraded' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  verify(
    @Req() request: ActorRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.accounts.upgradeVerification(id, actor(request).id, reason);
  }
}
