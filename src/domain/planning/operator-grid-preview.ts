import type { InstrumentConstraints } from "../market/instrument-constraints.js";
import {
  ceilToStep,
  DecimalValue,
  floorToStep,
  RoundingMode,
} from "../shared/decimal.js";
import { domainError } from "../shared/errors.js";
import { fail, ok, type Result } from "../shared/result.js";
import { isRecord } from "../shared/validation.js";
import { planningConstant } from "./planning-validation.js";

/**
 * Read-only operator preview of manual USDT buy grids with per-symbol
 * take-profit ladders (#187). It only calculates; it grants no execution
 * authority and is not live order admission.
 */
export type GridPreviewMarket = "spot" | "linear";

export interface GridPreviewBuyInput {
  readonly price: DecimalValue;
  readonly allocationUsdt: DecimalValue;
}

export interface GridPreviewTakeProfitInput {
  readonly price: DecimalValue;
  readonly sharePct: DecimalValue;
}

export interface GridPreviewSymbolInput {
  readonly symbol: string;
  readonly buys: readonly GridPreviewBuyInput[];
  readonly takeProfits: readonly GridPreviewTakeProfitInput[];
}

export interface GridPreviewInput {
  readonly market: GridPreviewMarket;
  readonly budgetUsdt: DecimalValue;
  readonly symbols: readonly GridPreviewSymbolInput[];
}

/** Evidence read for one symbol; a missing part leaves its reasons. */
export interface GridPreviewSymbolEvidence {
  readonly constraints?: InstrumentConstraints;
  readonly takerFeeRate?: DecimalValue;
  /** Evidence could not be read or validated (incomplete, not a verdict on the plan). */
  readonly unavailable: readonly string[];
  /** The venue reports the symbol cannot be used in the selected market. */
  readonly unsupported: readonly string[];
}

export type GridPreviewVerdict = "FEASIBLE" | "INCOMPLETE_EVIDENCE" | "INVALID";

export interface GridPreviewBuyRow {
  /** 1-based position in the operator's input. */
  readonly inputIndex: number;
  readonly requestedPrice: DecimalValue;
  readonly price: DecimalValue;
  readonly allocationUsdt: DecimalValue;
  readonly quantity: DecimalValue;
  readonly notional: DecimalValue;
  readonly feeReserve: DecimalValue;
  readonly committedUsdt: DecimalValue;
  readonly reasons: readonly string[];
}

export interface GridPreviewTakeProfitRow {
  readonly inputIndex: number;
  readonly requestedPrice: DecimalValue;
  readonly price: DecimalValue;
  readonly sharePct: DecimalValue;
  readonly quantity: DecimalValue;
  readonly notional: DecimalValue;
  readonly estimatedFee: DecimalValue;
  readonly reasons: readonly string[];
}

export interface GridPreviewLadder {
  /** The highest-priced `filledLevels` buy levels are assumed fully filled. */
  readonly filledLevels: number;
  readonly netBase: DecimalValue;
  readonly takeProfits: readonly GridPreviewTakeProfitRow[];
  readonly unplaceableQuantity: DecimalValue;
  readonly dust: DecimalValue;
}

export interface GridPreviewSymbolResult {
  readonly symbol: string;
  readonly takerFeeRate?: DecimalValue;
  readonly allocatedUsdt: DecimalValue;
  readonly committedUsdt: DecimalValue;
  /** Linear 1x only: approximately the full-fill position notional. */
  readonly indicativeMarginUsdt?: DecimalValue;
  /** Highest normalized buy price first; equal prices keep input order. */
  readonly buys: readonly GridPreviewBuyRow[];
  /** One ladder per filled-prefix; the last one is the full fill. */
  readonly ladders: readonly GridPreviewLadder[];
  readonly unavailable: readonly string[];
  readonly unsupported: readonly string[];
}

export interface GridPreviewResult {
  readonly market: GridPreviewMarket;
  readonly verdict: GridPreviewVerdict;
  readonly budgetUsdt: DecimalValue;
  readonly committedUsdt: DecimalValue;
  readonly remainingUsdt: DecimalValue;
  readonly symbols: readonly GridPreviewSymbolResult[];
}

