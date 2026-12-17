import { Inject, Injectable } from '@nestjs/common';
import type { BillerGateway } from '../domain/biller.gateway.js';
import { BillerNotConfiguredError } from './biller-errors.js';

export const BILLER_GATEWAYS = Symbol('BILLER_GATEWAYS');

@Injectable()
export class BillerGatewayFactory {
  private readonly gateways = new Map<string, BillerGateway>();

  constructor(@Inject(BILLER_GATEWAYS) gateways: BillerGateway[]) {
    for (const gateway of gateways) {
      this.gateways.set(gateway.billerCode.toUpperCase(), gateway);
    }
  }

  for(billerCode: string): BillerGateway {
    const gateway = this.gateways.get(billerCode.trim().toUpperCase());
    if (!gateway) {
      throw new BillerNotConfiguredError(billerCode, this.billerCodes());
    }
    return gateway;
  }

  billerCodes(): string[] {
    return [...this.gateways.keys()];
  }
}
