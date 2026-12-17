import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import type { SettingsDatabase, SettingsStatement } from '../src/settings.js';

type Value = string | number | null;
export const settingsMigration = (name: string) =>
  readFileSync(new URL(`../migrations/settings/${name}.sql`, import.meta.url), 'utf8');

/** SETTINGS_DB over an in-memory SQLite; `batch` is one transaction, as on D1. */
export function settingsDb(migration: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(settingsMigration(migration));
  const bound = new WeakMap<SettingsStatement, () => { results: never[]; changes: number }>();
  const hooks: { beforeBatch?: () => void | Promise<void> } = {};
  const binding: SettingsDatabase = {
    prepare(sql) {
      let values: Value[] = [];
      const execute = () => {
        const statement = db.prepare(sql);
        if (statement.columns().length)
          return { results: statement.all(...values) as never[], changes: 0 };
        return { results: [], changes: Number(statement.run(...values).changes) };
      };
      const statement: SettingsStatement = {
        bind(...next) {
          values = next;
          return statement;
        },
        first: async <T>() => (execute().results[0] ?? null) as T | null,
        run: async () => ({ meta: { changes: execute().changes } }),
      };
      bound.set(statement, execute);
      return statement;
    },
    async batch(statements) {
      const hook = hooks.beforeBatch;
      hooks.beforeBatch = undefined;
      await hook?.();
      db.exec('BEGIN');
      try {
        const done = statements.map((statement) => {
          const { results, changes } = bound.get(statement)!();
          return { results, meta: { changes } };
        });
        db.exec('COMMIT');
        return done;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, binding, hooks };
}