const ZERO = planningConstant("0");
const ONE = planningConstant("1");
const HUNDRED = planningConstant("100");
const DIVISION_SCALE = 40;
const USDT_PAIR = /^[A-Z0-9]{1,30}USDT$/u;

function invalidInput(field: string, message: string): Result<never> {
  return fail(domainError("INVALID_VALUE", message, { field }));
}

function positive(value: unknown, field: string): Result<DecimalValue> {
  const parsed = DecimalValue.fromString(value);
  if (!parsed.ok || !parsed.value.isPositive())
    return invalidInput(field, `${field} must be a positive decimal string`);
  return parsed;
}

function list(value: unknown, field: string): Result<readonly unknown[]> {
  if (!Array.isArray(value) || value.length === 0)
    return invalidInput(field, `${field} must be a non-empty array`);
  return ok(value);
}

/** Parse the operator's JSON preview request. */
export function parseGridPreviewInput(raw: unknown): Result<GridPreviewInput> {
  if (!isRecord(raw)) return invalidInput("input", "input must be an object");
  if (raw.market !== "spot" && raw.market !== "linear")
    return invalidInput("market", 'market must be "spot" or "linear"');
  const budgetUsdt = positive(raw.budgetUSDT, "budgetUSDT");
  if (!budgetUsdt.ok) return budgetUsdt;
  const rawSymbols = list(raw.symbols, "symbols");
  if (!rawSymbols.ok) return rawSymbols;

  const symbols: GridPreviewSymbolInput[] = [];
  let allocated = ZERO;
  for (const [s, rawSymbol] of rawSymbols.value.entries()) {
    const at = `symbols[${s}]`;
    if (!isRecord(rawSymbol))
      return invalidInput(at, `${at} must be an object`);
    const symbol = rawSymbol.symbol;
    if (typeof symbol !== "string" || !USDT_PAIR.test(symbol))
      return invalidInput(`${at}.symbol`, `${at}.symbol must be a USDT pair`);
    if (symbols.some((existing) => existing.symbol === symbol))
      return invalidInput(`${at}.symbol`, `${symbol} is listed more than once`);

    const rawBuys = list(rawSymbol.buys, `${at}.buys`);
    if (!rawBuys.ok) return rawBuys;
    const buys: GridPreviewBuyInput[] = [];
    for (const [b, rawBuy] of rawBuys.value.entries()) {
      const field = `${at}.buys[${b}]`;
      if (!isRecord(rawBuy))
        return invalidInput(field, `${field} must be an object`);
      const price = positive(rawBuy.price, `${field}.price`);
      if (!price.ok) return price;
      const allocationUsdt = positive(
        rawBuy.allocationUSDT,
        `${field}.allocationUSDT`,
      );
      if (!allocationUsdt.ok) return allocationUsdt;
      allocated = allocated.add(allocationUsdt.value);
      buys.push({ price: price.value, allocationUsdt: allocationUsdt.value });
    }

    const rawTakeProfits = list(rawSymbol.takeProfits, `${at}.takeProfits`);
    if (!rawTakeProfits.ok) return rawTakeProfits;
    const takeProfits: GridPreviewTakeProfitInput[] = [];
    let shares = ZERO;
    for (const [t, rawTakeProfit] of rawTakeProfits.value.entries()) {
      const field = `${at}.takeProfits[${t}]`;
      if (!isRecord(rawTakeProfit))
        return invalidInput(field, `${field} must be an object`);
      const price = positive(rawTakeProfit.price, `${field}.price`);
      if (!price.ok) return price;
      const sharePct = positive(rawTakeProfit.sharePct, `${field}.sharePct`);
      if (!sharePct.ok) return sharePct;
      shares = shares.add(sharePct.value);
      takeProfits.push({ price: price.value, sharePct: sharePct.value });
    }
    if (shares.compare(HUNDRED) !== 0)
      return invalidInput(
        `${at}.takeProfits`,
        `${symbol} take-profit shares must total 100`,
      );
    symbols.push({ symbol, buys, takeProfits });
  }
  if (allocated.compare(budgetUsdt.value) > 0)
    return invalidInput(
      "budgetUSDT",
      `buy allocations total ${allocated.toString()} USDT, above the ${budgetUsdt.value.toString()} USDT budget`,
    );
  return ok({ market: raw.market, budgetUsdt: budgetUsdt.value, symbols });
}

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function divide(value: DecimalValue, by: DecimalValue): DecimalValue {
  return unwrap(value.divide(by, DIVISION_SCALE, RoundingMode.DOWN));
}

