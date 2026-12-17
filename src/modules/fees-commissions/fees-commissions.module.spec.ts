import { Inject, Injectable, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { validateEnvironment } from '../../config/environment.js';
import { FeeCalculator } from './domain/fee-calculator.js';
import { loadFeeConfiguration } from './fee-config.js';
import { FeesCommissionsModule } from './fees-commissions.module.js';

@Injectable()
class FeeConsumer {
  constructor(@Inject(FeeCalculator) readonly calculator: FeeCalculator) {}
}

@Module({
  imports: [FeesCommissionsModule],
  providers: [FeeConsumer],
})
class ConsumerModule {}

it('exports the calculator to another module and reads the current configuration', async () => {
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        validate: () =>
          validateEnvironment({
            DB_HOST: 'localhost',
            DB_NAME: 'paylink_test',
            DB_USER: 'paylink',
            DB_PASSWORD: 'test-only',
            FEE_FIXED_MINOR: '275',
          }),
      }),
      ConsumerModule,
    ],
  }).compile();

  try {
    const calculator = module.get(FeeConsumer).calculator;
    const request = {
      amountMinor: 35000n,
      ruleKey: 'electricity',
      billerCode: 'ELECTROCO',
    };
    const original = await calculator.calculateFee(request);
    expect(original).toEqual({
      amountMinor: 35000n,
      feeMinor: 275n,
      totalMinor: 35275n,
    });

    module
      .get(ConfigService)
      .set(
        'FEE_CONFIGURATION',
        loadFeeConfiguration({ FEE_FIXED_MINOR: '325' }),
      );
    expect(await calculator.calculateFee(request)).toEqual({
      amountMinor: 35000n,
      feeMinor: 325n,
      totalMinor: 35325n,
    });
    expect(original.feeMinor).toBe(275n);
  } finally {
    await module.close();
  }
});
