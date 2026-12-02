/**
 * Offline tests: no network, no clock, no randomness. Every number below is
 * hand-checkable, which is the point — the scoring rules should be arguable on
 * paper before anyone trusts a settlement sheet.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { flowSkew, momentumValue, turnoverValue, depthValue, vetoes, readSignals, SIGNAL_WEIGHTS, explain } from "../src/signals.js";
import { newBook, rebalance, mark, slippageBps, summary } from "../src/paper.js";
import { renderSettlement } from "../src/settle.js";
import { parseArgs } from "../src/cli.js";

const DEEP = {
  mint: "So11111111111111111111111111111111111111112",
  at: "2026-12-02T12:00:00.000Z",
  endpoint: "test://pools",
  pools: 3,
  price_usd: 1,
  change_h1: 6,
  change_h6: 9,
  change_h24: 14,
  liquidity_usd: 3_000_000,
  deepest_pool_usd: 2_000_000,
  volume_h24: 900_000,
  buys_h1: 120,
  sells_h1: 80,
  oldest_pool_hours: 5000,
  newest_pool_hours: 5000
};

const THIN = { ...DEEP, mint: "Thin1111111111111111111111111111111111111111", liquidity_usd: 20_000, volume_h24: 150_000, deepest_pool_usd: 15_000 };

const DEAD = {
  mint: "Dead1111111111111111111111111111111111111111",
  at: "2026-12-02T12:00:00.000Z",
  endpoint: "test://pools",
  pools: 0,
  price_usd: null,
  change_h1: null,
  change_h6: null,
  change_h24: null,
  liquidity_usd: null,
  deepest_pool_usd: null,
  volume_h24: null,
  buys_h1: null,
  sells_h1: null,
  oldest_pool_hours: null,
  newest_pool_hours: null
};

test("flow skew is signed buys over total trades", () => {
  assert.equal(flowSkew(DEEP).value.toFixed(2), "0.20");
  assert.equal(flowSkew({ ...DEEP, buys_h1: 0, sells_h1: 50 }).value, -1);
  assert.equal(flowSkew({ ...DEEP, buys_h1: null }).measured, false);
  assert.equal(flowSkew({ ...DEEP, buys_h1: 0, sells_h1: 0 }).measured, false);
});

test("momentum blends the three windows and stays inside one unit", () => {
  const value = momentumValue(DEEP);
  assert.ok(value.measured);
  assert.ok(value.value > 0 && value.value < 1);
  assert.equal(momentumValue({ ...DEEP, change_h1: -9, change_h6: -9, change_h24: -9 }).value < 0, true);
  assert.equal(momentumValue(DEAD).measured, false);
});

test("turnover is volume over book, depth is book over our size", () => {
  assert.ok(turnoverValue(DEEP).value > 0.2 && turnoverValue(DEEP).value < 0.4);
  assert.ok(depthValue(DEEP, 1000).value > 0.99);
  assert.ok(depthValue({ ...DEEP, liquidity_usd: 1000 }, 1000).value < 0.05);
  assert.equal(turnoverValue(DEAD).measured, false);
});

test("vetoes outrank a good score", () => {
  assert.deepEqual(vetoes(DEEP), []);
  assert.match(vetoes(THIN).join(" "), /book under \$50,000/);
  assert.match(vetoes(DEAD).join(" "), /no pool on Solana/);
  assert.equal(readSignals(THIN).action, "skip");
  assert.equal(readSignals(DEAD).action, "skip");
});

test("weights sum to one and the deep bullish frame reads as long", () => {
  const weightSum = Object.values(SIGNAL_WEIGHTS).reduce((sum, weight) => sum + weight, 0);
  assert.equal(Number(weightSum.toFixed(10)), 1);
  const signals = readSignals(DEEP);
  assert.equal(signals.action, "long");
  assert.ok(signals.score > 0.35 && signals.score <= 1);
  assert.match(explain(signals), /^long on momentum/);
});

test("turnover is a printed diagnostic, never a score input", () => {
  const quiet = readSignals({ ...DEEP, volume_h24: 30_000 });
  const busy = readSignals({ ...DEEP, volume_h24: 3_000_000 });
  assert.equal(quiet.score, busy.score, "the same flow on a busier day must not move the score");
  assert.notEqual(quiet.parts.turnover.value, busy.parts.turnover.value, "but the sheet still reports it");
});

test("confidence scales the score and takes the side from direction only", () => {
  const shallow = readSignals({ ...DEEP, liquidity_usd: 60_000 });
  const deep = readSignals(DEEP);
  assert.ok(deep.confidence > 0.99);
  assert.ok(shallow.confidence < 0.95, `a $60k book should weaken confidence, got ${shallow.confidence}`);
  assert.ok(shallow.confidence > 0.8, "but $60k is still 60× our ticket, so it is not zero");
  assert.ok(shallow.score < deep.score, "same direction, weaker confidence, smaller score");
  assert.equal(Math.sign(shallow.direction), Math.sign(deep.direction), "confidence never flips the side");
});

test("slippage has a floor and a cap", () => {
  assert.ok(slippageBps(100, 3_000_000, 80) < 5, "a $100 ticket against $3m is the floor plus a rounding of impact");
  assert.equal(slippageBps(900_000, 1_000_000, 80), 80);
  assert.equal(slippageBps(1000, 0, 80), 80);
  assert.ok(slippageBps(30_000, 100_000, 80) > 4);
});

test("a long then flat round trip keeps equity whole minus cost", () => {
  const book = newBook({ cash: 1000, feeBps: 30, maxSlippageBps: 80 });
  const long = readSignals(DEEP);
  rebalance(book, [{ mint: DEEP.mint, price: 1, liquidity: DEEP.liquidity_usd, signals: long }], { at: "t1" });
  assert.equal(book.positions.size, 1);
  assert.ok(book.cash < 1000, "cost leaves cash immediately");
  const equityAfterEntry = mark(book, new Map([[DEEP.mint, 1]]));
  assert.ok(equityAfterEntry < 1000 && equityAfterEntry > 990, `entry cost should be a few dollars, got ${equityAfterEntry}`);

  rebalance(book, [{ mint: DEEP.mint, price: 1, liquidity: DEEP.liquidity_usd, signals: readSignals({ ...DEEP, buys_h1: 0, sells_h1: 0, change_h1: 0, change_h6: 0, change_h24: 0 }) }], { at: "t2" });
  assert.equal(book.positions.size, 0);
  assert.equal(book.trades.length, 2);
  const totals = summary(book);
  assert.ok(totals.equity < 1000, "two sides of cost must show up in equity");
  assert.ok(totals.equity > 985);
});

test("a rising price while long shows up as profit", () => {
  const book = newBook({ cash: 1000, feeBps: 0, maxSlippageBps: 0 });
  const long = readSignals(DEEP);
  rebalance(book, [{ mint: DEEP.mint, price: 1, liquidity: DEEP.liquidity_usd, signals: long }], { at: "t1" });
  const equity = mark(book, new Map([[DEEP.mint, 1.1]]));
  assert.ok(equity > 1095 && equity < 1105, `a 10% move on the whole book is about +$100, got ${equity}`);
});

test("the sheet states that it is paper and prints its method", () => {
  const book = newBook({ cash: 1000 });
  const long = readSignals(DEEP);
  rebalance(book, [{ mint: DEEP.mint, price: 1, liquidity: DEEP.liquidity_usd, signals: long }], { at: "t1" });
  const sheet = renderSettlement({
    signals: [long],
    frames: [DEEP],
    book,
    window: { ticks: 1, startedAt: "2026-12-02T12:00:00.000Z", finishedAt: "2026-12-02T12:00:01.000Z", notional: 1000, feeBps: 30, maxSlippageBps: 80 },
    mints: [DEEP.mint]
  });
  assert.match(sheet, /This is a paper book/);
  assert.match(sheet, /## Method \(so it can be argued with\)/);
  assert.match(sheet, /0\.62 × flow/);
  assert.match(sheet, /## Sources/);
  assert.match(sheet, /So11…1112/);
});

test("arg parsing accepts both styles and refuses nonsense", () => {
  const parsed = parseArgs([DEEP.mint, "--ticks", "4", "--interval=1000", "--out", "tmp", "--json"]);
  assert.equal(parsed.options.ticks, 4);
  assert.equal(parsed.options.interval, 1000);
  assert.equal(parsed.options.out, "tmp");
  assert.equal(parsed.options.json, true);
  assert.deepEqual(parsed.mints, [DEEP.mint]);
  assert.throws(() => parseArgs(["--ticks", "zero"]), /positive number/);
  assert.throws(() => parseArgs(["--nope"]), /unknown option/);
});