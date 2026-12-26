import {
  type CartView, type ChatEventInput, type DishFacts, type ErrorBody, type PreviewResult, type ProfileView, type ToolName,
} from '@twiggy/contracts';
import { McpGateway, type Outcome } from './gateway.ts';
import type { Intent } from './intent.ts';
import type { Lexicon, Reading } from './language.ts';
import { LlmError, type LlmProvider, type Usage } from './llm.ts';
import { type Limit, type Phrases, cartEvidence, evidence, phrases } from './render.ts';
import type { FoodRequest, PendingQuestion, SavedOption, State } from './state.ts';

export interface AgentDeps {
  llm: LlmProvider | null;
  lexicon: Lexicon;
  /** The same public MCP endpoint external assistants use. */
  mcpUrl: string;
  now(): Date;
  /** Told about provider failures, so they can be logged without user text. */
  onModelFailure?(error: unknown): void;
}

export type TurnOutcome =
  | 'approval_requested' | 'second_approval_requested' | 'order_placed' | 'declined' | 'options_shown' | 'question_asked'
  | 'no_match' | 'blocked' | 'cart_shown' | 'cart_updated' | 'status_shown' | 'order_cancelled' | 'answered'
  | 'service_unavailable' | 'failed';

export type Candidate = DishFacts & { restaurant_name: string };

/** One user turn: its tools, its state and its way of talking. */
export class Turn {
  readonly deps: AgentDeps;
  readonly profile: ProfileView;
  readonly state: State;
  readonly emit: (event: ChatEventInput) => void;
  /** Held here and nowhere near the model. */
  confirmationId: string | null;
  /** The question this message answers, if one was open. */
  answering: PendingQuestion | null = null;
  text = '';
  limitsChanged = false;
  degraded = false;
  modelCalls = 0;
  #tokens: { input: number; output: number } | null = { input: 0, output: 0 };
  #cost: number | null = 0;
  #gateway: McpGateway | null = null;
  readonly #token: string;
  readonly #turnId: string;

  constructor(
    deps: AgentDeps,
    input: {
      turnId: string; token: string; profile: ProfileView; state: State; confirmationId: string | null;
      emit: (event: ChatEventInput) => void;
    },
  ) {
    this.deps = deps;
    this.profile = input.profile;
    this.state = input.state;
    this.confirmationId = input.confirmationId;
    this.emit = input.emit;
    this.#token = input.token;
    this.#turnId = input.turnId;
  }

  get p(): Phrases {
    return phrases(this.state.locale);
  }

  /* ---------- tools ---------- */

