import { responseList } from "./public-response.js";
import type { BybitPublicResponse as BybitResponse } from "./public-response.js";
import type {
  ExchangeOrderObservation,
  ExchangeOrderStatus,
  ExchangeProtectionType,
  ExchangeTriggerBy,
} from "../../domain/execution/exchange-order.js";
import { createExchangeOrder } from "../../domain/execution/exchange-order.js";
import {
  createInstrumentConstraints,
  type InstrumentConstraints,
} from "../../domain/market/instrument-constraints.js";
import { DecimalValue } from "../../domain/shared/decimal.js";
import {
  timestampFromEpochMs,
  type UtcTimestamp,
} from "../../domain/shared/time.js";

type JsonObject = Record<string, unknown>;

export type ReadMappingFailureKind = "invalid-response" | "precondition";

export class BybitReadMappingError extends Error {
  readonly kind: ReadMappingFailureKind;

  constructor(kind: ReadMappingFailureKind, message: string) {
    super(message);
    this.name = "BybitReadMappingError";
    this.kind = kind;
  }
}

export interface BybitInstrumentInfo {
  readonly symbol: string;
  readonly status: "Trading";
  readonly contractType: "LinearPerpetual";
  readonly quoteCoin: "USDT";
  readonly settleCoin: "USDT";
  readonly constraints: InstrumentConstraints;
  readonly leverageFilter?: {
    readonly min: DecimalValue;
    readonly max: DecimalValue;
    readonly step: DecimalValue;
  };
}

export interface BybitTicker {
  readonly symbol: string;
  readonly bid: DecimalValue;
  readonly ask: DecimalValue;
  readonly last: DecimalValue;
}

export interface BybitWalletState {
  readonly accountType: "UNIFIED";
  readonly availableBalance: DecimalValue;
}

export interface BybitAccountKeyMetadata {
  readonly userId: string;
  readonly readOnly: boolean;
  readonly contractTrade: {
    readonly order: boolean;
    readonly position: boolean;
  };
  readonly wallet: {
    readonly withdraw: boolean;
    readonly transfer: boolean;
  };
  readonly ips: readonly string[];
  readonly warningCodes: readonly "API_KEY_IP_UNBOUND"[];
  readonly expiresAt?: UtcTimestamp;
}

export interface BybitPositionState {
  readonly instrument: string;
  readonly side: "long" | "short" | "flat";
  readonly quantity: DecimalValue;
  readonly positionIdx: 0;
  readonly leverage: DecimalValue;
  readonly entryPrice?: DecimalValue;
}

export interface BybitOrderRecord {
  readonly exchangeOrderId: string;
  readonly clientOrderId: string;
  readonly instrument: string;
  readonly side: "buy" | "sell";
  readonly requestedQuantity: DecimalValue;
  readonly filledQuantity: DecimalValue;
  readonly status: ExchangeOrderStatus;
  readonly positionIdx: 0;
  readonly reduceOnly: boolean;
  readonly parentOrderLinkId?: string;
  readonly providerOrderLinkId?: string;
  readonly providerStopOrderType?: string;
  readonly providerTpslMode?: string;
  readonly triggerBy?: ExchangeTriggerBy;
  readonly takeProfitTriggerBy?: ExchangeTriggerBy;
  readonly providerCreatedAt?: UtcTimestamp;
  readonly providerUpdatedAt?: UtcTimestamp;
  readonly readSource?: string;
  readonly price?: DecimalValue;
  readonly averagePrice?: DecimalValue;
  readonly protectionType?: ExchangeProtectionType;
  readonly category?: "linear";
  readonly orderType?: "limit" | "market";
  readonly timeInForce?: "GTC" | "IOC" | "FOK" | "PostOnly";
  readonly triggerPrice?: DecimalValue;
  /** null means the provider explicitly returned no attached price. */
  readonly takeProfit?: DecimalValue | null;
  readonly stopLoss?: DecimalValue | null;
}

