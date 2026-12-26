import type { Pool, PoolClient } from 'pg';
import type { Db, QueryResult, Tx } from '@app/shared-types';

function wrapClient(client: Pick<PoolClient, 'query'>): Tx {
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches shared Tx contract boundary
    async query<T = any>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>> {
      const res = await client.query(sql, params ? [...params] : undefined);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    },
  };
}

export class SecurityPgDb implements Db {
  constructor(private readonly pool: Pool) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches shared Db contract boundary
  async query<T = any>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params ? [...params] : undefined);
    return {
      rows: res.rows as T[],
      rowCount: res.rowCount ?? res.rows.length,
    };
  }

  async withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(wrapClient(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