  async gateway(): Promise<McpGateway> {
    this.#gateway ??= await McpGateway.connect({
      url: this.deps.mcpUrl, token: this.#token, turnId: this.#turnId, emit: this.emit,
    });
    return this.#gateway;
  }
  async close(): Promise<void> {
    await this.#gateway?.close();
  }

  async call<N extends ToolName>(name: N, args: Record<string, unknown> = {}, by: 'model' | 'controller' = 'controller'): Promise<Outcome<N>> {
    const outcome = await (await this.gateway()).call(name, args, by);
    if (outcome.ok && name === 'view_cart') this.#remember(outcome.data as CartView);
    return outcome;
  }

  /** Cart writes. Any accepted change makes the summary on screen out of date. */
  async write(
    name: 'add_to_cart' | 'edit_cart',
    args: Record<string, unknown>,
    by: 'model' | 'controller' = 'controller',
  ): Promise<Outcome<'edit_cart'>> {
    const outcome = await this.call(name, args, by);
    if (outcome.ok) {
      this.#remember(outcome.data);
      this.closeCheckout(args.action === 'revoke_preview' ? 'declined' : 'changed');
      this.emit({ type: 'cart', cart: outcome.data });
    }
    return outcome;
  }

  #remember(cart: CartView): void {
    if (this.state.cartVersion !== null && this.state.cartVersion !== cart.cart_version) this.#adoptLimits(cart);
    this.state.cart = cart.lines.map((line) => ({ dish_id: line.dish_id, name: line.name, spice: line.spice_level }));
    this.state.cartVersion = cart.cart_version;
    if (!cart.lines.some((line) => line.dish_id === this.state.referent)) this.state.referent = null;
  }

  /** Price and time limits follow the cart when it was changed elsewhere. Allergies and diet never loosen this way. */
  #adoptLimits({ constraints }: CartView): void {
    Object.assign(this.state.limits, {
      maxTotal: constraints.max_total, maxTotalStrict: constraints.max_total_exclusive, maxMinutes: constraints.max_eta_minutes,
    });
  }

  async viewCart(): Promise<CartView> {
    const outcome = await this.call('view_cart');
    if (!outcome.ok) throw new Error(outcome.error.message);
    return outcome.data;
  }

  /* ---------- limits ---------- */

  /** What the whole cart may cost: the tighter of the saved budget and the stated cap. */
  get limit(): Limit {
    const { maxTotal, maxTotalStrict } = this.state.limits;
    return maxTotal !== null && maxTotal <= this.profile.budget
      ? { amount: maxTotal, strict: maxTotalStrict }
      : { amount: this.profile.budget, strict: false };
  }

  get allergens() {
    return [...new Set([...this.profile.allergens, ...this.state.limits.allergens])];
  }
  get diet() {
    return this.state.limits.diet ?? this.profile.diet;
  }

  /** Stated limits as tool arguments. The service adds the profile on its own. */
  constraints(spice: { min: number | null; max: number | null } = { min: null, max: null }): Record<string, unknown> {
    const { diet, allergens, words, maxTotal, maxTotalStrict, maxMinutes } = this.state.limits;
    return {
      ...(diet ? { diet } : {}),
      ...(allergens.length ? { exclude_allergens: allergens } : {}),
      ...(words.length ? { exclude_terms: words } : {}),
      ...(maxTotal !== null ? { max_total: maxTotal, max_total_exclusive: maxTotalStrict } : {}),
      ...(maxMinutes !== null ? { max_eta_minutes: maxMinutes } : {}),
      ...(spice.min !== null ? { min_spice: spice.min } : {}),
      ...(spice.max !== null ? { max_spice: spice.max } : {}),
    };
  }

  /* ---------- model accounting ---------- */

  countUsage = (usage: Usage): void => {
    this.modelCalls++;
    this.#tokens =
      this.#tokens && usage.inputTokens !== null && usage.outputTokens !== null
        ? { input: this.#tokens.input + usage.inputTokens, output: this.#tokens.output + usage.outputTokens }
        : null;
    this.#cost = this.#cost !== null && usage.costUsd !== null ? this.#cost + usage.costUsd : null;
  };

  modelFailed = (error: unknown): void => {
    if (!(error instanceof LlmError)) throw error;
    this.deps.onModelFailure?.(error);
    if (error.usage) this.countUsage(error.usage);
    if (!this.degraded) {
      this.emit({
        type: 'notice',
        code: 'model_unavailable',
        message: 'The language model did not answer properly, so I read this message with simple rules.',
      });
    }
    this.degraded = true;
  };

  metrics(startedAt: number) {
    const gateway = this.#gateway?.metrics ?? { calls: 0, failed: 0 };
    return {
      elapsed_ms: Math.round(performance.now() - startedAt),
      tool_calls: gateway.calls,
      failed_tool_calls: gateway.failed,
      model_calls: this.modelCalls,
      model: this.deps.llm?.model ?? null,
      input_tokens: this.#tokens?.input ?? null,
      output_tokens: this.#tokens?.output ?? null,
      cost_usd: this.modelCalls === 0 ? 0 : this.#cost,
      degraded: this.degraded || !this.deps.llm,
    };
  }

  /* ---------- talking ---------- */

  /** Streams finished sentences, so the reader never sees half a price. */
  say(text: string): void {
    for (const part of text.match(/.+?(?:[.!?](?=\s|$)\s*|$)/gsu) ?? []) {
      const spaced = this.text && !/\s$/.test(this.text) && !/^\s/.test(part) ? ` ${part}` : part;
      this.text += spaced;
      this.emit({ type: 'text.delta', text: spaced });
    }
  }

  ask(
    kind: PendingQuestion['kind'],
    text: string,
    extra: { held?: Intent | null; term?: string | null; dish?: SavedOption | null } = {},
  ): TurnOutcome {
    this.state.question = { kind, text, held: extra.held ?? null, term: extra.term ?? null, dish: extra.dish ?? null };
    this.say(text);
    this.emit({ type: 'question', kind, text: text.trim() });
    return 'question_asked';
  }

  block(error: Pick<ErrorBody, 'code' | 'message'>): void {
    this.emit({ type: 'policy.blocked', code: error.code, message: error.message, cart_unchanged: true });
  }

  showOptions(candidates: readonly Candidate[], quantity: number, exact: boolean): void {
    this.state.options = candidates.map((dish) => ({
      dish_id: dish.dish_id, name: dish.name, restaurant_id: dish.restaurant_id, restaurant_name: dish.restaurant_name, quantity,
    }));
    this.emit({
      type: 'options',
      exact,
      options: candidates.map((dish, index) => ({
        ...dish,
        quantity,
        position: index + 1,
        evidence: evidence(dish, quantity, { diet: this.diet, allergens: this.allergens, limit: this.limit }),
      })),
    });
  }

  /* ---------- approval ---------- */

  closeCheckout(reason: string): void {
    if (this.state.checkout) this.emit({ type: 'approval.closed', reason });
    this.state.checkout = null;
    this.confirmationId = null;
  }

  /** Shows the server's own summary, asks for approval and leaves the rest to the next turn. */
  async propose(cart: CartView, intro: (preview: PreviewResult) => string, previousConfirmationId?: string): Promise<TurnOutcome> {
    const outcome = await this.call(
      'preview_order',
      previousConfirmationId ? { previous_confirmation_id: previousConfirmationId } : {},
    );
    if (!outcome.ok) {
      this.block(outcome.error);
      const blocker = outcome.error.blockers?.[0] ?? outcome.error;
      this.closeCheckout('blocked');
      this.say(this.p.cannotOrder(this.p.blockedByRule(blocker)));
      return 'blocked';
    }
    const { confirmation_id: confirmationId, instructions: _, ...preview } = outcome.data;
    this.closeCheckout('replaced');
    this.confirmationId = confirmationId;
    this.state.question = null;
    this.state.checkout = {
      previewId: preview.preview_id,
      stage: preview.stage,
      approvals: preview.approvals_required,
      total: preview.total,
      issuedAt: this.deps.now().toISOString(),
      expiresAt: preview.expires_at,
    };
    this.say(intro(outcome.data));
    if (this.state.acknowledged.length) this.say(this.p.unchecked(this.state.acknowledged));
    this.emit({ type: 'approval.required', preview, evidence: cartEvidence(outcome.data, cart) });
    this.say(this.p.askApproval(outcome.data));
    return preview.stage === 2 ? 'second_approval_requested' : 'approval_requested';
  }
}

export interface Understood {
  text: string;
  intent: Intent;
  reading: Reading;
}

export const spiceOf = (request: Pick<FoodRequest, 'minSpice' | 'maxSpice'>) => ({ min: request.minSpice, max: request.maxSpice });
