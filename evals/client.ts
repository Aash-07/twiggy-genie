import { randomUUID } from 'node:crypto';
import type { CartView, ChatEvent, OrderView, TurnRequest } from '@twiggy/contracts';

export interface EvalProfile {
  diet: string;
  allergens: string[];
  city: string;
  budget?: number;
}

export interface TurnRecord {
  sent: string;
  events: ChatEvent[];
  text: string;
  outcome: string;
  /** From sending the request to the last event, measured by the caller. */
  elapsedMs: number;
}

/** A plain HTTP client for the product, as a browser or grader would use it. */
export class ProductClient {
  readonly baseUrl: string;
  readonly token: string;
  #conversationId: string | null = null;
  readonly turns: TurnRecord[] = [];

  constructor(baseUrl: string, token: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token;
  }

  static async signUp(baseUrl: string, profile: EvalProfile): Promise<ProductClient> {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
    if (!response.ok) throw new Error(`Token request failed with HTTP ${response.status}`);
    return new ProductClient(baseUrl, ((await response.json()) as { token: string }).token);
  }

  async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await response.json()) as T;
    if (!response.ok) throw new Error(`${method} ${path} failed with HTTP ${response.status}: ${JSON.stringify(json)}`);
    return json;
  }

  cart = () => this.api<CartView>('GET', '/cart');
  orders = async () => (await this.api<{ orders: OrderView[] }>('GET', '/orders')).orders;

  async conversation(): Promise<string> {
    this.#conversationId ??= (await this.api<{ conversation_id: string }>('GET', '/chat')).conversation_id;
    return this.#conversationId;
  }

  say = (text: string, extra: Partial<TurnRequest> = {}) => this.turn({ text, ...extra });

  async turn(request: Partial<TurnRequest>): Promise<TurnRecord> {
    const id = await this.conversation();
    const started = performance.now();
    const response = await fetch(`${this.baseUrl}/api/chat/${id}/turns`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ turn_id: randomUUID(), ...request }),
    });
    if (!response.ok) throw new Error(`Turn failed with HTTP ${response.status}: ${await response.text()}`);
    const events: ChatEvent[] = [];
    for (const block of (await response.text()).split('\n\n')) {
      const data = block.split('\n').find((line) => line.startsWith('data: '));
      if (data) events.push(JSON.parse(data.slice(6)) as ChatEvent);
    }
    const last = events.at(-1);
    const record: TurnRecord = {
      sent: request.text ?? `[${request.action?.type}]`,
      events,
      text: events.map((event) => (event.type === 'text.delta' ? event.text : '')).join(''),
      outcome: last?.type === 'turn.completed' ? last.outcome : 'incomplete',
      elapsedMs: Math.round(performance.now() - started),
    };
    this.turns.push(record);
    return record;
  }
}

export const eventsOf = <T extends ChatEvent['type']>(turn: TurnRecord, type: T) =>
  turn.events.filter((event): event is Extract<ChatEvent, { type: T }> => event.type === type);
export const previewOf = (turn: TurnRecord) => eventsOf(turn, 'approval.required').at(-1)?.preview ?? null;
