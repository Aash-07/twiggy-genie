import { useEffect, useState } from 'react';
import { type CartView, type OrderView, type PublicPreview, formatRupees } from '@twiggy/contracts';
import { messageOf } from '../api.ts';
import { STATUS_TEXT, joinWords, timeOf } from '../format.ts';
import type { Genie } from '../useGenie.ts';
import { FoodMark } from './marks.tsx';
import { ShareCart, addedBy } from './ShareCart.tsx';

export function Evidence({ facts }: { facts: readonly string[] }) {
  return (
    <div className="evidence">
      <span>Why this fits</span>
      <ul>
        {facts.map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
    </div>
  );
}

const travelNote = (estimated: boolean) => (estimated ? 'Estimate, measured from the city centre' : 'Estimate, from your address');

/* ---------- the cart ---------- */

const STRICTEST_FIRST = ['jain', 'veg', 'eggetarian'] as const;

export function CartReceipt({ genie, onGoToApproval }: { genie: Genie; onGoToApproval: () => void }) {
  const { cart, cartBusy, cartProblem, busy, openPreviewId } = genie;
  if (!cart) return null;
  const locked = busy || cartBusy;
  const { max_total, max_total_exclusive, max_eta_minutes, exclude_terms, exclude_allergens, stricter_diets } = cart.constraints;
  const asked = [
    ...(max_total === null ? [] : [`${max_total_exclusive ? 'under' : 'up to'} ${formatRupees(max_total)}`]),
    ...(max_eta_minutes === null ? [] : [`within ${max_eta_minutes} min`]),
  ];
  // Only the price and time limits go. An allergy or diet mentioned in the chat stays on the cart.
  const dropLimits = () => {
    const diet = STRICTEST_FIRST.find((d) => stricter_diets.includes(d));
    void genie.editCart({ action: 'set_constraints', constraints: { exclude_allergens, exclude_terms, ...(diet ? { diet } : {}) } });
  };
  return (
    <div className="paper-shadow">
      <section className="paper" aria-label="Your cart" aria-busy={cartBusy}>
        <h2>Your cart</h2>
        {!cart.lines.length ? (
          <p className="empty">Nothing yet. Ask Genie for something and it will show up here.</p>
        ) : (
          <>
            <p className="from">{cart.restaurant?.name}</p>
            <ul className="lines">
              {cart.lines.map((line) => (
                <li key={line.dish_id}>
                  <FoodMark type={line.veg_type} />
                  <span className="line-name">{line.name}</span>
                  <span className="line-money">{formatRupees(line.line_total)}</span>
                  {addedBy(genie.share.picks, line.dish_id)}
                  <span className="line-tools">
                    <span className="stepper" role="group" aria-label={`Quantity of ${line.name}`}>
                      <button
                        type="button" aria-label="One less" disabled={locked || line.quantity === 1}
                        onClick={() => void genie.editCart({ action: 'set_quantity', dish_id: line.dish_id, quantity: line.quantity - 1 })}
                      >
                        −
                      </button>
                      <output aria-live="polite">{line.quantity}</output>
                      <button
                        type="button" aria-label="One more" disabled={locked}
                        onClick={() => void genie.editCart({ action: 'set_quantity', dish_id: line.dish_id, quantity: line.quantity + 1 })}
                      >
                        +
                      </button>
                    </span>
                    <button
                      type="button" className="link" disabled={locked} aria-label={`Remove ${line.name}`}
                      onClick={() => void genie.editCart({ action: 'remove', dish_id: line.dish_id })}
                    >
                      Remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <Totals {...cart} />
            <p className="hint">
              {formatRupees(cart.total)} of your {formatRupees(cart.spending_limit)} limit. About {cart.eta_minutes} min.
            </p>
            {asked.length > 0 && (
              <p className="hint">
                You asked for {asked.join(', ')}.{' '}
                <button type="button" className="link" disabled={locked} onClick={dropLimits}>
                  Drop these limits
                </button>
              </p>
            )}
            {exclude_terms.length > 0 && <p className="hint">Nothing named {joinWords(exclude_terms, 'or')} in this order.</p>}
            {cart.blockers.map((blocker) => (
              <p key={blocker.code + (blocker.dish_id ?? '')} className="alert">{blocker.message}</p>
            ))}
          </>
        )}
        {cartProblem && <p className="alert" role="alert">{cartProblem}</p>}
        {cart.lines.length > 0 &&
          (openPreviewId ? (
            <button type="button" className="secondary wide" onClick={onGoToApproval}>
              See the bill waiting for your yes
            </button>
          ) : (
            <button type="button" className="primary wide" disabled={locked || cart.blockers.length > 0} onClick={() => genie.act({ type: 'review' })}>
              Review the bill
            </button>
          ))}
        {cart.lines.length > 0 && <ShareCart genie={genie} />}
      </section>
    </div>
  );
}

function Totals({ subtotal, delivery_fee, taxes, total }: Pick<CartView, 'subtotal' | 'delivery_fee' | 'taxes' | 'total'>) {
  return (
    <dl className="totals">
      <div><dt>Food</dt><dd>{formatRupees(subtotal)}</dd></div>
      <div><dt>Delivery and taxes</dt><dd>{formatRupees(delivery_fee + taxes)}</dd></div>
      <div className="grand"><dt>Total</dt><dd>{formatRupees(total)}</dd></div>
    </dl>
  );
}

/* ---------- waiting for approval ---------- */

const CLOSED: Record<string, string> = {
  placed: 'You confirmed this bill.',
  declined: 'You cancelled this bill. Nothing was ordered.',
  expired: 'This bill expired. Nothing was ordered.',
};

export function Bill({ preview, evidence, genie, closedBecause, onEdit }: {
  preview: PublicPreview; evidence: readonly string[]; genie: Genie; closedBecause: string | null; onEdit: () => void;
}) {
  const open = genie.openPreviewId === preview.preview_id;
  const expired = useExpired(preview.expires_at, open);
  const second = preview.stage === 2;
  const total = formatRupees(preview.total);
  return (
    <div className="paper-shadow" id={open ? 'open-bill' : undefined}>
      <section className={open ? 'paper bill' : 'paper bill bill-closed'} aria-label={`Bill for ${total}`} tabIndex={-1}>
        <h3>{preview.restaurant.name}</h3>
        <ul className="lines">
          {preview.lines.map((line) => (
            <li key={line.dish_id}>
              <FoodMark type={line.veg_type} />
              <span className="line-name">{line.quantity} × {line.name}</span>
              <span className="line-money">{formatRupees(line.line_total)}</span>
            </li>
          ))}
        </ul>
        <Totals {...preview} />
        <p className="hint">
          To {preview.destination.masked_address}, in about {preview.eta_minutes} min. {travelNote(preview.destination.coordinates_are_estimated)}.
        </p>
        <Evidence facts={evidence} />
        {open && !expired ? (
          <>
            {preview.approvals_required === 2 && (
              <p className="note">
                {second
                  ? `Nothing is ordered yet. This is the second yes that orders above ₹2,000 need.`
                  : `Orders above ₹2,000 need two approvals. This is the first.`}
              </p>
            )}
            <div className="actions">
              <button
                type="button" className="primary" disabled={genie.busy || genie.cartBusy}
                onClick={() => genie.act({ type: 'approve', preview_id: preview.preview_id })}
              >
                Confirm {total}{second && ' again'}
              </button>
              <button type="button" className="secondary" disabled={genie.busy} onClick={onEdit}>Edit</button>
              <button
                type="button" className="secondary" disabled={genie.busy}
                onClick={() => genie.act({ type: 'decline', preview_id: preview.preview_id })}
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <p className="note">
            {open ? 'This bill expired. Nothing was ordered.' : (CLOSED[closedBecause ?? ''] ?? 'Your order changed, so this bill no longer counts.')}{' '}
            {open && (
              <button type="button" className="link" disabled={genie.busy} onClick={() => genie.act({ type: 'review' })}>
                Get a new one
              </button>
            )}
          </p>
        )}
      </section>
    </div>
  );
}

/** True once the time has passed. The server decides either way. This only greys out the button. */
function useExpired(at: string, active: boolean): boolean {
  const [expired, setExpired] = useState(() => new Date(at).getTime() <= Date.now());
  useEffect(() => {
    if (!active || expired) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, new Date(at).getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [at, active, expired]);
  return expired;
}

/* ---------- a placed order ---------- */

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

export function OrderReceipt({ order, genie }: { order: OrderView; genie: Genie }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const reached = new Map(order.timeline.map((event) => [event.status, event.at]));
  const cancelled = order.status === 'CANCELLED';
  const steps = cancelled ? order.timeline.map((event) => event.status) : STEPS;
  const cancel = async () => {
    setCancelling(true);
    setProblem(null);
    try {
      await genie.cancelOrder(order.order_id);
    } catch (error) {
      setProblem(messageOf(error));
    }
    setCancelling(false);
  };
  return (
    <div className="paper-shadow">
      <section className="paper order" aria-label={`Order ${order.order_id}`}>
        <span className={cancelled ? 'stamp stamp-cancelled' : 'stamp'}>{cancelled ? 'Cancelled' : order.status === 'DELIVERED' ? 'Delivered' : 'Confirmed'}</span>
        <h3>{order.restaurant.name}</h3>
        <p className="hint">Order {order.order_id}</p>
        <ul className="lines">
          {order.lines.map((line) => (
            <li key={line.dish_id}>
              <span className="line-name">{line.quantity} × {line.name}</span>
              <span className="line-money">{formatRupees(line.line_total)}</span>
            </li>
          ))}
        </ul>
        <dl className="totals">
          <div className="grand"><dt>Total</dt><dd>{formatRupees(order.total)}</dd></div>
        </dl>
        <ol className="steps">
          {steps.map((step) => (
            <li key={step} className={reached.has(step) ? 'step-done' : ''} aria-current={step === order.status ? 'step' : undefined}>
              {STATUS_TEXT[step]}
              {reached.has(step) ? <time dateTime={reached.get(step)}>{timeOf(reached.get(step)!)}</time> : <span className="sr-only">, not yet</span>}
            </li>
          ))}
        </ol>
        <p className="hint">
          Quoted {order.quoted_eta_minutes} min.
          {order.simulation.accelerated && ` This delivery is simulated: each minute takes ${order.simulation.seconds_per_quoted_minute} seconds.`}
          {!genie.liveUpdates && order.can_cancel && ' Reconnecting for live updates.'}
        </p>
        {problem && <p className="alert" role="alert">{problem}</p>}
        {order.can_cancel && (
          <button type="button" className="secondary" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? 'Cancelling…' : 'Cancel this order'}
          </button>
        )}
      </section>
    </div>
  );
}
