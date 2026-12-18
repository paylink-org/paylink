import { Inject, Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AUDIT_LOG } from '../audit/domain/audit-log.js';
import { FeeCalculator } from './domain/fee-calculator.js';
import { loadFeeConfiguration } from './fee-config.js';
import { FeesCommissionsModule } from './fees-commissions.module.js';
import { RuntimeRulesService } from './runtime-rules.service.js';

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
  const read = vi
    .fn()
    .mockResolvedValue(loadFeeConfiguration({ FEE_FIXED_MINOR: '275' }));
  const module = await Test.createTestingModule({
    imports: [ConsumerModule],
  })
    .overrideProvider(RuntimeRulesService)
    .useValue({ read })
    .overrideProvider(AUDIT_LOG)
    .useValue({})
    .compile();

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

    read.mockResolvedValue(loadFeeConfiguration({ FEE_FIXED_MINOR: '325' }));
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
