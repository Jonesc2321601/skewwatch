/**
 * A paper book: cash, signed token quantities, and the cost every trade would
 * have paid if it were real.
 *
 * The only accounting identity that matters here is
 *
 *   equity = cash + Σ (quantity × price)
 *
 * and it holds for shorts too, because a short is just a negative quantity. Cost
 * leaves cash immediately, so the equity curve already includes fees and price
 * impact — nothing is booked "later".
 */

import { clamp } from "./signals.js";

export function newBook({ cash = 1000, feeBps = 30, maxSlippageBps = 80 } = {}) {
  return {
    cash,
    startEquity: cash,
    feeBps,
    maxSlippageBps,
    positions: new Map(),
    trades: [],
    marks: []
  };
}

export function quantityOf(book, mint) {
  return book.positions.get(mint)?.qty ?? 0;
}

/**
 * Price impact, in basis points, for trading `notional` against a book of
 * `liquidity`. Small trades pay the floor; a trade that is a real fraction of the
 * pool slides toward the cap instead of pretending the depth is infinite.
 */
export function slippageBps(notional, liquidity, maxSlippageBps = 80, floorBps = 4) {
  if (!liquidity || liquidity <= 0) return maxSlippageBps;
  const share = Math.abs(notional) / liquidity;
  return clamp(floorBps + share * 10_000 * 0.35, floorBps, maxSlippageBps);
}

/** Equity right now, given a price per mint. Mints without a price keep their last mark. */
export function mark(book, prices) {
  let value = book.cash;
  for (const [mint, position] of book.positions) {
    const price = prices.get(mint) ?? position.lastPrice ?? 0;
    value += position.qty * price;
    position.lastPrice = price;
  }
  return value;
}

export function exposure(book, prices) {
  let gross = 0;
  for (const [mint, position] of book.positions) {
    gross += Math.abs(position.qty * (prices.get(mint) ?? position.lastPrice ?? 0));
  }
  return gross;
}

/**
 * Move the book to the target weights implied by the signals.
 *
 * `entries` is one item per mint: `{ mint, price, liquidity, signals }`. Mints
 * that are vetoed or flat get a zero target, so the book flattens them on the next
 * tick instead of leaving a stale position behind.
 */
export function rebalance(book, entries, { at = new Date().toISOString(), minNotional = 0.5, minFraction = 0.01 } = {}) {
  const prices = new Map(entries.filter((entry) => entry.price).map((entry) => [entry.mint, entry.price]));
  const equity = mark(book, prices);
  const active = entries.filter((entry) => entry.price && (entry.signals.action === "long" || entry.signals.action === "short"));
  const weight = active.length ? 1 / active.length : 0;
  /** Dead band: a $3 shirt because the book shrank by fees is churn, not a trade. */
  const deadBand = Math.max(minNotional, equity * minFraction);

  const targets = new Map();
  for (const entry of entries) {
    if (!entry.price) continue;
    const signed = entry.signals.action === "long" ? 1 : entry.signals.action === "short" ? -1 : 0;
    targets.set(entry.mint, weight * signed * equity);
  }

  for (const entry of entries) {
    if (!entry.price) continue;
    const target = targets.get(entry.mint) ?? 0;
    const position = book.positions.get(entry.mint);
    const current = (position?.qty ?? 0) * entry.price;
    const delta = target - current;
    if (Math.abs(delta) < deadBand) continue;

    const quantity = delta / entry.price;
    const notional = Math.abs(delta);
    const slip = slippageBps(notional, entry.liquidity, book.maxSlippageBps);
    const cost = (notional * (book.feeBps + slip)) / 10_000;

    if (position) {
      position.qty += quantity;
      position.lastPrice = entry.price;
    } else {
      book.positions.set(entry.mint, { qty: quantity, lastPrice: entry.price, openedAt: at });
    }
    if (Math.abs(book.positions.get(entry.mint).qty) < 1e-12) book.positions.delete(entry.mint);

    book.cash -= delta;
    book.cash -= cost;
    book.trades.push({
      at,
      mint: entry.mint,
      side: quantity > 0 ? "buy" : "sell",
      notional: Number(notional.toFixed(2)),
      price: entry.price,
      feeBps: book.feeBps,
      slippageBps: Number(slip.toFixed(2)),
      cost: Number(cost.toFixed(4)),
      reason: entry.signals.action
    });
  }

  const after = mark(book, prices);
  book.marks.push({ at, equity: Number(after.toFixed(4)), exposure: Number(exposure(book, prices).toFixed(4)) });
  return { equity: after, trades: book.trades.length, active: active.length };
}

export function summary(book) {
  const equity = book.marks.at(-1)?.equity ?? book.startEquity;
  const tradedFee = book.trades.reduce((sum, trade) => sum + trade.cost, 0);
  return {
    startEquity: Number(book.startEquity.toFixed(2)),
    equity: Number(equity.toFixed(2)),
    returnPct: Number((((equity - book.startEquity) / book.startEquity) * 100).toFixed(4)),
    trades: book.trades.length,
    costPaid: Number(tradedFee.toFixed(4)),
    openPositions: book.positions.size,
    marks: book.marks.length
  };
}