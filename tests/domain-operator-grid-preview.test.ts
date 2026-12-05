import assert from "node:assert/strict";
import test from "node:test";

import { createInstrumentConstraints } from "../src/domain/market/instrument-constraints.js";
import {
  calculateGridPreview,
  parseGridPreviewInput,
  type GridPreviewInput,
  type GridPreviewSymbolEvidence,
} from "../src/domain/planning/operator-grid-preview.js";
import { DecimalValue } from "../src/domain/shared/decimal.js";
import type { Result } from "../src/domain/shared/result.js";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const constraints = unwrap(
  createInstrumentConstraints({
    instrument: "AAAUSDT",
    priceTickSize: "0.01",
    quantityStep: "0.001",
    minQuantity: "0.001",
    minNotional: "5",
    maxLimitQuantity: "1000",
  }),
);
const evidence = (
  overrides: Partial<GridPreviewSymbolEvidence> = {},
): ReadonlyMap<string, GridPreviewSymbolEvidence> =>
  new Map([
    [
      "AAAUSDT",
      {
        constraints,
        takerFeeRate: unwrap(DecimalValue.fromString("0.001")),
        unavailable: [],
        unsupported: [],
        ...overrides,
      },
    ],
  ]);

function input(
  market: "spot" | "linear",
  overrides: Record<string, unknown> = {},
): GridPreviewInput {
  return unwrap(
    parseGridPreviewInput({
      market,
      budgetUSDT: "25",
      symbols: [
        {
          symbol: "AAAUSDT",
          // Listed lowest price first: the preview must still read highest first.
          buys: [
            { price: "100.009", allocationUSDT: "10" },
            { price: "110", allocationUSDT: "15" },
          ],
          takeProfits: [
            { price: "120.001", sharePct: "50" },
            { price: "130", sharePct: "50" },
          ],
          ...overrides,
        },
      ],
    }),
  );
}

const text = (value: DecimalValue | undefined) => value?.toString();

test("buy levels round down, keep the taker-fee reserve inside each allocation and read highest price first", () => {
  const preview = calculateGridPreview(input("linear"), evidence());
  assert.equal(preview.verdict, "FEASIBLE");
  const [symbol] = preview.symbols;
  assert.ok(symbol);
  assert.deepEqual(
    symbol.buys.map((row) => [
      row.inputIndex,
      text(row.requestedPrice),
      text(row.price),
      text(row.quantity),
      text(row.notional),
      text(row.feeReserve),
      text(row.committedUsdt),
    ]),
    [
      [2, "110", "110", "0.136", "14.96", "0.01496", "14.97496"],
      [1, "100.009", "100", "0.099", "9.9", "0.0099", "9.9099"],
    ],
  );
  for (const row of symbol.buys)
    assert.ok(row.committedUsdt.compare(row.allocationUsdt) <= 0);
  assert.equal(text(preview.committedUsdt), "24.88486");
  assert.equal(text(preview.remainingUsdt), "0.11514");
  assert.equal(text(symbol.indicativeMarginUsdt), "24.86");
});

test("linear take-profit ladder splits the full fill, rounds prices up and shows dust and prefix fills", () => {
  const [symbol] = calculateGridPreview(input("linear"), evidence()).symbols;
  assert.ok(symbol);
  assert.deepEqual(
    symbol.ladders.map((ladder) => [
      ladder.filledLevels,
      text(ladder.netBase),
      ladder.takeProfits.map((row) => [
        text(row.price),
        text(row.quantity),
        row.reasons,
      ]),
      text(ladder.dust),
    ]),
    [
      [
        1,
        "0.136",
        [
          ["120.01", "0.068", []],
          ["130", "0.068", []],
        ],
        "0",
      ],
      [
        2,
        "0.235",
        [
          ["120.01", "0.117", []],
          ["130", "0.117", []],
        ],
        "0.001",
      ],
    ],
  );
  const fullFill = symbol.ladders.at(-1);
  assert.equal(text(fullFill?.takeProfits[0]?.estimatedFee), "0.01404117");
});

test("spot take-profit shares use net acquired base after a base-currency entry fee", () => {
  const preview = calculateGridPreview(input("spot"), evidence());
  const [symbol] = preview.symbols;
  assert.equal(preview.verdict, "FEASIBLE");
  assert.equal(symbol?.indicativeMarginUsdt, undefined);
  assert.deepEqual(
    symbol?.ladders.map((ladder) => [
      text(ladder.netBase),
      ladder.takeProfits.map((row) => text(row.quantity)),
      text(ladder.dust),
    ]),
    [
      ["0.135864", ["0.067", "0.067"], "0.001864"],
      ["0.234765", ["0.117", "0.117"], "0.000765"],
    ],
  );
});

