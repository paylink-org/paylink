import { loadFeeConfiguration } from '../modules/fees-commissions/fee-config.js';

export function validateEnvironment(input: Record<string, unknown>) {
  function port(name: string, fallback: number): number {
    const value = input[name] ?? fallback;
    if (!/^\d+$/.test(String(value))) {
      throw new Error(`${name} must be an integer between 1 and 65535`);
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(`${name} must be an integer between 1 and 65535`);
    }
    return parsed;
  }

  function required(name: string): string {
    const value = input[name];
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`${name} is required`);
    }
    return value;
  }

  function text(name: string, fallback: string): string {
    const value = input[name];
    return typeof value === 'string' && value.trim() ? value.trim() : fallback;
  }

  function url(name: string, fallback: string): string {
    const value = text(name, fallback).replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+/.test(value)) {
      throw new Error(`${name} must be an http(s) URL`);
    }
    return value;
  }

  function positiveInt(name: string, fallback: number): number {
    const value = input[name] ?? fallback;
    if (!/^\d+$/.test(String(value)) || Number(value) < 1) {
      throw new Error(`${name} must be a positive integer`);
    }
    return Number(value);
  }

  function percent(name: string, fallback: number): number {
    const value = input[name] ?? fallback;
    if (!/^\d+$/.test(String(value)) || Number(value) > 100) {
      throw new Error(`${name} must be an integer between 0 and 100`);
    }
    return Number(value);
  }

  const electroCoVersion = text('ELECTROCO_API_VERSION', 'v1');
  if (!['v1', 'v2'].includes(electroCoVersion)) {
    throw new Error('ELECTROCO_API_VERSION must be v1 or v2');
  }

  const supportAuthMode = text('SUPPORT_AUTH_MODE', 'verified');
  if (!['verified','disabled', 'header'].includes(supportAuthMode)) {
    throw new Error('SUPPORT_AUTH_MODE must be verified, disabled or header');
  }

  const nodeEnv = input.NODE_ENV ?? 'development';
  if (!['development', 'test', 'production'].includes(String(nodeEnv))) {
    throw new Error('NODE_ENV must be development, test, or production');
  }

  const catalogAuthMode = String(input.CATALOG_AUTH_MODE ?? 'verified');
  if (!['verified','disabled', 'header'].includes(catalogAuthMode)) {
    throw new Error('CATALOG_AUTH_MODE must be verified, disabled or header');
  }
  // Catalog writes stay disabled until a verified identity provider is
  // bound. Header mode is a dev/test harness stub and must never run in
  // production, where anyone could claim the admin role by header.
  if (catalogAuthMode === 'header' && String(nodeEnv) === 'production') {
    throw new Error(
      'CATALOG_AUTH_MODE=header is not allowed in production; bind a verified identity provider',
    );
  }

  const interval = String(input.NOTIFICATION_RETRY_INTERVAL_MS ?? 60000);
  if (
    !/^\d+$/.test(interval) ||
    Number(interval) < 1 ||
    Number(interval) > 2147483647
  ) {
    throw new Error(
      'NOTIFICATION_RETRY_INTERVAL_MS must be a positive 32-bit integer',
    );
  }
  // Support routes stay disabled until a verified identity provider is
  // bound. Header mode is a dev/test harness stub and must never run in
  // production, where anyone could claim the support role by header.
  if (supportAuthMode === 'header' && String(nodeEnv) === 'production') {
    throw new Error(
      'SUPPORT_AUTH_MODE=header is not allowed in production; bind a verified identity provider',
    );
  }

  // TopUpNet callbacks settle/refund payments, so they must be
  // HMAC-authenticated. A known dev secret is only acceptable locally.
  const topUpNetCallbackSecret = text(
    'TOPUPNET_CALLBACK_SECRET',
    'topupnet-dev-secret',
  );
  if (
    String(nodeEnv) === 'production' &&
    topUpNetCallbackSecret === 'topupnet-dev-secret'
  ) {
    throw new Error(
      'TOPUPNET_CALLBACK_SECRET must be set to a real secret in production',
    );
  }

  return {
    FEE_CONFIGURATION: loadFeeConfiguration(input),
    NOTIFICATION_RETRY_INTERVAL_MS: Number(interval),
    NODE_ENV: String(nodeEnv),
    CATALOG_AUTH_MODE: catalogAuthMode as 'verified'|'disabled' | 'header',
    PORT: port('PORT', 3000),
    DB_HOST: required('DB_HOST'),
    DB_PORT: port('DB_PORT', 5432),
    DB_NAME: required('DB_NAME'),
    DB_USER: required('DB_USER'),
    DB_PASSWORD: required('DB_PASSWORD'),
    BILLER_TIMEOUT_MS: positiveInt('BILLER_TIMEOUT_MS', 10000),
    IDEMPOTENCY_TTL_MS: positiveInt('IDEMPOTENCY_TTL_MS', 86_400_000),
    UNKNOWN_REQUERY_POLL_MS: positiveInt('UNKNOWN_REQUERY_POLL_MS', 30_000),
    AGENT_COMMISSION_PERCENT: percent('AGENT_COMMISSION_PERCENT', 40),
    ELECTROCO_URL: url('ELECTROCO_URL', 'http://localhost:4101'),
    ELECTROCO_API_VERSION: electroCoVersion as 'v1' | 'v2',
    ELECTROCO_SIGNING_SECRET: text(
      'ELECTROCO_SIGNING_SECRET',
      'electroco-dev-secret',
    ),
    AQUACO_URL: url('AQUACO_URL', 'http://localhost:4102'),
    TOPUPNET_URL: url('TOPUPNET_URL', 'http://localhost:4103'),
    TOPUPNET_CALLBACK_URL: url(
      'TOPUPNET_CALLBACK_URL',
      'http://localhost:3000/callbacks/topupnet',
    ),
    TOPUPNET_CALLBACK_SECRET: topUpNetCallbackSecret,
    SUPPORT_AUTH_MODE: supportAuthMode as 'verified'|'disabled' | 'header',
  };
}

export type Environment = ReturnType<typeof validateEnvironment>;
