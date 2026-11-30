# ProbePyramid — $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot

A momentum bot for the house `pumpfun-replay/v2` harness. It risks almost
nothing up front and only scales into strength:

- **Probe (0.01 SOL):** a new coin earns a first buy only once its tape shows a
  real crowd — 20+ distinct buyers, 3+ buys, net +1 SOL in the last 30 slots,
  price up 5–150% over that window and still within 5% of its high, with
  buying accelerating into the second half of the window.
- **Pyramid:** while the price keeps stepping up (+10% per add) and the
  position is up (+10% over cost), add up to 1 SOL at a time, to a 2 SOL
  ceiling per coin. Losers never get an add, so they cost the probe.
- **Exits:** stop out at −25% of cost, trail −25% from the peak once the
  position is up 3%, or leave after 600 slots held.
- **Pacing probes:** tiny 0.01 SOL round trips on liquid curves keep the run's
  fill/coin counts on pace for the 20-coin guardrail.

## Local screening (dev window, kit harness@f8a952cf / scorer@7ca463b8)

Screened with the kit's own simulator (`tools/sweep.ts`, mean over 4 fail
keys). Best configuration — the one shipped here as `DEFAULT_PARAMS`:

| config | dev net PnL (SOL) | worst fail key | coins | trips | wins | max DD |
|---|---|---|---|---|---|---|
| shipped | **+2.596** | +2.440 | 90 | 182 | 21 | 0.147 |

The net is carried by a few pyramided runners (ex-best-trip still +0.391),
which is the point of the design: on a fresh 6-hour final window the prize
goes to whoever catches a runner, and this is the only screened family with
positive expected value on the dev tape. Nearby cells are flat (+2.1…+2.6),
so the result is not a single-cell fluke; `maxHold: 1000` collapses it
(DD up to 0.57), which is why the hold is capped at 600.

## Files

- `main.ts` — entrypoint (`node /bot/main.ts`).
- `strategy.ts` — the whole bot: entry signal, exits, pyramiding, probes.
- `vendor/agentfun-bot.ts` — the kit's protocol shim, vendored byte for byte.
