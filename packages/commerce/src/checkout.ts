import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import {
  BusinessError,
  type ErrorCode,
  type PlaceOrderResult,
  type PreviewResult,
  SECOND_CONFIRMATION_ABOVE_RUPEES,
  formatRupees,
} from '@twiggy/contracts';
import { type CartState, assessCart, cartView, closePreviews, emptyCart, lockCart } from './cart.ts';
import { type CommerceContext, type FullProfile, type Principal, lockProfile } from './context.ts';
import type { Tx } from './db.ts';
import { createOrder, publishOrder } from './orders.ts';
import { previews } from './schema.ts';
import { maskAddress } from './text.ts';

const PREVIEW_TTL_MS = 5 * 60_000;
const SECOND_CONFIRMATION_ABOVE_PAISE = SECOND_CONFIRMATION_ABOVE_RUPEES * 100;

type PreviewRow = typeof previews.$inferSelect;

const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const newConfirmationId = () => `cnf_${randomBytes(24).toString('base64url')}`;

/** Everything the user is agreeing to. Any difference makes the approval stale. */
function snapshotHash(cart: CartState, profile: FullProfile): string {
  const { totalPaise, etaMinutes } = assessCart(cart, profile);
  return digest(
    JSON.stringify({
      cart: [cart.id, cart.version],
      restaurant: cart.restaurant?.id,
      lines: cart.lines.map(({ dish, quantity }) => [dish.id, dish.name, quantity, dish.pricePaise]),
      total: totalPaise,
      eta: etaMinutes,
      constraints: Object.entries(cart.constraints).sort(([a], [b]) => a.localeCompare(b)),
      profile: profile.version,
      destination: [profile.city, profile.addressLine, profile.lat, profile.lng],
    }),
  );
}

const REFRESH = 'Call preview_order again, show the new summary and ask for approval again.';

const closedReason: Partial<Record<PreviewRow['status'], [ErrorCode, string]>> = {
  superseded: ['CONFIRMATION_SUPERSEDED', 'The cart or a newer preview replaced this confirmation.'],
  revoked: ['CONFIRMATION_REVOKED', 'This confirmation was declined.'],
};

function requireOrderable(cart: CartState, profile: FullProfile): void {
  if (cart.lines.length === 0) {
    throw new BusinessError('CART_EMPTY', 'The cart is empty.', { next_action: 'Add a dish first.' });
  }
  const { blockers } = assessCart(cart, profile);
  if (blockers.length) {
    throw new BusinessError('CART_BLOCKED', `This cart cannot be ordered. ${blockers[0]!.message}`, {
      next_action: 'Change the cart so it meets every rule, then preview again.',
      blockers,
    });
  }
}

/** Whether a summary on screen can still be approved. */
export async function isPreviewOpen(ctx: CommerceContext, principal: Principal, id: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ status: previews.status, expiresAt: previews.expiresAt })
    .from(previews)
    .where(and(eq(previews.id, id), eq(previews.userId, principal.userId)));
  return row?.status === 'active' && row.expiresAt > ctx.clock.now();
}

