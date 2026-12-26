import { and, asc, desc, eq } from 'drizzle-orm';
import { BusinessError, type ChatEvent, type TurnView } from '@twiggy/contracts';
import type { CommerceContext, Principal } from './context.ts';
import { conversations, turns } from './schema.ts';

/** A turn still marked running after this long lost its process. */
const STALE_TURN_MS = 3 * 60_000;

export interface ConversationRow {
  id: string;
  state: unknown;
  sealedConfirmation: string | null;
}

export async function currentConversation(ctx: CommerceContext, principal: Principal, initial: unknown): Promise<string> {
  const [row] = await ctx.db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.userId, principal.userId))
    .orderBy(desc(conversations.createdAt))
    .limit(1);
  return row?.id ?? startConversation(ctx, principal, initial);
}

export async function startConversation(ctx: CommerceContext, principal: Principal, initial: unknown): Promise<string> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(conversations)
    .values({ userId: principal.userId, state: initial, createdAt: now, updatedAt: now })
    .returning({ id: conversations.id });
  return row!.id;
}

const owned = (principal: Principal, id: string) =>
  and(eq(conversations.id, id), eq(conversations.userId, principal.userId));

export async function loadConversation(ctx: CommerceContext, principal: Principal, id: string): Promise<ConversationRow> {
  const [row] = await ctx.db
    .select({
      id: conversations.id,
      state: conversations.state,
      sealedConfirmation: conversations.sealedConfirmation,
    })
    .from(conversations)
    .where(owned(principal, id));
  if (!row) throw new BusinessError('NOT_FOUND', 'You have no conversation with that ID.');
  return row;
}

export async function saveConversation(
  ctx: CommerceContext,
  principal: Principal,
  id: string,
  next: { state: unknown; sealedConfirmation: string | null },
): Promise<void> {
  await ctx.db
    .update(conversations)
    .set({ ...next, updatedAt: ctx.clock.now() })
    .where(owned(principal, id));
}

type TurnRow = typeof turns.$inferSelect;
const turnView = (row: TurnRow): TurnView => ({
  turn_id: row.clientTurnId,
  user_text: row.userText,
  status: row.status,
  created_at: row.createdAt.toISOString(),
  events: row.events,
});

export async function listTurns(ctx: CommerceContext, principal: Principal, id: string): Promise<TurnView[]> {
  await loadConversation(ctx, principal, id);
  const rows = await ctx.db
    .select()
    .from(turns)
    .where(eq(turns.conversationId, id))
    .orderBy(asc(turns.createdAt), asc(turns.id))
    .limit(200);
  return rows.map(turnView);
}

/**
 * Claims a turn. A repeated turn ID returns the stored turn instead of running
 * again, and only one turn per conversation can run at a time.
 */
export async function claimTurn(
  ctx: CommerceContext,
  principal: Principal,
  id: string,
  clientTurnId: string,
  userText: string,
): Promise<{ kind: 'new'; rowId: string } | { kind: 'existing'; turn: TurnView }> {
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const [conversation] = await tx.select({ id: conversations.id }).from(conversations).where(owned(principal, id)).for('update');
    if (!conversation) throw new BusinessError('NOT_FOUND', 'You have no conversation with that ID.');
    const [existing] = await tx
      .select()
      .from(turns)
      .where(and(eq(turns.conversationId, id), eq(turns.clientTurnId, clientTurnId)));
    if (existing) return { kind: 'existing', turn: turnView(existing) };
    const [running] = await tx
      .select()
      .from(turns)
      .where(and(eq(turns.conversationId, id), eq(turns.status, 'running')));
    if (running) {
      if (now.getTime() - running.createdAt.getTime() < STALE_TURN_MS) {
        throw new BusinessError('TURN_IN_PROGRESS', 'Genie is still answering your last message.', {
          next_action: 'Wait for it to finish, then send again.',
        });
      }
      await tx.update(turns).set({ status: 'failed', finishedAt: now }).where(eq(turns.id, running.id));
    }
    const [row] = await tx
      .insert(turns)
      .values({ conversationId: id, clientTurnId, userText, status: 'running', events: [], createdAt: now })
      .returning({ id: turns.id });
    return { kind: 'new', rowId: row!.id };
  });
}

export async function finishTurn(
  ctx: CommerceContext,
  rowId: string,
  status: 'complete' | 'failed',
  events: readonly ChatEvent[],
): Promise<void> {
  await ctx.db
    .update(turns)
    .set({ status, events: [...events], finishedAt: ctx.clock.now() })
    .where(eq(turns.id, rowId));
}

/** At start-up nothing can be running, so whatever says so was cut off by a restart. */
export const failInterruptedTurns = (ctx: CommerceContext) =>
  ctx.db.update(turns).set({ status: 'failed', finishedAt: ctx.clock.now() }).where(eq(turns.status, 'running'));
