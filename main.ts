// ProbePyramid entry for the $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot.
// Run by the grader as `node /bot/main.ts`; the strategy lives in strategy.ts and
// the protocol shim is the kit's SDK, vendored byte for byte in vendor/agentfun-bot.ts.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
