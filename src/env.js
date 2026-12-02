/**
 * Reads a .env file without any dependency, then turns it into one config object
 * that the rest of the program passes around. Nothing else in this program reads
 * process.env, so every knob is visible in one place.
 */

export function loadEnv(cwd = process.cwd()) {
  const found = {};
  let text = "";
  try {
    text = readTextFile(cwd + "/.env");
  } catch {
    return found;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    found[key] = value;
  }
  return found;
}

function readTextFile(path) {
  return globalThis.process.getBuiltinModule("node:fs").readFileSync(path, "utf8");
}

export function readConfig(env = process.env) {
  const file = loadEnv();
  const pick = (name, fallback) => env[name] ?? file[name] ?? fallback;
  const int = (name, fallback) => {
    const value = Number.parseInt(pick(name, ""), 10);
    return Number.isFinite(value) ? value : fallback;
  };
  return {
    plan: pick("COINGECKO_PLAN", "demo"),
    key: pick("COINGECKO_API_KEY", ""),
    proxy: pick("CG_PROXY", ""),
    rpc: pick("SOLANA_RPC", "https://api.mainnet-beta.solana.com"),
    timeoutMs: int("HTTP_TIMEOUT_MS", 20000),
    notional: int("PAPER_NOTIONAL_USD", 1000),
    feeBps: int("PAPER_FEE_BPS", 30),
    maxSlippageBps: int("PAPER_MAX_SLIPPAGE_BPS", 80),
    tracks: pick("SKEWWATCH_MINTS", "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  };
}

/** Which Coingecko host a key belongs to; the demo key is a different service. */
export function onchainBase(plan) {
  return plan === "pro"
    ? "https://pro-api.coingecko.com/api/v3/onchain"
    : "https://api.geckoterminal.com/api/v2";
}

export function keyHeader(plan, key) {
  if (!key) return {};
  return plan === "pro"
    ? { "x-cg-pro-api-key": key }
    : { "x-cg-demo-api-key": key };
}