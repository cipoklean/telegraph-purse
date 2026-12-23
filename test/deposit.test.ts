import test from "node:test";
import assert from "node:assert/strict";
import { parseDepositAmount } from "../src/deposit.js";

test("parseDepositAmount: default is 2 USDC", () => {
  assert.equal(parseDepositAmount(undefined), 2_000_000n);
});

test("parseDepositAmount: plain integers and decimals", () => {
  assert.equal(parseDepositAmount("1"), 1_000_000n);
  assert.equal(parseDepositAmount("2"), 2_000_000n);
  assert.equal(parseDepositAmount("0.5"), 500_000n);
  assert.equal(parseDepositAmount("0.000001"), 1n);
  assert.equal(parseDepositAmount("100"), 100_000_000n);
  assert.equal(parseDepositAmount("12.123456"), 12_123_456n);
  assert.equal(parseDepositAmount(" 3 "), 3_000_000n);
});

test("parseDepositAmount: rejects zero, negatives, junk, exponents, 7+ decimals, over 100", () => {
  for (const bad of ["0", "0.0", "0.000000", "-1", "abc", "", "1e2", "1E2", "1,5", ".5", "1.", "0.0000001", "1.1234567", "100.000001", "101", "NaN", "Infinity", "0x2"]) {
    assert.throws(() => parseDepositAmount(bad), undefined, `expected throw for '${bad}'`);
  }
});
