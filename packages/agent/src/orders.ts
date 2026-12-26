import type { ErrorBody } from '@twiggy/contracts';
import { orderChosen } from './food.ts';
import { noLimits } from './state.ts';
import type { Turn, TurnOutcome, Understood } from './turn.ts';

const ORDER_ID = /\bTG-[A-Z0-9-]{4,30}\b/i;

export async function trackOrder(turn: Turn, said: Understood): Promise<TurnOutcome> {
  const { p, state } = turn;
  let id = ORDER_ID.exec(said.text)?.[0].toUpperCase() ?? state.lastOrderId;
  if (!id) {
    const history = await turn.call('get_order_history', {});
    id = (history.ok && history.data.recent_orders[0]?.order_id) || null;
  }
  if (!id) {
    turn.say(p.noOrder());
    return 'answered';
  }
  const result = await turn.call('track_order', { order_id: id });
  if (!result.ok) {
    turn.say(result.error.code === 'ORDER_NOT_FOUND' ? p.noOrder() : result.error.message);
    return 'answered';
  }
  turn.emit({ type: 'order', order: result.data });
  turn.say(p.status(result.data.order_id, result.data.status));
  return 'status_shown';
}

export async function cancelOrder(turn: Turn, said: Understood): Promise<TurnOutcome> {
  const { p, state } = turn;
  // Before anything is placed, "cancel my order" means the summary on screen.
  let id = ORDER_ID.exec(said.text)?.[0].toUpperCase() ?? null;
  if (!id && state.checkout) return decline(turn);
  if (!id) {
    const history = await turn.call('get_order_history', {});
    const recent = history.ok ? history.data.recent_orders : [];
    const active = recent.filter((order) => order.status === 'PLACED' || order.status === 'ACCEPTED');
    if (active.length > 1) return turn.ask('which_order', p.whichOrder(active.map((order) => order.order_id)), { held: said.intent });
    id = active[0]?.order_id ?? recent[0]?.order_id ?? null;
  }
  if (!id) {
    turn.say(p.noOrder());
    return 'answered';
  }
  const result = await turn.call('cancel_order', { order_id: id });
  if (!result.ok) {
    turn.block(result.error);
    turn.say(result.error.message);
    return 'blocked';
  }
  turn.emit({ type: 'order', order: result.data });
  turn.say(p.cancelled(result.data.order_id));
  return 'order_cancelled';
}

/** The most repeated delivered dish, rechecked today. It is proposed, never placed. */
export async function usual(turn: Turn): Promise<TurnOutcome> {
  const { p } = turn;
  const history = await turn.call('get_order_history', {});
  const favourites = history.ok ? history.data.favourites : [];
  const [top] = favourites;
  if (!top) return turn.ask('what_food', p.noUsual());
  const pick = favourites.find((dish) => dish.eligible_now);
  if (!top.eligible_now) {
    turn.block({ code: top.blocked_reasons[0]!.code, message: top.blocked_reasons[0]!.message });
    turn.say(p.usualBlocked(top.name, p.blockedByRule(top.blocked_reasons[0]!)));
    if (!pick) return turn.ask('what_food', p.whatFood());
  } else {
    turn.say(p.usual(top.name, top.times_ordered));
  }
  return orderChosen(
    turn,
    { dish_id: pick!.dish_id, name: pick!.name, restaurant_id: pick!.restaurant_id, restaurant_name: pick!.restaurant_name, quantity: 1 },
    false,
  );
}

/* ---------- approval ---------- */

export async function decline(turn: Turn): Promise<TurnOutcome> {
  if (turn.state.checkout) {
    await turn.write('edit_cart', { action: 'revoke_preview' });
    turn.say(turn.p.declined());
  } else {
    turn.say(turn.p.keptCart());
  }
  return 'declined';
}

const fresh = async (turn: Turn, why: string): Promise<TurnOutcome> => {
  const cart = await turn.viewCart();
  turn.closeCheckout('expired');
  if (!cart.lines.length) return turn.ask('what_food', turn.p.emptyCart());
  return turn.propose(cart, () => why);
};

/**
 * The only path to place_order. It runs for one explicit approval of the
 * summary on screen, and no model output can reach it.
 */
export async function approve(turn: Turn, seenPreviewId: string | null, receivedAt: Date): Promise<TurnOutcome> {
  const { p, state } = turn;
  const { checkout } = state;
  if (!checkout || !turn.confirmationId) return fresh(turn, p.expired());
  if (seenPreviewId !== null && seenPreviewId !== checkout.previewId) return fresh(turn, p.tooEarly());
  if (receivedAt < new Date(checkout.issuedAt)) return fresh(turn, p.tooEarly());
  if (turn.deps.now() >= new Date(checkout.expiresAt)) return fresh(turn, p.expired());

  const confirmationId = turn.confirmationId;
  const result = await turn.call('place_order', { confirmation_id: confirmationId });
  if (!result.ok) return notPlaced(turn, result.error);

  if (result.data.status === 'SECOND_CONFIRMATION_REQUIRED') {
    return turn.propose(await turn.viewCart(), () => p.confirmed(), confirmationId);
  }
  const order = result.data.order;
  if (!order || !result.data.order_id) throw new Error('place_order reported PLACED without an order.');
  placed(turn, order.order_id);
  turn.emit({ type: 'order', order });
  turn.say(p.placed(order));
  return 'order_placed';
}

function placed(turn: Turn, orderId: string): void {
  const { state } = turn;
  turn.closeCheckout('placed');
  // Spending and time limits belonged to this order. Allergies stated in chat stay.
  state.limits = { ...noLimits(), allergens: state.limits.allergens, diet: state.limits.diet };
  Object.assign(state, { request: null, options: [], cart: [], referent: null, question: null, acknowledged: [], lastOrderId: orderId });
}

async function notPlaced(turn: Turn, error: ErrorBody): Promise<TurnOutcome> {
  const { p } = turn;
  const orderId = error.details?.order_id;
  if (error.code === 'CONFIRMATION_ALREADY_USED' && typeof orderId === 'string') {
    // An earlier attempt went through but its reply was lost. Report that order.
    const order = await turn.call('track_order', { order_id: orderId });
    if (order.ok) {
      placed(turn, orderId);
      turn.emit({ type: 'order', order: order.data });
      turn.say(p.placed(order.data));
      return 'order_placed';
    }
  }
  turn.block(error);
  return fresh(turn, p.stale(p.blockedByRule(error.blockers?.[0] ?? error)));
}
