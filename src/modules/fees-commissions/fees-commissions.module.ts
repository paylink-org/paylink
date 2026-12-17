import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { FeeCalculator } from './domain/fee-calculator.js';
import {
  FEE_CONFIGURATION_READER,
  type FeeConfiguration,
  type FeeConfigurationReader,
} from './domain/fee-configuration.js';

@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: FEE_CONFIGURATION_READER,
      inject: [ConfigService],
      useFactory: (config: ConfigService): FeeConfigurationReader => ({
        read: () =>
          Promise.resolve(
            config.getOrThrow<FeeConfiguration>('FEE_CONFIGURATION'),
          ),
      }),
    },
    {
      provide: FeeCalculator,
      inject: [FEE_CONFIGURATION_READER],
      useFactory: (configuration: FeeConfigurationReader) =>
        new FeeCalculator(configuration),
    },
  ],
  exports: [FeeCalculator],
})
export class FeesCommissionsModule {}
