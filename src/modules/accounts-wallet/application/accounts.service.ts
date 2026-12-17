import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { PostgresAccounts } from '../adapters/postgres-accounts.js';
import {
  isUuid,
  normalizePhone,
  type AccountActor,
  type AccountDetails,
  type BuiltInRole,
  type CustomerStatus,
  type RegistrationDetails,
} from '../domain/account.js';

export interface AccountRegistration {
  account: AccountDetails;
  accessToken: string;
}

function validateRegistration(input: unknown): RegistrationDetails {
  const body =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const phone = normalizePhone(body.phone);
  const errors: Record<string, string> = {};
  if (!name) errors.name = 'Name is required';
  if (!phone)
    errors.phone =
      'A valid Egyptian mobile or international phone number is required';
  let email: string | null = null;
  if (body.email !== undefined && body.email !== null && body.email !== '') {
    if (
      typeof body.email === 'string' &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())
    ) {
      email = body.email.trim();
    } else {
      errors.email = 'Email must be valid';
    }
  }
  if (!phone || Object.keys(errors).length) {
    throw new BadRequestException({
      message: 'Registration validation failed',
      errors,
    });
  }
  return { name, phone, email };
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function requirePermission(
  actor: AccountActor,
  permission: string,
): void {
  if (!actor.permissions.includes(permission)) {
    throw new ForbiddenException(
      'You do not have permission for this operation',
    );
  }
}

@Injectable()
export class AccountsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly accounts: PostgresAccounts,
  ) {}

  registerCustomer(input: unknown): Promise<AccountRegistration> {
    return this.createAccount('customer', input);
  }

  /** Trusted provisioning for course demo agents/staff; there is no public staff signup route. */
  provisionAccount(
    role: Exclude<BuiltInRole, 'customer'>,
    input: unknown,
  ): Promise<AccountRegistration> {
    return this.createAccount(role, input);
  }

  private async createAccount(
    role: BuiltInRole,
    input: unknown,
  ): Promise<AccountRegistration> {
    const details = validateRegistration(input);
    const accessToken = randomBytes(32).toString('base64url');
    const account = await this.db.transaction((tx) =>
      this.accounts.create(tx, role, details, hashToken(accessToken)),
    );
    if (!account)
      throw new ConflictException('Phone number is already registered');
    return { account, accessToken };
  }

  async authenticate(token: string): Promise<AccountActor> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException();
    const actor = await this.accounts.actorByToken(
      this.db.manager,
      hashToken(token),
    );
    if (!actor) throw new UnauthorizedException();
    return actor;
  }

  async requireActor(
    accountId: string,
    tx = this.db.manager,
  ): Promise<AccountActor> {
    if (!isUuid(accountId)) throw new UnauthorizedException();
    const actor = await this.accounts.actor(tx, accountId);
    if (!actor) throw new UnauthorizedException();
    return actor;
  }

  async getAccount(
    accountId: string,
    tx = this.db.manager,
  ): Promise<AccountDetails> {
    if (!isUuid(accountId)) throw new NotFoundException('Account not found');
    const account = await this.accounts.find(tx, accountId);
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }

  async customerStatus(
    customerId: string,
    now = new Date(),
    tx?: EntityManager,
  ): Promise<CustomerStatus> {
    const account = await this.getAccount(customerId, tx);
    if (account.role !== 'customer')
      throw new NotFoundException('Customer not found');
    return {
      customerId,
      verificationLevel:
        account.verificationLevel === 'Verified' ? 'verified' : 'basic',
      blocked:
        account.blocked ||
        (account.blockedUntil !== null && account.blockedUntil > now),
      blockedUntil: account.blockedUntil,
    };
  }
}