/** Applies one canonical domain projection to every Bybit order read path. */
export function mapOrderObservation(
  record: BybitOrderRecord,
  observedAt: UtcTimestamp,
  source: string,
): ExchangeOrderObservation {
  const observationSource =
    record.protectionType !== undefined && record.readSource !== undefined
      ? `${source}/${record.readSource}`
      : source;
  const observation = createExchangeOrder({
    exchangeOrderId: record.exchangeOrderId,
    clientOrderId: record.clientOrderId,
    instrument: record.instrument,
    side: record.side,
    requestedQuantity: record.requestedQuantity.toString(),
    filledQuantity: record.filledQuantity.toString(),
    status: record.status,
    observedAt,
    source: observationSource,
    ...(record.category === undefined ? {} : { category: record.category }),
    ...(record.orderType === undefined ? {} : { orderType: record.orderType }),
    ...(record.price === undefined ? {} : { price: record.price.toString() }),
    ...(record.timeInForce === undefined
      ? {}
      : { timeInForce: record.timeInForce }),
    ...(record.triggerPrice === undefined
      ? {}
      : { triggerPrice: record.triggerPrice.toString() }),
    ...(record.takeProfit === undefined
      ? {}
      : { takeProfit: record.takeProfit?.toString() ?? null }),
    ...(record.stopLoss === undefined
      ? {}
      : { stopLoss: record.stopLoss?.toString() ?? null }),
    reduceOnly: record.reduceOnly,
    positionIdx: record.positionIdx,
    ...(record.parentOrderLinkId === undefined
      ? {}
      : { parentOrderLinkId: record.parentOrderLinkId }),
    ...(record.providerOrderLinkId === undefined
      ? {}
      : { providerOrderLinkId: record.providerOrderLinkId }),
    ...(record.providerStopOrderType === undefined
      ? {}
      : { providerStopOrderType: record.providerStopOrderType }),
    ...(record.providerTpslMode === undefined
      ? {}
      : { providerTpslMode: record.providerTpslMode }),
    ...(record.triggerBy === undefined ? {} : { triggerBy: record.triggerBy }),
    ...(record.takeProfitTriggerBy === undefined
      ? {}
      : { takeProfitTriggerBy: record.takeProfitTriggerBy }),
    ...(record.providerCreatedAt === undefined
      ? {}
      : { providerCreatedAt: record.providerCreatedAt }),
    ...(record.providerUpdatedAt === undefined
      ? {}
      : { providerUpdatedAt: record.providerUpdatedAt }),
    ...(record.averagePrice === undefined
      ? {}
      : { averagePrice: record.averagePrice.toString() }),
    ...(record.protectionType === undefined
      ? {}
      : { protectionType: record.protectionType }),
  });
  if (!observation.ok)
    throw new Error("normalized Bybit order observation is invalid");
  return observation.value;
}

export interface BybitExecutionRecord {
  readonly executionId: string;
  readonly exchangeOrderId: string;
  readonly clientOrderId: string;
  readonly instrument: string;
  readonly side: "buy" | "sell";
  readonly quantity: DecimalValue;
  readonly price: DecimalValue;
  readonly executedAt: UtcTimestamp;
  readonly fee?: DecimalValue;
  readonly feeCurrency?: string;
}

function invalid(message: string): never {
  throw new BybitReadMappingError("invalid-response", message);
}

function precondition(message: string): never {
  throw new BybitReadMappingError("precondition", message);
}

function object(value: unknown, label: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    invalid(`Bybit ${label} response contains an invalid object.`);
  }
  return value as JsonObject;
}

export function responseRecords(
  response: Pick<BybitResponse, "result">,
  label: string,
): readonly JsonObject[] {
  const list = responseList(response);
  if (list === undefined) {
    invalid(`Bybit ${label} response did not contain a validated list.`);
  }
  return list;
}

