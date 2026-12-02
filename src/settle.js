/**
 * The settlement sheet is the product: a page a person can read in a minute and
 * argue with. Every claim on it points at either a frame, a trade, or a formula
 * printed in the Method section.
 */

import { SIGNAL_WEIGHTS, ACTION_THRESHOLD, VETO_LIQUIDITY_USD, VETO_VOLUME24_USD } from "./signals.js";
import { summary } from "./paper.js";

const usd = (value) => (value === null || value === undefined ? "n/a" : `$${Number(value).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
const signed = (value, digits = 2) => (value === null || value === undefined ? "n/a" : `${value >= 0 ? "+" : ""}${Number(value).toFixed(digits)}`);
const shortMint = (mint) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;

export function renderSettlement({ signals, frames, book, window: span, mints }) {
  const totals = summary(book);
  const lines = [];
  const lastFrameByMint = new Map();
  for (const frame of frames) lastFrameByMint.set(frame.mint, frame);

  lines.push(`# Skewwatch settlement — ${span.finishedAt.slice(0, 16).replace("T", " ")}Z`);
  lines.push("");
  lines.push("This is a paper book. It signed nothing, sent no order, and touched no funds.");
  lines.push("Every price below was read from a public pool endpoint, and every trade is what the rules *would* have done.");
  lines.push("");
  lines.push("## What the book did");
  lines.push("");
  lines.push(`- window: ${span.ticks} tick(s), ${span.startedAt} → ${span.finishedAt}`);
  lines.push(`- equity: ${usd(totals.startEquity)} → ${usd(totals.equity)} (${signed(totals.returnPct, 3)}%)`);
  lines.push(`- trades: ${totals.trades} · cost paid: ${usd(totals.costPaid)} · open positions: ${totals.openPositions}`);
  lines.push(`- order size: ${usd(span.notional)} notional per name · fee ${span.feeBps} bps per side · slippage capped at ${span.maxSlippageBps} bps`);
  lines.push("");
  lines.push("## Signals at the last frame");
  lines.push("");
  lines.push("| mint | price | 1h flow | turnover | depth | score | action | why |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const signal of signals) {
    const frame = lastFrameByMint.get(signal.mint);
    const action = signal.action === "skip" ? "skip" : `**${signal.action}**`;
    const why = signal.vetoes.length ? signal.vetoes.join("; ") : signal.parts.flow.note;
    lines.push(
      `| \`${shortMint(signal.mint)}\` | ${frame?.price_usd ? `$${frame.price_usd}` : "n/a"} | ${signed(signal.parts.flow.value)} | ${signed(signal.parts.turnover.value)} | ${signed(signal.parts.depth.value)} | ${signed(signal.score)} | ${action} | ${why} |`
    );
  }
  lines.push("");
  lines.push("## Trades");
  lines.push("");
  if (!book.trades.length) {
    lines.push("No trade cleared the threshold in this window. A quiet sheet is a real result: the rules said wait.");
  } else {
    lines.push("| at | mint | side | notional | price | slip | cost | because |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const trade of book.trades) {
      lines.push(
        `| ${trade.at.slice(11, 19)} | \`${shortMint(trade.mint)}\` | ${trade.side} | ${usd(trade.notional)} | $${trade.price} | ${trade.slippageBps} bps | ${usd(trade.cost)} | ${trade.reason} |`
      );
    }
  }
  lines.push("");
  lines.push("## Equity");
  lines.push("");
  lines.push("| tick | equity | gross exposure |");
  lines.push("| --- | --- | --- |");
  book.marks.forEach((point, index) => {
    lines.push(`| ${index + 1} | ${usd(point.equity)} | ${usd(point.exposure)} |`);
  });
  lines.push("");

  const unmeasured = new Map();
  for (const signal of signals) {
    for (const [name, part] of Object.entries(signal.parts)) {
      if (!part.measured) unmeasured.set(name, part.note);
    }
  }
  lines.push("## What was not measured");
  lines.push("");
  if (!unmeasured.size) {
    lines.push("- every signal had a number behind it in this window");
  } else {
    for (const [name, note] of unmeasured) lines.push(`- ${name}: ${note} — scored as neutral, not as zero risk`);
  }
  lines.push("");
  lines.push("## Method (so it can be argued with)");
  lines.push("");
  lines.push(
    `- direction = ${Object.entries(SIGNAL_WEIGHTS).map(([name, weight]) => `${weight} × ${name}`).join(" + ")}; each part is squashed into [-1, 1] before weighting`
  );
  lines.push(`- confidence = depth against our own ticket (tanh of pooled liquidity ÷ 40× notional), so a thin book weakens the signal instead of flipping it`);
  lines.push(`- score = direction × confidence; long at ≥ ${ACTION_THRESHOLD}, short at ≤ -${ACTION_THRESHOLD}, otherwise flat; equal weight across every active name`);
  lines.push(`- vetoes outrank the score: fewer than ${usd(VETO_LIQUIDITY_USD)} booked, or under ${usd(VETO_VOLUME24_USD)} traded in 24h, or no pool at all`);
  lines.push("- turnover is printed, never scored: low turnover is normal, and letting it add direction would bias every token long");
  lines.push("- slippage = 4 bps + 35% of (trade ÷ book depth), capped; fee is charged on notional every time the target changes");
  lines.push("");
  lines.push("## Sources");
  lines.push("");
  const endpoints = [...new Set(frames.map((frame) => frame.endpoint))];
  for (const endpoint of endpoints) lines.push(`- \`${endpoint}\` read at ${span.finishedAt}`);
  lines.push(`- mints: ${mints.map((mint) => `\`${mint}\``).join(", ")}`);
  lines.push("");
  return lines.join("\n");
}

export function renderJson({ signals, frames, book, window: span }) {
  return JSON.stringify(
    {
      window: span,
      totals: summary(book),
      signals,
      frames,
      trades: book.trades,
      marks: book.marks
    },
    null,
    2
  );
}