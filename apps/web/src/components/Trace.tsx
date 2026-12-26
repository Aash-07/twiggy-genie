import type { ChatEvent } from '@twiggy/contracts';

type Of<T extends ChatEvent['type']> = Extract<ChatEvent, { type: T }>;
export const pick = <T extends ChatEvent['type']>(events: readonly ChatEvent[], type: T) =>
  events.filter((event): event is Of<T> => event.type === type);

const show = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));
const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** What was actually called and what came back. Confirmation IDs are removed by the server. */
export function Trace({ events }: { events: readonly ChatEvent[] }) {
  const [intent] = pick(events, 'intent');
  const [end] = pick(events, 'turn.completed');
  const results = new Map(pick(events, 'tool.result').map((event) => [event.call_id, event]));
  const calls = pick(events, 'tool.started');
  if (!end || (!calls.length && !intent)) return null;
  const { metrics } = end;
  const summary = calls.length ? `${calls.length} ${calls.length === 1 ? 'check' : 'checks'}, ${seconds(metrics.elapsed_ms)}` : seconds(metrics.elapsed_ms);
  return (
    <details className="trace">
      <summary>How Genie worked this out ({summary})</summary>
      {intent && intent.understood.length > 0 && (
        <p>
          Understood: {intent.understood.join(', ')}. Read by {intent.source === 'model' ? 'the language model, then checked against your words' : 'simple rules'}.
        </p>
      )}
      <ol>
        {calls.map((call) => {
          const result = results.get(call.call_id);
          return (
            <li key={call.call_id} className={result && !result.ok ? 'trace-refused' : ''}>
              <code>{call.tool}</code>
              {result && <span className="trace-result">{result.summary} <span className="trace-time">{seconds(result.elapsed_ms)}</span></span>}
              {Object.keys(call.arguments).length > 0 && (
                <code className="trace-args">
                  {Object.entries(call.arguments).map(([name, value]) => `${name}: ${show(value)}`).join('\n')}
                </code>
              )}
            </li>
          );
        })}
      </ol>
      <p className="hint">
        {metrics.model
          ? `${metrics.model}, ${metrics.model_calls} ${metrics.model_calls === 1 ? 'call' : 'calls'}` +
            (metrics.input_tokens === null ? '' : `, ${metrics.input_tokens.toLocaleString('en-IN')} tokens in and ${(metrics.output_tokens ?? 0).toLocaleString('en-IN')} out`)
          : 'No language model is connected, so simple rules read your message'}
        . Every check ran on the same MCP server that other assistants use.
      </p>
    </details>
  );
}
