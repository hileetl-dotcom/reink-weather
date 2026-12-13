import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { formatTaipeiIsoTimestamp } from '@weather/core';
import {
  DefaultLocationSchema,
  LocationRefSchema,
  type DefaultLocation,
} from '@weather/shared';
import { isSqliteUniqueConstraintError, runInTransaction } from '../transaction.js';
import {
  DatabaseError,
  type CreateDefaultLocationInput,
  type UpdateDefaultLocationInput,
} from '../types.js';

interface DefaultLocationRow {
  id: string;
  location_id: string;
  name: string;
  country_code: string;
  county: string;
  township: string | null;
  lat: number | null;
  lon: number | null;
  sort_order: number;
  is_primary: number;
  created_at: string;
  updated_at: string;
}

function rowToDefaultLocation(row: DefaultLocationRow): DefaultLocation {
  return DefaultLocationSchema.parse({
    id: row.id,
    location: {
      id: row.location_id,
      name: row.name,
      countryCode: row.country_code,
      county: row.county,
      ...(row.township !== null ? { township: row.township } : {}),
      ...(row.lat !== null ? { lat: row.lat } : {}),
      ...(row.lon !== null ? { lon: row.lon } : {}),
    },
    sortOrder: row.sort_order,
    isPrimary: row.is_primary === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export class DefaultLocationRepository {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  list(): DefaultLocation[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM default_locations
         ORDER BY is_primary DESC, sort_order ASC, created_at ASC`,
      )
      .all() as unknown as DefaultLocationRow[];

    return rows.map(rowToDefaultLocation);
  }

  getById(id: string): DefaultLocation | undefined {
    const row = this.db
      .prepare('SELECT * FROM default_locations WHERE id = ?')
      .get(id) as unknown as DefaultLocationRow | undefined;

    return row ? rowToDefaultLocation(row) : undefined;
  }

  getByLocationId(locationId: string): DefaultLocation | undefined {
    const row = this.db
      .prepare('SELECT * FROM default_locations WHERE location_id = ?')
      .get(locationId) as unknown as DefaultLocationRow | undefined;

    return row ? rowToDefaultLocation(row) : undefined;
  }

  getPrimary(): DefaultLocation | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM default_locations
         WHERE is_primary = 1
         LIMIT 1`,
      )
      .get() as unknown as DefaultLocationRow | undefined;

    if (row) {
      return rowToDefaultLocation(row);
    }

    const fallback = this.db
      .prepare(
        `SELECT * FROM default_locations
         ORDER BY sort_order ASC, created_at ASC
         LIMIT 1`,
      )
      .get() as unknown as DefaultLocationRow | undefined;

    return fallback ? rowToDefaultLocation(fallback) : undefined;
  }

  create(input: CreateDefaultLocationInput): DefaultLocation {
    const parsedLocation = LocationRefSchema.safeParse(input.location);
    if (!parsedLocation.success) {
      throw new DatabaseError(
        'INVALID_INPUT',
        `Invalid location payload: ${parsedLocation.error.message}`,
      );
    }

    if (input.sortOrder !== undefined && (!Number.isInteger(input.sortOrder) || input.sortOrder < 0)) {
      throw new DatabaseError('INVALID_INPUT', 'sortOrder must be a non-negative integer');
    }

    const id = input.id?.trim() || randomUUID();
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const existingCountRow = this.db
        .prepare('SELECT COUNT(*) AS count FROM default_locations')
        .get() as unknown as { count: number };
      const isFirst = existingCountRow.count === 0;

      // 第一筆預設地區若未明確指定 false，自動設為主要預設
      const shouldBePrimary = input.isPrimary ?? isFirst;

      let sortOrder = input.sortOrder;
      if (sortOrder === undefined) {
        const maxSortRow = this.db
          .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM default_locations')
          .get() as unknown as { max_sort: number };
        sortOrder = maxSortRow.max_sort + 1;
      }

      if (shouldBePrimary) {
        this.db
          .prepare('UPDATE default_locations SET is_primary = 0, updated_at = ? WHERE is_primary = 1')
          .run(timestamp);
      }

      const loc = parsedLocation.data;
      try {
        this.db
          .prepare(
            `INSERT INTO default_locations (
               id, location_id, name, country_code, county, township, lat, lon,
               sort_order, is_primary, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            loc.id,
            loc.name,
            loc.countryCode,
            loc.county,
            loc.township ?? null,
            loc.lat ?? null,
            loc.lon ?? null,
            sortOrder,
            shouldBePrimary ? 1 : 0,
            timestamp,
            timestamp,
          );
      } catch (error) {
        if (isSqliteUniqueConstraintError(error)) {
          throw new DatabaseError(
            'DUPLICATE_RECORD',
            `Default location with id "${id}" or locationId "${loc.id}" already exists`,
            { cause: error },
          );
        }
        throw error;
      }

      return this.getById(id)!;
    });
  }

  update(id: string, input: UpdateDefaultLocationInput): DefaultLocation | undefined {
    if (
      input.sortOrder !== undefined &&
      (!Number.isInteger(input.sortOrder) || input.sortOrder < 0)
    ) {
      throw new DatabaseError('INVALID_INPUT', 'sortOrder must be a non-negative integer');
    }

    const parsedLocation =
      input.location !== undefined ? LocationRefSchema.safeParse(input.location) : undefined;
    if (parsedLocation && !parsedLocation.success) {
      throw new DatabaseError(
        'INVALID_INPUT',
        `Invalid location payload: ${parsedLocation.error.message}`,
      );
    }

    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const existing = this.getById(id);
      if (!existing) {
        return undefined;
      }

      const nextLocation = parsedLocation ? parsedLocation.data : existing.location;
      const nextSortOrder = input.sortOrder ?? existing.sortOrder;
      const nextIsPrimary = input.isPrimary ?? existing.isPrimary;

      if (input.isPrimary === true && !existing.isPrimary) {
        this.db
          .prepare('UPDATE default_locations SET is_primary = 0, updated_at = ? WHERE is_primary = 1')
          .run(timestamp);
      }

      try {
        this.db
          .prepare(
            `UPDATE default_locations
             SET location_id = ?, name = ?, country_code = ?, county = ?,
                 township = ?, lat = ?, lon = ?, sort_order = ?, is_primary = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextLocation.id,
            nextLocation.name,
            nextLocation.countryCode,
            nextLocation.county,
            nextLocation.township ?? null,
            nextLocation.lat ?? null,
            nextLocation.lon ?? null,
            nextSortOrder,
            nextIsPrimary ? 1 : 0,
            timestamp,
            id,
          );
      } catch (error) {
        if (isSqliteUniqueConstraintError(error)) {
          throw new DatabaseError(
            'DUPLICATE_RECORD',
            `Default location with locationId "${nextLocation.id}" already exists`,
            { cause: error },
          );
        }
        throw error;
      }

      return this.getById(id)!;
    });
  }

  /** 原子切換主要預設地區 */
  setPrimary(id: string): DefaultLocation | undefined {
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const target = this.getById(id);
      if (!target) {
        return undefined;
      }

      this.db
        .prepare('UPDATE default_locations SET is_primary = 0, updated_at = ? WHERE is_primary = 1')
        .run(timestamp);
      this.db
        .prepare('UPDATE default_locations SET is_primary = 1, updated_at = ? WHERE id = ?')
        .run(timestamp, id);

      return this.getById(id)!;
    });
  }

  /** 刪除預設地區；若刪除的為主要預設地區，自動遞補排序最前者為主要預設 */
  delete(id: string): boolean {
    const timestamp = formatTaipeiIsoTimestamp(this.now());

    return runInTransaction(this.db, () => {
      const target = this.getById(id);
      if (!target) {
        return false;
      }

      this.db.prepare('DELETE FROM default_locations WHERE id = ?').run(id);

      if (target.isPrimary) {
        const nextCandidate = this.db
          .prepare(
            `SELECT id FROM default_locations
             ORDER BY sort_order ASC, created_at ASC
             LIMIT 1`,
          )
          .get() as unknown as { id: string } | undefined;

        if (nextCandidate) {
          this.db
            .prepare('UPDATE default_locations SET is_primary = 1, updated_at = ? WHERE id = ?')
            .run(timestamp, nextCandidate.id);
        }
      }

      return true;
    });
  }
}
