import { randomBytes } from 'node:crypto';
import pg from 'pg';
import {
  type Clock,
  type CommerceContext,
  type Database,
  OrderBus,
  type Principal,
  connect,
  createEvalToken,
  verifyToken,
} from '@twiggy/commerce';
import '../../scripts/env.ts';

export const TEMPLATE = 'twiggy_test_template';

export const adminUrl = () =>
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgres://twiggy:twiggy@127.0.0.1:5439/twiggy';

export function urlFor(name: string): string {
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

export class TestClock implements Clock {
  #now: number;
  constructor(start = '2026-01-15T07:30:00.000Z') {
    this.#now = Date.parse(start);
  }
  now(): Date {
    return new Date(this.#now);
  }
  advance(seconds: number): void {
    this.#now += seconds * 1000;
  }
  set(time: Date): void {
    this.#now = time.getTime();
  }
}

export interface TestDatabase extends Database {
  url: string;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `twiggy_test_${randomBytes(6).toString('hex')}`;
  const run = async (query: string) => {
    const admin = new pg.Client({ connectionString: adminUrl() });
    await admin.connect();
    try {
      await admin.query(query);
    } finally {
      await admin.end();
    }
  };
  await run(`create database "${name}" template "${TEMPLATE}"`);
  const database = connect(urlFor(name));
  return {
    ...database,
    url: urlFor(name),
    drop: async () => {
      await database.close();
      await run(`drop database if exists "${name}" with (force)`);
    },
  };
}

export const testContext = (database: Database, clock: Clock = new TestClock()): CommerceContext => ({
  db: database.db,
  clock,
  bus: new OrderBus(),
  secondsPerMinute: 6,
});

export interface TestProfile {
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number;
}

export async function newUser(ctx: CommerceContext, profile: TestProfile = {}): Promise<Principal> {
  const { token } = await createEvalToken(ctx, {
    diet: profile.diet ?? 'veg',
    allergens: profile.allergens ?? [],
    city: profile.city ?? 'Bengaluru',
    budget: profile.budget ?? 500,
  });
  const principal = await verifyToken(ctx, token);
  return { userId: principal!.userId };
}
