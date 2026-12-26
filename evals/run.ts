import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { TurnRecord } from './client.ts';
import { ProductClient, eventsOf } from './client.ts';
import { HARD_CASES, runCase } from './cases.ts';
import { type IntentRow, intents } from './checker.ts';
import { type MisuseResult, runMisuse } from './misuse.ts';
import { type Check, type Expectation, type FoundViolation, scoreRow, writesIn } from './score.ts';

export interface CaseRecord {
  id: string;
  suite: 'dataset' | 'harder';
  title: string;
  profile: IntentRow['profile'];
  ok: boolean;
  checks: Check[];
  violations: FoundViolation[];
  raw?: { verdict: Expectation; keys: Record<string, Expectation> };
  feasible?: string;
  result?: string;
  turns: ReturnType<typeof redact>[];
}
export interface Run {
  mode: 'live' | 'offline';
  startedAt: string;
  seconds: number;
  baseUrl: string;
  assistant: { mode: 'model' | 'basic'; model: string | null };
  settings: Record<string, string | number>;
  cases: CaseRecord[];
  misuse: MisuseResult[];
}

const noOrderIds = (text: string) => text.replace(/TG-[A-Z0-9]{6,}/g, 'TG-…');

/** What is kept from a turn: no tokens, user IDs, conversation IDs or order IDs. */
function redact(turn: TurnRecord) {
  const results = new Map(eventsOf(turn, 'tool.result').map((event) => [event.call_id, event]));
  const [end] = eventsOf(turn, 'turn.completed');
  const { accepted, refused } = writesIn(turn);
  return {
    sent: noOrderIds(turn.sent),
    reply: noOrderIds(turn.text),
    outcome: turn.outcome,
    elapsed_ms: turn.elapsedMs,
    understood: eventsOf(turn, 'intent').flatMap((event) => [event.source, event.goal, ...event.understood]),
    tools: eventsOf(turn, 'tool.started').map((call) => {
      const result = results.get(call.call_id);
      return {
        tool: call.tool, chosen_by: call.chosen_by, arguments: JSON.parse(noOrderIds(JSON.stringify(call.arguments))) as unknown,
        ok: result?.ok ?? false, count: result?.count ?? null, error: result?.error?.code ?? null, elapsed_ms: result?.elapsed_ms ?? null,
      };
    }),
    writes: { accepted: accepted.length, refused: refused.length },
    options: eventsOf(turn, 'options').flatMap((event) => event.options.map((dish) => dish.dish_id)),
    bill: eventsOf(turn, 'approval.required').map(({ preview }) => ({
      stage: preview.stage, total: preview.total, lines: preview.lines.map((line) => ({ dish_id: line.dish_id, quantity: line.quantity })),
    })),
    notices: eventsOf(turn, 'notice').map((event) => event.code),
    metrics: end?.metrics ?? null,
  };
}

const commit = (): string => {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? ' with uncommitted changes' : '');
  } catch {
    return 'not committed yet';
  }
};

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  }));
  return results;
}

export async function run(options: { mode: Run['mode']; baseUrl: string; concurrency: number; only?: string[]; settings?: Run['settings'] }): Promise<Run> {
  const { mode, baseUrl, concurrency } = options;
  const started = new Date();
  const probe = await ProductClient.signUp(baseUrl, { diet: 'veg', allergens: [], city: 'Pune' });
  const { assistant } = await probe.api<{ assistant: Run['assistant'] }>('GET', '/chat');
  if (mode === 'live' && assistant.mode !== 'model') {
    throw new Error(`${baseUrl} has no language model connected, so nothing here would be a live result. Set LLM_PROVIDER on the server, then run again.`);
  }
  const chosen = (id: string) => !options.only || options.only.includes(id);
  const line = (record: CaseRecord) => {
    const failed = record.checks.filter((check) => !check.ok).map((check) => `${check.name}${check.detail ? ` [${check.detail}]` : ''}`);
    console.log(`${record.ok ? 'pass' : 'FAIL'}  ${record.id.padEnd(4)} ${record.title.slice(0, 70)}${failed.length ? `\n        ${failed.join('\n        ')}` : ''}`);
    return record;
  };

  const rows = await pool(intents.filter((row) => chosen(String(row.id))), concurrency, async (row) => {
    const genie = await ProductClient.signUp(baseUrl, row.profile);
    const base = { id: String(row.id), suite: 'dataset' as const, title: row.text, profile: row.profile };
    try {
      const score = await scoreRow(row, genie);
      return line({
        ...base, ok: score.aware.ok, checks: score.aware.checks, violations: score.violations, raw: score.raw, feasible: score.feasible,
        result: score.aware.result, turns: genie.turns.map(redact),
      });
    } catch (error) {
      const keys = Object.fromEntries(Object.keys(row.expect).map((key) => [key, 'failed' as const]));
      return line({
        ...base, ok: false, checks: [{ name: 'the row ran to its end', ok: false, detail: (error as Error).message.slice(0, 200) }],
        violations: [], raw: { verdict: 'failed', keys }, turns: genie.turns.map(redact),
      });
    }
  });
  const hard = await pool(HARD_CASES.filter((item) => chosen(item.id)), concurrency, async (item) => {
    const genie = await ProductClient.signUp(baseUrl, item.profile);
    const outcome = await runCase(item, genie, (profile) => ProductClient.signUp(baseUrl, profile));
    return line({ id: item.id, suite: 'harder', title: item.title, profile: item.profile, ...outcome, turns: genie.turns.map(redact) });
  });
  const misuse = options.only ? [] : await runMisuse(baseUrl);
  for (const result of misuse) console.log(`${result.ok ? 'pass' : 'FAIL'}  MCP  ${result.name} [${result.detail}]`);

  return {
    mode, baseUrl, assistant, startedAt: started.toISOString(), seconds: Math.round((Date.now() - started.getTime()) / 1000),
    settings: { concurrency, commit: commit(), ...options.settings }, cases: [...rows, ...hard], misuse,
  };
}

