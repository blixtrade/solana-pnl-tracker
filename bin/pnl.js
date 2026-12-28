#!/usr/bin/env node
import { c, footer, getTx, isAddress, main, parseArgs, rpc, short, table, pad } from "../lib/core.js";
import { parseWalletTx, solUsd, tokenInfo } from "../lib/swaps.js";
import { computePnl, spanOf, toCsv } from "../lib/pnl.js";
import { sol, usdOf } from "../lib/format.js";

if (process.argv.includes("--version") || process.argv.includes("-v")) {
  const { readFileSync: _rfs } = await import("node:fs");
  const { version: _v } = JSON.parse(_rfs(new URL("../package.json", import.meta.url), "utf8"));
  console.log(_v);
  process.exit(0);
}

const HELP = `solana-pnl-tracker: profit and loss for any Solana wallet, in SOL

Usage:
  pnl <wallet> [options]

Options:
  --txs <n>       Recent transactions to read, 10 to 1000 (default 100)
  --sort <key>    Descending: realized (default), roi, spent or open (token units)
  --top <n>       Tokens to list (default 20)
  --json          Print the full result as JSON
  --csv           Print the per-token table as CSV
  --help          Show this help

Environment:
  SOLANA_RPC_URL  Your own RPC endpoint. The public one reads about one transaction
                  a second, so 100 transactions take about two minutes.
`;

const tint = (n, text) => (n === null || n === undefined ? text : n > 0.0005 ? c.green(text) : n < -0.0005 ? c.red(text) : text);

