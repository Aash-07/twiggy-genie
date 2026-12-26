import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { CartLinkView, CartView, ChatEvent, OrderView, ProfileView, TurnRequest, TurnView } from '@twiggy/contracts';
import { ApiError, type ChatView, api, followTurn, messageOf } from './api.ts';

export interface Turn extends TurnView {
  /** Set when the message never reached Genie or its answer was lost. */
  problem?: string;
}

interface State {
  status: 'loading' | 'ready' | 'failed';
  problem: string | null;
  conversationId: string;
  assistant: ChatView['assistant'];
  turns: Turn[];
  cart: CartView | null;
  /** Why the last cart change was refused, shown on the receipt. */
  cartProblem: string | null;
  cartBusy: boolean;
  /** The open invitation to this cart, and what friends have added. */
  share: CartLinkView;
  /** The one summary that can be approved now. */
  openPreviewId: string | null;
  orders: Record<string, OrderView>;
  liveUpdates: boolean;
}

type Action =
  | { type: 'loaded'; view: ChatView; cart: CartView; share: CartLinkView; orders: OrderView[] }
  | { type: 'load_failed'; problem: string }
  | { type: 'sent'; turn: Turn }
  | { type: 'event'; turnId: string; event: ChatEvent }
  | { type: 'failed'; turnId: string; problem: string }
  | { type: 'cart'; cart: CartView; changed: boolean }
  | { type: 'share'; share: CartLinkView }
  | { type: 'polled'; cart: CartView; share: CartLinkView }
  | { type: 'cart_busy' }
  | { type: 'cart_problem'; problem: string }
  | { type: 'order'; order: OrderView }
  | { type: 'live'; on: boolean };

const start: State = {
  status: 'loading', problem: null, conversationId: '', assistant: { mode: 'basic', model: null }, turns: [], cart: null,
  cartProblem: null, cartBusy: false, share: { link: null, picks: [] }, openPreviewId: null, orders: {}, liveUpdates: false,
};

/** Updates may arrive twice or out of order. The longer timeline is the newer one. */
function withOrder(orders: State['orders'], order: OrderView): State['orders'] {
  const known = orders[order.order_id];
  return known && known.timeline.length >= order.timeline.length ? orders : { ...orders, [order.order_id]: order };
}

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case 'loaded':
      return {
        ...state, status: 'ready', problem: null, conversationId: action.view.conversation_id, assistant: action.view.assistant,
        turns: action.view.turns, cart: action.cart, share: action.share, cartProblem: null, openPreviewId: action.view.open_preview_id,
        orders: action.orders.reduce(withOrder, state.orders),
      };
    case 'load_failed':
      return { ...state, status: 'failed', problem: action.problem };
    case 'sent':
      return { ...state, cartProblem: null, turns: [...state.turns, action.turn] };
    case 'event': {
      const { event } = action;
      const turns = state.turns.map((turn): Turn => {
        if (turn.turn_id !== action.turnId || (turn.events.at(-1)?.seq ?? -1) >= event.seq) return turn;
        return { ...turn, status: event.type === 'turn.completed' ? 'complete' : 'running', events: [...turn.events, event] };
      });
      const next = { ...state, turns };
      if (event.type === 'cart') return { ...next, cart: event.cart };
      if (event.type === 'approval.required') return { ...next, openPreviewId: event.preview.preview_id };
      if (event.type === 'approval.closed') return { ...next, openPreviewId: null };
      if (event.type === 'order') return { ...next, orders: withOrder(state.orders, event.order) };
      return next;
    }
    case 'failed':
      return {
        ...state,
        turns: state.turns.map((turn) => (turn.turn_id === action.turnId ? { ...turn, status: 'failed', problem: action.problem } : turn)),
      };
    case 'cart':
      return { ...state, cart: action.cart, cartProblem: null, cartBusy: false, openPreviewId: action.changed ? null : state.openPreviewId };
    case 'share':
      return { ...state, share: action.share };
    case 'polled': {
      const next = { ...state, share: action.share };
      // A reply that left before our own change arrives after it. The higher version is the newer cart.
      const newer = action.cart.cart_version > (state.cart?.cart_version ?? 0);
      const mine = state.cartBusy || state.turns.at(-1)?.status === 'running';
      return newer && !mine ? { ...next, cart: action.cart, openPreviewId: null } : next;
    }
    case 'cart_busy':
      return { ...state, cartBusy: true, cartProblem: null };
    case 'cart_problem':
      return { ...state, cartBusy: false, cartProblem: action.problem };
    case 'order':
      return { ...state, orders: withOrder(state.orders, action.order) };
    case 'live':
      return { ...state, liveUpdates: action.on };
  }
}

const actionText = { approve: '[Confirmed]', decline: '[Cancelled]', choose: '[Picked an option]', review: '[Asked for the bill]' } as const;

export const POLL_MS = 4000;

