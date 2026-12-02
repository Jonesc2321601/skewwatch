# skewwatch

Read Solana pool flow from the Coingecko API, score it, and settle a **paper** book you can argue with.

Paste mint addresses; get a settlement sheet: what the rules would have traded, what it cost in fees and price impact, and which signals were missing. No wallet, no signatures, no orders.

```
$ skewwatch EKpQ…zcjm EPjF…Dt1v DezX…B263 --ticks 3
# Skewwatch settlement — 2026-12-02 11:54Z
- equity: $1,000 → $996.52 (-0.348%)
- trades: 1 · cost paid: $3.48 · open positions: 1
| mint | price | 1h flow | turnover | depth | score | action | why |
| EKpQ…zcjm | $0.1383 | +0.17 | +0.06 | +1.00 | +0.28 | long | 271 buys vs 191 sells in the last hour |
| EPjF…Dt1v | $1.0049 | -0.03 | +0.00 | +1.00 | +0.03 | skip | mint authority can still print supply |
```

Everything above came from one live run — the USDC row is skipped because its mint authority is live on chain, which is exactly the kind of thing a chart cannot tell you.

## Why paper

A trading demo that claims profit is worthless: anyone can curve-fit a backtest. This repo makes the opposite bet — it shows the decision, the cost, and the doubt:

- **costs are charged, not assumed away**: 30 bps fee per side plus slippage that grows with our ticket against the pool's depth;
- **missing data is labelled**: a signal with no number behind it scores neutral and is listed under "What was not measured", never silently zero;
- **the method is printed on the sheet**, so the reader can recompute the score.

## Install and run

```bash
git clone https://github.com/Jonesc2321601/skewwatch
cd skewwatch
cp .env.example .env        # then put your Coingecko key in it
node src/cli.js EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm \
                EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v \
                DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 --ticks 3
```

Node 22.18 or newer. No dependencies, no build step. The command writes `out/settlement.md` and `out/settlement.json` and prints the sheet.

Options: `--ticks <n>` frames per mint (default 3), `--interval <ms>` between frames (default 5000), `--notional <usd>` paper size per name (default 1000), `--out <dir>`, `--json`, `--quiet`, `--replay <settlement.json>` to recompute a saved run offline.

| variable | default | what it does |
| --- | --- | --- |
| `COINGECKO_API_KEY` | empty | onchain key. Empty is allowed: the CLI falls back to GeckoTerminal's public host |
| `COINGECKO_PLAN` | `demo` | `demo` sends the key as `x-cg-demo-api-key`, `pro` as `x-cg-pro-api-key` to `pro-api.coingecko.com` |
| `SOLANA_RPC` | `https://api.mainnet-beta.solana.com` | used for the mint-account check |
| `CG_PROXY` | empty | optional read-through proxy prefix (useful behind a network that resets the Coingecko hosts) |
| `HTTP_TIMEOUT_MS` | 20000 | per request |
| `PAPER_NOTIONAL_USD` | 1000 | paper size per name |
| `PAPER_FEE_BPS` | 30 | taker fee charged per side |
| `PAPER_MAX_SLIPPAGE_BPS` | 80 | slippage cap |
| `SKEWWATCH_MINTS` | empty | comma-separated default mint list |

## How the Coingecko API is used

One endpoint does most of the work, and it is the reason the tool is cheap to run:

| call | what we take from it |
| --- | --- |
| `GET /networks/solana/tokens/{mint}/pools` | every pool for the mint: `reserve_in_usd` (depth), `volume_usd.h24`, `transactions.h1.{buys,sells}`, `price_change_percentage.{h1,h6,h24}`, `base_token_price_usd`, `pool_created_at` |

From those fields we build one **market frame** per mint per tick: price, pooled liquidity, deepest pool, 24h volume, hourly buys and sells, and price change over three windows. Frames are kept in the settlement JSON, so any number on the sheet can be traced back to the response it came from.

If no key is set the same path is served by `api.geckoterminal.com/api/v2`, so a reader can reproduce a run without anyone's key. Rate limits are retried with backoff; a 4xx is reported, not retried.

## How Solana is used

The chain is asked one question per mint, once per run, through `getAccountInfo` (`jsonParsed`):

| fact | why it changes a trading decision |
| --- | --- |
| `decimals`, `supply` | so the price we act on matches the unit we size in |
| `mintAuthority` | a live mint authority can print supply against us between two ticks — the trade is vetoed, not down-weighted |
| `freezeAuthority` | reported, and named in the sheet when present |

A public RPC is allowed to fail; that comes back as `missing`, and the sheet says so instead of inventing a number.

## The model

```
direction  = 0.62 × flow + 0.38 × momentum          # each squashed into [-1, 1]
confidence = tanh(pooled liquidity ÷ (40 × notional))  # 0 → 1
score      = direction × confidence
action     = long if score ≥ 0.22 · short if ≤ -0.22 · else flat
vetoes     = no pool · book < $50k · 24h volume < $5k · mint authority live · zero decimals
```

- `flow = (buys − sells) / (buys + sells)` over the last hour, summed across pools.
- `momentum` blends `h1 / h6 / h24` price change (0.5 / 0.3 / 0.2) and treats a 1.5% blended move as one full unit.
- **turnover is printed, never scored.** Low turnover is normal, and letting depth or turnover add direction would bias every token long — the first version did exactly that and made everything look bullish.
- Equal weight across active names; a 1% dead band stops the book from churning $3 tickets when fees move equity.
- `slippage = 4 bps + 35% × (trade ÷ depth)`, capped at 80 bps; cost leaves cash immediately, so the equity curve already includes it.

## Tests

```bash
npm test        # or: node test/run.js
```

12 offline assertions, no network: flow sign, momentum bounds, veto precedence, the score being independent of turnover, confidence scaling without flipping the side, slippage floor and cap, a long-then-flat round trip losing exactly its costs, a 10% move while long showing up as about $100 on a $1,000 book, the sheet stating that it is paper, and argument parsing.

## Demo

- Settlement page: <https://jonesc2321601.github.io/skewwatch/>
- 32-second demo: <https://jonesc2321601.github.io/skewwatch/demo.mp4>
- Replay the committed run offline: `node src/cli.js --replay demo/settlement.json`

## What is new since 2026-12-01

Everything: the repo was created on 2026-12-02 for the Long Tail hackathon's Trading & Financial Markets track.

## Attribution

Onchain pool data by [CoinGecko](https://www.coingecko.com/en/api) — displayed with attribution as their guide requires. Mint data read from a Solana RPC.

MIT licensed.