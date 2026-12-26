import type { LlmMessage, LlmProvider, LlmTool, Usage } from './llm.ts';

export interface LoopTool<T> {
  tool: LlmTool;
  /** `done` ends the loop. Everything else is fed back to the model. */
  run(input: unknown): Promise<{ reply: string; isError?: boolean; done?: T }>;
}

/**
 * A bounded tool loop. The model only ever sees the tools passed in, so what
 * it may do is decided by the state machine before the first call.
 */
export async function runLoop<T>(
  llm: LlmProvider,
  options: { system: string; user: string; tools: readonly LoopTool<T>[]; maxRounds: number },
  onUsage: (usage: Usage) => void,
): Promise<T | null> {
  const messages: LlmMessage[] = [{ role: 'user', text: options.user }];
  const tools = options.tools.map((entry) => entry.tool);
  for (let round = 0; round < options.maxRounds; round++) {
    const { calls, native, usage } = await llm.callTools({ system: options.system, messages, tools });
    onUsage(usage);
    if (calls.length === 0) return null;
    messages.push({ role: 'assistant', native });
    const results: Extract<LlmMessage, { role: 'tool' }>['results'] = [];
    for (const call of calls) {
      const entry = options.tools.find((candidate) => candidate.tool.name === call.name);
      const outcome = entry
        ? await entry.run(call.input)
        : { reply: `There is no tool called ${call.name} at this step.`, isError: true };
      if (outcome.done !== undefined) return outcome.done;
      results.push({ id: call.id, content: outcome.reply, isError: outcome.isError ?? false });
    }
    messages.push({ role: 'tool', results });
  }
  return null;
}
