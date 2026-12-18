import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { AccountActor } from '../accounts-wallet/domain/account.js';
import { AUDIT_LOG, type AuditLog } from '../audit/domain/audit-log.js';
import {
  feeConfiguration,
  paymentLimits,
  type RuntimeRuleName,
  type RuntimeRules,
} from './domain/runtime-rules.js';
import { parseRuntimeRule } from './runtime-rule-config.js';

function requireAdmin(actor: AccountActor) {
  if (actor.role !== 'admin' || !actor.permissions.includes('rules.manage')) {
    throw new ForbiddenException('Only an admin can manage runtime rules');
  }
}

@Injectable()
export class RuntimeRulesService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
  ) {}

  private async snapshot(
    tx: EntityManager,
    lock = false,
  ): Promise<RuntimeRules> {
    const [row] = await tx.query<{ rules: RuntimeRules }[]>(
      'SELECT rules FROM runtime_rules WHERE singleton=true' +
        (lock ? ' FOR UPDATE' : ''),
    );
    if (!row) throw new Error('Runtime rules are missing; run migrations');
    return row.rules;
  }

  async read(tx = this.db.manager) {
    return feeConfiguration(await this.snapshot(tx));
  }

  async readLimits(tx = this.db.manager) {
    return paymentLimits(await this.snapshot(tx));
  }

  list(actor: AccountActor): Promise<RuntimeRules> {
    requireAdmin(actor);
    return this.snapshot(this.db.manager);
  }

  async update(actor: AccountActor, rule: string, input: unknown) {
    requireAdmin(actor);
    return this.db.transaction('READ COMMITTED', async (tx) => {
      const previous = await this.snapshot(tx, true);
      if (!Object.hasOwn(previous, rule)) {
        throw new NotFoundException('Unknown runtime rule');
      }
      const name = rule as RuntimeRuleName;
      let value: RuntimeRules[RuntimeRuleName];
      try {
        value = parseRuntimeRule(name, input);
      } catch (error) {
        throw new BadRequestException((error as Error).message);
      }
      const next = { ...previous, [name]: value };
      await tx.query(
        'UPDATE runtime_rules SET rules=$1::jsonb WHERE singleton=true',
        [JSON.stringify(next)],
      );
      await this.audit.append(
        {
          actorId: actor.id,
          action: 'UpdateRuntimeRule',
          entityType: 'runtime_rule',
          entityId: rule,
          reason: 'Admin updated runtime rule',
          oldValue: previous[name],
          newValue: value,
        },
        tx,
      );
      return { rule: name, value };
    });
  }
}
