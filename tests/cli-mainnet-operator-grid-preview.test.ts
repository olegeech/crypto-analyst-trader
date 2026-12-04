import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { previewMainnetOperatorGrid } from "../src/application/mainnet-operator-grid-preview.js";
import { runMainnetOperatorTestCli } from "../src/cli/mainnet-operator-test.js";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");

function response(
  result: Record<string, unknown>,
  retCode = 0,
  retMsg = retCode === 0 ? "OK" : "error",
): Response {
  return new Response(
    JSON.stringify({
      retCode,
      retMsg,
      time: NOW,
      result,
    }),
    { status: 200 },
  );
}

const instruments: Record<string, Record<string, Record<string, unknown>>> = {
  spot: {
    ETHUSDT: {
      symbol: "ETHUSDT",
      baseCoin: "ETH",
      quoteCoin: "USDT",
      status: "Trading",
      priceFilter: { tickSize: "0.01" },
      lotSizeFilter: {
        basePrecision: "0.00001",
        quotePrecision: "0.0000001",
        minOrderQty: "0.0001",
        maxOrderQty: "1000",
        minOrderAmt: "5",
        maxOrderAmt: "4000000",
        maxLimitOrderQty: "800",
        maxMarketOrderQty: "200",
      },
    },
    DOGEUSDT: {
      symbol: "DOGEUSDT",
      baseCoin: "DOGE",
      quoteCoin: "USDT",
      status: "Trading",
      priceFilter: { tickSize: "0.00001" },
      lotSizeFilter: {
        basePrecision: "0.1",
        quotePrecision: "0.000001",
        minOrderQty: "1",
        maxOrderQty: "10000000",
        minOrderAmt: "1",
        maxOrderAmt: "2000000",
        maxLimitOrderQty: "10000000",
        maxMarketOrderQty: "2000000",
      },
    },
  },
  linear: {
    ETHUSDT: {
      symbol: "ETHUSDT",
      status: "Trading",
      contractType: "LinearPerpetual",
      quoteCoin: "USDT",
      settleCoin: "USDT",
      priceFilter: {
        tickSize: "0.01",
        minPrice: "0.01",
        maxPrice: "199999.98",
      },
      lotSizeFilter: {
        qtyStep: "0.01",
        minOrderQty: "0.01",
        maxOrderQty: "7240",
        minNotionalValue: "5",
      },
    },
    DOGEUSDT: {
      symbol: "DOGEUSDT",
      status: "Trading",
      contractType: "LinearPerpetual",
      quoteCoin: "USDT",
      settleCoin: "USDT",
      priceFilter: {
        tickSize: "0.00001",
        minPrice: "0.00001",
        maxPrice: "199.99998",
      },
      lotSizeFilter: {
        qtyStep: "1",
        minOrderQty: "1",
        maxOrderQty: "2000000",
        minNotionalValue: "5",
      },
    },
  },
};

function harness(
  options: {
    readonly unlisted?: string;
    readonly invalidSymbol?: string;
    readonly failingFee?: string;
    readonly noCredentials?: boolean;
  } = {},
) {
  const attempts: {
    method: string;
    path: string;
    category?: string;
    symbol?: string;
  }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url,
    );
    const category = url.searchParams.get("category") ?? undefined;
    const symbol = url.searchParams.get("symbol") ?? undefined;
    attempts.push({
      method: (init?.method ?? "GET").toUpperCase(),
      path: url.pathname,
      ...(category ? { category } : {}),
      ...(symbol ? { symbol } : {}),
    });
    switch (url.pathname) {
      case "/v5/market/time":
        return response({
          timeSecond: String(Math.floor(NOW / 1_000)),
          timeNano: String(BigInt(NOW) * 1_000_000n),
        });
      case "/v5/market/instruments-info": {
        // Bybit rejects an unknown symbol filter instead of listing nothing.
        if (symbol === options.invalidSymbol)
          return response({}, 10001, "params error: symbol invalid");
        const record = instruments[category ?? ""]?.[symbol ?? ""];
        return response({
          category,
          list: record && symbol !== options.unlisted ? [record] : [],
          nextPageCursor: "",
        });
      }
      case "/v5/account/fee-rate":
        if (symbol === options.failingFee) return response({}, 10001);
        // Bybit returns `category` for spot but not for derivatives.
        return response({
          ...(category === "spot" ? { category: "spot" } : {}),
          list: [
            {
              symbol,
              makerFeeRate: category === "spot" ? "0.001" : "0.0002",
              takerFeeRate: category === "spot" ? "0.001" : "0.00055",
            },
          ],
        });
      default:
        throw new Error(`unexpected ${url.pathname}`);
    }
  };
  const credentialProvider = {
    load: async () => {
      if (options.noCredentials) throw new Error("no credentials");
      return {
        apiKey: "synthetic-key",
        apiSecret: "synthetic-secret",
        accountId: "123",
      };
    },
  };
  return {
    attempts,
    previewGrid: (input: Parameters<typeof previewMainnetOperatorGrid>[0]) =>
      previewMainnetOperatorGrid(input, {
        request,
        credentialProvider,
        utcClock: () => NOW,
      }),
  };
}

