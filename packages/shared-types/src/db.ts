/**
 * Database and clock abstractions shared across repositories and services.
 *
 * IMPORTANT (node-postgres / pg):
 * PostgreSQL `numeric` columns (such as `numeric(16,0)` for VND prices or `numeric` for areas)
 * are returned by `pg` as `string`. Repositories MUST explicitly convert numeric columns to
 * `number` before returning domain objects (VND amounts are safe JS integers < 2^53).
 */

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Tx {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- DB driver boundary matching shared contract
  query<T = any>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>>;
}

export interface Db extends Tx {
  withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export interface Clock {
  now(): Date;
}
