export type BillerStatus = 'active' | 'disabled';

export interface InputField {
  name: string;
  label: string;
  required: boolean;
}

export interface Biller {
  id: string;
  code: string;
  name: string;
  serviceType: string;
  inputFields: InputField[];
  minAmountMinor: bigint;
  maxAmountMinor: bigint;
  status: BillerStatus;
}

export type NewBiller = Omit<Biller, 'id' | 'status'>;
export type BillerChanges = Partial<Omit<Biller, 'id' | 'status'>>;

export interface Actor {
  id: string;
  role: 'admin' | 'customer' | 'support' | 'agent';
}

export interface BillerRepository {
  save(biller: Biller): Promise<void>;
  /** Remove a biller; used to roll back a create whose audit append failed. */
  delete(id: string): Promise<void>;
  findById(id: string): Promise<Biller | undefined>;
  findByCode(code: string): Promise<Biller | undefined>;
  findAll(): Promise<Biller[]>;
}

export const BILLER_REPOSITORY = Symbol('BILLER_REPOSITORY');
