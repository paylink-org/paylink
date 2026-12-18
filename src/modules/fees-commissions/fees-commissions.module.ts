import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { FeeCalculator } from './domain/fee-calculator.js';
import {
  FEE_CONFIGURATION_READER,
  type FeeConfigurationReader,
} from './domain/fee-configuration.js';
import { RuntimeRulesService } from './runtime-rules.service.js';

@Module({
  imports: [AuditModule],
  providers: [
    RuntimeRulesService,
    {
      provide: FEE_CONFIGURATION_READER,
      useExisting: RuntimeRulesService,
    },
    {
      provide: FeeCalculator,
      inject: [FEE_CONFIGURATION_READER],
      useFactory: (configuration: FeeConfigurationReader) =>
        new FeeCalculator(configuration),
    },
  ],
  exports: [FeeCalculator, RuntimeRulesService],
})
export class FeesCommissionsModule {}
