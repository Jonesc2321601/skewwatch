/**
 * The Solana side of the check.
 *
 * Coingecko tells us what the pool looks like; the chain tells us what the token
 * actually is. Two facts matter for a trading rule and cannot be read off a chart:
 *
 *   - decimals and supply, so the price we act on matches the unit we size in;
 *   - whether the mint authority is still live, because a token whose supply can be
 *     printed at will can be diluted against us between two ticks.
 *
 * A public RPC is allowed to say "no"; that comes back as `missing`, never as a
 * guess.
 */

const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

export function rpcUrl(env = process.env) {
  return env.SOLANA_RPC || DEFAULT_RPC;
}

export async function readMint(rpc, mint, { timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: [mint, { encoding: "jsonParsed" }]
      }),
      signal: controller.signal
    });
    const body = await response.json();
    if (body.error) return { mint, missing: true, reason: body.error.message ?? "rpc error", endpoint: rpc };
    const info = body.result?.value?.data?.parsed?.info;
    if (!info) return { mint, missing: true, reason: "mint account not found", endpoint: rpc };
    const decimals = Number(info.decimals);
    const rawSupply = Number(info.supply);
    return {
      mint,
      endpoint: rpc,
      decimals,
      supply: Number.isFinite(rawSupply) && Number.isFinite(decimals) ? rawSupply / 10 ** decimals : null,
      mintAuthority: info.mintAuthority ?? null,
      freezeAuthority: info.freezeAuthority ?? null
    };
  } catch (error) {
    return { mint, missing: true, reason: String(error?.message ?? error), endpoint: rpc };
  } finally {
    clearTimeout(timer);
  }
}

/** Reasons the chain alone can veto a trade. Empty means the token is well-formed. */
export function chainVetoes(mintInfo) {
  if (!mintInfo || mintInfo.missing) return [];
  const reasons = [];
  if (mintInfo.mintAuthority) reasons.push("mint authority can still print supply");
  if (mintInfo.decimals === 0) reasons.push("zero decimals: sizes would be whole tokens only");
  return reasons;
}