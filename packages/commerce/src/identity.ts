import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { z } from 'zod';
import {
  type AddressSchema,
  BusinessError,
  CITY_CENTRES,
  DEFAULT_BUDGET_RUPEES,
  type EvalTokenRequest,
  type GuestRequest,
  type KeepGuestRequest,
  type ProfileUpdate,
  type ProfileView,
  type SignupRequest,
  resolveCity,
  toPaise,
} from '@twiggy/contracts';
import { type CommerceContext, type Principal, lockProfile } from './context.ts';
import type { Executor, Tx } from './db.ts';
import { parseAllergens, parseDiet } from './policy.ts';
import { apiTokens, carts, profiles, sessions, users } from './schema.ts';
import { closePreviews } from './cart.ts';
import { safeName } from './text.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const secret = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`;

const SESSION_DAYS = 14;
const EVAL_TOKEN_HOURS = 24;
const days = (count: number) => count * 86_400_000;

function resolveAddress(address: z.infer<typeof AddressSchema>) {
  const exact = address.lat != null && address.lng != null;
  const centre = CITY_CENTRES[address.city];
  return {
    city: address.city,
    addressLine: address.line,
    lat: exact ? address.lat! : centre.lat,
    lng: exact ? address.lng! : centre.lng,
    coordinatesEstimated: !exact,
  };
}

/** A person trying the app without an account. The browser session is their only key. */
export async function createGuest(ctx: CommerceContext, input: z.infer<typeof GuestRequest>): Promise<Principal> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx.insert(users).values({ name: 'Guest', kind: 'guest', createdAt: now }).returning({ id: users.id });
    await tx.insert(profiles).values({
      userId: user!.id,
      diet: input.diet,
      allergens: input.allergens,
      ...resolveAddress(input.address),
      budgetPaise: toPaise(input.budget),
      updatedAt: now,
    });
    return { userId: user!.id };
  });
}

/** Turns a guest into an account in place, so the cart, chat and orders stay. */
export async function keepGuest(
  ctx: CommerceContext, principal: Principal, input: z.infer<typeof KeepGuestRequest>, passwordHash: string,
): Promise<void> {
  const taken = () => new BusinessError('EMAIL_TAKEN', 'An account with that email already exists. Sign in instead.');
  const email = input.email.toLowerCase();
  if (await findCredentials(ctx, email)) throw taken();
  const rows = await ctx.db
    .update(users)
    .set({ email, passwordHash, name: input.name, kind: 'registered' })
    .where(and(eq(users.id, principal.userId), eq(users.kind, 'guest')))
    .returning({ id: users.id })
    // Two people may pick the same address at once. The unique index decides.
    .catch((error: Error & { cause?: { code?: string } }) => {
      if (error.cause?.code === '23505') throw taken();
      throw error;
    });
  if (!rows.length) throw new BusinessError('FORBIDDEN', 'This account is already saved.');
}

export async function createUser(
  ctx: CommerceContext,
  input: z.infer<typeof SignupRequest>,
  passwordHash: string,
): Promise<Principal> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ email: input.email.toLowerCase(), passwordHash, name: input.name, kind: 'registered', createdAt: now })
      .onConflictDoNothing()
      .returning({ id: users.id });
    if (!user) throw new BusinessError('EMAIL_TAKEN', 'An account with that email already exists. Sign in instead.');
    await tx.insert(profiles).values({
      userId: user.id,
      diet: input.diet,
      allergens: input.allergens,
      ...resolveAddress(input.address),
      budgetPaise: toPaise(input.budget),
      updatedAt: now,
    });
    return { userId: user.id };
  });
}

export async function findCredentials(
  ctx: CommerceContext,
  email: string,
): Promise<{ userId: string; passwordHash: string } | null> {
  const [row] = await ctx.db
    .select({ userId: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, email.toLowerCase()));
  return row?.passwordHash ? { userId: row.userId, passwordHash: row.passwordHash } : null;
}

/* ---------- sessions ---------- */

export async function createSession(ctx: CommerceContext, principal: Principal): Promise<{ token: string; expiresAt: Date }> {
  const now = ctx.clock.now();
  const token = secret('tws');
  const expiresAt = new Date(now.getTime() + days(SESSION_DAYS));
  await ctx.db.delete(sessions).where(and(eq(sessions.userId, principal.userId), lt(sessions.expiresAt, now)));
  await ctx.db.insert(sessions).values({ userId: principal.userId, tokenDigest: digest(token), createdAt: now, expiresAt });
  return { token, expiresAt };
}

export async function verifySession(
  ctx: CommerceContext,
  token: string,
): Promise<(Principal & { sessionId: string }) | null> {
  const [row] = await ctx.db
    .select({ userId: sessions.userId, sessionId: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.tokenDigest, digest(token)), gt(sessions.expiresAt, ctx.clock.now())));
  return row ?? null;
}

export async function endSession(ctx: CommerceContext, token: string): Promise<void> {
  await ctx.db.delete(sessions).where(eq(sessions.tokenDigest, digest(token)));
}

/* ---------- bearer tokens ---------- */

async function insertToken(
  db: Executor,
  principal: Principal,
  options: { kind: 'eval' | 'personal' | 'agent'; label: string; now: Date; ttlMs: number },
) {
  const token = secret('twg');
  const [row] = await db
    .insert(apiTokens)
    .values({
      userId: principal.userId,
      tokenDigest: digest(token),
      kind: options.kind,
      label: options.label,
      hint: `…${token.slice(-4)}`,
      createdAt: options.now,
      expiresAt: new Date(options.now.getTime() + options.ttlMs),
    })
    .returning({ id: apiTokens.id, expiresAt: apiTokens.expiresAt });
  return { token, id: row!.id, expiresAt: row!.expiresAt };
}

