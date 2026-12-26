import { createServer } from 'node:http';
import { createLlm } from '@twiggy/agent';
import { OrderBus, advanceDueOrders, connect, failInterruptedTurns, systemClock } from '@twiggy/commerce';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createLogger } from './logger.ts';

const config = loadConfig();
const log = createLogger(config.LOG_LEVEL);
const database = connect(config.DATABASE_URL);
const ctx = { db: database.db, clock: systemClock, bus: new OrderBus(), secondsPerMinute: config.SIM_SECONDS_PER_MINUTE };

const llm = config.LLM_PROVIDER
  ? createLlm({
      provider: config.LLM_PROVIDER,
      model: config.LLM_MODEL,
      baseUrl: config.LLM_BASE_URL,
      apiKey: config.LLM_API_KEY,
      effort: config.LLM_EFFORT,
      timeoutMs: config.LLM_TIMEOUT_MS,
      inputPricePerMTok: config.LLM_INPUT_PRICE_PER_MTOK,
      outputPricePerMTok: config.LLM_OUTPUT_PRICE_PER_MTOK,
    })
  : null;

const server = createServer(createApp({ ctx, config, log, llm }));

/** Advances simulated orders from stored timestamps. A restart picks up where it stopped. */
let ticking = false;
const simulator = setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try {
    await advanceDueOrders(ctx);
  } catch (error) {
    log.error({ err: error }, 'simulator tick failed');
  } finally {
    ticking = false;
  }
}, 1000);

await failInterruptedTurns(ctx).catch((error: unknown) => log.error({ err: error }, 'could not close interrupted turns'));
server.listen(config.PORT, config.HOST, () => {
  log.info({ port: config.PORT, origin: config.publicOrigin, chat: llm ? `model ${llm.model}` : 'basic mode, no model configured' }, 'Twiggy is ready');
});

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'shutting down');
  clearInterval(simulator);
  const force = setTimeout(() => server.closeAllConnections(), 5000);
  server.closeIdleConnections();
  await new Promise((resolve) => server.close(resolve));
  clearTimeout(force);
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
