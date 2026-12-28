/**
 * Roll a wallet's trades up into per-token profit and loss, in SOL.
 *
 * Cash and chart value are kept apart:
 *  - realized    = SOL actually received for tokens whose purchase is in the window, minus what they cost
 *  - open value  = what the unsold tokens are worth now (a chart number, not cash)
 *  - unmatched   = SOL received for tokens that were not bought inside the window (transfers in, or older buys)
 *
 * Trades are replayed in time order, so a sell only matches tokens bought before it.
 * Trades with the same time keep their input order: pass them oldest first.
 *
 * Pure function. `prices` maps mint -> price in SOL. `solUsd` converts stablecoin trades.
 */
export function computePnl(trades, { prices = new Map(), solUsd = null, sort } = {}) {
  const tokens = new Map();
  const get = (mint) => {
    if (!tokens.has(mint)) tokens.set(mint, { mint, bought: 0, spent: 0, sold: 0, received: 0, transferredIn: 0, transferredOut: 0, transferredOutCost: 0, buys: 0, sells: 0, held: 0, heldCost: 0, matched: 0, cost: 0, proceeds: 0, first: null, last: null });
    return tokens.get(mint);
  };
  const toSol = (t) => (t.quote === "SOL" ? t.quoteAmount : t.quote === "USD" && solUsd ? t.quoteAmount / solUsd : 0);
  let fees = 0;
  let skipped = 0;
  let skippedStable = 0;

  for (const t of [...trades].sort((a, b) => (a.time || 0) - (b.time || 0))) {
    fees += t.fee || 0;
    if (t.type === "swap") { skipped++; continue; } // token-for-token has no SOL price to book
    // Without a SOL price a USD-quoted trade cannot be valued in SOL; booking it
    // at zero would turn its proceeds into pure profit, so leave it out instead.
    if ((t.type === "buy" || t.type === "sell") && t.quote === "USD" && !solUsd) { skippedStable++; continue; }
    const row = get(t.mint);
    row.first = row.first ?? t.time;
    row.last = t.time;
    if (t.type === "buy") {
      const spent = toSol(t);
      row.bought += t.tokenAmount; row.spent += spent; row.buys++;
      row.held += t.tokenAmount; row.heldCost += spent;
    } else if (t.type === "sell") {
      const got = toSol(t);
      row.sold += t.tokenAmount; row.received += got; row.sells++;
      // Only tokens bought earlier in the window can be matched, at their average cost.
      const matched = Math.min(t.tokenAmount, row.held);
      if (matched > 0) {
        const cost = row.heldCost * (matched / row.held);
        row.held -= matched; row.heldCost -= cost;
        row.matched += matched; row.cost += cost; row.proceeds += got * (matched / t.tokenAmount);
      }
    }
    else if (t.type === "transfer_in") row.transferredIn += t.tokenAmount;
    else if (t.type === "transfer_out") {
      row.transferredOut += t.tokenAmount;
      const moved = Math.min(t.tokenAmount, row.held);
      if (moved > 0) {
        const cost = row.heldCost * (moved / row.held);
        row.held -= moved; row.heldCost -= cost;
        row.transferredOutCost += cost;
      }
    }
  }

  const unsorted = [];
  for (const r of tokens.values()) {
    if (!r.buys && !r.sells) continue;
    const { cost, proceeds } = r;
    const open = r.held;
    const openCost = open > 0 ? r.heldCost : 0;
    const priceSol = prices.get(r.mint) ?? null;
    const openValue = open > 0 ? (priceSol !== null ? open * priceSol : null) : 0;
    const zeroDust = (n) => (Math.abs(n) < 1e-9 ? 0 : n);
    unsorted.push({
      mint: r.mint, buys: r.buys, sells: r.sells, spent: r.spent, received: r.received,
      realized: zeroDust(proceeds - cost),
      roi: cost > 0 ? ((proceeds - cost) / cost) * 100 : null,
      unmatched: r.received - proceeds,
      open, openCost, openValue, transferredOutCost: r.transferredOutCost,
      unrealized: openValue === null ? null : zeroDust(openValue - openCost),
      first: r.first, last: r.last, matched: r.matched,
    });
  }
  // Keep aggregation and tie order independent of the requested display order.
  const rows = sortRows(unsorted);

  const closed = rows.filter((r) => r.matched > 0);
  const sum = (key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
  return {
    rows: sort && sort !== "realized" ? sortRows(rows, sort) : rows,
    totals: {
      tokens: rows.length,
      spent: sum("spent"), received: sum("received"),
      realized: sum("realized"), unmatched: sum("unmatched"),
      openCost: sum("openCost"), openValue: sum("openValue"), unrealized: sum("openValue") - sum("openCost"),
      transferredOutCost: sum("transferredOutCost"),
      unpriced: rows.filter((r) => r.open > 0 && r.openValue === null).length,
      wins: closed.filter((r) => r.realized > 0).length, closed: closed.length,
      winRate: closed.length ? (closed.filter((r) => r.realized > 0).length / closed.length) * 100 : null,
      fees, skippedSwaps: skipped, skippedStable,
    },
  };
}

/**
 * Time span of signatures listed newest first, in ms: `{ from, to }`, or null if none has a time.
 * `blockTime` is nullable in getSignaturesForAddress, so signatures without one are skipped.
 */
export function spanOf(sigs) {
  const timed = sigs.filter((s) => s.blockTime != null);
  return timed.length ? { from: timed.at(-1).blockTime * 1000, to: timed[0].blockTime * 1000 } : null;
}

export function sortRows(rows, by = "realized") {
  return rows.toSorted((a, b) => {
    if (a[by] === b[by]) return 0;
    if (a[by] === null) return 1;
    if (b[by] === null) return -1;
    return b[by] - a[by];
  });
}

const CSV_HEADER = "mint,symbol,buys,sells,spent,received,realized,roi,unmatched,open,openCost,openValue,unrealized";
const CSV_KEYS = ["mint", "symbol", "buys", "sells", "spent", "received", "realized", "roi", "unmatched", "open", "openCost", "openValue", "unrealized"];

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Per-token rows as CSV: one header line plus one line per token, plain numbers,
 * `null` as empty cells, fields with a comma, quote or newline quoted per RFC 4180.
 * `symbol` is attached by the caller (see bin/pnl.js); a missing one is an empty cell.
 */
export function toCsv(rows) {
  return [CSV_HEADER, ...rows.map((r) => CSV_KEYS.map((k) => csvCell(r[k])).join(","))].join("\n");
}
