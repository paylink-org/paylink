import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type {
  Biller,
  BillerRepository,
  BillerStatus,
  InputField,
} from './domain/biller.js';

interface BillerRow {
  id: string;
  code: string;
  name: string;
  serviceType: string;
  inputFields: InputField[] | string;
  minAmountMinor: string;
  maxAmountMinor: string;
  status: BillerStatus;
}

const COLUMNS = `id, code, name, service_type AS "serviceType",
  input_fields AS "inputFields",
  min_amount_minor::text AS "minAmountMinor",
  max_amount_minor::text AS "maxAmountMinor", status`;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toBiller(row: BillerRow): Biller {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    serviceType: row.serviceType,
    inputFields:
      typeof row.inputFields === 'string'
        ? (JSON.parse(row.inputFields) as InputField[])
        : row.inputFields,
    minAmountMinor: BigInt(row.minAmountMinor),
    maxAmountMinor: BigInt(row.maxAmountMinor),
    status: row.status,
  };
}

/** Durable catalog: admin edits and seeded billers survive restarts. */
@Injectable()
export class PostgresBillerRepository implements BillerRepository {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async save(biller: Biller): Promise<void> {
    await this.db.query(
      `INSERT INTO billers
         (id, code, name, service_type, input_fields,
          min_amount_minor, max_amount_minor, status)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         code = EXCLUDED.code,
         name = EXCLUDED.name,
         service_type = EXCLUDED.service_type,
         input_fields = EXCLUDED.input_fields,
         min_amount_minor = EXCLUDED.min_amount_minor,
         max_amount_minor = EXCLUDED.max_amount_minor,
         status = EXCLUDED.status,
         updated_at = now()`,
      [
        biller.id,
        biller.code,
        biller.name,
        biller.serviceType,
        JSON.stringify(biller.inputFields),
        biller.minAmountMinor.toString(),
        biller.maxAmountMinor.toString(),
        biller.status,
      ],
    );
  }

  async delete(id: string): Promise<void> {
    if (!UUID.test(id)) return;
    await this.db.query(`DELETE FROM billers WHERE id = $1`, [id]);
  }

  async findById(id: string): Promise<Biller | undefined> {
    if (!UUID.test(id)) return undefined;
    const rows = await this.db.query<BillerRow[]>(
      `SELECT ${COLUMNS} FROM billers WHERE id = $1`,
      [id],
    );
    return rows[0] ? toBiller(rows[0]) : undefined;
  }

  async findByCode(code: string): Promise<Biller | undefined> {
    const rows = await this.db.query<BillerRow[]>(
      `SELECT ${COLUMNS} FROM billers WHERE code = $1`,
      [code],
    );
    return rows[0] ? toBiller(rows[0]) : undefined;
  }

  async findAll(): Promise<Biller[]> {
    const rows = await this.db.query<BillerRow[]>(
      `SELECT ${COLUMNS} FROM billers ORDER BY code`,
    );
    return rows.map(toBiller);
  }
}
