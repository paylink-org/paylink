import { calendarDate, loadFeeConfiguration } from './fee-config.js';
import type { RuntimeRuleName, RuntimeRules } from './domain/runtime-rules.js';

function fields(value: unknown, names: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== names.length ||
    !names.every((name) => Object.hasOwn(value, name))
  ) {
    throw new Error(`Expected fields: ${names.join(', ')}`);
  }
  return value as Record<string, unknown>;
}

function integer(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new Error(`${name} must be a non-negative integer string`);
  }
  return BigInt(value).toString();
}

function rate(value: unknown, name: string): string {
  const result = integer(value, name);
  if (BigInt(result) > 10000n) {
    throw new Error(`${name} must not exceed 10000 basis points`);
  }
  return result;
}

export function parseRuntimeRule(
  name: RuntimeRuleName,
  value: unknown,
): RuntimeRules[RuntimeRuleName] {
  switch (name) {
    case 'fixed': {
      const input = fields(value, ['amountMinor']);
      return { amountMinor: integer(input.amountMinor, 'amountMinor') };
    }
    case 'mobile': {
      const input = fields(value, ['rateBasisPoints', 'minimumMinor']);
      return {
        rateBasisPoints: rate(input.rateBasisPoints, 'rateBasisPoints'),
        minimumMinor: integer(input.minimumMinor, 'minimumMinor'),
      };
    }
    case 'internet': {
      const input = fields(value, [
        'thresholdMinor',
        'lowerFeeMinor',
        'upperFeeMinor',
      ]);
      return {
        thresholdMinor: integer(input.thresholdMinor, 'thresholdMinor'),
        lowerFeeMinor: integer(input.lowerFeeMinor, 'lowerFeeMinor'),
        upperFeeMinor: integer(input.upperFeeMinor, 'upperFeeMinor'),
      };
    }
    case 'promotion': {
      if (value === null) return null;
      const input = fields(value, ['billerCode', 'startsOn', 'endsOn']);
      if (typeof input.billerCode !== 'string' || !input.billerCode.trim()) {
        throw new Error('billerCode is required');
      }
      const startsOn = calendarDate(input.startsOn, 'startsOn');
      const endsOn = calendarDate(input.endsOn, 'endsOn');
      if (startsOn > endsOn)
        throw new Error('Promotion start must precede or equal its end');
      return { billerCode: input.billerCode.trim(), startsOn, endsOn };
    }
    case 'commission': {
      const input = fields(value, ['rateBasisPoints']);
      return {
        rateBasisPoints: rate(input.rateBasisPoints, 'rateBasisPoints'),
      };
    }
    case 'limits': {
      const input = fields(value, [
        'minAmountMinor',
        'maxAmountMinor',
        'dailyLimitBasicMinor',
        'dailyLimitVerifiedMinor',
      ]);
      const result = {
        minAmountMinor: integer(input.minAmountMinor, 'minAmountMinor'),
        maxAmountMinor: integer(input.maxAmountMinor, 'maxAmountMinor'),
        dailyLimitBasicMinor: integer(
          input.dailyLimitBasicMinor,
          'dailyLimitBasicMinor',
        ),
        dailyLimitVerifiedMinor: integer(
          input.dailyLimitVerifiedMinor,
          'dailyLimitVerifiedMinor',
        ),
      };
      if (
        BigInt(result.minAmountMinor) <= 0n ||
        BigInt(result.minAmountMinor) > BigInt(result.maxAmountMinor)
      ) {
        throw new Error(
          'Single-payment minimum must be positive and no greater than the maximum',
        );
      }
      if (
        BigInt(result.dailyLimitBasicMinor) <= 0n ||
        BigInt(result.dailyLimitBasicMinor) >
          BigInt(result.dailyLimitVerifiedMinor)
      ) {
        throw new Error(
          'Basic daily limit must be positive and no greater than the Verified limit',
        );
      }
      return result;
    }
  }
}

/** Environment overrides apply only when the migration first seeds the rules. */
export function loadRuntimeRules(
  env: Record<string, unknown> = process.env,
): RuntimeRules {
  const setting = (name: string, fallback: string) =>
    env[name] === undefined || env[name] === ''
      ? fallback
      : integer(env[name], name);
  const config = loadFeeConfiguration(env);
  const fixed = config.rules.electricity;
  const mobile = config.rules['mobile-top-up'];
  const internet = config.rules.internet;
  if (
    fixed.kind !== 'fixed' ||
    mobile.kind !== 'percentage' ||
    internet.kind !== 'tiered'
  ) {
    throw new Error('Unexpected fee rule configuration');
  }
  const rules: RuntimeRules = {
    fixed: { amountMinor: fixed.amountMinor.toString() },
    mobile: {
      rateBasisPoints: mobile.rateBasisPoints.toString(),
      minimumMinor: mobile.minimumMinor.toString(),
    },
    internet: {
      thresholdMinor: internet.thresholdMinor.toString(),
      lowerFeeMinor: internet.lowerFeeMinor.toString(),
      upperFeeMinor: internet.upperFeeMinor.toString(),
    },
    promotion: config.promotion,
    commission: {
      rateBasisPoints: config.commissionRateBasisPoints.toString(),
    },
    limits: {
      minAmountMinor: setting('FRAUD_MIN_AMOUNT_MINOR', '500'),
      maxAmountMinor: setting('FRAUD_MAX_AMOUNT_MINOR', '1000000'),
      dailyLimitBasicMinor: setting('FRAUD_DAILY_LIMIT_BASIC_MINOR', '500000'),
      dailyLimitVerifiedMinor: setting(
        'FRAUD_DAILY_LIMIT_VERIFIED_MINOR',
        '3000000',
      ),
    },
  };
  for (const name of Object.keys(rules) as RuntimeRuleName[]) {
    parseRuntimeRule(name, rules[name]);
  }
  return rules;
}