export const issuePersonalToken = (ctx: CommerceContext, principal: Principal, label: string, ttlDays: number) =>
  insertToken(ctx.db, principal, { kind: 'personal', label, now: ctx.clock.now(), ttlMs: days(ttlDays) });

/** Short-lived credential the web agent uses for its own /mcp calls during one turn. */
export const issueAgentToken = (ctx: CommerceContext, principal: Principal) =>
  insertToken(ctx.db, principal, { kind: 'agent', label: 'Genie turn', now: ctx.clock.now(), ttlMs: 10 * 60_000 });

export async function dropAgentToken(ctx: CommerceContext, principal: Principal, id: string): Promise<void> {
  await ctx.db.delete(apiTokens).where(and(eq(apiTokens.id, id), eq(apiTokens.userId, principal.userId)));
}

export async function verifyToken(
  ctx: CommerceContext,
  token: string,
): Promise<(Principal & { tokenId: string }) | null> {
  const [row] = await ctx.db
    .select({ userId: apiTokens.userId, tokenId: apiTokens.id })
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.tokenDigest, digest(token)),
        isNull(apiTokens.revokedAt),
        gt(apiTokens.expiresAt, ctx.clock.now()),
      ),
    );
  return row ?? null;
}

export async function listTokens(ctx: CommerceContext, principal: Principal) {
  const rows = await ctx.db
    .select()
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, principal.userId), eq(apiTokens.kind, 'personal')))
    .orderBy(desc(apiTokens.createdAt));
  const now = ctx.clock.now();
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    hint: row.hint,
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
    active: row.revokedAt === null && row.expiresAt > now,
  }));
}

export async function revokeToken(ctx: CommerceContext, principal: Principal, id: string): Promise<void> {
  const rows = await ctx.db
    .update(apiTokens)
    .set({ revokedAt: ctx.clock.now() })
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, principal.userId), eq(apiTokens.kind, 'personal')))
    .returning({ id: apiTokens.id });
  if (rows.length === 0) throw new BusinessError('NOT_FOUND', 'You have no token with that ID.');
}

/** Grader endpoint: every call makes a new isolated user. */
export async function createEvalToken(
  ctx: CommerceContext,
  input: z.infer<typeof EvalTokenRequest>,
): Promise<{ token: string }> {
  const city = resolveCity(input.city);
  if (!city) {
    throw new BusinessError('UNKNOWN_CITY', `"${safeName(input.city)}" is not a supported city.`, {
      details: { supported: Object.keys(CITY_CENTRES) },
    });
  }
  const diet = parseDiet(input.diet);
  const allergens = parseAllergens(input.allergens);
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ name: 'Evaluation user', kind: 'eval', createdAt: now })
      .returning({ id: users.id });
    const principal = { userId: user!.id };
    await tx.insert(profiles).values({
      userId: user!.id,
      diet,
      allergens,
      ...resolveAddress({ line: CITY_CENTRES[city].label, city, lat: input.lat, lng: input.lng }),
      budgetPaise: toPaise(input.budget ?? DEFAULT_BUDGET_RUPEES),
      updatedAt: now,
    });
    const { token } = await insertToken(tx, principal, {
      kind: 'eval',
      label: 'Evaluation',
      now,
      ttlMs: EVAL_TOKEN_HOURS * 3_600_000,
    });
    return { token };
  });
}

/* ---------- profile ---------- */

async function readProfile(db: Executor, principal: Principal): Promise<ProfileView> {
  const [row] = await db
    .select({ user: { name: users.name, email: users.email }, profile: profiles })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(eq(profiles.userId, principal.userId));
  if (!row) throw new BusinessError('UNAUTHENTICATED', 'This account no longer exists.');
  const { user, profile } = row;
  return {
    name: user.name,
    email: user.email,
    diet: profile.diet,
    allergens: profile.allergens,
    budget: profile.budgetPaise / 100,
    address: {
      line: profile.addressLine,
      city: profile.city,
      lat: profile.lat,
      lng: profile.lng,
      coordinates_are_estimated: profile.coordinatesEstimated,
    },
    version: profile.version,
  };
}

export const getProfile = (ctx: CommerceContext, principal: Principal): Promise<ProfileView> =>
  readProfile(ctx.db, principal);

/** Any change bumps the version and closes open previews, so no approval outlives it. */
export async function updateProfile(
  ctx: CommerceContext,
  principal: Principal,
  input: z.infer<typeof ProfileUpdate>,
): Promise<ProfileView> {
  return ctx.db.transaction(async (tx: Tx) => {
    const now = ctx.clock.now();
    const current = await lockProfile(tx, principal);
    if (input.name !== undefined) await tx.update(users).set({ name: input.name }).where(eq(users.id, principal.userId));
    await tx
      .update(profiles)
      .set({
        ...(input.diet !== undefined ? { diet: input.diet } : {}),
        ...(input.allergens !== undefined ? { allergens: input.allergens } : {}),
        ...(input.budget !== undefined ? { budgetPaise: toPaise(input.budget) } : {}),
        ...(input.address !== undefined ? resolveAddress(input.address) : {}),
        version: current.version + 1,
        updatedAt: now,
      })
      .where(eq(profiles.userId, principal.userId));
    const [cart] = await tx.select({ id: carts.id }).from(carts).where(eq(carts.userId, principal.userId));
    if (cart) await closePreviews(tx, cart.id, 'superseded');
    return readProfile(tx, principal);
  });
}
