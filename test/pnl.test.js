import test from "node:test";
import assert from "node:assert/strict";
import { computePnl, sortRows, spanOf, toCsv } from "../lib/pnl.js";

let clock = 0;
const buy = (mint, tokens, solSpent) => ({ type: "buy", mint, tokenAmount: tokens, quote: "SOL", quoteAmount: solSpent, time: ++clock, fee: 0.00001 });
const sell = (mint, tokens, solGot) => ({ type: "sell", mint, tokenAmount: tokens, quote: "SOL", quoteAmount: solGot, time: ++clock, fee: 0.00001 });
const transferOut = (mint, tokens) => ({ type: "transfer_out", mint, tokenAmount: tokens, time: ++clock, fee: 0.00001 });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("a full round trip books realized profit and nothing open", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), sell("A", 100, 3)]);
  near(rows[0].realized, 2);
  near(rows[0].roi, 200);
  assert.equal(rows[0].open, 0);
  assert.equal(totals.winRate, 100);
  near(totals.fees, 0.00002);
});

test("a partial sell only realizes the sold share; the rest stays open at cost", () => {
  const { rows } = computePnl([buy("A", 100, 2), sell("A", 25, 1)], { prices: new Map([["A", 0.04]]) });
  near(rows[0].realized, 1 - 0.5);
  near(rows[0].openCost, 1.5);
  near(rows[0].openValue, 75 * 0.04);
  near(rows[0].unrealized, 3 - 1.5);
});

test("selling more than was bought in the window is not counted as profit", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), sell("A", 400, 8)]);
  near(rows[0].realized, 2 - 1); // a quarter of the proceeds match the tracked buy
  near(rows[0].unmatched, 6);
  near(totals.unmatched, 6);
});

test("a sell with no buy in the window is all unmatched and not a win", () => {
  const { rows, totals } = computePnl([sell("A", 10, 5)]);
  near(rows[0].realized, 0);
  near(rows[0].unmatched, 5);
  assert.equal(totals.closed, 0);
  assert.equal(totals.winRate, null);
});

test("stablecoin trades convert to SOL, swaps are skipped, transfers do not trade", () => {
  const trades = [
    { type: "buy", mint: "A", tokenAmount: 10, quote: "USD", quoteAmount: 150, time: 1 },
    { type: "sell", mint: "A", tokenAmount: 10, quote: "USD", quoteAmount: 300, time: 2 },
    { type: "swap", mint: "B", tokenAmount: 1, fromMint: "A", fromAmount: 1, time: 3 },
    { type: "transfer_in", mint: "C", tokenAmount: 5, time: 4 },
  ];
  const { rows, totals } = computePnl(trades, { solUsd: 150 });
  assert.equal(rows.length, 1);
  near(rows[0].realized, 1);
  assert.equal(totals.skippedSwaps, 1);
});

test("stablecoin trades are left out when the SOL price is unknown, not booked as free", () => {
  const trades = [
    { type: "buy", mint: "A", tokenAmount: 10, quote: "USD", quoteAmount: 150, time: 1 },
    { type: "sell", mint: "A", tokenAmount: 10, quote: "SOL", quoteAmount: 2, time: 2 },
  ];
  const { rows, totals } = computePnl(trades, { solUsd: null });
  near(totals.realized, 0);
  assert.equal(totals.winRate, null);
  assert.equal(totals.skippedStable, 1);
  near(rows[0].unmatched, 2);
});

test("open positions without a price are flagged, and losers lower the win rate", () => {
  const { totals, rows } = computePnl([buy("A", 10, 1), sell("A", 10, 0.2), buy("B", 10, 1), sell("B", 10, 2), buy("C", 10, 1)]);
  assert.equal(totals.winRate, 50);
  assert.equal(totals.unpriced, 1);
  assert.equal(rows[0].mint, "B");
  near(totals.realized, 0.2);
});

test("a sell before any buy in the window is unmatched, and a later buy stays open", () => {
  // tokens from before the window are sold for 5 SOL, then 100 are bought back for 1 SOL
  const { rows, totals } = computePnl([sell("A", 100, 5), buy("A", 100, 1)], { prices: new Map([["A", 0.01]]) });
  near(rows[0].realized, 0);
  near(rows[0].unmatched, 5);
  assert.equal(rows[0].roi, null);
  assert.equal(rows[0].open, 100);
  near(rows[0].openCost, 1);
  near(rows[0].openValue, 1);
  assert.equal(totals.closed, 0);
  assert.equal(totals.winRate, null);
});

