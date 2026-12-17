import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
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

// The authentication guard (owned by the team) must set request.user.
function actorOf(req: { user?: Actor }): Actor {
  if (!req.user) throw new UnauthorizedException();
  return req.user;
}

@Controller()
export class BillerCatalogController {
  constructor(private readonly catalog: BillerCatalogService) {}

  @Get('billers')
  async list() {
    return (await this.catalog.listActive()).map(view);
  }

  @Get('admin/billers')
  async listAll(@Req() req: { user?: Actor }) {
    return (await this.catalog.listAll(actorOf(req))).map(view);
  }

  @Post('admin/billers')
  async create(@Req() req: { user?: Actor }, @Body() dto: BillerDto) {
    const { reason, ...rest } = dto;
    return view(
      await this.catalog.create(
        actorOf(req),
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
    @Req() req: { user?: Actor },
    @Param('id') id: string,
    @Body() dto: Partial<BillerDto>,
  ) {
    const { reason, minAmountMinor, maxAmountMinor, ...rest } = dto;
    return view(
      await this.catalog.update(
        actorOf(req),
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
    @Req() req: { user?: Actor },
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return view(await this.catalog.disable(actorOf(req), id, body?.reason));
  }

  @Post('admin/billers/:id/enable')
  async enable(
    @Req() req: { user?: Actor },
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return view(await this.catalog.enable(actorOf(req), id, body?.reason));
  }
}
