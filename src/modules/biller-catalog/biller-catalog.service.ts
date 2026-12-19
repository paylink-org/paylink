import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AUDIT_LOG, type AuditLog } from '../audit/domain/audit-log.js';
import {
  BILLER_REPOSITORY,
  type Actor,
  type Biller,
  type BillerChanges,
  type BillerRepository,
  type NewBiller,
} from './domain/biller.js';

const AMOUNT_LIMITS_ERROR =
  'minimum amount must be positive and not above maximum';

@Injectable()
export class BillerCatalogService {
  constructor(
    @Inject(BILLER_REPOSITORY) private readonly billers: BillerRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
  ) {}

  async create(actor: Actor, input: NewBiller, reason?: string) {
    this.requireCatalogWriter(actor);
    this.validate(input);
    if (await this.billers.findByCode(input.code)) {
      throw new ConflictException(`biller code ${input.code} already exists`);
    }
    const biller: Biller = { ...input, id: randomUUID(), status: 'active' };
    await this.applyAudited(biller, undefined, () =>
      this.record(actor, 'BILLER_CREATED', biller.id, reason, undefined, biller),
    );
    return biller;
  }

  async update(
    actor: Actor,
    id: string,
    changes: BillerChanges,
    reason?: string,
  ) {
    this.requireCatalogWriter(actor);
    const old = await this.get(id);
    const updated: Biller = { ...old, ...changes };
    this.validate(updated);
    const clash = await this.billers.findByCode(updated.code);
    if (clash && clash.id !== id) {
      throw new ConflictException(`biller code ${updated.code} already exists`);
    }
    await this.applyAudited(updated, old, () =>
      this.record(actor, 'BILLER_UPDATED', id, reason, old, updated),
    );
    return updated;
  }

  async disable(actor: Actor, id: string, reason?: string) {
    return this.setStatus(actor, id, 'disabled', 'BILLER_DISABLED', reason);
  }

  async enable(actor: Actor, id: string, reason?: string) {
    return this.setStatus(actor, id, 'active', 'BILLER_ENABLED', reason);
  }

  /** Any-status lookup for the payment flow (FR-6): a disabled biller
   * must be found as disabled, not treated as unknown/absent. */
  async findByCode(code: string): Promise<Biller | null> {
    const wanted = code.trim().toLowerCase();
    return (
      (await this.billers.findAll()).find(
        (b) => b.code.toLowerCase() === wanted,
      ) ?? null
    );
  }

  async isEmpty(): Promise<boolean> {
    return (await this.billers.findAll()).length === 0;
  }

  async listActive(): Promise<Biller[]> {
    return (await this.billers.findAll()).filter((b) => b.status === 'active');
  }

  async listAll(actor: Actor): Promise<Biller[]> {
    this.requireCatalogWriter(actor);
    return this.billers.findAll();
  }

  /** For payment flow: disabled billers reject new payments. */
  async assertPayable(id: string): Promise<Biller> {
    const biller = await this.get(id);
    if (biller.status !== 'active') {
      throw new ConflictException(`biller ${biller.code} is disabled`);
    }
    return biller;
  }

  private async setStatus(
    actor: Actor,
    id: string,
    status: Biller['status'],
    action: string,
    reason?: string,
  ) {
    this.requireCatalogWriter(actor);
    const old = await this.get(id);
    const updated: Biller = { ...old, status };
    await this.applyAudited(updated, old, () =>
      this.record(actor, action, id, reason, old, updated),
    );
    return updated;
  }

  private async get(id: string): Promise<Biller> {
    const biller = await this.billers.findById(id);
    if (!biller) throw new NotFoundException(`biller ${id} not found`);
    return biller;
  }

  /** Admin and support may manage the catalog; nobody else. */
  private requireCatalogWriter(actor: Actor) {
    if (actor.role !== 'admin' && actor.role !== 'support') {
      throw new ForbiddenException('admin or support access required');
    }
  }

  private validate(b: NewBiller) {
    if (!b.code.trim() || !b.name.trim() || !b.serviceType.trim()) {
      throw new BadRequestException('code, name and serviceType are required');
    }
    if (b.minAmountMinor <= 0n || b.minAmountMinor > b.maxAmountMinor) {
      throw new BadRequestException(AMOUNT_LIMITS_ERROR);
    }
  }

  /**
   * Publish a catalog change only together with its audit record. If the
   * audit append rejects, roll the change back — delete a just-created
   * biller, restore the previous snapshot for update/status — and rethrow,
   * so a failed audit never leaves a published change behind.
   */
  private async applyAudited(
    next: Biller,
    previous: Biller | undefined,
    audit: () => Promise<unknown>,
  ): Promise<void> {
    await this.billers.save(next);
    let auditError: unknown;
    try {
      await audit();
    } catch (error) {
      auditError = error;
    }
    if (auditError !== undefined) {
      try {
        if (previous) await this.billers.save(previous);
        else await this.billers.delete(next.id);
      } catch (rollbackError) {
        throw new AggregateError(
          [auditError, rollbackError],
          'audit append failed and catalog rollback also failed',
          { cause: rollbackError },
        );
      }
      throw auditError;
    }
  }

  private record(
    actor: Actor,
    action: string,
    id: string,
    reason: string | undefined,
    oldValue: unknown,
    newValue: unknown,
  ) {
    return this.audit.append({
      actorId: actor.id,
      action,
      entityType: 'biller',
      entityId: id,
      reason,
      oldValue,
      newValue,
    });
  }
}
