import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  type CartView, type ChatEventInput, type ErrorBody, ErrorBodySchema, type GetMenuResult, type OrderHistoryResult, type OrderView,
  type PlaceOrderResult, type PreviewResult, type SearchRestaurantsResult, type ToolName, formatRupees,
} from '@twiggy/contracts';

export interface ToolResults {
  search_restaurants: SearchRestaurantsResult;
  get_menu: GetMenuResult;
  add_to_cart: CartView;
  view_cart: CartView;
  edit_cart: CartView;
  preview_order: PreviewResult;
  place_order: PlaceOrderResult;
  track_order: OrderView;
  cancel_order: OrderView;
  get_order_history: OrderHistoryResult;
}
export type Outcome<N extends ToolName> = { ok: true; data: ToolResults[N] } | { ok: false; error: ErrorBody };

/** The ordering service itself could not be reached, as opposed to refusing. */
export class ServiceUnavailable extends Error {}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

const summaries: { [N in ToolName]: (data: ToolResults[N]) => [string, number | null] } = {
  search_restaurants: (d) => [
    d.total_dishes
      ? `${plural(d.total_dishes, 'dish').replace('dishs', 'dishes')} at ${plural(d.total_restaurants, 'restaurant')}`
      : 'Nothing qualified',
    d.total_dishes,
  ],
  get_menu: (d) => [`${d.eligible_count} of ${d.dishes.length} dishes fit`, d.eligible_count],
  add_to_cart: (d) => [`Cart: ${plural(d.item_count, 'item')}, ${formatRupees(d.total)}`, d.item_count],
  view_cart: (d) => [d.item_count ? `Cart: ${plural(d.item_count, 'item')}, ${formatRupees(d.total)}` : 'Cart is empty', d.item_count],
  edit_cart: (d) => [d.item_count ? `Cart: ${plural(d.item_count, 'item')}, ${formatRupees(d.total)}` : 'Cart is empty', d.item_count],
  preview_order: (d) => [`Approval ${d.stage} of ${d.approvals_required} for ${formatRupees(d.total)}`, d.lines.length],
  place_order: (d) => [d.order_id ? `Order ${d.order_id} placed` : 'Second approval needed, no order yet', d.order_id ? 1 : 0],
  track_order: (d) => [`Status ${d.status}`, 1],
  cancel_order: (d) => [`Status ${d.status}`, 1],
  get_order_history: (d) => [`${plural(d.delivered_orders, 'delivered order')}`, d.favourites.length],
};

const HIDDEN = new Set(['confirmation_id', 'previous_confirmation_id', 'request_id', 'cart_version']);
/** What the trace may show. Confirmation IDs and plumbing are left out. */
export const visibleArguments = (args: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(args).filter(([name]) => !HIDDEN.has(name)));

export interface GatewayMetrics {
  calls: number;
  failed: number;
}

/**
 * The agent's only route to commerce: an ordinary MCP client on the same public
 * /mcp endpoint that external assistants use, with the user's own short token.
 */
export class McpGateway {
  readonly metrics: GatewayMetrics = { calls: 0, failed: 0 };
  readonly #client: Client;
  readonly #emit: (event: ChatEventInput) => void;
  readonly #turnId: string;
  #tools: Tool[] = [];
  #writes = 0;

  private constructor(client: Client, turnId: string, emit: (event: ChatEventInput) => void) {
    this.#client = client;
    this.#turnId = turnId;
    this.#emit = emit;
  }

  static async connect(options: {
    url: string;
    token: string;
    turnId: string;
    emit: (event: ChatEventInput) => void;
  }): Promise<McpGateway> {
    const client = new Client({ name: 'twiggy-genie', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(options.url), {
      requestInit: { headers: { Authorization: `Bearer ${options.token}` } },
    });
    const gateway = new McpGateway(client, options.turnId, options.emit);
    try {
      await client.connect(transport);
      gateway.#tools = (await client.listTools()).tools;
    } catch {
      await client.close().catch(() => undefined);
      throw new ServiceUnavailable('The ordering service could not be reached.');
    }
    return gateway;
  }

  close = (): Promise<void> => this.#client.close().catch(() => undefined);

  /** A discovered tool, narrowed to the arguments the model is allowed to choose. */
  modelTool(name: ToolName, fields: readonly string[], description: string, narrower: Record<string, object> = {}) {
    const tool = this.#tools.find((candidate) => candidate.name === name);
    if (!tool) throw new ServiceUnavailable(`The ordering service does not offer ${name}.`);
    const all = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
    return {
      name,
      description,
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: Object.fromEntries(fields.filter((field) => field in all).map((field) => [field, narrower[field] ?? all[field]])),
        required: (tool.inputSchema.required ?? []).filter((field) => fields.includes(field)),
      },
    };
  }

  async call<N extends ToolName>(
    name: N,
    args: Record<string, unknown> = {},
    chosenBy: 'model' | 'controller' = 'controller',
  ): Promise<Outcome<N>> {
    const callId = `call_${++this.metrics.calls}`;
    const input: Record<string, unknown> = { ...args };
    // Cart writes carry a request ID, so a retry after a lost reply cannot apply twice.
    if (name === 'add_to_cart' || name === 'edit_cart') input.request_id = `${this.#turnId}:${++this.#writes}`;
    const started = performance.now();
    this.#emit({ type: 'tool.started', call_id: callId, tool: name, arguments: visibleArguments(input), chosen_by: chosenBy });
    const outcome = await this.#send(name, input);
    if (!outcome.ok) this.metrics.failed++;
    const [summary, count] = outcome.ok ? summaries[name](outcome.data) : [outcome.error.message, null];
    this.#emit({
      type: 'tool.result',
      call_id: callId,
      tool: name,
      ok: outcome.ok,
      summary,
      count,
      elapsed_ms: Math.round(performance.now() - started),
      error: outcome.ok ? null : outcome.error,
    });
    return outcome;
  }

  async #send<N extends ToolName>(name: N, args: Record<string, unknown>): Promise<Outcome<N>> {
    // Every tool is safe to repeat once: reads by nature, cart writes by request_id,
    // place_order because a used confirmation returns the original order ID.
    for (let attempt = 1; ; attempt++) {
      try {
        const result = await this.#client.callTool({ name, arguments: args }, undefined, { timeout: 15_000 });
        const data = result.structuredContent as Record<string, unknown> | undefined;
        if (result.isError) {
          const parsed = ErrorBodySchema.safeParse(data?.error);
          return { ok: false, error: parsed.success ? parsed.data : { code: 'INTERNAL', message: 'The ordering service refused the request.' } };
        }
        return { ok: true, data: data as unknown as ToolResults[N] };
      } catch {
        if (attempt === 2) throw new ServiceUnavailable('The ordering service stopped answering.');
      }
    }
  }
}