/** Venue limits for one limit order; the reason names the violated limit. */
function venueReasons(
  constraints: InstrumentConstraints,
  price: DecimalValue,
  quantity: DecimalValue,
  minNotional: DecimalValue | undefined,
): string[] {
  const reasons: string[] = [];
  if (
    (constraints.minPrice && price.compare(constraints.minPrice) < 0) ||
    (constraints.maxPrice && price.compare(constraints.maxPrice) > 0)
  )
    reasons.push(
      `PRICE_OUTSIDE_VENUE_RANGE min=${constraints.minPrice?.toString() ?? "-"} max=${constraints.maxPrice?.toString() ?? "-"}`,
    );
  if (quantity.compare(constraints.minQuantity) < 0)
    reasons.push(
      `QUANTITY_BELOW_MINIMUM min=${constraints.minQuantity.toString()}`,
    );
  if (
    constraints.maxLimitQuantity &&
    quantity.compare(constraints.maxLimitQuantity) > 0
  )
    reasons.push(
      `QUANTITY_ABOVE_MAXIMUM max=${constraints.maxLimitQuantity.toString()}`,
    );
  if (minNotional && quantity.multiply(price).compare(minNotional) < 0)
    reasons.push(`NOTIONAL_BELOW_MINIMUM min=${minNotional.toString()}`);
  return reasons;
}

function buyRow(
  input: GridPreviewBuyInput,
  inputIndex: number,
  constraints: InstrumentConstraints,
  takerFeeRate: DecimalValue,
): GridPreviewBuyRow {
  // A buy price is never raised by normalization.
  const price = unwrap(floorToStep(input.price, constraints.priceTickSize));
  // The allocation includes the conservative taker-fee reserve.
  const quantity = price.isPositive()
    ? unwrap(
        floorToStep(
          divide(input.allocationUsdt, price.multiply(ONE.add(takerFeeRate))),
          constraints.quantityStep,
        ),
      )
    : ZERO;
  const notional = quantity.multiply(price);
  const feeReserve = notional.multiply(takerFeeRate);
  return {
    inputIndex,
    requestedPrice: input.price,
    price,
    allocationUsdt: input.allocationUsdt,
    quantity,
    notional,
    feeReserve,
    committedUsdt: notional.add(feeReserve),
    reasons: price.isPositive()
      ? venueReasons(constraints, price, quantity, constraints.minNotional)
      : [`PRICE_BELOW_TICK tick=${constraints.priceTickSize.toString()}`],
  };
}

function ladder(
  filledLevels: number,
  netBase: DecimalValue,
  takeProfits: readonly GridPreviewTakeProfitInput[],
  constraints: InstrumentConstraints,
  takerFeeRate: DecimalValue,
  minNotional: DecimalValue | undefined,
): GridPreviewLadder {
  let assigned = ZERO;
  let unplaceableQuantity = ZERO;
  const rows = takeProfits.map(
    (takeProfit, index): GridPreviewTakeProfitRow => {
      // A take-profit sell price is never lowered by normalization.
      const price = unwrap(
        ceilToStep(takeProfit.price, constraints.priceTickSize),
      );
      const quantity = unwrap(
        floorToStep(
          divide(netBase.multiply(takeProfit.sharePct), HUNDRED),
          constraints.quantityStep,
        ),
      );
      const notional = quantity.multiply(price);
      const reasons = venueReasons(constraints, price, quantity, minNotional);
      assigned = assigned.add(quantity);
      if (reasons.length > 0)
        unplaceableQuantity = unplaceableQuantity.add(quantity);
      return {
        inputIndex: index + 1,
        requestedPrice: takeProfit.price,
        price,
        sharePct: takeProfit.sharePct,
        quantity,
        notional,
        estimatedFee: notional.multiply(takerFeeRate),
        reasons,
      };
    },
  );
  return {
    filledLevels,
    netBase,
    takeProfits: rows,
    unplaceableQuantity,
    dust: netBase.subtract(assigned),
  };
}

