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

interface IdentityHeaders {
  actorId: string | undefined;
  role: string | undefined;
}

@Controller()
export class BillerCatalogController {
  constructor(
    private readonly catalog: BillerCatalogService,
    // Default fails closed if wiring is forgotten: header-only requests
    // are denied until a verified identity provider is bound.
    @Inject(ACTOR_IDENTITY)
    private readonly identity: ActorIdentity = new DisabledActorIdentity(),
  ) {}

  private actorOf(headers: IdentityHeaders): Actor {
    return this.identity.authenticate(headers);
  }

  @Get('billers')
  async list() {
    return (await this.catalog.listActive()).map(view);
  }

  @Get('admin/billers')
  async listAll(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
  ) {
    return (await this.catalog.listAll(this.actorOf({ actorId, role }))).map(
      view,
    );
  }

  @Post('admin/billers')
  async create(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Body() dto: BillerDto,
  ) {
    const { reason, ...rest } = dto;
    return view(
      await this.catalog.create(
        this.actorOf({ actorId, role }),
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
  async update(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Param('id') id: string,
    @Body() dto: Partial<BillerDto>,
  ) {
    const { reason, minAmountMinor, maxAmountMinor, ...rest } = dto;
    return view(
      await this.catalog.update(
        this.actorOf({ actorId, role }),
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
  async disable(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return view(
      await this.catalog.disable(
        this.actorOf({ actorId, role }),
        id,
        body?.reason,
      ),
    );
  }

  @Post('admin/billers/:id/enable')
  async enable(
    @Headers('x-actor-id') actorId: string | undefined,
    @Headers('x-role') role: string | undefined,
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return view(
      await this.catalog.enable(
        this.actorOf({ actorId, role }),
        id,
        body?.reason,
      ),
    );
  }
}
