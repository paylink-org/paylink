export type BuiltInRole = 'customer' | 'agent' | 'support' | 'admin';
export type VerificationLevel = 'Basic' | 'Verified';

export interface AccountDetails {
  id: string;
  role: string;
  name: string;
  phone: string;
  email: string | null;
  verificationLevel: VerificationLevel;
  blocked: boolean;
  blockedUntil: Date | null;
  walletId: string | null;
}

export interface AccountActor {
  id: string;
  role: string;
  permissions: string[];
}

export interface RegistrationDetails {
  name: string;
  phone: string;
  email: string | null;
}

export interface CustomerStatus {
  customerId: string;
  verificationLevel: 'basic' | 'verified';
  blocked: boolean;
  blockedUntil: Date | null;
}

export function normalizePhone(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let phone = value.trim().replace(/[\s()-]/g, '');
  if (/^01[0125]\d{8}$/.test(phone)) phone = '+20' + phone.slice(1);
  else if (phone.startsWith('00')) phone = '+' + phone.slice(2);
  else if (!phone.startsWith('+')) phone = '+' + phone;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : undefined;
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
