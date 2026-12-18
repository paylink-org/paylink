import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  ACTOR_IDENTITY,
  DisabledActorIdentity,
  type ActorIdentity,
} from '../../common/actor-identity.js';
import { BillerCatalogService } from './biller-catalog.service.js';
import type { Actor, Biller } from './domain/biller.js';

interface BillerDto {
  code: string;
  name: string;
  serviceType: string;
  inputFields: Biller['inputFields'];
  minAmountMinor: string | number;
  maxAmountMinor: string | number;
  reason?: string;
}

// Amounts are serialised as strings: JSON cannot carry bigint.
function view(b: Biller) {
  return {
    ...b,
    minAmountMinor: b.minAmountMinor.toString(),
    maxAmountMinor: b.maxAmountMinor.toString(),
  };
}

interface IdentityHeaders { actorId: string|undefined; role: string|undefined; authorization?: string|undefined }

const billerSchema = {
  type: 'object',
  properties: {
    code: { type: 'string', example: 'ELECTROCO' },
    name: { type: 'string' },
    serviceType: { type: 'string' },
    inputFields: { type: 'array', items: { type: 'object' } },
    minAmountMinor: { type: 'string', example: '100' },
    maxAmountMinor: { type: 'string', example: '500000' },
    reason: { type: 'string' },
  },
};

const reasonSchema = {
  type: 'object',
  properties: { reason: { type: 'string' } },
};

@ApiTags('Billers')
@Controller()
export class BillerCatalogController {
  constructor(
    private readonly catalog: BillerCatalogService,
    // Default fails closed if wiring is forgotten: header-only requests
    // are denied until a verified identity provider is bound.
    @Inject(ACTOR_IDENTITY)
    private readonly identity: ActorIdentity = new DisabledActorIdentity(),
  ) {}

  private actorOf(headers: IdentityHeaders): Promise<Actor> {
    return this.identity.authenticate(headers);
  }

  @Get('billers')
  @ApiOperation({ summary: 'List active billers' })
  @ApiResponse({ status: 200, description: 'Active billers' })
  async list() {
    return (await this.catalog.listActive()).map(view);
  }

  @Get('admin/billers')
  @ApiOperation({ summary: 'Admin: list all billers' })
  @ApiHeader({ name: 'x-actor-id', required: true })
  @ApiHeader({ name: 'x-role', required: true, description: 'admin' })
  @ApiResponse({ status: 200, description: 'All billers' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  async listAll(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Headers('authorization') authorization?: string,
  ) {
    return (await this.catalog.listAll(await this.actorOf({ actorId, role, authorization }))).map(
      view,
    );
  }

  @Post('admin/billers')
  @ApiOperation({ summary: 'Admin: create a biller' })
  @ApiHeader({ name: 'x-actor-id', required: true })
  @ApiHeader({ name: 'x-role', required: true, description: 'admin' })
  @ApiBody({ schema: billerSchema })
  @ApiResponse({ status: 201, description: 'Biller created' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  async create(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Body() dto: BillerDto,
    @Headers('authorization') authorization?: string,
  ) {
    const { reason, ...rest } = dto;
    return view(
      await this.catalog.create(
        await this.actorOf({ actorId, role, authorization }),
        {
          ...rest,
          minAmountMinor: BigInt(rest.minAmountMinor),
          maxAmountMinor: BigInt(rest.maxAmountMinor),
        },
        reason,
      ),
    );
  }

  @Patch('admin/billers/:id')
  @ApiOperation({ summary: 'Admin: update a biller' })
  @ApiHeader({ name: 'x-actor-id', required: true })
  @ApiHeader({ name: 'x-role', required: true, description: 'admin' })
  @ApiParam({ name: 'id' })
  @ApiBody({ schema: billerSchema })
  @ApiResponse({ status: 200, description: 'Biller updated' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  async update(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Param('id') id: string,
    @Body() dto: Partial<BillerDto>,
    @Headers('authorization') authorization?: string,
  ) {
    const { reason, minAmountMinor, maxAmountMinor, ...rest } = dto;
    return view(
      await this.catalog.update(
        await this.actorOf({ actorId, role, authorization }),
        id,
        {
          ...rest,
          ...(minAmountMinor !== undefined && {
            minAmountMinor: BigInt(minAmountMinor),
          }),
          ...(maxAmountMinor !== undefined && {
            maxAmountMinor: BigInt(maxAmountMinor),
          }),
        },
        reason,
      ),
    );
  }

  @Post('admin/billers/:id/disable')
  @ApiOperation({ summary: 'Admin: disable a biller' })
  @ApiHeader({ name: 'x-actor-id', required: true })
  @ApiHeader({ name: 'x-role', required: true, description: 'admin' })
  @ApiParam({ name: 'id' })
  @ApiBody({ schema: reasonSchema })
  @ApiResponse({ status: 201, description: 'Biller disabled' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  async disable(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @Headers('authorization') authorization?: string,
  ) {
    return view(
      await this.catalog.disable(
        await this.actorOf({ actorId, role, authorization }),
        id,
        body?.reason,
      ),
    );
  }

  @Post('admin/billers/:id/enable')
  @ApiOperation({ summary: 'Admin: enable a biller' })
  @ApiHeader({ name: 'x-actor-id', required: true })
  @ApiHeader({ name: 'x-role', required: true, description: 'admin' })
  @ApiParam({ name: 'id' })
  @ApiBody({ schema: reasonSchema })
  @ApiResponse({ status: 201, description: 'Biller enabled' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  async enable(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @Headers('authorization') authorization?: string,
  ) {
    return view(
      await this.catalog.enable(
        await this.actorOf({ actorId, role, authorization }),
        id,
        body?.reason,
      ),
    );
  }
}
