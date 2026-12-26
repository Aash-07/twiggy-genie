import type { CartLinkView, CartView, ChatEvent, ErrorBody, GroupView, OrderHistoryResult, OrderView, ProfileView, TurnRequest, TurnView } from '@twiggy/contracts';

export type Problem = Omit<Pick<ErrorBody, 'code' | 'message' | 'next_action'>, 'code'> & { code: ErrorBody['code'] | 'OFFLINE' };

export class ApiError extends Error {
  readonly body: Problem;
  constructor(body: Problem) {
    super(body.message);
    this.body = body;
  }
}

const OFFLINE: Problem = { code: 'OFFLINE', message: 'Twiggy cannot be reached. Check your connection, then try again.' };
export const messageOf = (error: unknown): string =>
  error instanceof ApiError ? error.message : 'Something went wrong on this page. Reload it, then try again.';

let csrf = '';

async function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method === 'GET' ? {} : { 'X-CSRF-Token': csrf }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(OFFLINE);
  }
  if (response.ok) return response;
  const reply = (await response.json().catch(() => null)) as { error?: Problem } | null;
  // No typed body means a proxy answered for a server that is down.
  throw new ApiError(reply?.error ?? OFFLINE);
}

async function call<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const response = await request(method, path, body, headers);
  if (response.status === 204) return undefined as T;
  const json = (await response.json()) as T & { csrf_token?: string };
  if (json.csrf_token) csrf = json.csrf_token;
  return json;
}

export interface ChatView {
  conversation_id: string;
  turns: TurnView[];
  open_preview_id: string | null;
  assistant: { mode: 'model' | 'basic'; model: string | null };
}
export interface AccessToken {
  id: string;
  label: string;
  hint: string;
  created_at: string;
  expires_at: string;
  active: boolean;
}
export interface GuestInput {
  diet: ProfileView['diet'];
  allergens: ProfileView['allergens'];
  budget: number;
  address: { line: string; city: ProfileView['address']['city'] };
}
export interface Credentials {
  email: string;
  password: string;
}
type SignedIn = { profile: ProfileView };

export const api = {
  me: () => call<SignedIn>('GET', '/me'),
  guest: (input: GuestInput) => call<SignedIn>('POST', '/auth/guest', input),
  login: (input: Credentials) => call<SignedIn>('POST', '/auth/login', input),
  keep: (input: Credentials & { name: string }) => call<SignedIn>('POST', '/auth/keep', input),
  logout: () => call<void>('POST', '/auth/logout'),
  saveProfile: (input: Partial<GuestInput>) => call<{ profile: ProfileView; cart: CartView }>('PATCH', '/profile', input),
  tokens: async () => (await call<{ tokens: AccessToken[] }>('GET', '/tokens')).tokens,
  createToken: (label: string) => call<{ id: string; token: string }>('POST', '/tokens', { label }),
  revokeToken: (id: string) => call<void>('DELETE', `/tokens/${id}`),
  chat: () => call<ChatView>('GET', '/chat'),
  newChat: () => call<ChatView>('POST', '/chat'),
  cart: () => call<CartView>('GET', '/cart'),
  editCart: (input: Record<string, unknown>) => call<CartView>('POST', '/cart/edit', { ...input, request_id: crypto.randomUUID() }),
  cartLink: () => call<CartLinkView>('GET', '/cart/link'),
  shareCart: () => call<CartLinkView>('POST', '/cart/link'),
  stopSharing: () => call<CartLinkView>('DELETE', '/cart/link'),
  // The code goes in a header so that it never appears in a server log.
  group: (code: string) => call<GroupView>('GET', '/group', undefined, { 'X-Group-Code': code }),
  setPick: (code: string, pick: { dish_id: string; quantity: number; name: string }) =>
    call<GroupView>('PUT', '/group/picks', pick, { 'X-Group-Code': code }),
  orders: async () => (await call<{ orders: OrderView[] }>('GET', '/orders')).orders,
  history: () => call<OrderHistoryResult>('GET', '/orders/history'),
  cancelOrder: (id: string) => call<OrderView>('POST', `/orders/${id}/cancel`),
};

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Sends one turn and follows it to the end. If the connection drops, the same
 * turn_id is sent again with the last event seen. The server then resumes the
 * running turn, so nothing is asked or ordered twice.
 */
export async function followTurn(conversationId: string, turn: TurnRequest, onEvent: (event: ChatEvent) => void): Promise<void> {
  let last = -1;
  let ended = false;
  for (let failures = 0; ; ) {
    try {
      const response = await request('POST', `/chat/${conversationId}/turns`, turn, last >= 0 ? { 'Last-Event-ID': String(last) } : {});
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop()!;
        for (const block of blocks) {
          const data = block.split('\n').find((line) => line.startsWith('data: '));
          if (!data) continue;
          const event = JSON.parse(data.slice(6)) as ChatEvent;
          if (event.seq <= last) continue;
          last = event.seq;
          failures = 0;
          onEvent(event);
          ended ||= event.type === 'turn.completed';
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.body.code !== 'OFFLINE') throw error;
    }
    if (ended) return;
    failures += 1;
    if (failures > 6) throw new ApiError(OFFLINE);
    await pause(Math.min(500 * 2 ** failures, 8000));
  }
}