function symbolResult(
  market: GridPreviewMarket,
  input: GridPreviewSymbolInput,
  evidence: GridPreviewSymbolEvidence,
): GridPreviewSymbolResult {
  const allocatedUsdt = input.buys.reduce(
    (sum, buy) => sum.add(buy.allocationUsdt),
    ZERO,
  );
  const { constraints, takerFeeRate } = evidence;
  const base = {
    symbol: input.symbol,
    allocatedUsdt,
    unavailable: evidence.unavailable,
    unsupported: evidence.unsupported,
  };
  if (!constraints || !takerFeeRate)
    return {
      ...base,
      ...(takerFeeRate ? { takerFeeRate } : {}),
      committedUsdt: ZERO,
      buys: [],
      ladders: [],
    };

  const buys = input.buys
    .map((buy, index) => buyRow(buy, index + 1, constraints, takerFeeRate))
    .sort((left, right) => right.price.compare(left.price));
  const placed = buys.filter((row) => row.reasons.length === 0);
  const committedUsdt = placed.reduce(
    (sum, row) => sum.add(row.committedUsdt),
    ZERO,
  );
  // Spot is assumed to pay the entry fee in base currency (conservative);
  // linear pays it in USDT, so the acquired contract quantity is unchanged.
  const feeFactor = market === "spot" ? ONE.subtract(takerFeeRate) : ONE;
  // Bybit Futures Trading Rules: closing orders are not restricted by the
  // minimum notional value but still need the minimum order quantity.
  const takeProfitMinNotional =
    market === "linear" ? undefined : constraints.minNotional;
  const ladders: GridPreviewLadder[] = [];
  let filledBase = ZERO;
  for (const [index, row] of buys.entries()) {
    if (row.reasons.length === 0) filledBase = filledBase.add(row.quantity);
    ladders.push(
      ladder(
        index + 1,
        filledBase.multiply(feeFactor),
        input.takeProfits,
        constraints,
        takerFeeRate,
        takeProfitMinNotional,
      ),
    );
  }
  return {
    ...base,
    takerFeeRate,
    committedUsdt,
    ...(market === "linear"
      ? {
          indicativeMarginUsdt: placed.reduce(
            (sum, row) => sum.add(row.notional),
            ZERO,
          ),
        }
      : {}),
    buys,
    ladders,
  };
}

/** Calculate the read-only preview from parsed input and per-symbol evidence. */
export function calculateGridPreview(
  input: GridPreviewInput,
  evidence: ReadonlyMap<string, GridPreviewSymbolEvidence>,
): GridPreviewResult {
  const symbols = input.symbols.map((symbol) =>
    symbolResult(
      input.market,
      symbol,
      evidence.get(symbol.symbol) ?? {
        unavailable: ["EVIDENCE_NOT_READ"],
        unsupported: [],
      },
    ),
  );
  const committedUsdt = symbols.reduce(
    (sum, symbol) => sum.add(symbol.committedUsdt),
    ZERO,
  );
  const invalid = symbols.some(
    (symbol) =>
      symbol.unsupported.length > 0 ||
      symbol.buys.some((row) => row.reasons.length > 0) ||
      (symbol.ladders.at(-1)?.takeProfits ?? []).some(
        (row) => row.reasons.length > 0,
      ),
  );
  return {
    market: input.market,
    verdict: symbols.some((symbol) => symbol.unavailable.length > 0)
      ? "INCOMPLETE_EVIDENCE"
      : invalid
        ? "INVALID"
        : "FEASIBLE",
    budgetUsdt: input.budgetUsdt,
    committedUsdt,
    remainingUsdt: input.budgetUsdt.subtract(committedUsdt),
    symbols,
  };
}
