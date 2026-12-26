import { type ReactNode, useEffect, useRef } from 'react';
import { type OrderView, type ProfileView, formatRupees } from '@twiggy/contracts';
import { STATUS_TEXT, timeOf } from '../format.ts';
import type { Genie, Turn } from '../useGenie.ts';
import { Bill, Evidence, OrderReceipt } from './Receipt.tsx';
import { Trace, pick } from './Trace.tsx';
import { FoodMark } from './marks.tsx';

export const textOf = (turn: Turn) => pick(turn.events, 'text.delta').map((event) => event.text).join('');

const DOING: Record<string, string> = {
  search_restaurants: 'Checking menus', get_menu: 'Reading the menu', add_to_cart: 'Adding to your cart', edit_cart: 'Changing your cart',
  view_cart: 'Looking at your cart', preview_order: 'Working out the bill', place_order: 'Placing your order', track_order: 'Checking your order',
  cancel_order: 'Cancelling your order', get_order_history: 'Looking at past orders',
};
const BUTTON_TURNS: Record<string, string> = {
  '[Confirmed]': 'You confirmed the bill', '[Cancelled]': 'You cancelled the bill', '[Picked an option]': 'You picked one of the dishes',
  '[Asked for the bill]': 'You asked for the bill',
};

const suggestionsFor = (profile: ProfileView): string[] => [
  `Something spicy under ${formatRupees(Math.min(300, profile.budget))} in 30 minutes`,
  profile.diet === 'nonveg' ? 'Show me light chicken dishes' : 'Show me light lunch options',
  'Kuch meetha dikhao',
];

export function Conversation({ genie, profile, onEdit }: { genie: Genie; profile: ProfileView; onEdit: () => void }) {
  const { turns, orders } = genie;
  const talk = useRef<HTMLDivElement>(null);
  const items = timeline(turns, orders);
  const answered = turns.reduce((sum, turn) => sum + turn.events.length + 1, 0);
  // Follow the answer as it grows, but keep its first line in view when it is taller than the screen.
  useEffect(() => {
    const view = talk.current!.parentElement!;
    const latest = talk.current!.querySelector<HTMLElement>('.turn:last-of-type');
    if (!latest) return;
    const fits = view.scrollHeight - latest.offsetTop <= view.clientHeight;
    // Except for a bill: there the total and the button matter more than the words above it.
    const bill = latest.querySelector<HTMLElement>('#open-bill');
    if (bill && !fits) bill.scrollIntoView({ block: bill.offsetHeight < view.clientHeight ? 'end' : 'start' });
    else view.scrollTop = fits ? view.scrollHeight : latest.offsetTop - 12;
  }, [answered]);
  // An order update should not pull someone away from what they are reading.
  useEffect(() => {
    const view = talk.current!.parentElement!;
    if (view.scrollHeight - view.scrollTop - view.clientHeight < 120) view.scrollTop = view.scrollHeight;
  }, [items.length]);

  const last = turns.at(-1);
  return (
    <div className="talk" ref={talk}>
      {!turns.length && <Opening genie={genie} profile={profile} />}
      {items.map((item) =>
        'turn' in item ? (
          <TurnView key={item.turn.turn_id} turn={item.turn} genie={genie} receipts={item.receipts} onEdit={onEdit} />
        ) : (
          <p key={item.key} className="update">
            {STATUS_TEXT[item.status]}
            {item.restaurant && `, ${item.restaurant}`} <time dateTime={item.at}>{timeOf(item.at)}</time>
          </p>
        ),
      )}
      {/* Read out once, when the answer is whole, rather than word by word. */}
      <p className="sr-only" role="status">
        {last?.status === 'running' ? 'Genie is working on it' : last ? textOf(last) : ''}
      </p>
    </div>
  );
}

type Item =
  | { turn: Turn; receipts: OrderView[] }
  | { key: string; at: string; status: keyof typeof STATUS_TEXT; restaurant: string };

/** Turns and order updates in time order. An update has one place, found by its event ID. */
function timeline(turns: readonly Turn[], orders: Genie['orders']): Item[] {
  const placed = new Set<string>();
  const cancelledInChat = new Set<string>();
  const items: { at: string; item: Item }[] = turns.map((turn) => {
    const receipts: OrderView[] = [];
    for (const { order } of pick(turn.events, 'order')) {
      if (order.status === 'CANCELLED') cancelledInChat.add(order.order_id);
      if (placed.has(order.order_id)) continue;
      placed.add(order.order_id);
      receipts.push(orders[order.order_id] ?? order);
    }
    return { at: turn.created_at, item: { turn, receipts } };
  });
  for (const id of placed) {
    const order = orders[id];
    for (const event of order?.timeline ?? []) {
      if (event.status === 'PLACED' || (event.status === 'CANCELLED' && cancelledInChat.has(id))) continue;
      items.push({ at: event.at, item: { key: `${id}-${event.event_id}`, at: event.at, status: event.status, restaurant: order!.restaurant.name } });
    }
  }
  return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(({ item }) => item);
}

