import type { LlmProvider, LlmToolCall, StructuredRequest, ToolRequest, Usage } from '@twiggy/agent';
import type { z } from 'zod';

const usage: Usage = { inputTokens: 10, outputTokens: 5, costUsd: 0.0001 };

/**
 * A stand-in that returns whatever a test tells it to. It exists to prove that
 * the controller stays safe when a model misbehaves. It is never used for evals.
 */
export class ScriptedLlm implements LlmProvider {
  readonly model = 'scripted-test-stub';
  readonly toolRequests: ToolRequest[] = [];
  readonly prompts: string[] = [];
  onStructured: (request: { system: string; user: string }) => unknown = () => {
    throw new Error('No structured reply scripted.');
  };
  onTools: (request: ToolRequest, round: number) => LlmToolCall[] = () => [];

  async structured<T extends z.ZodType>(request: StructuredRequest<T>) {
    this.prompts.push(request.system, request.user);
    return { value: request.schema.parse(await this.onStructured(request)), usage };
  }
  async callTools(request: ToolRequest) {
    this.toolRequests.push(request);
    this.prompts.push(request.system, JSON.stringify(request.messages));
    const calls = this.onTools(request, request.messages.filter((message) => message.role === 'assistant').length);
    return { calls, native: { calls }, usage };
  }
}