async function run(
  market: "spot" | "linear",
  options: Parameters<typeof harness>[0] = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "grid-preview-"));
  try {
    const file = join(directory, "grid.json");
    writeFileSync(
      file,
      JSON.stringify({
        market,
        budgetUSDT: "50",
        symbols: [
          {
            symbol: "ETHUSDT",
            buys: [
              { price: "2500", allocationUSDT: "15" },
              { price: "2400", allocationUSDT: "10" },
            ],
            takeProfits: [
              { price: "2700", sharePct: "50" },
              { price: "2800", sharePct: "50" },
            ],
          },
          {
            symbol: "DOGEUSDT",
            buys: [
              { price: "0.2", allocationUSDT: "15" },
              { price: "0.19", allocationUSDT: "10" },
            ],
            takeProfits: [
              { price: "0.22", sharePct: "50" },
              { price: "0.24", sharePct: "50" },
            ],
          },
        ],
      }),
    );
    const { attempts, previewGrid } = harness(options);
    const output = new PassThrough();
    let text = "";
    output.on("data", (chunk: Buffer) => (text += chunk.toString()));
    const code = await runMainnetOperatorTestCli(
      ["preview-grid", "--file", file],
      {
        output,
        previewGrid,
      },
    );
    return { code, text, attempts };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("50 USDT two-symbol preview reads only the selected market and shows spot and perpetual minimum differences", async () => {
  const spot = await run("spot");
  const linear = await run("linear");

  for (const [market, result] of [
    ["spot", spot],
    ["linear", linear],
  ] as const) {
    assert.ok(result.attempts.every((attempt) => attempt.method === "GET"));
    const venueReads = result.attempts.filter(
      (attempt) => attempt.path !== "/v5/market/time",
    );
    assert.ok(venueReads.every((attempt) => attempt.category === market));
    assert.deepEqual(
      venueReads.map((attempt) => `${attempt.path} ${attempt.symbol}`).sort(),
      [
        "/v5/account/fee-rate DOGEUSDT",
        "/v5/account/fee-rate ETHUSDT",
        "/v5/market/instruments-info DOGEUSDT",
        "/v5/market/instruments-info ETHUSDT",
      ],
    );
    assert.match(
      result.text,
      new RegExp(`EXCHANGE_READS=${result.attempts.length}\\n`),
    );
    assert.match(result.text, /EXCHANGE_WRITES=0\n/);
  }

  // Spot ETH sizes in 0.00001 base steps with a 5 USDT minimum: every leg fits.
  assert.equal(spot.code, 0);
  assert.match(spot.text, /VERDICT=FEASIBLE\n/);
  assert.match(
    spot.text,
    /BUY #1 +price 2500 -> 2500 +alloc 15 +qty 0\.00599 .* OK\n/,
  );
  assert.match(spot.text, /COMMITTED_USDT=49\.\d+\n/);
  assert.match(spot.text, /REMAINING_USDT=0\.\d+\n/);
  assert.match(spot.text, /SPOT_FEE_ASSUMPTION=/);

  // The ETH perpetual needs at least 0.01 ETH, so the same allocations do not fit.
  assert.equal(linear.code, 5);
  assert.match(linear.text, /VERDICT=INVALID\n/);
  assert.match(
    linear.text,
    /BUY #1 +price 2500 -> 2500 +alloc 15 +qty 0 .*QUANTITY_BELOW_MINIMUM min=0\.01; NOTIONAL_BELOW_MINIMUM min=5\n/,
  );
  assert.match(linear.text, /INDICATIVE_MARGIN_1X_USDT~24\.68 /);
  assert.match(
    linear.text,
    /IF_TOP_1_OF_2_FILLED net base 74; TP #1 qty 37 est fee 0\.004477 OK/,
  );
});

test("preview reports missing evidence as incomplete and an unlisted symbol as invalid", async () => {
  const failingFee = await run("spot", { failingFee: "DOGEUSDT" });
  assert.equal(failingFee.code, 4);
  assert.match(failingFee.text, /EVIDENCE=FEE_RATE_(READ_FAILED|INVALID)\n/);
  assert.match(failingFee.text, /VERDICT=INCOMPLETE_EVIDENCE\n/);

  const noCredentials = await run("spot", { noCredentials: true });
  assert.equal(noCredentials.code, 4);
  assert.match(noCredentials.text, /EVIDENCE=CREDENTIALS_UNAVAILABLE\n/);
  assert.equal(
    noCredentials.attempts.some(
      (attempt) => attempt.path === "/v5/account/fee-rate",
    ),
    false,
  );

  for (const options of [
    { unlisted: "DOGEUSDT" },
    { invalidSymbol: "DOGEUSDT" },
  ]) {
    const unlisted = await run("spot", options);
    assert.equal(unlisted.code, 5);
    assert.match(unlisted.text, /EVIDENCE=SYMBOL_NOT_LISTED\n/);
    assert.match(unlisted.text, /VERDICT=INVALID\n/);
    assert.equal(
      unlisted.attempts.some(
        (attempt) =>
          attempt.path === "/v5/account/fee-rate" &&
          attempt.symbol === "DOGEUSDT",
      ),
      false,
    );
  }
});

test("invalid preview input is refused before any exchange read", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grid-preview-"));
  try {
    const file = join(directory, "grid.json");
    writeFileSync(
      file,
      JSON.stringify({ market: "spot", budgetUSDT: "10", symbols: [] }),
    );
    const output = new PassThrough();
    let text = "";
    output.on("data", (chunk: Buffer) => (text += chunk.toString()));
    let called = false;
    const code = await runMainnetOperatorTestCli(
      ["preview-grid", "--file", file],
      {
        output,
        previewGrid: async () => {
          called = true;
          throw new Error("must not be called");
        },
      },
    );
    assert.equal(code, 2);
    assert.equal(called, false);
    assert.match(
      text,
      /VERDICT=INVALID_INPUT\nREASON=symbols must be a non-empty array\n/,
    );
    assert.match(text, /EXCHANGE_READS=0\nEXCHANGE_WRITES=0\n/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