export async function previewOrder(
  ctx: CommerceContext,
  principal: Principal,
  input: { previous_confirmation_id?: string | undefined } = {},
): Promise<PreviewResult> {
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const profile = await lockProfile(tx, principal);
    const cart = await lockCart(tx, principal.userId, now, true);
    requireOrderable(cart, profile);
    const hash = snapshotHash(cart, profile);
    const { totalPaise } = assessCart(cart, profile);
    const needsTwo = totalPaise > SECOND_CONFIRMATION_ABOVE_PAISE;

    const first = needsTwo ? await findFirstApproval(tx, principal, cart, hash, now, input.previous_confirmation_id) : null;
    if (input.previous_confirmation_id !== undefined && !needsTwo) {
      throw new BusinessError('CONFIRMATION_STAGE_MISMATCH', 'This total needs one approval, so there is no earlier one to link.', {
        next_action: 'Call preview_order without previous_confirmation_id.',
      });
    }

    // Keep the first approval alive for its linked second step; close everything else.
    if (first) {
      await tx
        .update(previews)
        .set({ status: 'superseded' })
        .where(and(eq(previews.cartId, cart.id), eq(previews.status, 'active')));
    } else {
      await closePreviews(tx, cart.id, 'superseded');
    }

    const confirmationId = newConfirmationId();
    const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);
    const stage = first ? 2 : 1;
    const [row] = await tx
      .insert(previews)
      .values({
        tokenDigest: digest(confirmationId),
        userId: principal.userId,
        cartId: cart.id,
        cartVersion: cart.version,
        profileVersion: profile.version,
        snapshotHash: hash,
        totalPaise,
        stage,
        previousPreviewId: first?.id ?? null,
        status: 'active',
        createdAt: now,
        expiresAt,
      })
      .returning({ id: previews.id });

    const view = cartView(cart, profile);
    const amount = formatRupees(view.total);
    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      stage,
      approvals_required: needsTwo ? 2 : 1,
      preview_id: row!.id,
      cart_version: cart.version,
      currency: 'INR',
      restaurant: { restaurant_id: view.restaurant!.restaurant_id, name: view.restaurant!.name },
      lines: view.lines,
      subtotal: view.subtotal,
      delivery_fee: 0,
      taxes: 0,
      total: view.total,
      spending_limit: view.spending_limit,
      prep_minutes: view.prep_minutes,
      travel_minutes: view.travel_minutes,
      eta_minutes: view.eta_minutes,
      destination: {
        city: profile.city,
        masked_address: maskAddress(profile.addressLine, profile.city),
        coordinates_are_estimated: profile.coordinatesEstimated,
      },
      instructions:
        stage === 2
          ? `Second approval. Show ${amount} again and wait for a new, separate yes before place_order.`
          : needsTwo
            ? `Show this summary and wait for the user's yes. ${amount} is above ₹2,000, so place_order will then ask for a second approval.`
            : "Show this summary and wait for the user's yes before place_order.",
    };
  });
}

async function findFirstApproval(
  tx: Tx,
  principal: Principal,
  cart: CartState,
  hash: string,
  now: Date,
  confirmationId: string | undefined,
): Promise<PreviewRow | null> {
  if (confirmationId === undefined) {
    // The same unchanged cart was already approved once, so continue that sequence.
    const [row] = await tx
      .select()
      .from(previews)
      .where(and(eq(previews.cartId, cart.id), eq(previews.status, 'approved_first')))
      .orderBy(desc(previews.createdAt))
      .limit(1);
    return row && row.snapshotHash === hash && row.expiresAt > now ? row : null;
  }
  const [row] = await tx
    .select()
    .from(previews)
    .where(and(eq(previews.tokenDigest, digest(confirmationId)), eq(previews.userId, principal.userId)));
  if (!row) throw new BusinessError('CONFIRMATION_NOT_FOUND', 'That confirmation is not valid.', { next_action: REFRESH });
  if (row.status !== 'approved_first') {
    const [code, message] = closedReason[row.status] ?? [
      'CONFIRMATION_STAGE_MISMATCH' as const,
      row.status === 'active'
        ? 'The first approval has not been used yet. Call place_order with it first.'
        : 'That confirmation cannot start a second approval.',
    ];
    throw new BusinessError(code, message, { next_action: REFRESH });
  }
  if (row.expiresAt <= now) {
    throw new BusinessError('CONFIRMATION_EXPIRED', 'The first approval expired after five minutes.', { next_action: REFRESH });
  }
  if (row.snapshotHash !== hash) {
    throw new BusinessError('CONFIRMATION_STALE', 'The order changed after the first approval.', { next_action: REFRESH });
  }
  return row;
}

type Outcome = { ok: PlaceOrderResult; publishOrderId?: string } | { error: BusinessError };