test("venue minimums make buy or full-fill take-profit legs invalid with the violated limit", () => {
  const smallBuy = calculateGridPreview(
    input("linear", {
      buys: [
        { price: "110", allocationUSDT: "15" },
        { price: "100", allocationUSDT: "4" },
      ],
    }),
    evidence(),
  );
  assert.equal(smallBuy.verdict, "INVALID");
  assert.deepEqual(smallBuy.symbols[0]?.buys[1]?.reasons, [
    "NOTIONAL_BELOW_MINIMUM min=5",
  ]);
  // The unplaceable level is not committed and adds nothing to projections.
  assert.equal(text(smallBuy.committedUsdt), "14.97496");
  assert.equal(text(smallBuy.symbols[0]?.ladders[1]?.netBase), "0.136");

  const smallTakeProfitLegs = {
    buys: [{ price: "100", allocationUSDT: "12" }],
    takeProfits: [
      { price: "110", sharePct: "80" },
      { price: "120", sharePct: "20" },
    ],
  };
  const spotTakeProfit = calculateGridPreview(
    input("spot", smallTakeProfitLegs),
    evidence(),
  );
  assert.equal(spotTakeProfit.verdict, "INVALID");
  const fullFill = spotTakeProfit.symbols[0]?.ladders.at(-1);
  assert.deepEqual(fullFill?.takeProfits[1]?.reasons, [
    "NOTIONAL_BELOW_MINIMUM min=5",
  ]);
  assert.equal(text(fullFill?.unplaceableQuantity), "0.023");

  // A perpetual take-profit closes the position: Bybit applies the minimum
  // quantity there, not the minimum notional.
  const linearTakeProfit = calculateGridPreview(
    input("linear", smallTakeProfitLegs),
    evidence(),
  );
  assert.equal(linearTakeProfit.verdict, "FEASIBLE");
  const linearFullFill = linearTakeProfit.symbols[0]?.ladders.at(-1);
  assert.equal(text(linearFullFill?.takeProfits[1]?.quantity), "0.023");
  assert.deepEqual(linearFullFill?.takeProfits[1]?.reasons, []);
});

test("buys at the same normalized tick keep input order and a sub-tick buy is invalid without throwing", () => {
  const preview = calculateGridPreview(
    input("linear", {
      buys: [
        { price: "100.001", allocationUSDT: "8" },
        { price: "0.005", allocationUSDT: "5" },
        { price: "100.009", allocationUSDT: "8" },
      ],
    }),
    evidence(),
  );
  assert.equal(preview.verdict, "INVALID");
  assert.deepEqual(
    preview.symbols[0]?.buys.map((row) => [
      row.inputIndex,
      text(row.price),
      text(row.quantity),
      row.reasons,
    ]),
    [
      [1, "100", "0.079", []],
      [3, "100", "0.079", []],
      [2, "0", "0", ["PRICE_BELOW_TICK tick=0.01"]],
    ],
  );
});

test("missing evidence is incomplete and an unlisted symbol is invalid", () => {
  assert.equal(
    calculateGridPreview(
      input("spot"),
      new Map([
        [
          "AAAUSDT",
          {
            constraints,
            unavailable: ["FEE_RATE_READ_FAILED"],
            unsupported: [],
          },
        ],
      ]),
    ).verdict,
    "INCOMPLETE_EVIDENCE",
  );
  const unlisted = calculateGridPreview(
    input("spot"),
    new Map([
      ["AAAUSDT", { unavailable: [], unsupported: ["SYMBOL_NOT_LISTED"] }],
    ]),
  );
  assert.equal(unlisted.verdict, "INVALID");
  assert.equal(unlisted.symbols[0]?.buys.length, 0);
  assert.equal(text(unlisted.committedUsdt), "0");
});

test("input parsing rejects ambiguous requests before any calculation", () => {
  const base = {
    market: "spot",
    budgetUSDT: "20",
    symbols: [
      {
        symbol: "AAAUSDT",
        buys: [{ price: "100", allocationUSDT: "10" }],
        takeProfits: [{ price: "110", sharePct: "100" }],
      },
    ],
  };
  assert.equal(parseGridPreviewInput(base).ok, true);
  const rejected = (raw: unknown) => {
    const result = parseGridPreviewInput(raw);
    return result.ok ? undefined : result.error.message;
  };
  assert.match(rejected({ ...base, market: "inverse" }) ?? "", /market/);
  assert.match(
    rejected({ ...base, budgetUSDT: "5" }) ?? "",
    /above the 5 USDT/,
  );
  assert.match(rejected({ ...base, budgetUSDT: 20 }) ?? "", /budgetUSDT/);
  assert.match(
    rejected({ ...base, symbols: [base.symbols[0], base.symbols[0]] }) ?? "",
    /more than once/,
  );
  assert.match(
    rejected({
      ...base,
      symbols: [
        { ...base.symbols[0], takeProfits: [{ price: "110", sharePct: "90" }] },
      ],
    }) ?? "",
    /total 100/,
  );
  assert.match(
    rejected({
      ...base,
      symbols: [{ ...base.symbols[0], symbol: "AAABTC" }],
    }) ?? "",
    /USDT pair/,
  );
});