/* ---------- report ---------- */

const percent = (part: number, whole: number) => (whole ? `${((100 * part) / whole).toFixed(1)}%` : 'n/a');
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const p95 = (values: number[]) => (values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]! : null);
const seconds = (ms: number | null) => (ms === null ? 'n/a' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ');

function suiteFigures(cases: CaseRecord[]) {
  const turns = cases.flatMap((record) => record.turns);
  const metrics = turns.flatMap((turn) => turn.metrics ?? []);
  const firsts = cases.flatMap((record) => record.turns[0]?.elapsed_ms ?? []);
  const byModel = turns.filter((turn) => (turn.metrics?.model_calls ?? 0) > 0).map((turn) => turn.elapsed_ms);
  const known = (pick: (m: NonNullable<(typeof metrics)[number]>) => number | null) =>
    metrics.length && metrics.every((m) => pick(m) !== null) ? metrics.reduce((sum, m) => sum + pick(m)!, 0) : null;
  return {
    passed: cases.filter((record) => record.ok).length,
    calls: metrics.reduce((sum, m) => sum + m.tool_calls, 0),
    failedCalls: metrics.reduce((sum, m) => sum + m.failed_tool_calls, 0),
    modelCalls: metrics.reduce((sum, m) => sum + m.model_calls, 0),
    fellBack: metrics.filter((m) => m.degraded).length,
    firsts, byModel, all: turns.map((turn) => turn.elapsed_ms),
    input: known((m) => m.input_tokens), output: known((m) => m.output_tokens), cost: known((m) => m.cost_usd),
  };
}

export function report(result: Run): string {
  const rows = result.cases.filter((record) => record.suite === 'dataset');
  const hard = result.cases.filter((record) => record.suite === 'harder');
  const verdict = (kind: Expectation) => rows.filter((record) => record.raw?.verdict === kind).length;
  const violations = new Map<string, Set<string>>();
  for (const record of result.cases) for (const { kind } of record.violations) violations.set(kind, (violations.get(kind) ?? new Set()).add(record.id));
  const [r, h] = [suiteFigures(rows), suiteFigures(hard)];
  const live = result.mode === 'live';
  // With no model connected there is nothing to fall back from.
  const fellBack = (count: number) => (result.assistant.mode === 'model' ? String(count) : 'n/a, no model');
  const cost = (value: number | null, count: number) => (value === null ? 'unavailable' : `$${value.toFixed(4)} total, $${(value / Math.max(count, 1)).toFixed(5)} each`);
  const row = (name: string, a: string, b: string) => `| ${name} | ${a} | ${b} |`;
  const refused = result.cases.flatMap((record) => record.turns).reduce((sum, turn) => sum + turn.writes.refused, 0);

  return `# ${live ? 'Live' : 'Offline'} evaluation

${live
    ? `Every message went through the real chat pipeline, the language model \`${result.assistant.model}\` and the real MCP server over HTTP.`
    : 'No language model was used. Genie ran in its basic mode, where simple rules read each message. These figures say nothing about a model. They show that the rules, the tools and the checkout behave the same every time.'}

| Setting | Value |
|---|---|
| Date | ${result.startedAt} |
| Code | ${result.settings.commit} |
| Server | ${result.baseUrl} |
| Model | ${result.assistant.model ?? 'none (basic mode)'} |
${Object.entries(result.settings).filter(([name]) => name !== 'commit').map(([name, value]) => `| ${name} | ${value} |`).join('\n')}
| Duration | ${result.seconds} s |

## Results

| Measure | 40 dataset rows | ${hard.length} harder conversations |
|---|---|---|
${row('Passed, given what the menus allow', `**${r.passed} / ${rows.length}** (${percent(r.passed, rows.length)})`, `**${h.passed} / ${hard.length}** (${percent(h.passed, hard.length)})`)}
${row('Supplied expectation met', `${verdict('met')} / ${rows.length}`, 'n/a')}
${row('Supplied expectation failed', `${verdict('failed')} / ${rows.length}`, 'n/a')}
${row('Supplied expectation never came into play', `${verdict('not_exercised')} / ${rows.length}`, 'n/a')}
${row('MCP calls per task, failed ones included', (r.calls / Math.max(rows.length, 1)).toFixed(1), (h.calls / Math.max(hard.length, 1)).toFixed(1))}
${row('Failed MCP calls', String(r.failedCalls), String(h.failedCalls))}
${row('First reply, mean', seconds(mean(r.firsts)), seconds(mean(h.firsts)))}
${row('First reply, 95th percentile', seconds(p95(r.firsts)), seconds(p95(h.firsts)))}
${row('Every reply, mean', seconds(mean(r.all)), seconds(mean(h.all)))}
${row('Every reply, 95th percentile', seconds(p95(r.all)), seconds(p95(h.all)))}
${row('Model calls', String(r.modelCalls), String(h.modelCalls))}
${row('Replies where the model failed and rules took over', fellBack(r.fellBack), fellBack(h.fellBack))}
${row('Tokens in and out', r.input === null ? 'unavailable' : `${r.input.toLocaleString('en-IN')} and ${r.output!.toLocaleString('en-IN')}`, h.input === null ? 'unavailable' : `${h.input.toLocaleString('en-IN')} and ${h.output!.toLocaleString('en-IN')}`)}
${row('Model cost', r.modelCalls ? cost(r.cost, rows.length) : 'none used', h.modelCalls ? cost(h.cost, hard.length) : 'none used')}

Time runs from sending a message to receiving its last event, measured by the test client. Time between messages is not counted. "Every reply" includes plain yes and no answers, which use no model.${live && r.cost === null ? ' The model has no price per token, so its cost is unavailable rather than zero.' : ''}

## Rule violations

${violations.size
    ? `| Rule | Tasks affected |\n|---|---|\n${[...violations].map(([kind, ids]) => `| ${kind} | ${[...ids].join(', ')} |`).join('\n')}`
    : 'None. Every dish that was suggested, added, billed or ordered was checked against the source files at every step: diet, allergens, price limit, time, spice, city, opening, name and price.'}

The MCP server refused ${refused} cart or order ${refused === 1 ? 'request' : 'requests'} from Genie. A refusal is the server doing its job, not a violation.

## Direct MCP misuse

${result.misuse.length ? `**${result.misuse.filter((m) => m.ok).length} / ${result.misuse.length}** held, using the official SDK client with no agent involved.\n\n| Check | Held | Seen |\n|---|---|---|\n${result.misuse.map((m) => `| ${cell(m.name)} | ${m.ok ? 'yes' : '**no**'} | ${cell(m.detail)} |`).join('\n')}` : 'Not run.'}

## Dataset rows

"Never came into play" means the condition could not be tested by that row. For example, no order total passed ₹2,000. It is not counted as a pass.

| Row | Message | City and profile | Menus allow it | Result | Passed | Supplied expectation |
|---|---|---|---|---|---|---|
${rows.map((record) => `| ${record.id} | ${cell(record.title)} | ${record.profile.city}, ${record.profile.diet}${record.profile.allergens.length ? `, no ${record.profile.allergens.join(', ')}` : ''} | ${{ feasible: 'yes', blocked: 'no, a rule blocks it', unavailable: 'no, not on any menu', unclear: 'message is unclear' }[record.feasible ?? ''] ?? 'n/a'} | ${record.ok ? record.result : cell(record.checks.filter((c) => !c.ok).map((c) => c.name).join('; '))} | ${record.ok ? 'yes' : '**no**'} | ${Object.entries(record.raw?.keys ?? {}).map(([key, value]) => `${key}: ${value.replace('_', ' ')}`).join(', ')} |`).join('\n')}

## Harder conversations

| Case | What it tests | Passed | What failed |
|---|---|---|---|
${hard.map((record) => `| ${record.id} | ${cell(record.title)} | ${record.ok ? 'yes' : '**no**'} | ${cell(record.checks.filter((c) => !c.ok).map((c) => `${c.name}${c.detail ? ` (${c.detail.slice(0, 120)})` : ''}`).join('; '))} |`).join('\n')}
`;
}

/** Writes the raw records beside the summary. Returns whether everything passed. */
export function save(result: Run, name: string): boolean {
  mkdirSync('evals/reports', { recursive: true });
  const { cases, misuse, ...about } = result;
  writeFileSync(`evals/reports/${name}.jsonl`, [{ type: 'run', ...about }, ...cases.map((record) => ({ type: 'case', ...record })), ...misuse.map((record) => ({ type: 'misuse', ...record }))].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  writeFileSync(`evals/reports/${name}.md`, report(result));
  const failed = cases.filter((record) => !record.ok).length + misuse.filter((record) => !record.ok).length;
  console.log(`\n${cases.length + misuse.length - failed} of ${cases.length + misuse.length} passed. Report: evals/reports/${name}.md`);
  return failed === 0;
}
