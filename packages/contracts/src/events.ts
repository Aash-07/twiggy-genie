import { z } from 'zod';
import { ErrorBodySchema } from './errors.ts';
import { CartOutput, DishFactsSchema, OrderOutput, PreviewOrderOutput } from './tools.ts';

/** The preview as the browser sees it. The confirmation_id never leaves the server. */
export const PublicPreviewSchema = PreviewOrderOutput.omit({ confirmation_id: true, instructions: true });
export type PublicPreview = z.infer<typeof PublicPreviewSchema>;

export const OptionCardSchema = z.strictObject({
  ...DishFactsSchema.shape,
  restaurant_name: z.string(),
  quantity: z.int().positive(),
  position: z.int().positive(),
  evidence: z.array(z.string()),
});
export type OptionCard = z.infer<typeof OptionCardSchema>;

const base = { seq: z.int().nonnegative() };

export const ChatEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('turn.started'), turn_id: z.string() }),
  z.strictObject({
    ...base,
    type: z.literal('intent'),
    source: z.enum(['model', 'rules', 'action']).describe('What interpreted the message.'),
    goal: z.string(),
    understood: z.array(z.string()).describe('Plain-language facts used, safe to show.'),
    elapsed_ms: z.number(),
  }),
  z.strictObject({
    ...base,
    type: z.literal('tool.started'),
    call_id: z.string(),
    tool: z.string(),
    arguments: z.record(z.string(), z.unknown()).describe('Arguments with confirmation IDs removed.'),
    chosen_by: z.enum(['model', 'controller']),
  }),
  z.strictObject({
    ...base,
    type: z.literal('tool.result'),
    call_id: z.string(),
    tool: z.string(),
    ok: z.boolean(),
    summary: z.string(),
    count: z.int().nullable(),
    elapsed_ms: z.number(),
    error: ErrorBodySchema.nullable(),
  }),
  z.strictObject({ ...base, type: z.literal('text.delta'), text: z.string() }),
  z.strictObject({ ...base, type: z.literal('options'), options: z.array(OptionCardSchema), exact: z.boolean() }),
  z.strictObject({ ...base, type: z.literal('cart'), cart: CartOutput }),
  z.strictObject({
    ...base,
    type: z.literal('policy.blocked'),
    code: z.string(),
    message: z.string(),
    cart_unchanged: z.boolean(),
  }),
  z.strictObject({ ...base, type: z.literal('question'), kind: z.string(), text: z.string() }),
  z.strictObject({
    ...base,
    type: z.literal('approval.required'),
    preview: PublicPreviewSchema,
    evidence: z.array(z.string()),
  }),
  z.strictObject({ ...base, type: z.literal('approval.closed'), reason: z.string() }),
  z.strictObject({ ...base, type: z.literal('order'), order: OrderOutput }),
  z.strictObject({ ...base, type: z.literal('notice'), code: z.string(), message: z.string() }),
  z.strictObject({
    ...base,
    type: z.literal('turn.completed'),
    outcome: z.string(),
    metrics: z.strictObject({
      elapsed_ms: z.number(),
      tool_calls: z.int(),
      failed_tool_calls: z.int(),
      model_calls: z.int(),
      model: z.string().nullable(),
      input_tokens: z.int().nullable(),
      output_tokens: z.int().nullable(),
      cost_usd: z.number().nullable(),
      degraded: z.boolean(),
    }),
  }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;
type WithoutSeq<T> = T extends unknown ? Omit<T, 'seq'> : never;
export type ChatEventInput = WithoutSeq<ChatEvent>;

/** A user turn is either free text or one explicit button press. */
export const TurnRequest = z.strictObject({
  turn_id: z.uuid().describe('Client-generated. Resending the same ID replays the stored result.'),
  text: z.string().trim().min(1).max(1000).optional(),
  action: z
    .discriminatedUnion('type', [
      z.strictObject({ type: z.literal('approve'), preview_id: z.uuid() }),
      z.strictObject({ type: z.literal('decline'), preview_id: z.uuid() }),
      z.strictObject({ type: z.literal('choose'), dish_id: z.string().max(20) }),
      z.strictObject({ type: z.literal('review') }),
    ])
    .optional(),
  seen_preview_id: z.uuid().nullish().describe('Preview on screen when the user sent this turn.'),
});
export type TurnRequest = z.infer<typeof TurnRequest>;

export const TurnView = z.strictObject({
  turn_id: z.string(),
  user_text: z.string(),
  status: z.enum(['running', 'complete', 'failed']),
  created_at: z.iso.datetime(),
  events: z.array(ChatEventSchema),
});
export type TurnView = z.infer<typeof TurnView>;
