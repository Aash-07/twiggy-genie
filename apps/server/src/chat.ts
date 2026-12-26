import { EventEmitter } from 'node:events';
import { type AgentDeps, type Lexicon, type LlmProvider, initialState, lexiconFrom, loadState, runTurn } from '@twiggy/agent';
import type { ChatEvent, ChatEventInput, TurnRequest, TurnView } from '@twiggy/contracts';
import {
  type CommerceContext, type Principal, catalogueNames, claimTurn, currentConversation, dropAgentToken, finishTurn, getProfile,
  isPreviewOpen, issueAgentToken, listTurns, loadConversation, saveConversation, startConversation,
} from '@twiggy/commerce';
import type { Config } from './config.ts';
import type { Logger } from './logger.ts';
import { seal, unseal } from './seal.ts';

/** A turn in progress. It belongs to the server, not to the connection that started it. */
class LiveTurn {
  readonly events: ChatEvent[] = [];
  done = false;
  readonly #emitter = new EventEmitter().setMaxListeners(50);

  push = (event: ChatEventInput): void => {
    const full = { ...event, seq: this.events.length };
    this.events.push(full);
    this.#emitter.emit('event', full);
  };
  finish(): void {
    this.done = true;
    this.#emitter.emit('done');
  }
  /** Replays what was missed, then follows. Returns an unsubscribe function. */
  follow(after: number, onEvent: (event: ChatEvent) => void, onDone: () => void): () => void {
    for (const event of this.events) if (event.seq > after) onEvent(event);
    if (this.done) {
      onDone();
      return () => undefined;
    }
    this.#emitter.on('event', onEvent);
    this.#emitter.once('done', onDone);
    return () => {
      this.#emitter.off('event', onEvent);
      this.#emitter.off('done', onDone);
    };
  }
}

const describeAction = (request: TurnRequest): string => {
  if (request.text) return request.text;
  return { approve: '[Confirmed]', decline: '[Cancelled]', choose: '[Picked an option]', review: '[Asked for the bill]' }[request.action!.type];
};

export interface ChatView {
  conversation_id: string;
  turns: TurnView[];
  /** The summary that can still be approved, if any. */
  open_preview_id: string | null;
  assistant: { mode: 'model' | 'basic'; model: string | null };
}

export class ChatService {
  readonly #ctx: CommerceContext;
  readonly #config: Config;
  readonly #log: Logger;
  readonly #llm: LlmProvider | null;
  readonly #live = new Map<string, LiveTurn>();
  #lexicon: Promise<Lexicon> | null = null;

  constructor(deps: { ctx: CommerceContext; config: Config; log: Logger; llm: LlmProvider | null }) {
    this.#ctx = deps.ctx;
    this.#config = deps.config;
    this.#log = deps.log;
    this.#llm = deps.llm;
  }

  get assistant(): ChatView['assistant'] {
    return { mode: this.#llm ? 'model' : 'basic', model: this.#llm?.model ?? null };
  }

  /** The words menus use, read once. A failed read is tried again next time. */
  #words(): Promise<Lexicon> {
    this.#lexicon ??= catalogueNames(this.#ctx.db)
      .then(lexiconFrom)
      .catch((error: unknown) => {
        this.#lexicon = null;
        throw error;
      });
    return this.#lexicon;
  }

  async view(principal: Principal, id?: string): Promise<ChatView> {
    const conversationId = id ?? (await currentConversation(this.#ctx, principal, initialState()));
    const [turns, row] = await Promise.all([
      listTurns(this.#ctx, principal, conversationId),
      loadConversation(this.#ctx, principal, conversationId),
    ]);
    const { checkout } = loadState(row.state);
    // The cart may have been edited outside the chat, so the stored summary is asked, not assumed.
    const open = checkout && row.sealedConfirmation && (await isPreviewOpen(this.#ctx, principal, checkout.previewId));
    return { conversation_id: conversationId, turns, open_preview_id: open ? checkout.previewId : null, assistant: this.assistant };
  }

  async start(principal: Principal): Promise<ChatView> {
    return this.view(principal, await startConversation(this.#ctx, principal, initialState()));
  }

  /** Starts the turn, or joins the one already stored under the same ID. */
  async submit(principal: Principal, conversationId: string, request: TurnRequest): Promise<LiveTurn> {
    const receivedAt = this.#ctx.clock.now();
    const key = `${conversationId}:${request.turn_id}`;
    const claimed = await claimTurn(this.#ctx, principal, conversationId, request.turn_id, describeAction(request));
    if (claimed.kind === 'existing') {
      const running = this.#live.get(key);
      if (running) return running;
      const stored = new LiveTurn();
      stored.events.push(...claimed.turn.events);
      stored.finish();
      return stored;
    }
    const live = new LiveTurn();
    this.#live.set(key, live);
    live.push({ type: 'turn.started', turn_id: request.turn_id });
    // Not awaited: a closed browser tab must not stop a turn halfway.
    void this.#run(principal, conversationId, claimed.rowId, request, receivedAt, live).finally(() => {
      live.finish();
      this.#live.delete(key);
    });
    return live;
  }

  async #run(
    principal: Principal, conversationId: string, rowId: string, request: TurnRequest, receivedAt: Date, live: LiveTurn,
  ): Promise<void> {
    const started = performance.now();
    const log = this.#log.child({ turn: request.turn_id });
    let tokenId: string | null = null;
    try {
      const [row, profile, lexicon, issued] = await Promise.all([
        loadConversation(this.#ctx, principal, conversationId),
        getProfile(this.#ctx, principal),
        this.#words(),
        issueAgentToken(this.#ctx, principal),
      ]);
      tokenId = issued.id;
      const deps: AgentDeps = {
        llm: this.#llm,
        lexicon,
        mcpUrl: this.#config.agentMcpUrl,
        now: () => this.#ctx.clock.now(),
        onModelFailure: (error) => log.warn({ reason: (error as Error).message }, 'model call failed'),
      };
      const { APP_SECRET: secret } = this.#config;
      const result = await runTurn(deps, {
        request,
        token: issued.token,
        profile,
        state: loadState(row.state),
        confirmationId: row.sealedConfirmation && unseal(secret, conversationId, row.sealedConfirmation),
        receivedAt,
        emit: live.push,
      });
      await saveConversation(this.#ctx, principal, conversationId, {
        state: result.state,
        sealedConfirmation: result.confirmationId && seal(secret, conversationId, result.confirmationId),
      });
      await finishTurn(this.#ctx, rowId, 'complete', live.events);
      log.info({ outcome: result.outcome, ms: Math.round(performance.now() - started) }, 'turn finished');
    } catch (error) {
      log.error({ err: error }, 'turn failed');
      live.push({ type: 'notice', code: 'turn_failed', message: 'Something went wrong on our side. Check your cart, then try again.' });
      live.push({
        type: 'turn.completed',
        outcome: 'failed',
        metrics: {
          elapsed_ms: Math.round(performance.now() - started), tool_calls: 0, failed_tool_calls: 0, model_calls: 0,
          model: this.#llm?.model ?? null, input_tokens: null, output_tokens: null, cost_usd: null, degraded: false,
        },
      });
      await finishTurn(this.#ctx, rowId, 'failed', live.events).catch(() => undefined);
    } finally {
      if (tokenId) await dropAgentToken(this.#ctx, principal, tokenId).catch(() => undefined);
    }
  }
}
