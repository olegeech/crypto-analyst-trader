import type { BybitAccountReadTransport } from "../adapters/bybit-v5/account-read-transport.js";
import { createMacOSKeychainProvider } from "../adapters/macos-keychain.js";
import { PUBLIC_INSTRUMENTS_INFO_PATH } from "../adapters/bybit-v5/public-market-client.js";
import {
  BybitPublicTransport,
  BybitPublicTransportError,
} from "../adapters/bybit-v5/public-transport.js";
import {
  BybitReadMappingError,
  mapInstrumentInfo,
  mapSpotInstrumentConstraints,
  responseRecords,
} from "../adapters/bybit-v5/read-mappers.js";
import type { InstrumentConstraints } from "../domain/market/instrument-constraints.js";
import {
  calculateGridPreview,
  type GridPreviewInput,
  type GridPreviewMarket,
  type GridPreviewResult,
  type GridPreviewSymbolEvidence,
} from "../domain/planning/operator-grid-preview.js";
import type { DecimalValue } from "../domain/shared/decimal.js";
import type { CredentialProvider } from "../ports/credential-provider.js";
import {
  createCompactOperatorAccountReader,
  extractOperatorFeeRate,
} from "./mainnet-operator-test-evidence.js";

export interface MainnetOperatorGridPreviewDependencies {
  readonly request?: typeof fetch;
  readonly credentialProvider?: Pick<CredentialProvider, "load">;
  readonly utcClock?: () => number;
}

export interface MainnetOperatorGridPreview {
  readonly preview: GridPreviewResult;
  readonly exchangeReads: number;
}

async function readSymbolEvidence(
  market: GridPreviewMarket,
  symbol: string,
  publicTransport: BybitPublicTransport,
  feeTransport: BybitAccountReadTransport | undefined,
): Promise<GridPreviewSymbolEvidence> {
  let constraints: InstrumentConstraints | undefined;
  try {
    const response = await publicTransport.get(PUBLIC_INSTRUMENTS_INFO_PATH, {
      category: market,
      symbol,
    });
    if (
      !responseRecords(response, "instruments-info").some(
        (record) => record.symbol === symbol,
      )
    )
      return { unavailable: [], unsupported: ["SYMBOL_NOT_LISTED"] };
    constraints =
      market === "spot"
        ? mapSpotInstrumentConstraints(response, symbol)
        : mapInstrumentInfo(response, symbol).constraints;
  } catch (error) {
    if (
      error instanceof BybitPublicTransportError &&
      error.retCode === 10001 &&
      /symbol invalid/iu.test(error.retMsg ?? "")
    )
      return { unavailable: [], unsupported: ["SYMBOL_NOT_LISTED"] };
    return error instanceof BybitReadMappingError &&
      error.kind === "precondition"
      ? { unavailable: [], unsupported: ["SYMBOL_NOT_TRADABLE"] }
      : { unavailable: ["INSTRUMENT_READ_FAILED"], unsupported: [] };
  }
  if (!feeTransport)
    return {
      constraints,
      unavailable: ["CREDENTIALS_UNAVAILABLE"],
      unsupported: [],
    };
  let takerFeeRate: DecimalValue;
  try {
    const fee = extractOperatorFeeRate(
      await feeTransport.get("/v5/account/fee-rate", {
        category: market,
        symbol,
      }),
      symbol,
    );
    if (!fee.ok)
      return {
        constraints,
        unavailable: ["FEE_RATE_INVALID"],
        unsupported: [],
      };
    takerFeeRate = fee.value.takerFeeRate;
  } catch {
    return {
      constraints,
      unavailable: ["FEE_RATE_READ_FAILED"],
      unsupported: [],
    };
  }
  return { constraints, takerFeeRate, unavailable: [], unsupported: [] };
}

/**
 * Read the selected market's public filters and the account's fee rates with
 * GET requests only, then calculate the preview. It never queries the other
 * market and has no write transport.
 */
export async function previewMainnetOperatorGrid(
  input: GridPreviewInput,
  dependencies: MainnetOperatorGridPreviewDependencies = {},
): Promise<MainnetOperatorGridPreview> {
  let exchangeReads = 0;
  const request: typeof fetch = (url, init) => {
    exchangeReads += 1;
    return (dependencies.request ?? fetch)(url, init);
  };
  const publicTransport = new BybitPublicTransport({ request });
  let feeTransport: BybitAccountReadTransport | undefined;
  try {
    const credentials = await (
      dependencies.credentialProvider ?? createMacOSKeychainProvider()
    ).load("mainnet");
    feeTransport = createCompactOperatorAccountReader({
      credentials,
      request,
      utcClock: dependencies.utcClock ?? Date.now,
      monotonicClock: () => performance.now(),
    }).transport;
  } catch {
    feeTransport = undefined;
  }
  const evidence = new Map<string, GridPreviewSymbolEvidence>();
  for (const { symbol } of input.symbols)
    evidence.set(
      symbol,
      await readSymbolEvidence(
        input.market,
        symbol,
        publicTransport,
        feeTransport,
      ),
    );
  return { preview: calculateGridPreview(input, evidence), exchangeReads };
}