export function useGenie(onSignedOut: () => void) {
  const [state, dispatch] = useReducer(reduce, start);
  const busy = state.turns.at(-1)?.status === 'running';
  const signedOut = useRef(onSignedOut);
  useEffect(() => {
    signedOut.current = onSignedOut;
  });

  const lostSession = (error: unknown) => {
    const lost = error instanceof ApiError && error.body.code === 'UNAUTHENTICATED';
    if (lost) signedOut.current();
    return lost;
  };

  const follow = useCallback(async (conversationId: string, request: TurnRequest) => {
    try {
      await followTurn(conversationId, request, (event) => dispatch({ type: 'event', turnId: request.turn_id, event }));
      const [cart, share] = await Promise.all([api.cart(), api.cartLink()]);
      dispatch({ type: 'cart', cart, changed: false });
      dispatch({ type: 'share', share });
    } catch (error) {
      if (!lostSession(error)) dispatch({ type: 'failed', turnId: request.turn_id, problem: messageOf(error) });
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [view, cart, share, orders] = await Promise.all([api.chat(), api.cart(), api.cartLink(), api.orders()]);
      dispatch({ type: 'loaded', view, cart, share, orders });
      // A turn that was running when the page closed is still running on the server. Join it.
      const last = view.turns.at(-1);
      if (last?.status === 'running') await follow(view.conversation_id, { turn_id: last.turn_id, text: last.user_text });
    } catch (error) {
      if (!lostSession(error)) dispatch({ type: 'load_failed', problem: messageOf(error) });
    }
  }, [follow]);

  useEffect(() => {
    void load();
  }, [load]);

  // Order updates arrive on their own stream. The browser reconnects and says which event it saw last.
  const ready = state.status === 'ready';
  useEffect(() => {
    if (!ready) return;
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    const open = () => {
      source = new EventSource('/api/orders/events');
      source.addEventListener('open', () => dispatch({ type: 'live', on: true }));
      source.addEventListener('order', (event) => dispatch({ type: 'order', order: JSON.parse((event as MessageEvent<string>).data) as OrderView }));
      source.addEventListener('error', () => {
        dispatch({ type: 'live', on: false });
        if (source.readyState !== EventSource.CLOSED) return;
        retry = setTimeout(() => {
          api.me().then(open, (error: unknown) => {
            if (!lostSession(error)) retry = setTimeout(open, 5000);
          });
        }, 2000);
      });
    };
    open();
    return () => {
      clearTimeout(retry);
      source.close();
    };
  }, [ready]);

  // While friends can add dishes, look every few seconds. A changed cart also closes the bill on screen.
  const shared = ready && state.share.link !== null;
  useEffect(() => {
    if (!shared) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      Promise.all([api.cart(), api.cartLink()]).then(([cart, share]) => dispatch({ type: 'polled', cart, share }), lostSession);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [shared]);

  const send = (turn: Pick<TurnRequest, 'text' | 'action'>) => {
    if (busy || !ready) return;
    const request: TurnRequest = { ...turn, turn_id: crypto.randomUUID(), seen_preview_id: state.openPreviewId };
    dispatch({
      type: 'sent',
      turn: {
        turn_id: request.turn_id, user_text: turn.text ?? actionText[turn.action!.type], status: 'running',
        created_at: new Date().toISOString(), events: [],
      },
    });
    void follow(state.conversationId, request);
  };

  const editCart = async (input: Record<string, unknown>) => {
    dispatch({ type: 'cart_busy' });
    try {
      const cart = await api.editCart({ ...input, cart_version: state.cart?.cart_version });
      dispatch({ type: 'cart', cart, changed: true });
      // Lowering or removing a line can take away what a friend asked for.
      if (state.share.link || state.share.picks.length) dispatch({ type: 'share', share: await api.cartLink() });
    } catch (error) {
      if (lostSession(error)) return;
      // Another tab or Genie changed it first. Show what is there now.
      if (error instanceof ApiError && error.body.code === 'VERSION_CONFLICT') {
        const cart = await api.cart().catch(() => null);
        if (cart) dispatch({ type: 'cart', cart, changed: true });
      }
      dispatch({ type: 'cart_problem', problem: messageOf(error) });
    }
  };

  return {
    ...state,
    busy,
    say: (text: string) => send({ text }),
    act: (action: NonNullable<TurnRequest['action']>) => send({ action }),
    editCart,
    /** After a profile change the server has already closed any open summary. */
    cartRechecked: (cart: CartView) => dispatch({ type: 'cart', cart, changed: true }),
    shareCart: async () => dispatch({ type: 'share', share: await api.shareCart() }),
    stopSharing: async () => dispatch({ type: 'share', share: await api.stopSharing() }),
    cancelOrder: async (id: string) => dispatch({ type: 'order', order: await api.cancelOrder(id) }),
    reload: load,
    newChat: async () => {
      await api.newChat();
      await load();
    },
  };
}
export type Genie = ReturnType<typeof useGenie>;
export type { ProfileView };
