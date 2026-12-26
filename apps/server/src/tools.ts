import type { z } from 'zod';
import {
  type AddToCartInput, BusinessError, type CancelOrderInput, type EditCartInput, type ErrorBody, type GetMenuInput,
  type OrderHistoryInput, type PlaceOrderInput, type PreviewOrderInput, type SearchRestaurantsInput, TOOLS, TOOL_NAMES,
  type ToolName, type TrackOrderInput,
} from '@twiggy/contracts';
import {
  type CommerceContext, type Principal, addToCart, cancelOrder, editCart, getMenu, orderHistory, placeOrder, previewOrder,
  searchRestaurants, trackOrder, viewCart,
} from '@twiggy/commerce';
import type { Logger } from './logger.ts';

export const isToolName = (name: string): name is ToolName => (TOOL_NAMES as readonly string[]).includes(name);

export type ToolOutcome =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; error: ErrorBody };

function dispatch(ctx: CommerceContext, principal: Principal, name: ToolName, input: unknown): Promise<object> {
  switch (name) {
    case 'search_restaurants':
      return searchRestaurants(ctx, principal, input as z.infer<typeof SearchRestaurantsInput>);
    case 'get_menu':
      return getMenu(ctx, principal, input as z.infer<typeof GetMenuInput>);
    case 'add_to_cart':
      return addToCart(ctx, principal, input as z.infer<typeof AddToCartInput>);
    case 'view_cart':
      return viewCart(ctx, principal);
    case 'edit_cart':
      return editCart(ctx, principal, input as z.infer<typeof EditCartInput>);
    case 'preview_order':
      return previewOrder(ctx, principal, input as z.infer<typeof PreviewOrderInput>);
    case 'place_order':
      return placeOrder(ctx, principal, input as z.infer<typeof PlaceOrderInput>);
    case 'track_order':
      return trackOrder(ctx, principal, (input as z.infer<typeof TrackOrderInput>).order_id);
    case 'cancel_order':
      return cancelOrder(ctx, principal, (input as z.infer<typeof CancelOrderInput>).order_id);
    case 'get_order_history':
      return orderHistory(ctx, principal, (input as z.infer<typeof OrderHistoryInput>).limit);
  }
}

export function invalidInput(error: z.ZodError): BusinessError {
  const issues = error.issues.slice(0, 5).map((issue) => ({
    field: issue.path.join('.') || (issue.code === 'unrecognized_keys' ? issue.keys.join(', ') : 'input'),
    problem: issue.message,
  }));
  const code = issues.some((issue) => issue.field === 'quantity') ? 'INVALID_QUANTITY' : 'INVALID_INPUT';
  return new BusinessError(code, issues.map((issue) => `${issue.field}: ${issue.problem}`).join('; '), {
    next_action: 'Correct the arguments to match the input schema. Nothing was changed.',
    details: { issues },
  });
}

/** The only way either adapter reaches commerce. REST and MCP share it entirely. */
export async function runTool(
  ctx: CommerceContext,
  log: Logger,
  principal: Principal,
  name: ToolName,
  args: unknown,
  via: 'mcp' | 'rest',
): Promise<ToolOutcome> {
  const started = performance.now();
  const record = (ok: boolean, code?: string) =>
    log.info({ tool: name, via, ok, code, ms: Math.round(performance.now() - started) }, 'tool');
  try {
    const parsed = TOOLS[name].input.safeParse(args ?? {});
    if (!parsed.success) throw invalidInput(parsed.error);
    const result = await dispatch(ctx, principal, name, parsed.data);
    record(true);
    return { ok: true, result: result as Record<string, unknown> };
  } catch (error) {
    if (error instanceof BusinessError) {
      record(false, error.code);
      return { ok: false, error: error.body };
    }
    record(false, 'INTERNAL');
    log.error({ tool: name, err: error }, 'tool failed unexpectedly');
    return {
      ok: false,
      error: { code: 'INTERNAL', message: 'Something went wrong on our side. Check the cart before trying again.' },
    };
  }
}
