import type { DatabaseSync } from 'node:sqlite';
import { DatabaseError } from './types.js';

/**
 * 在 SQLite 交易內同步執行工作，失敗時自動回滾。
 * 使用 SAVEPOINT 亦能安全支援巢狀呼叫。
 */
let savepointCounter = 0;

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  savepointCounter += 1;
  const spName = `sp_weather_${savepointCounter}`;
  db.exec(`SAVEPOINT ${spName}`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${spName}`);
    return result;
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
      db.exec(`RELEASE SAVEPOINT ${spName}`);
    } catch {
      // ignore rollback cleanup errors so the original error surfaces
    }
    throw error;
  }
}

export function isSqliteUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const errWithCode = error as Error & { errcode?: number; errstr?: string; code?: string };
  if (errWithCode.errcode === 2067 || errWithCode.errcode === 1555) {
    return true;
  }
  return error.message.includes('UNIQUE constraint failed');
}

export function parseIsoTimestampMs(raw: string, fieldName: string): number {
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    throw new DatabaseError('INVALID_INPUT', `Invalid ${fieldName} ISO timestamp: "${raw}"`);
  }
  return ms;
}