function Opening({ genie, profile }: { genie: Genie; profile: ProfileView }) {
  return (
    <section className="opening">
      <h2>What are you craving?</h2>
      <p>Say it your way: a dish, a mood, a price, how soon. Genie shows you the bill before anything is ordered.</p>
      <ul>
        {suggestionsFor(profile).map((text) => (
          <li key={text}>
            <button type="button" className="suggestion" disabled={genie.busy} onClick={() => genie.say(text)}>{text}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TurnView({ turn, genie, receipts, onEdit }: { turn: Turn; genie: Genie; receipts: OrderView[]; onEdit: () => void }) {
  const text = textOf(turn);
  const running = turn.status === 'running';
  const isLast = genie.turns.at(-1)?.turn_id === turn.turn_id;
  const doing = pick(turn.events, 'tool.started').at(-1)?.tool;
  const blocks = pick(turn.events, 'policy.blocked');
  const parts: ReactNode[] = [];
  for (const event of turn.events) {
    if (event.type === 'options') {
      parts.push(
        <ul className="options" key={event.seq} aria-label={event.exact ? 'Dishes that match' : 'Other dishes'}>
          {event.options.map((dish) => (
            <li key={dish.dish_id}>
              <div className="option-head">
                <FoodMark type={dish.veg_type} />
                <span className="option-name">{dish.name}</span>
                <span className="line-money">{formatRupees(dish.price)}</span>
              </div>
              <p className="hint">{dish.restaurant_name}, rated {dish.rating}</p>
              <Evidence facts={dish.evidence} />
              <button
                type="button" className="secondary" disabled={genie.busy || !isLast} aria-label={`Choose ${dish.name} from ${dish.restaurant_name}`}
                onClick={() => genie.act({ type: 'choose', dish_id: dish.dish_id })}
              >
                Choose{dish.quantity > 1 && ` ${dish.quantity}`}
              </button>
            </li>
          ))}
        </ul>,
      );
    } else if (event.type === 'approval.required') {
      parts.push(
        <Bill
          key={event.seq} preview={event.preview} evidence={event.evidence} genie={genie} onEdit={onEdit}
          closedBecause={closingReason(genie.turns, turn, event.seq)}
        />,
      );
    } else if (event.type === 'notice' && event.code !== 'open_profile') {
      parts.push(<p key={event.seq} className="note">{event.message}</p>);
    }
  }
  return (
    <article className="turn">
      {BUTTON_TURNS[turn.user_text] ? (
        <p className="pressed">{BUTTON_TURNS[turn.user_text]}</p>
      ) : (
        <p className="said"><span className="sr-only">You said: </span>{turn.user_text}</p>
      )}
      <div className="reply">
        {text && <p className={blocks.length ? 'reply-text reply-blocked' : 'reply-text'}>{text}</p>}
        {/* The refusal itself, when the reply worded it differently. */}
        {blocks.filter((block) => !text.includes(block.message)).map((block) => (
          <p key={block.seq} className="alert">{block.message}{block.cart_unchanged && !/unchanged/i.test(block.message) && ' Cart unchanged.'}</p>
        ))}
        {parts}
        {receipts.map((order) => <OrderReceipt key={order.order_id} order={order} genie={genie} />)}
        {running && <p className="doing" aria-hidden="true">{doing ? DOING[doing] : 'Reading your message'}<i /></p>}
        {turn.problem && (
          <p className="alert" role="alert">
            {turn.problem}{' '}
            <button type="button" className="link" onClick={() => void genie.reload()}>Check what happened</button>
          </p>
        )}
        {turn.status === 'failed' && !turn.problem && !text && !parts.length && (
          <p className="alert">Genie was interrupted before it could answer. Check your cart, then ask again.</p>
        )}
        <Trace events={turn.events} />
      </div>
    </article>
  );
}

/** Why a bill stopped counting: the first closing event after it was shown. */
function closingReason(turns: readonly Turn[], from: Turn, seq: number): string | null {
  for (const turn of turns.slice(turns.indexOf(from))) {
    const closed = pick(turn.events, 'approval.closed').find((event) => turn !== from || event.seq > seq);
    if (closed) return closed.reason;
  }
  return null;
}
