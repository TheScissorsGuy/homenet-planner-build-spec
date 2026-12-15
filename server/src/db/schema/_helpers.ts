import { text } from 'drizzle-orm/sqlite-core';

/** UUIDv7 primary key (assigned by the application, never by SQLite). */
export const pk = () => text().primaryKey();

/** ISO-8601 timestamps. Set by mutate(), not by DB defaults, so audit before/after are exact. */
export const timestamps = {
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
};

export const json = <T>() => text({ mode: 'json' }).$type<T>();
export const tags = () => json<string[]>().notNull().default([]);
