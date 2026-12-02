#!/usr/bin/env node
/**
 * skewwatch — read Solana pool flow from Coingecko, score it, and settle a paper
 * book. The command prints the settlement sheet; nothing here sends an order.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig } from "./env.js";
import { MINT_PATTERN, readFrame } from "./market.js";
import { readSignals, explain } from "./signals.js";
import { newBook, rebalance } from "./paper.js";
import { chainVetoes, readMint, rpcUrl } from "./solana.js";
import { renderJson, renderSettlement } from "./settle.js";

const USAGE = `skewwatch — paper-trade Solana order flow

usage
  skewwatch <mint> [<mint> ...] [options]

options
  --ticks <n>        how many frames to read per mint (default 3)
  --interval <ms>    wait between ticks (default 5000)
  --notional <usd>   paper order size per name (default 1000)
  --out <dir>        write settlement.md and settlement.json here (default ./out)
  --replay <file>    read frames from a saved settlement.json instead of the network
  --json             print the settlement as JSON instead of markdown
  --quiet            print nothing; just write the files
  --version          print the version
  --help             print this text

environment
  COINGECKO_API_KEY, COINGECKO_PLAN=demo|pro, CG_PROXY, HTTP_TIMEOUT_MS,
  PAPER_NOTIONAL_USD, PAPER_FEE_BPS, PAPER_MAX_SLIPPAGE_BPS, SKEWWATCH_MINTS

exit codes
  0 sheet written · 1 usage error · 2 every mint failed to produce a frame`;

function parseArgs(argv) {
  const options = { ticks: 3, interval: 5000, notional: null, out: "out", replay: "", json: false, quiet: false, help: false, version: false };
  const mints = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = () => {
      const inline = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : null;
      if (inline !== null) return inline;
      const next = argv[index + 1];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      index += 1;
      return next;
    };
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--version") options.version = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg.startsWith("--ticks")) options.ticks = numberOrThrow(takeValue(), "--ticks");
    else if (arg.startsWith("--interval")) options.interval = numberOrThrow(takeValue(), "--interval");
    else if (arg.startsWith("--notional")) options.notional = numberOrThrow(takeValue(), "--notional");
    else if (arg.startsWith("--out")) options.out = takeValue();
    else if (arg.startsWith("--replay")) options.replay = takeValue();
    else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
    else mints.push(arg);
  }
  return { options, mints };
}

function numberOrThrow(value, flag) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${flag} needs a positive number, got "${value}"`);
  return parsed;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function replayFrames(path) {
  const saved = JSON.parse(String(globalThis.process.getBuiltinModule("node:fs").readFileSync(path, "utf8")));
  if (!Array.isArray(saved.frames)) throw new Error(`${path} has no frames array`);
  return saved;
}

async function collectTicks(cfg, mints, options) {
  const frames = [];
  const signals = [];
  const mintInfo = new Map();
  const book = newBook({ cash: options.notional ?? cfg.notional, feeBps: cfg.feeBps, maxSlippageBps: cfg.maxSlippageBps });
  const startedAt = new Date().toISOString();
  let failures = 0;

  const rpc = cfg.rpc || rpcUrl();
  const chain = await Promise.all(mints.map((mint) => readMint(rpc, mint, { timeoutMs: cfg.timeoutMs })));
  for (const info of chain) {
    mintInfo.set(info.mint, info);
    if (!options.quiet && info.missing) console.error(`chain: ${info.mint.slice(0, 6)}… ${info.reason}`);
  }

  for (let tick = 1; tick <= options.ticks; tick += 1) {
    const settled = await Promise.allSettled(mints.map((mint) => readFrame(cfg, mint)));
    const entries = [];
    for (const [index, result] of settled.entries()) {
      if (result.status === "rejected") {
        failures += 1;
        if (!options.quiet) console.error(`tick ${tick}: ${mints[index].slice(0, 6)}… ${String(result.reason?.message ?? result.reason).slice(0, 160)}`);
        continue;
      }
      const frame = result.value;
      frames.push(frame);
      const signal = readSignals(frame, {
        notional: options.notional ?? cfg.notional,
        extraVetoes: chainVetoes(mintInfo.get(frame.mint))
      });
      signals.push(signal);
      entries.push({ mint: frame.mint, price: frame.price_usd, liquidity: frame.liquidity_usd, signals: signal });
      if (!options.quiet && tick === 1) console.error(`${mints[index].slice(0, 6)}… ${signal.action} (score ${signal.score}) — ${explain(signal)}`);
    }
    rebalance(book, entries, { at: new Date().toISOString() });
    if (tick < options.ticks) await sleep(options.interval);
  }

  return { frames, signals, book, failures, startedAt, finishedAt: new Date().toISOString(), chain };
}

function lastSignalsPerMint(signals) {
  const byMint = new Map();
  for (const signal of signals) byMint.set(signal.mint, signal);
  return [...byMint.values()];
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(String(error.message));
    console.error(USAGE);
    return 1;
  }
  const { options, mints: cliMints } = parsed;
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (options.version) {
    console.log("skewwatch 0.1.0");
    return 0;
  }

  const cfg = readConfig();
  const mints = (cliMints.length ? cliMints : cfg.tracks).map((mint) => mint.trim()).filter(Boolean);
  if (!mints.length) {
    console.error("no mint given and SKEWWATCH_MINTS is empty");
    console.error(USAGE);
    return 1;
  }
  const bad = mints.filter((mint) => !MINT_PATTERN.test(mint));
  if (bad.length) {
    console.error(`not a Solana mint address: ${bad.join(", ")}`);
    return 1;
  }

  let result;
  if (options.replay) {
    const saved = replayFrames(options.replay);
    result = {
      frames: saved.frames,
      signals: saved.signals ?? [],
      book: null,
      failures: 0,
      startedAt: saved.window?.startedAt ?? new Date().toISOString(),
      finishedAt: saved.window?.finishedAt ?? new Date().toISOString()
    };
    if (!result.signals.length) {
      result.signals = saved.frames.map((frame) => readSignals(frame, { notional: options.notional ?? cfg.notional }));
    }
  } else {
    result = await collectTicks(cfg, mints, options);
  }

  if (result.failures === mints.length * options.ticks) {
    console.error("every mint failed: nothing to settle");
    return 2;
  }

  const span = {
    ticks: options.ticks,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    notional: options.notional ?? cfg.notional,
    feeBps: cfg.feeBps,
    maxSlippageBps: cfg.maxSlippageBps
  };
  const signals = lastSignalsPerMint(result.signals);
  const book = result.book ?? newBook({ cash: span.notional, feeBps: cfg.feeBps, maxSlippageBps: cfg.maxSlippageBps });
  if (!result.book) {
    book.marks.push({ at: span.finishedAt, equity: span.notional, exposure: 0 });
  }

  const markdown = renderSettlement({ signals, frames: result.frames, book, window: span, mints });
  const json = renderJson({ signals, frames: result.frames, book, window: span });

  mkdirSync(options.out, { recursive: true });
  writeFileSync(join(options.out, "settlement.md"), markdown, "utf8");
  writeFileSync(join(options.out, "settlement.json"), json, "utf8");

  if (!options.quiet) {
    if (options.json) console.log(json);
    else console.log(markdown);
    console.error(`wrote ${join(options.out, "settlement.md")} and settlement.json`);
  }
  return 0;
}

const invokedDirectly = process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error?.stack ?? String(error));
      process.exit(1);
    });
}

export { main, parseArgs };