function text(
  record: JsonObject,
  field: string,
  label: string,
  allowEmpty = false,
): string {
  const value = record[field];
  if (
    typeof value !== "string" ||
    (!allowEmpty && value.length === 0) ||
    /[\u0000-\u001f\u007f\r\n]/u.test(value)
  ) {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  return value;
}

function identifierText(
  record: JsonObject,
  field: string,
  label: string,
): string {
  const value = record[field];
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  return text(record, field, label);
}

function optionalText(
  record: JsonObject,
  field: string,
  label: string,
): string | undefined {
  if (
    !(field in record) ||
    record[field] === undefined ||
    record[field] === ""
  ) {
    return undefined;
  }
  return text(record, field, label);
}

function stringList(
  record: JsonObject,
  field: string,
  label: string,
): readonly string[] {
  const value = record[field];
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  return value.map((item) => {
    if (
      typeof item !== "string" ||
      item.length === 0 ||
      /[\u0000-\u001f\u007f\r\n]/u.test(item)
    ) {
      invalid(`Bybit ${label} response has an invalid ${field} entry.`);
    }
    return item;
  });
}

function readOnlyFlag(record: JsonObject, label: string): boolean {
  const value = record.readOnly;
  if (value === 0 || value === "0") return false;
  if (value === 1 || value === "1") return true;
  invalid(`Bybit ${label} response has an invalid readOnly flag.`);
}

function optionalExpiry(
  record: JsonObject,
  label: string,
): UtcTimestamp | undefined {
  const raw = [
    record.expiresAt,
    record.expiredAt,
    record.expireAt,
    record.expireTime,
  ].find((value) => value !== undefined && value !== "");
  if (raw === undefined || raw === 0 || raw === "0") return undefined;
  if (typeof raw === "string" && !/^\d+$/u.test(raw)) {
    const parsed = timestampFromEpochMs(Date.parse(raw));
    if (!parsed.ok) invalid(`Bybit ${label} response has an invalid expiry.`);
    return parsed.value;
  }
  const numberValue =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number(raw)
        : undefined;
  if (
    numberValue === undefined ||
    !Number.isSafeInteger(numberValue) ||
    numberValue <= 0
  ) {
    invalid(`Bybit ${label} response has an invalid expiry.`);
  }
  const epochMs =
    numberValue < 1_000_000_000_000 ? numberValue * 1_000 : numberValue;
  const parsed = timestampFromEpochMs(epochMs);
  if (!parsed.ok) invalid(`Bybit ${label} response has an invalid expiry.`);
  return parsed.value;
}

function decimal(
  value: unknown,
  label: string,
  field: string,
  positive: boolean,
): DecimalValue {
  if (typeof value !== "string") {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  const parsed = DecimalValue.fromString(value);
  if (
    !parsed.ok ||
    (positive ? !parsed.value.isPositive() : parsed.value.isNegative())
  ) {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  return parsed.value;
}

function positiveDecimal(
  record: JsonObject,
  field: string,
  label: string,
): DecimalValue {
  return decimal(record[field], label, field, true);
}

function nonNegativeDecimal(
  record: JsonObject,
  field: string,
  label: string,
): DecimalValue {
  return decimal(record[field], label, field, false);
}

function optionalPositiveDecimal(
  record: JsonObject,
  field: string,
  label: string,
): DecimalValue | undefined {
  if (
    !(field in record) ||
    record[field] === undefined ||
    record[field] === ""
  ) {
    return undefined;
  }
  const value = record[field];
  if (typeof value !== "string") {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  const parsed = DecimalValue.fromString(value);
  if (!parsed.ok || parsed.value.isNegative()) {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  return parsed.value.isZero() ? undefined : parsed.value;
}

function optionalOrderProtectionPrice(
  record: JsonObject,
  field: "takeProfit" | "stopLoss",
  label: string,
): DecimalValue | null | undefined {
  if (!(field in record) || record[field] === undefined) return undefined;
  if (record[field] === "") return null;
  const value = record[field];
  if (typeof value !== "string")
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  const parsed = DecimalValue.fromString(value);
  if (!parsed.ok || parsed.value.isNegative())
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  return parsed.value.isZero() ? null : parsed.value;
}

function optionalProtectionType(
  record: JsonObject,
  label: string,
): ExchangeProtectionType | undefined {
  const value = record.stopOrderType;
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") {
    invalid(`Bybit ${label} response has an invalid stopOrderType.`);
  }
  switch (value) {
    case "TakeProfit":
    case "PartialTakeProfit":
      return "take-profit";
    case "StopLoss":
      return "stop-loss";
    case "TrailingStop":
      return "trailing-stop";
    default:
      return "other";
  }
}

function optionalProviderTime(
  record: JsonObject,
  field: string,
  label: string,
): UtcTimestamp | undefined {
  if (!(field in record) || record[field] === undefined || record[field] === "")
    return undefined;
  return epochMilliseconds(record, field, label);
}

function optionalTriggerBy(
  record: JsonObject,
  field: "triggerBy" | "tpTriggerBy",
  label: string,
): ExchangeTriggerBy | undefined {
  const value = optionalText(record, field, label);
  if (value === undefined) return undefined;
  if (field === "triggerBy" && value === "UNKNOWN") return undefined;
  if (value === "LastPrice" || value === "MarkPrice" || value === "IndexPrice")
    return value;
  invalid(`Bybit ${label} response has an unsupported ${field}.`);
}

function positionIndex(record: JsonObject, label: string): 0 {
  const value = record.positionIdx;
  const parsed =
    typeof value === "number" && Number.isSafeInteger(value)
      ? value
      : typeof value === "string" && /^\d+$/u.test(value)
        ? Number(value)
        : undefined;
  if (parsed !== 0) {
    precondition(
      `Bybit ${label} response is not in one-way position mode for the selected symbol.`,
    );
  }
  return 0;
}

function booleanField(
  record: JsonObject,
  field: string,
  label: string,
): boolean {
  const value = record[field];
  if (typeof value !== "boolean") {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  return value;
}

function matchingRecord(
  response: Pick<BybitResponse, "result">,
  symbol: string,
  label: string,
  requireOnlyRecord = false,
): JsonObject {
  const records = responseRecords(response, label);
  const matches = records.filter((record) => record.symbol === symbol);
  if ((requireOnlyRecord && records.length !== 1) || matches.length !== 1) {
    invalid(
      `Bybit ${label} response did not return exactly one selected-symbol record.`,
    );
  }
  return matches[0] as JsonObject;
}

function parseMinNotional(
  lotSizeFilter: JsonObject,
  label: string,
): DecimalValue {
  const values = [lotSizeFilter.minNotionalValue, lotSizeFilter.minOrderAmt]
    .filter((value): value is string => typeof value === "string")
    .map((value) => decimal(value, label, "minimum notional", true));
  const first = values[0];
  if (
    first === undefined ||
    values.some((value) => value.compare(first) !== 0)
  ) {
    invalid(`Bybit ${label} response has an ambiguous minimum notional.`);
  }
  return first;
}

export function mapAccountKeyMetadata(
  response: BybitResponse,
  expectedAccountId: string,
): BybitAccountKeyMetadata {
  const item = object(response.result, "user/query-api");
  const userId = identifierText(item, "userID", "user/query-api");
  if (userId !== expectedAccountId) {
    precondition(
      "Bybit Demo authenticated userID does not match the configured account identity.",
    );
  }
  const readOnly = readOnlyFlag(item, "user/query-api");
  if (readOnly) {
    precondition("Bybit Demo API key is read-only; no write is allowed.");
  }
  const permissions = object(item.permissions, "user/query-api");
  const contractTrade = stringList(
    permissions,
    "ContractTrade",
    "user/query-api permissions",
  );
  const wallet = stringList(
    permissions,
    "Wallet",
    "user/query-api permissions",
  );
  const hasOrder = contractTrade.includes("Order");
  const hasPosition = contractTrade.includes("Position");
  if (!hasOrder || !hasPosition) {
    precondition(
      "Bybit Demo API key lacks ContractTrade Order and Position permissions.",
    );
  }
  const hasWithdraw = wallet.includes("Withdraw");
  const hasTransfer = wallet.some((permission) =>
    ["AccountTransfer", "SubMemberTransfer", "SubMemberTransferList"].includes(
      permission,
    ),
  );
  if (hasWithdraw || hasTransfer) {
    precondition(
      "Bybit Demo API key has a prohibited withdrawal or wallet-transfer permission.",
    );
  }
  const ips = stringList(item, "ips", "user/query-api");
  const expiresAt = optionalExpiry(item, "user/query-api");
  return Object.freeze({
    userId,
    readOnly: false,
    contractTrade: Object.freeze({ order: hasOrder, position: hasPosition }),
    wallet: Object.freeze({ withdraw: hasWithdraw, transfer: hasTransfer }),
    ips: Object.freeze([...ips]),
    warningCodes: Object.freeze(
      ips.length === 0 ? (["API_KEY_IP_UNBOUND"] as const) : [],
    ),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  });
}

export function mapInstrumentInfo(
  response: Pick<BybitResponse, "result">,
  symbol: string,
  options: { readonly requireOnlyRecord?: boolean } = {},
): BybitInstrumentInfo {
  const item = matchingRecord(
    response,
    symbol,
    "instruments-info",
    options.requireOnlyRecord,
  );
  const status = text(item, "status", "instruments-info");
  const contractType = text(item, "contractType", "instruments-info");
  const quoteCoin = text(item, "quoteCoin", "instruments-info");
  const settleCoin = text(item, "settleCoin", "instruments-info");
  if (status !== "Trading") {
    precondition(
      `Selected Bybit instrument is ${status}, not Trading; no write is allowed.`,
    );
  }
  if (
    contractType !== "LinearPerpetual" ||
    quoteCoin !== "USDT" ||
    settleCoin !== "USDT"
  ) {
    precondition(
      "Selected Bybit instrument is not a linear USDT-settled perpetual.",
    );
  }
  const priceFilter = object(item.priceFilter, "instruments-info");
  const lotSizeFilter = object(item.lotSizeFilter, "instruments-info");
  const constraintsResult = createInstrumentConstraints({
    instrument: symbol,
    version: `bybit-v5:${symbol}:instrument`,
    priceTickSize: priceFilter.tickSize,
    quantityStep: lotSizeFilter.qtyStep,
    minQuantity: lotSizeFilter.minOrderQty,
    minNotional: parseMinNotional(lotSizeFilter, "instruments-info").toString(),
    minPrice: positiveDecimal(priceFilter, "minPrice", "instruments-info"),
    maxPrice: positiveDecimal(priceFilter, "maxPrice", "instruments-info"),
    maxLimitQuantity: positiveDecimal(
      lotSizeFilter,
      "maxOrderQty",
      "instruments-info",
    ),
  });
  if (!constraintsResult.ok) {
    invalid("Bybit instrument constraints are invalid.");
  }
  const leverageFilter =
    item.leverageFilter === undefined
      ? undefined
      : (() => {
          const filter = object(
            item.leverageFilter,
            "instruments-info.leverageFilter",
          );
          const min = positiveDecimal(
            filter,
            "minLeverage",
            "instruments-info.leverageFilter",
          );
          const max = positiveDecimal(
            filter,
            "maxLeverage",
            "instruments-info.leverageFilter",
          );
          const step = positiveDecimal(
            filter,
            "leverageStep",
            "instruments-info.leverageFilter",
          );
          if (min.compare(max) > 0)
            invalid("Bybit instrument leverage bounds are inconsistent.");
          return Object.freeze({ min, max, step });
        })();
  return {
    symbol,
    status: "Trading",
    contractType: "LinearPerpetual",
    quoteCoin: "USDT",
    settleCoin: "USDT",
    constraints: constraintsResult.value,
    ...(leverageFilter === undefined ? {} : { leverageFilter }),
  };
}

/**
 * Narrow spot filter mapping for the read-only grid preview. Spot sizes by
 * `basePrecision` and `minOrderAmt`; the deprecated spot `minOrderQty` and
 * `maxOrderQty` are deliberately ignored.
 */
export function mapSpotInstrumentConstraints(
  response: Pick<BybitResponse, "result">,
  symbol: string,
): InstrumentConstraints {
  const item = matchingRecord(response, symbol, "instruments-info");
  const status = text(item, "status", "instruments-info");
  if (status !== "Trading")
    precondition(`Selected Bybit spot instrument is ${status}, not Trading.`);
  if (text(item, "quoteCoin", "instruments-info") !== "USDT")
    precondition("Selected Bybit spot instrument is not quoted in USDT.");
  const priceFilter = object(item.priceFilter, "instruments-info");
  const lotSizeFilter = object(item.lotSizeFilter, "instruments-info");
  const quantityStep = positiveDecimal(
    lotSizeFilter,
    "basePrecision",
    "instruments-info",
  );
  const constraints = createInstrumentConstraints({
    instrument: symbol,
    version: `bybit-v5:spot:${symbol}:instrument`,
    priceTickSize: positiveDecimal(priceFilter, "tickSize", "instruments-info"),
    quantityStep,
    minQuantity: quantityStep,
    minNotional: positiveDecimal(
      lotSizeFilter,
      "minOrderAmt",
      "instruments-info",
    ),
    maxLimitQuantity: positiveDecimal(
      lotSizeFilter,
      "maxLimitOrderQty",
      "instruments-info",
    ),
  });
  if (!constraints.ok)
    invalid("Bybit spot instrument constraints are invalid.");
  return constraints.value;
}

export function mapTicker(
  response: BybitResponse,
  symbol: string,
): BybitTicker {
  const item = matchingRecord(response, symbol, "tickers");
  const bid = positiveDecimal(item, "bid1Price", "tickers");
  const ask = positiveDecimal(item, "ask1Price", "tickers");
  const last = positiveDecimal(item, "lastPrice", "tickers");
  if (bid.compare(ask) > 0) {
    invalid("Bybit ticker bid is greater than ask.");
  }
  return { symbol, bid, ask, last };
}

export function mapWalletBalance(response: BybitResponse): BybitWalletState {
  const records = responseRecords(response, "wallet-balance");
  const matches = records.filter((record) => record.accountType === "UNIFIED");
  if (matches.length !== 1) {
    invalid(
      "Bybit wallet-balance response did not return one unified account.",
    );
  }
  const item = matches[0] as JsonObject;
  const availableBalance =
    item.totalAvailableBalance !== undefined
      ? nonNegativeDecimal(item, "totalAvailableBalance", "wallet-balance")
      : nonNegativeDecimal(item, "availableToWithdraw", "wallet-balance");
  return { accountType: "UNIFIED", availableBalance };
}

export function mapPosition(
  response: Pick<BybitResponse, "result">,
  symbol: string,
): BybitPositionState {
  const records = responseRecords(response, "position/list");
  if (records.length !== 1) {
    precondition(
      "Bybit position/list response did not return exactly one one-way selected-symbol record.",
    );
  }
  let selected: BybitPositionState | undefined;
  let flatLeverage: DecimalValue | undefined;
  for (const record of records) {
    if (record.symbol !== symbol) {
      invalid(
        "Bybit position/list response ignored the selected-symbol filter.",
      );
    }
    positionIndex(record, "position/list");
    const quantity = nonNegativeDecimal(record, "size", "position/list");
    const leverage = positiveDecimal(record, "leverage", "position/list");
    const side = record.side;
    if (side !== "" && side !== "None" && side !== "Buy" && side !== "Sell") {
      invalid("Bybit position/list response has an invalid side.");
    }
    if (quantity.isZero()) {
      if (side === "Buy" || side === "Sell") {
        invalid("Bybit position/list response contradicts a flat position.");
      }
      flatLeverage = leverage;
      continue;
    }
    const mappedSide =
      side === "Buy" ? "long" : side === "Sell" ? "short" : undefined;
    if (mappedSide === undefined) {
      invalid("Bybit position/list response has size without a position side.");
    }
    if (selected !== undefined) {
      precondition(
        "Bybit returned multiple non-flat positions for one-way mode.",
      );
    }
    const entryPrice = optionalPositiveDecimal(
      record,
      "avgPrice",
      "position/list",
    );
    selected = {
      instrument: symbol,
      side: mappedSide,
      quantity,
      positionIdx: 0,
      leverage,
      ...(entryPrice === undefined ? {} : { entryPrice }),
    };
  }
  return (
    selected ?? {
      instrument: symbol,
      side: "flat",
      quantity: decimal("0", "position/list", "size", false),
      positionIdx: 0,
      leverage: flatLeverage!,
    }
  );
}

function orderStatus(value: string, label: string): ExchangeOrderStatus {
  switch (value) {
    case "New":
    case "Untriggered":
      return "open";
    case "PartiallyFilled":
      return "partially-filled";
    case "Filled":
      return "filled";
    case "Cancelled":
    case "PartiallyFilledCanceled":
    case "Deactivated":
      return "cancelled";
    case "Rejected":
      return "rejected";
    default:
      invalid(`Bybit ${label} response returned an unknown order status.`);
  }
}

export function mapOrderRecords(
  response: Pick<BybitResponse, "result">,
  symbol: string,
  label = "order/realtime",
): readonly BybitOrderRecord[] {
  const envelopeCategory = optionalText(response.result, "category", label);
  if (envelopeCategory !== undefined && envelopeCategory !== "linear") {
    invalid(`Bybit ${label} response has an unexpected category.`);
  }
  return responseRecords(response, label).map((record) => {
    if (record.symbol !== symbol) {
      invalid(`Bybit ${label} response ignored the selected-symbol filter.`);
    }
    const exchangeOrderId = text(record, "orderId", label);
    const positionIdx = positionIndex(record, label);
    const requestedQuantity = positiveDecimal(record, "qty", label);
    const filledQuantity = nonNegativeDecimal(record, "cumExecQty", label);
    if (filledQuantity.compare(requestedQuantity) > 0) {
      invalid(
        `Bybit ${label} response has more execution than requested quantity.`,
      );
    }
    const side = text(record, "side", label);
    if (side !== "Buy" && side !== "Sell") {
      invalid(`Bybit ${label} response has an invalid order side.`);
    }
    const reduceOnly = booleanField(record, "reduceOnly", label);
    const rowCategory = optionalText(record, "category", label);
    if (
      rowCategory !== undefined &&
      envelopeCategory !== undefined &&
      rowCategory !== envelopeCategory
    ) {
      invalid(`Bybit ${label} response has contradictory categories.`);
    }
    const rawCategory = rowCategory ?? envelopeCategory;
    if (rawCategory !== undefined && rawCategory !== "linear") {
      invalid(`Bybit ${label} response has an unexpected category.`);
    }
    const rawOrderType = optionalText(record, "orderType", label);
    const orderType =
      rawOrderType === undefined
        ? undefined
        : rawOrderType === "Limit"
          ? "limit"
          : rawOrderType === "Market"
            ? "market"
            : invalid(`Bybit ${label} response has an invalid orderType.`);
    const rawTimeInForce = optionalText(record, "timeInForce", label);
    if (
      rawTimeInForce !== undefined &&
      rawTimeInForce !== "GTC" &&
      rawTimeInForce !== "IOC" &&
      rawTimeInForce !== "FOK" &&
      rawTimeInForce !== "PostOnly"
    ) {
      invalid(`Bybit ${label} response has an invalid timeInForce.`);
    }
    const parentOrderLinkId = optionalText(record, "parentOrderLinkId", label);
    const providerOrderLinkId = optionalText(record, "orderLinkId", label);
    const status = orderStatus(text(record, "orderStatus", label), label);
    const price = optionalPositiveDecimal(record, "price", label);
    const triggerPrice = optionalPositiveDecimal(record, "triggerPrice", label);
    const averagePrice = optionalPositiveDecimal(record, "avgPrice", label);
    const takeProfit = optionalOrderProtectionPrice(
      record,
      "takeProfit",
      label,
    );
    const stopLoss = optionalOrderProtectionPrice(record, "stopLoss", label);
    const protectionType = optionalProtectionType(record, label);
    const providerStopOrderType = optionalText(record, "stopOrderType", label);
    const providerTpslMode = optionalText(record, "tpslMode", label);
    const triggerBy = optionalTriggerBy(record, "triggerBy", label);
    const takeProfitTriggerBy = optionalTriggerBy(record, "tpTriggerBy", label);
    const providerCreatedAt = optionalProviderTime(
      record,
      "createdTime",
      label,
    );
    const providerUpdatedAt = optionalProviderTime(
      record,
      "updatedTime",
      label,
    );
    const clientOrderId =
      providerOrderLinkId === undefined &&
      parentOrderLinkId !== undefined &&
      protectionType !== undefined
        ? parentOrderLinkId
        : (providerOrderLinkId ?? text(record, "orderLinkId", label));
    return {
      exchangeOrderId,
      clientOrderId,
      instrument: symbol,
      side: side === "Buy" ? "buy" : "sell",
      requestedQuantity,
      filledQuantity,
      status,
      positionIdx,
      reduceOnly,
      readSource: label,
      ...(parentOrderLinkId === undefined ? {} : { parentOrderLinkId }),
      ...(providerOrderLinkId === undefined ? {} : { providerOrderLinkId }),
      ...(providerStopOrderType === undefined ? {} : { providerStopOrderType }),
      ...(providerTpslMode === undefined ? {} : { providerTpslMode }),
      ...(triggerBy === undefined ? {} : { triggerBy }),
      ...(takeProfitTriggerBy === undefined ? {} : { takeProfitTriggerBy }),
      ...(providerCreatedAt === undefined ? {} : { providerCreatedAt }),
      ...(providerUpdatedAt === undefined ? {} : { providerUpdatedAt }),
      ...(price === undefined ? {} : { price }),
      ...(triggerPrice === undefined ? {} : { triggerPrice }),
      ...(averagePrice === undefined ? {} : { averagePrice }),
      ...(orderType === undefined ? {} : { orderType }),
      ...(rawTimeInForce === undefined
        ? {}
        : {
            timeInForce: rawTimeInForce as "GTC" | "IOC" | "FOK" | "PostOnly",
          }),
      ...(rawCategory === undefined ? {} : { category: "linear" as const }),
      ...(takeProfit === undefined ? {} : { takeProfit }),
      ...(stopLoss === undefined ? {} : { stopLoss }),
      ...(protectionType === undefined ? {} : { protectionType }),
    };
  });
}

function epochMilliseconds(
  record: JsonObject,
  field: string,
  label: string,
): UtcTimestamp {
  const value = record[field];
  const epoch =
    typeof value === "number" && Number.isSafeInteger(value)
      ? value
      : typeof value === "string" && /^\d+$/u.test(value)
        ? Number(value)
        : undefined;
  if (epoch === undefined) {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  const timestamp = timestampFromEpochMs(epoch);
  if (!timestamp.ok) {
    invalid(`Bybit ${label} response has an invalid ${field}.`);
  }
  return timestamp.value;
}

export function mapExecutionRecords(
  response: BybitResponse,
  symbol: string,
  label = "execution/list",
): readonly BybitExecutionRecord[] {
  return responseRecords(response, label).map((record) => {
    if (record.symbol !== symbol) {
      invalid(`Bybit ${label} response ignored the selected-symbol filter.`);
    }
    const executionId = text(record, "execId", label);
    const exchangeOrderId = text(record, "orderId", label);
    const clientOrderId = text(record, "orderLinkId", label, true);
    const side = text(record, "side", label);
    if (side !== "Buy" && side !== "Sell") {
      invalid(`Bybit ${label} response has an invalid execution side.`);
    }
    const quantity = positiveDecimal(record, "execQty", label);
    const price = positiveDecimal(record, "execPrice", label);
    const executedAt = epochMilliseconds(record, "execTime", label);
    const fee = optionalPositiveDecimal(record, "execFee", label);
    const feeCurrency = optionalText(record, "feeCurrency", label);
    return {
      executionId,
      exchangeOrderId,
      clientOrderId,
      instrument: symbol,
      side: side === "Buy" ? "buy" : "sell",
      quantity,
      price,
      executedAt,
      ...(fee === undefined ? {} : { fee }),
      ...(feeCurrency === undefined ? {} : { feeCurrency }),
    };
  });
}

export function nextPageCursor(
  response: BybitResponse,
  label: string,
): string | undefined {
  const cursor = response.result.nextPageCursor;
  if (cursor === undefined || cursor === "") return undefined;
  if (
    typeof cursor !== "string" ||
    cursor.length > 512 ||
    /[\u0000-\u001f\u007f\r\n]/u.test(cursor)
  ) {
    invalid(`Bybit ${label} response returned an invalid pagination cursor.`);
  }
  return cursor;
}