test("trades are replayed in time order, whatever order they are passed in", () => {
  // buy 100 for 1, sell 100 for 3, then buy 50 again for 2 (newest first, as the RPC lists them)
  const trades = [buy("A", 100, 1), sell("A", 100, 3), buy("A", 50, 2)].reverse();
  const { rows } = computePnl(trades);
  near(rows[0].realized, 2);
  near(rows[0].roi, 200);
  assert.equal(rows[0].open, 50);
  near(rows[0].openCost, 2);
});

test("a sell only matches tokens still held after earlier sells", () => {
  // buy 100 for 1, sell 100 for 2, sell 100 more (from before the window) for 4, buy 100 for 3
  const { rows } = computePnl([buy("A", 100, 1), sell("A", 100, 2), sell("A", 100, 4), buy("A", 100, 3)]);
  near(rows[0].realized, 1);
  near(rows[0].unmatched, 4);
  assert.equal(rows[0].open, 100);
  near(rows[0].openCost, 3);
});

test("spanOf uses the oldest and newest signatures that have a blockTime", () => {
  assert.deepEqual(spanOf([{ blockTime: 300 }, { blockTime: 200 }, { blockTime: 100 }]), { from: 100000, to: 300000 });
  assert.deepEqual(spanOf([{ blockTime: 300 }, { blockTime: 200 }, { blockTime: null }]), { from: 200000, to: 300000 });
  assert.equal(spanOf([{ blockTime: null }, { blockTime: null }]), null);
});

test("toCsv prints a header plus one line per token, with nulls empty and commas quoted", () => {
  // A: sold before any buy, so the sale is unmatched and ROI is null; the later buy stays open, unpriced.
  // B: a plain round trip, bought for 2 and sold for 3.
  const { rows } = computePnl([sell("A", 100, 5), buy("A", 100, 1), buy("B", 10, 2), sell("B", 10, 3)]);
  rows.find((r) => r.mint === "A").symbol = "FOO,BAR";
  rows.find((r) => r.mint === "B").symbol = "BEE";
  const lines = toCsv(rows).split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "mint,symbol,buys,sells,spent,received,realized,roi,unmatched,open,openCost,openValue,unrealized");
  assert.equal(lines[1], "B,BEE,1,1,2,3,1,50,0,0,0,0,0");
  assert.equal(lines[2], 'A,"FOO,BAR",1,1,1,5,0,,5,100,1,,');
});
test("totals unrealized adds up when a token has no price", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), buy("B", 100, 2)], { prices: new Map([["A", 0.011]]) });
  near(totals.openCost, 3);
  near(totals.openValue, 1.1);
  near(totals.unrealized, -1.9);
  near(rows.find((row) => row.mint === "A").unrealized, 0.1);
  assert.equal(rows.find((row) => row.mint === "B").unrealized, null);
});

test("break-even tokens with floating-point dust are not wins and never format as -0.000", async () => {
  const { sol } = await import("../lib/format.js");

  const a = computePnl([buy("A", 300, 0.3), sell("A", 100, 0.1), sell("A", 200, 0.2)]);
  assert.equal(a.rows[0].realized, 0);
  assert.equal(a.totals.wins, 0);
  assert.equal(a.totals.winRate, 0);

  const b = computePnl([buy("B", 100, 0.1), sell("B", 30, 0.03), sell("B", 70, 0.07)]);
  assert.equal(b.rows[0].realized, 0);
  assert.equal(b.totals.wins, 0);
  assert.equal(b.totals.winRate, 0);
  assert.equal(sol(b.rows[0].realized), "+0.000");
  assert.equal(sol(-1.39e-17), "+0.000");
});

test("full transfer out removes open position and records transferredOutCost", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), transferOut("A", 100)], { prices: new Map([["A", 0.02]]) });
  assert.equal(rows[0].open, 0);
  near(rows[0].openValue, 0);
  near(rows[0].openCost, 0);
  near(rows[0].unrealized, 0);
  near(rows[0].transferredOutCost, 1);
  near(totals.transferredOutCost, 1);
  near(totals.openCost, 0);
  near(totals.openValue, 0);
  near(totals.unrealized, 0);
});

test("partial transfer after partial sale allocates cost proportionally", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), sell("A", 25, 0.5), transferOut("A", 25)]);
  assert.equal(rows[0].open, 50);
  near(rows[0].openCost, 0.5);
  near(rows[0].transferredOutCost, 0.25);
  near(rows[0].realized, 0.25);
  near(totals.transferredOutCost, 0.25);
});

