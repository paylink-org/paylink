import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type {
  AccountActor,
  AccountDetails,
  BuiltInRole,
  RegistrationDetails,
} from '../domain/account.js';

@Injectable()
export class PostgresAccounts {
  async markVerified(tx: EntityManager, customerId: string): Promise<void> {
    await tx.query(
      "UPDATE accounts SET verification_level='Verified' WHERE id=$1",
      [customerId],
    );
  }

  async setBlocked(
    tx: EntityManager,
    customerId: string,
    blocked: boolean,
  ): Promise<void> {
    await tx.query(
      'UPDATE accounts SET blocked=$2, blocked_until=NULL WHERE id=$1',
      [customerId, blocked],
    );
  }

  async create(
    tx: EntityManager,
    role: BuiltInRole,
    details: RegistrationDetails,
    tokenHash: string,
  ): Promise<AccountDetails | undefined> {
    const [account] = await tx.query<{ id: string }[]>(
      `INSERT INTO accounts (role_id, name, phone, email, access_token_hash)
       SELECT id,$2,$3,$4,$5 FROM roles WHERE name=$1
       ON CONFLICT (phone) DO NOTHING RETURNING id`,
      [role, details.name, details.phone, details.email, tokenHash],
    );
    if (!account) return undefined;

    if (role === 'customer' || role === 'agent') {
      const [ledger] = await tx.query<{ id: string }[]>(
        "INSERT INTO ledger_accounts (type) VALUES ('Wallet') RETURNING id",
      );
      await tx.query(
        'INSERT INTO wallets (account_id, ledger_account_id) VALUES ($1,$2)',
        [account.id, ledger.id],
      );
    }
    return this.find(tx, account.id);
  }

  async find(
    tx: EntityManager,
    accountId: string,
  ): Promise<AccountDetails | undefined> {
    const [account] = await tx.query<AccountDetails[]>(
      `SELECT a.id, r.name AS role, a.name, a.phone, a.email,
              a.verification_level AS "verificationLevel", a.blocked,
              a.blocked_until AS "blockedUntil", w.id AS "walletId"
       FROM accounts a JOIN roles r ON r.id=a.role_id
       LEFT JOIN wallets w ON w.account_id=a.id WHERE a.id=$1`,
      [accountId],
    );
    return account;
  }

  async actor(
    tx: EntityManager,
    accountId: string,
  ): Promise<AccountActor | undefined> {
    const [actor] = await tx.query<AccountActor[]>(
      `SELECT a.id, r.name AS role,
              ARRAY(SELECT permission_code FROM role_permissions WHERE role_id=r.id) AS permissions
       FROM accounts a JOIN roles r ON r.id=a.role_id WHERE a.id=$1`,
      [accountId],
    );
    return actor;
  }

  async actorByToken(
    tx: EntityManager,
    tokenHash: string,
  ): Promise<AccountActor | undefined> {
    const [actor] = await tx.query<AccountActor[]>(
      `SELECT a.id, r.name AS role,
              ARRAY(SELECT permission_code FROM role_permissions WHERE role_id=r.id) AS permissions
       FROM accounts a JOIN roles r ON r.id=a.role_id WHERE a.access_token_hash=$1`,
      [tokenHash],
    );
    return actor;
  }
}
