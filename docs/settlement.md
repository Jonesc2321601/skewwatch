# Skewwatch settlement — 2026-12-02 11:55Z

This is a paper book. It signed nothing, sent no order, and touched no funds.
Every price below was read from a public pool endpoint, and every trade is what the rules *would* have done.

## What the book did

- window: 2 tick(s), 2026-12-02T11:55:42.940Z → 2026-12-02T11:55:47.876Z
- equity: $1,000 → $997 (-0.348%)
- trades: 1 · cost paid: $3 · open positions: 1
- order size: $1,000 notional per name · fee 30 bps per side · slippage capped at 80 bps

## Signals at the last frame

| mint | price | 1h flow | turnover | depth | score | action | why |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `EKpQ…zcjm` | $0.1383411973 | +0.15 | +0.06 | +1.00 | +0.27 | **long** | 271 buys vs 199 sells in the last hour |
| `EPjF…Dt1v` | $1.0049244818 | -0.04 | +0.00 | +1.00 | +0.03 | skip | mint authority can still print supply |
| `DezX…B263` | $0.000002177705965 | -0.26 | +1.00 | +1.00 | +0.06 | **flat** | 354 buys vs 598 sells in the last hour |

## Trades

| at | mint | side | notional | price | slip | cost | because |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 11:55:44 | `EKpQ…zcjm` | buy | $1,000 | $0.1383411973 | 4.83 bps | $3 | long |

## Equity

| tick | equity | gross exposure |
| --- | --- | --- |
| 1 | $997 | $1,000 |
| 2 | $997 | $1,000 |

## What was not measured

- every signal had a number behind it in this window

## Method (so it can be argued with)

- direction = 0.62 × flow + 0.38 × momentum; each part is squashed into [-1, 1] before weighting
- confidence = depth against our own ticket (tanh of pooled liquidity ÷ 40× notional), so a thin book weakens the signal instead of flipping it
- score = direction × confidence; long at ≥ 0.22, short at ≤ -0.22, otherwise flat; equal weight across every active name
- vetoes outrank the score: fewer than $50,000 booked, or under $5,000 traded in 24h, or no pool at all
- turnover is printed, never scored: low turnover is normal, and letting it add direction would bias every token long
- slippage = 4 bps + 35% of (trade ÷ book depth), capped; fee is charged on notional every time the target changes

## Sources

- `https://api.geckoterminal.com/api/v2/networks/solana/tokens/EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm/pools?page=1` read at 2026-12-02T11:55:47.876Z
- `https://api.geckoterminal.com/api/v2/networks/solana/tokens/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/pools?page=1` read at 2026-12-02T11:55:47.876Z
- `https://api.geckoterminal.com/api/v2/networks/solana/tokens/DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263/pools?page=1` read at 2026-12-02T11:55:47.876Z
- mints: `EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm`, `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`
