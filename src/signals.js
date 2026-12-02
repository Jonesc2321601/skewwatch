/**
 * Turning a market frame into one signed number.
 *
 * The model is deliberately two-part:
 *
 *   direction = flow and momentum (which way the book is leaning)
 *   confidence = how much of our order the pool can absorb (how much to believe it)
 *   score = direction × confidence
 *
 * Direction parts are ratios, not price levels, so a $40k book and a $700m book
 * are comparable. Depth and turnover are *filters*: they saturate on any healthy
 * pool, so letting them add direction would bias every token long. They still get
 * printed on the sheet, because a reader needs to know the book was deep enough.
 */

export const SIGNAL_WEIGHTS = {
  flow: 0.62,
  momentum: 0.38
};

/** A blended move of this many percent counts as one full unit of momentum. */
export const MOMENTUM_SCALE = 1.5;
export const ACTION_THRESHOLD = 0.22;
export const VETO_LIQUIDITY_USD = 50_000;
export const VETO_VOLUME24_USD = 5_000;

export const clamp = (value, low = -1, high = 1) => Math.min(high, Math.max(low, value));
const tanh = (value) => Math.tanh(value);

/**
 * Signed flow: +1 means every trade in the last hour was a buy.
 * Counts are per pool and summed across pools, so a token whose trading moved to
 * a second venue does not look dead.
 */
export function flowSkew(frame) {
  const buys = frame.buys_h1;
  const sells = frame.sells_h1;
  if (buys === null || sells === null) return { value: 0, measured: false, note: "no trade counts in the frame" };
  const total = buys + sells;
  if (total === 0) return { value: 0, measured: false, note: "zero trades in the last hour" };
  return { value: clamp((buys - sells) / total), measured: true, note: `${buys} buys vs ${sells} sells in the last hour` };
}

/** Momentum in percent over three windows, squashed so MOMENTUM_SCALE is one unit. */
export function momentumValue(frame) {
  const parts = [
    [frame.change_h1, 0.5],
    [frame.change_h6, 0.3],
    [frame.change_h24, 0.2]
  ].filter(([value]) => value !== null);
  if (!parts.length) return { value: 0, measured: false, note: "no price history in the frame" };
  const weightSum = parts.reduce((sum, [, weight]) => sum + weight, 0);
  const blended = parts.reduce((sum, [value, weight]) => sum + value * weight, 0) / weightSum;
  return {
    value: clamp(tanh(blended / MOMENTUM_SCALE)),
    measured: true,
    note: `${blended >= 0 ? "+" : ""}${blended.toFixed(2)}% blended move`
  };
}

/** How much of the book changes hands per day; a diagnostic, not a direction. */
export function turnoverValue(frame) {
  const volume = frame.volume_h24;
  const liquidity = frame.liquidity_usd;
  if (volume === null || !liquidity) return { value: 0, measured: false, note: "no daily volume in the frame" };
  const ratio = volume / liquidity;
  return { value: clamp(tanh(ratio)), measured: true, note: `${ratio.toFixed(2)}× the pool traded in 24h` };
}

/** Confidence: 1.0 once our ticket is a rounding error against the pool. */
export function confidenceValue(frame, notional = 1000) {
  const liquidity = frame.liquidity_usd;
  if (!liquidity) return { value: 0, measured: false, note: "no liquidity in the frame" };
  const multiples = liquidity / Math.max(1, notional);
  return {
    value: clamp(tanh(multiples / 40), 0, 1),
    measured: true,
    note: `$${Math.round(liquidity).toLocaleString("en-US")} booked, ${multiples.toFixed(0)}× our size`
  };
}

/** Kept as an alias so older callers and the sheet keep one name for depth. */
export const depthValue = confidenceValue;

/**
 * Vetoes outrank the score: a thin or dead book is not a trading idea, whatever
 * the flow looks like on a two-trade sample.
 */
export function vetoes(frame) {
  const reasons = [];
  if (!frame.pools) reasons.push("no pool on Solana");
  if (!frame.liquidity_usd || frame.liquidity_usd < VETO_LIQUIDITY_USD) {
    reasons.push(`book under $${VETO_LIQUIDITY_USD.toLocaleString("en-US")}`);
  }
  if (frame.volume_h24 !== null && frame.volume_h24 < VETO_VOLUME24_USD) {
    reasons.push(`under $${VETO_VOLUME24_USD.toLocaleString("en-US")} traded in 24h`);
  }
  return reasons;
}

export function readSignals(frame, { notional = 1000, extraVetoes = [] } = {}) {
  const parts = {
    flow: flowSkew(frame),
    momentum: momentumValue(frame),
    turnover: turnoverValue(frame),
    depth: confidenceValue(frame, notional)
  };
  const direction = SIGNAL_WEIGHTS.flow * parts.flow.value + SIGNAL_WEIGHTS.momentum * parts.momentum.value;
  const confidence = parts.depth.value;
  const score = direction * confidence;
  const blocked = [...vetoes(frame), ...extraVetoes];
  const action = blocked.length
    ? "skip"
    : score >= ACTION_THRESHOLD
      ? "long"
      : score <= -ACTION_THRESHOLD
        ? "short"
        : "flat";
  const measured = Object.values(parts).filter((part) => part.measured).length;
  return {
    mint: frame.mint,
    score: Number(score.toFixed(4)),
    direction: Number(direction.toFixed(4)),
    confidence: Number(confidence.toFixed(4)),
    action,
    vetoes: blocked,
    measured,
    parts: Object.fromEntries(
      Object.entries(parts).map(([name, part]) => [name, { value: Number(part.value.toFixed(4)), note: part.note, measured: part.measured }])
    )
  };
}

/**
 * Human sentence for the sheet: why this mint got this action.
 *
 * Only the directional parts are allowed to be named as the reason. Depth and
 * turnover saturate at 1.0 on any healthy book, so quoting them as "the reason we
 * went long" would be misleading even though they gate the score.
 */
export function explain(signals) {
  if (signals.vetoes.length) return `skipped: ${signals.vetoes.join(", ")}`;
  const directional = ["flow", "momentum"].filter((name) => signals.parts[name]?.measured);
  if (!directional.length) return `${signals.action} on the filters alone (no flow or price history measured)`;
  const strongest = Object.entries(signals.parts)
    .filter(([name]) => directional.includes(name))
    .sort((a, b) => Math.abs(b[1].value) - Math.abs(a[1].value))[0];
  return `${signals.action} on ${strongest[0]} (${strongest[1].note})`;
}