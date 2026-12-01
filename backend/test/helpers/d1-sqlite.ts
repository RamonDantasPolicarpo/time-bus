import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type BindValue = string | number | null | Uint8Array;

class SqlitePreparedStatement {
  private values: BindValue[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly onWrite: () => void,
  ) {}

  bind(...values: BindValue[]): SqlitePreparedStatement {
    this.values = values;
    return this;
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.values) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName) return (row[colName] as T) ?? null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: true; meta: Record<string, unknown> }> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.values) as T[];
    return { results: rows, success: true, meta: {} };
  }

  async run(): Promise<{ results: never[]; success: true; meta: { changes: number } }> {
    const stmt = this.db.prepare(this.sql);
    const res = stmt.run(...this.values);
    this.onWrite();
    return { results: [], success: true, meta: { changes: Number(res.changes ?? 0) } };
  }
}

export class InMemoryD1Database {
  private readonly sqlite: DatabaseSync;
  public writeCount = 0;

  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
  }

  applyMigrationFile(relativePath: string): void {
    const fullPath = resolve(process.cwd(), relativePath);
    const sql = readFileSync(fullPath, 'utf-8');
    this.sqlite.exec(sql);
  }

  resetWriteCount(): void {
    this.writeCount = 0;
  }

  prepare(sql: string): D1PreparedStatement {
    return new SqlitePreparedStatement(this.sqlite, sql, () => {
      this.writeCount += 1;
    }) as unknown as D1PreparedStatement;
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.sqlite.exec('BEGIN');
    try {
      for (const stmt of statements) {
        results.push((await stmt.run()) as unknown as D1Result<T>);
      }
      this.sqlite.exec('COMMIT');
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
    return results;
  }

  async exec(sql: string): Promise<D1ExecResult> {
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}