main(async () => {
  const args = parseArgs(process.argv.slice(2), { booleans: ["json", "csv", "help"] });
  if (args.json && args.csv) {
    throw new Error("Pick either --json or --csv, not both.");
  }
  const wallet = args._[0];
  if (args.help || !wallet) { console.log(HELP); process.exit(args.help ? 0 : 1); }
  if (!isAddress(wallet)) throw new Error(`"${wallet}" is not a Solana address.`);
  if (args.sort !== undefined && !["realized", "roi", "spent", "open"].includes(args.sort)) {
    throw new Error("--sort must be realized, roi, spent or open");
  }
  if (args.top !== undefined) {
    const top = Number(args.top);
    if (args.top === "" || args.top === true || !Number.isInteger(top) || top < 1) {
      throw new Error("--top must be a whole number of 1 or more");
    }
  }
  if (args.txs !== undefined) {
    const txs = Number(args.txs);
    if (args.txs === "" || args.txs === true || !Number.isInteger(txs) || txs < 10 || txs > 1000) {
      throw new Error("--txs must be a whole number between 10 and 1000");
    }
  }
  const want = args.txs === undefined ? 100 : Number(args.txs);
  const tty = process.stderr.isTTY && !args.json && !args.csv;

  const sigs = (await rpc("getSignaturesForAddress", [wallet, { limit: want }])).filter((s) => !s.err);
  if (!sigs.length) throw new Error("This wallet has no successful transactions.");
  const trades = [];
  let unreadable = 0;
  for (let i = 0; i < sigs.length; i++) {
    if (tty) process.stderr.write(`\r${c.dim(`Reading transaction ${i + 1}/${sigs.length}…`)}`);
    try {
      const trade = parseWalletTx(await getTx(sigs[i].signature), wallet);
      if (trade) trades.push(trade);
    } catch { unreadable++; }
  }
  if (tty) process.stderr.write("\r" + " ".repeat(50) + "\r");

  const mints = [...new Set(trades.map((t) => t.mint))];
  const [info, solPrice] = await Promise.all([tokenInfo(mints), solUsd()]);
  const prices = new Map();
  for (const [mint, t] of info) if (t?.priceUsd && solPrice) prices.set(mint, t.priceUsd / solPrice);
  const result = computePnl([...trades].reverse(), { prices, solUsd: solPrice, sort: args.sort });
  for (const r of result.rows) r.symbol = info.get(r.mint)?.symbol || null;
  const span = spanOf(sigs);

  if (args.json) { console.log(JSON.stringify({ wallet, transactions: sigs.length, unreadable, span, solUsd: solPrice, ...result }, null, 2)); return; }
  if (args.csv) { console.log(toCsv(result.rows)); return; }

  const t = result.totals;
  const day = (ms) => new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  console.log(`\n${c.bold("Wallet PnL")}  ${c.dim(wallet)}`);
  console.log(c.dim(`${sigs.length} transactions${span ? `, ${day(span.from)} to ${day(span.to)}` : ""}  ·  ${trades.length} token trades in ${t.tokens} tokens\n`));
  if (!result.rows.length) { console.log("No token buys or sells in this window. Try a larger --txs."); return; }

  const usd = usdOf(t.realized, solPrice);
  console.log(`  ${pad("Realized (cash)", 22)} ${tint(t.realized, c.bold(sol(t.realized) + " SOL"))}${usd ? c.dim(usd) : ""}`);
  console.log(`  ${pad("Open positions", 22)} cost ${t.openCost.toFixed(3)} SOL, worth ${t.openValue.toFixed(3)} SOL now (${tint(t.unrealized, sol(t.unrealized) + " SOL")} on paper)`);
  if (t.unpriced) console.log(c.dim(`  ${pad("", 22)} ${t.unpriced} open position${t.unpriced > 1 ? "s have" : " has"} no price and count as zero.`));
  if (t.transferredOutCost > 0) console.log(c.dim(`  ${pad("", 22)} Transferred out cost: ${t.transferredOutCost.toFixed(3)} SOL`));
  console.log(`  ${pad("Win rate", 22)} ${t.winRate === null ? "-" : `${t.winRate.toFixed(0)}% (${t.wins} of ${t.closed} tokens sold at a profit)`}`);
  console.log(`  ${pad("Bought / sold", 22)} ${t.spent.toFixed(3)} SOL in, ${t.received.toFixed(3)} SOL out`);
  console.log(`  ${pad("Network fees", 22)} ${t.fees.toFixed(4)} SOL`);
  if (t.unmatched > 0.0005) console.log(c.dim(`  ${pad("Unmatched sales", 22)} ${t.unmatched.toFixed(3)} SOL came from tokens bought before this window or received by transfer. Not counted as profit.`));
  console.log("");

  const top = Number(args.top) || 20;
  table(
    [
      { title: "Token", width: 12 }, { title: "Buys", width: 4, right: true }, { title: "Sells", width: 5, right: true },
      { title: "Spent", width: 9, right: true }, { title: "Received", width: 9, right: true }, { title: "Realized", width: 9, right: true },
      { title: "ROI", width: 8, right: true }, { title: "Open cost", width: 9, right: true }, { title: "Open now", width: 9, right: true }, { title: "Mint", width: 44 },
    ],
    result.rows.slice(0, top).map((r) => [
      c.bold(r.symbol || short(r.mint)), r.buys, r.sells, r.spent.toFixed(3), r.received.toFixed(3),
      tint(r.realized, sol(r.realized)), r.roi === null ? c.dim("-") : tint(r.roi, (r.roi >= 0 ? "+" : "") + r.roi.toFixed(0) + "%"),
      r.open > 0 ? r.openCost.toFixed(3) : c.dim("-"), r.open > 0 ? (r.openValue === null ? c.dim("?") : r.openValue.toFixed(3)) : c.dim("-"), c.dim(r.mint),
    ]),
  );
  if (result.rows.length > top) console.log(c.dim(`… and ${result.rows.length - top} more tokens (use --top).`));
  const notes = [];
  if (t.skippedSwaps) notes.push(`${t.skippedSwaps} token-for-token swaps were left out`);
  if (t.skippedStable) notes.push(`${t.skippedStable} stablecoin trade${t.skippedStable > 1 ? "s were" : " was"} left out because the SOL price could not be fetched`);
  if (unreadable) notes.push(`${unreadable} transactions could not be read`);
  if (!t.skippedStable) notes.push("stablecoin trades are converted at the current SOL price");
  console.log(c.dim(`\nAll amounts in SOL. Only the ${sigs.length} most recent transactions are counted; ${notes.join("; ")}.`));
  footer("/solana-pnl-tracker", "Full-history PnL for any wallet, realized vs open vs sellable");
});
