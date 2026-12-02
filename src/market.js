/**
 * One market frame = everything the signals need about one mint at one moment.
 *
 * The frame is deliberately a flat record of *measured* numbers plus the endpoint
 * that produced each one, so a reader (or the settlement sheet) can check any
 * figure instead of trusting the score that came out of it.
 */

import { getJson } from "./http.js";
import { keyHeader, onchainBase } from "./env.js";

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);

function pickWindow(map, window) {
  if (!map || typeof map !== "object") return null;
  return num(map[window]);
}

function sumWindows(pools, read) {
  let total = 0;
  let seen = false;
  for (const pool of pools) {
    const value = read(pool);
    if (value === null) continue;
    total += value;
    seen = true;
  }
  return seen ? total : null;
}

export function ageHours(iso) {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, (Date.now() - at) / 3_600_000);
}

/** Pools sorted by depth; the deepest one is the price reference. */
export function depthRanked(pools) {
  return [...pools].sort((a, b) => (num(b.reserve_usd) ?? 0) - (num(a.reserve_usd) ?? 0));
}

/**
 * Pull the pool list for one mint and flatten it into a frame.
 * A mint with no pools is not an error: it comes back with `pools: 0` and the
 * caller decides what that means (the CLI says "nothing to trade").
 */
export async function readFrame(cfg, mint, { now = Date.now() } = {}) {
  const base = onchainBase(cfg.plan);
  const headers = keyHeader(cfg.plan, cfg.key);
  const endpoint = `${base}/networks/solana/tokens/${mint}/pools?page=1`;
  const body = await getJson(endpoint, {
    headers,
    proxy: cfg.proxy,
    timeoutMs: cfg.timeoutMs,
    label: `pools ${mint.slice(0, 6)}`
  });

  const pools = (body?.data ?? []).map((pool) => {
    const a = pool.attributes ?? {};
    return {
      pool: pool.attributes?.address ?? pool.id ?? "",
      name: a.name ?? "",
      reserve_usd: num(a.reserve_in_usd),
      price_usd: num(a.base_token_price_usd),
      volume_h1: pickWindow(a.volume_usd, "h1"),
      volume_h6: pickWindow(a.volume_usd, "h6"),
      volume_h24: pickWindow(a.volume_usd, "h24"),
      change_h1: pickWindow(a.price_change_percentage, "h1"),
      change_h6: pickWindow(a.price_change_percentage, "h6"),
      change_h24: pickWindow(a.price_change_percentage, "h24"),
      buys_h1: num(a.transactions?.h1?.buys),
      sells_h1: num(a.transactions?.h1?.sells),
      buyers_h1: num(a.transactions?.h1?.buyers),
      sellers_h1: num(a.transactions?.h1?.sellers),
      created_at: a.pool_created_at ?? null
    };
  });

  const ranked = depthRanked(pools);
  const deepest = ranked[0] ?? null;
  const ages = ranked.map((pool) => ageHours(pool.created_at)).filter((value) => value !== null);

  const buys = sumWindows(ranked, (pool) => pool.buys_h1);
  const sells = sumWindows(ranked, (pool) => pool.sells_h1);
  const volume24 = sumWindows(ranked, (pool) => pool.volume_h24);
  const reserve = sumWindows(ranked, (pool) => pool.reserve_usd);

  return {
    mint,
    at: new Date(now).toISOString(),
    endpoint,
    pools: ranked.length,
    price_usd: deepest?.price_usd ?? null,
    change_h1: deepest?.change_h1 ?? null,
    change_h6: deepest?.change_h6 ?? null,
    change_h24: deepest?.change_h24 ?? null,
    liquidity_usd: reserve,
    deepest_pool_usd: deepest?.reserve_usd ?? null,
    volume_h24: volume24,
    buys_h1: buys,
    sells_h1: sells,
    oldest_pool_hours: ages.length ? Math.max(...ages) : null,
    newest_pool_hours: ages.length ? Math.min(...ages) : null
  };
}

export const MINT_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;