test("partial transfer without a sale", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), transferOut("A", 40)]);
  assert.equal(rows[0].open, 60);
  near(rows[0].openCost, 0.6);
  near(rows[0].transferredOutCost, 0.4);
  near(totals.transferredOutCost, 0.4);
});

test("multiple outgoing transfers", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), transferOut("A", 20), transferOut("A", 30)]);
  assert.equal(rows[0].open, 50);
  near(rows[0].openCost, 0.5);
  near(rows[0].transferredOutCost, 0.5);
  near(totals.transferredOutCost, 0.5);
});

test("no outgoing transfers leaves transferredOutCost at zero", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1)]);
  assert.equal(rows[0].open, 100);
  near(rows[0].openCost, 1);
  near(rows[0].transferredOutCost, 0);
  near(totals.transferredOutCost, 0);
});

test("transfer after complete sale does not create negative holdings or cost", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), sell("A", 100, 2), transferOut("A", 50)]);
  assert.equal(rows[0].open, 0);
  near(rows[0].openCost, 0);
  near(rows[0].transferredOutCost, 0);
  near(totals.transferredOutCost, 0);
});

test("multiple purchases before transfer out use average cost", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), buy("A", 100, 2), transferOut("A", 50)]);
  assert.equal(rows[0].open, 150);
  near(rows[0].openCost, 2.25);
  near(rows[0].transferredOutCost, 0.75);
  near(totals.transferredOutCost, 0.75);
});

test("mixed buy, sell, and transfer sequence", () => {
  const { rows } = computePnl(
    [buy("A", 100, 1), buy("A", 50, 2), sell("A", 30, 1.2), transferOut("A", 40), buy("A", 20, 1)],
    { prices: new Map([["A", 0.03]]) },
  );
  // After buy 100 (1) + buy 50 (2): held=150, heldCost=3
  // Sell 30: matched=30, cost=0.6, realized=1.2-0.6=0.6, held=120, heldCost=2.4
  // Transfer out 40: moved=40, cost=0.8, held=80, heldCost=1.6
  // Buy 20 (1): held=100, heldCost=2.6
  assert.equal(rows[0].open, 100);
  near(rows[0].openCost, 2.6);
  near(rows[0].transferredOutCost, 0.8);
  near(rows[0].realized, 0.6);
  near(rows[0].unrealized, 100 * 0.03 - 2.6);
});

test("different token positions stay isolated and totals aggregate transferredOutCost", () => {
  const { rows, totals } = computePnl([buy("A", 100, 1), transferOut("A", 40), buy("B", 100, 2), transferOut("B", 25)]);
  const rowA = rows.find((r) => r.mint === "A");
  const rowB = rows.find((r) => r.mint === "B");
  assert.equal(rowA.open, 60);
  near(rowA.openCost, 0.6);
  near(rowA.transferredOutCost, 0.4);
  assert.equal(rowB.open, 75);
  near(rowB.openCost, 1.5);
  near(rowB.transferredOutCost, 0.5);
  near(totals.transferredOutCost, rowA.transferredOutCost + rowB.transferredOutCost);
});

test("floating-point precision with fractional quantities and costs", () => {
  const { rows, totals } = computePnl([buy("A", 0.3, 0.15), transferOut("A", 0.1)]);
  near(rows[0].open, 0.2);
  near(rows[0].openCost, 0.1);
  near(rows[0].transferredOutCost, 0.05);
  near(totals.transferredOutCost, 0.05);
});

test("sortRows orders each metric descending without reordering the input", () => {
  const a = { realized: 0, roi: null, spent: 2, open: 9 };
  const b = { realized: -1, roi: -20, spent: 5, open: 0 };
  const c = { realized: 2, roi: 50, spent: 4, open: 1 };
  const rows = Object.freeze([a, b, c]);
  assert.deepEqual(sortRows(rows), [c, a, b]);
  assert.deepEqual(sortRows(rows, "roi"), [c, b, a]);
  assert.deepEqual(sortRows(rows, "spent"), [b, c, a]);
  assert.deepEqual(sortRows(rows, "open"), [a, c, b]);
});

test("sorting by spend changes row order without affecting totals", () => {
  const trades = [buy("A", 10, 1), buy("B", 5, 2)];
  const result = computePnl(trades, { sort: "spent" });
  assert.deepEqual(result.rows.map((r) => r.mint), ["B", "A"]);
  assert.deepEqual(result.totals, computePnl(trades).totals);
});