export async function placeOrder(
  ctx: CommerceContext,
  principal: Principal,
  input: { confirmation_id: string },
): Promise<PlaceOrderResult> {
  // Rejections that must be remembered are returned, not thrown, so the
  // transaction commits the status change before the caller sees the error.
  const outcome = await ctx.db.transaction(async (tx): Promise<Outcome> => {
    const now = ctx.clock.now();
    const profile = await lockProfile(tx, principal);
    const cart = await lockCart(tx, principal.userId, now, true);
    const [preview] = await tx
      .select()
      .from(previews)
      .where(and(eq(previews.tokenDigest, digest(input.confirmation_id)), eq(previews.userId, principal.userId)))
      .for('update');
    const reject = (code: ErrorCode, message: string, details?: Record<string, unknown>, next = REFRESH): Outcome => ({
      error: new BusinessError(code, message, { next_action: next, ...(details ? { details } : {}) }),
    });

    // Same answer for forged and for someone else's ID.
    if (!preview) return reject('CONFIRMATION_NOT_FOUND', 'That confirmation is not valid.');
    if (preview.status === 'consumed') {
      return reject(
        'CONFIRMATION_ALREADY_USED',
        'This confirmation already placed an order. No second order was created.',
        { order_id: preview.orderId },
        'Use track_order with the order_id in details.',
      );
    }
    if (preview.status === 'approved_first') {
      return reject(
        'CONFIRMATION_ALREADY_USED',
        'This was the first of two approvals and is already used. No order was created.',
        { order_id: null, second_confirmation_required: true },
        'Call preview_order with previous_confirmation_id set to this ID, then ask for the second approval.',
      );
    }
    const closed = closedReason[preview.status];
    if (closed) return reject(closed[0], `${closed[1]} No order was created.`);
    if (preview.expiresAt <= now) {
      await tx.update(previews).set({ status: 'superseded' }).where(eq(previews.id, preview.id));
      return reject('CONFIRMATION_EXPIRED', 'This confirmation expired after five minutes. No order was created.');
    }

    const { blockers, totalPaise } = assessCart(cart, profile);
    if (cart.lines.length === 0 || blockers.length || preview.snapshotHash !== snapshotHash(cart, profile)) {
      await tx.update(previews).set({ status: 'superseded' }).where(eq(previews.id, preview.id));
      const reason = blockers[0]?.message ?? 'The cart, price, address or profile changed after this preview.';
      return {
        error: new BusinessError('CONFIRMATION_STALE', `${reason} No order was created.`, {
          next_action: REFRESH,
          ...(blockers.length ? { blockers } : {}),
        }),
      };
    }

    if (totalPaise > SECOND_CONFIRMATION_ABOVE_PAISE && preview.stage === 1) {
      await tx.update(previews).set({ status: 'approved_first', consumedAt: now }).where(eq(previews.id, preview.id));
      return {
        ok: {
          status: 'SECOND_CONFIRMATION_REQUIRED',
          order_id: null,
          order: null,
          challenge: {
            total: totalPaise / 100,
            threshold: SECOND_CONFIRMATION_ABOVE_RUPEES,
            expires_at: preview.expiresAt.toISOString(),
            next_step:
              'No order exists yet. Call preview_order with previous_confirmation_id set to this confirmation_id, show the amount again, and wait for a second, separate approval.',
          },
        },
      };
    }

    const order = await createOrder(tx, ctx, { profile, cart, preview, totalPaise, now });
    await tx
      .update(previews)
      .set({ status: 'consumed', consumedAt: now, orderId: order.order_id })
      .where(eq(previews.id, preview.id));
    if (preview.previousPreviewId) {
      await tx
        .update(previews)
        .set({ status: 'consumed', orderId: order.order_id })
        .where(eq(previews.id, preview.previousPreviewId));
    }
    await emptyCart(tx, cart, now);
    return {
      ok: { status: 'PLACED', order_id: order.order_id, order, challenge: null },
      publishOrderId: order.order_id,
    };
  });
  if ('error' in outcome) throw outcome.error;
  if (outcome.publishOrderId) publishOrder(ctx, principal.userId, outcome.ok.order!);
  return outcome.ok;
}
