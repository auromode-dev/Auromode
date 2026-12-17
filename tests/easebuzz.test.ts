import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  amountToPaise,
  bookingTxnId,
  paiseToAmount,
  requestHash,
  safeName,
  validResponseHash,
} from "../lib/easebuzz";
import { capturePayment } from "../lib/payment";
import { POST as webhook } from "../app/api/payments/webhook/route";
import { POST as verify } from "../app/api/payments/verify/route";

const sha = (v: string) => createHash("sha512").update(v).digest("hex");

function withEnv(t: test.TestContext) {
  const keys = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "EASEBUZZ_KEY",
    "EASEBUZZ_SALT",
    "EASEBUZZ_ENV",
  ];
  const previous = keys.map((k) => process.env[k]);
  t.after(() =>
    keys.forEach((k, i) => {
      if (previous[i] === undefined) delete process.env[k];
      else process.env[k] = previous[i];
    }),
  );
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  process.env.EASEBUZZ_KEY = "merchant";
  process.env.EASEBUZZ_SALT = "salt";
  process.env.EASEBUZZ_ENV = "test";
}

function signedResponse(fields: Record<string, string>) {
  const f: Record<string, string> = { key: "merchant", email: "a@b.in", firstname: "Test Guest", productinfo: "Auromode stay", ...fields };
  const udf = (n: number) => f["udf" + n] || "";
  const hash = sha(
    ["salt", f.status, udf(10), udf(9), udf(8), udf(7), udf(6), udf(5), udf(4), udf(3), udf(2), udf(1), f.email, f.firstname, f.productinfo, f.amount, f.txnid, f.key].join("|"),
  );
  return { ...f, hash };
}

/** Mocks Easebuzz retrieve and the Supabase confirm_payment RPC. */
function mockProviders(t: test.TestContext, transaction: Record<string, string>) {
  const calls: { rpc?: Record<string, unknown>; retrieve?: URLSearchParams } = {};
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://testdashboard.easebuzz.in/transaction/v2/retrieve") {
      calls.retrieve = new URLSearchParams(String(init?.body));
      return Response.json({ status: true, msg: [transaction] });
    }
    if (url.endsWith("/rpc/confirm_payment")) {
      calls.rpc = JSON.parse(String(init?.body));
      return Response.json({ id: "booking", status: "confirmed" });
    }
    throw new Error("Unexpected request " + url);
  });
  return calls;
}

test("amount and transaction id conversions", () => {
  assert.equal(paiseToAmount(900000), "9000.00");
  assert.equal(paiseToAmount(123405), "1234.05");
  assert.throws(() => paiseToAmount(0));
  assert.equal(amountToPaise("1234.05"), 123405);
  assert.equal(amountToPaise("9000.0"), 900000);
  assert.equal(amountToPaise("9000"), 900000);
  assert.equal(amountToPaise("1e5"), null);
  assert.equal(amountToPaise(undefined), null);
  assert.equal(bookingTxnId("7c9e6679-7425-40de-944b-e07fc1f90ae7"), "7c9e6679742540de944be07fc1f90ae7");
  assert.equal(safeName("அருண் Kumar"), "Kumar");
  assert.equal(safeName("அருண்"), "Guest");
});

test("request and response hashes follow the Easebuzz sequences", () => {
  const p = { txnid: "t1", amount: "10.00", productinfo: "Auromode stay", firstname: "A", email: "a@b.in", phone: "9999999999", surl: "s", furl: "f" };
  assert.equal(requestHash("merchant", "salt", p), sha("merchant|t1|10.00|Auromode stay|A|a@b.in|||||||||||salt"));
  const signed = signedResponse({ status: "success", txnid: "t1", amount: "10.00" });
  assert.equal(validResponseHash("salt", signed), true);
  assert.equal(validResponseHash("other", signed), false);
  assert.equal(validResponseHash("salt", { ...signed, amount: "1.00" }), false);
  assert.equal(validResponseHash("salt", { ...signed, hash: "nothex" }), false);
});

test("capturePayment confirms only a successful transaction reported by Easebuzz", async (t) => {
  withEnv(t);
  const calls = mockProviders(t, { txnid: "t1", status: "success", amount: "9000.00", easepayid: "E123" });
  assert.deepEqual(await capturePayment("t1"), { id: "booking", status: "confirmed" });
  assert.equal(calls.retrieve?.get("hash"), sha("merchant|t1|salt"));
  assert.deepEqual(calls.rpc, { p_order_id: "t1", p_payment_id: "E123", p_amount: 900000 });
});

test("capturePayment refuses failed, mismatched or malformed transactions", async (t) => {
  withEnv(t);
  const calls = mockProviders(t, { txnid: "t1", status: "failure", amount: "9000.00", easepayid: "E1" });
  await assert.rejects(capturePayment("t1"));
  await assert.rejects(capturePayment("other"));
  await assert.rejects(capturePayment("bad id!"));
  assert.equal(calls.rpc, undefined);
});

test("webhook rejects unsigned payloads and reconciles signed successes", async (t) => {
  withEnv(t);
  const calls = mockProviders(t, { txnid: "t1", status: "success", amount: "9000.00", easepayid: "E9" });
  const send = (body: Record<string, string>) =>
    webhook(new Request("http://localhost/api/payments/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    }));
  const signed = signedResponse({ status: "success", txnid: "t1", amount: "9000.00" });
  assert.equal((await send({ ...signed, hash: "0".repeat(128) })).status, 400);
  assert.equal((await send({ ...signed, key: "someone-else" })).status, 400);
  assert.equal(calls.rpc, undefined);
  assert.equal((await send(signed)).status, 200);
  // Re-read through a function: the earlier assert narrowed calls.rpc to undefined.
  const rpc = () => calls.rpc;
  assert.equal(rpc()?.p_amount, 900000);
});

test("verify only accepts a transaction id and checks it server-side", async (t) => {
  withEnv(t);
  mockProviders(t, { txnid: "t1", status: "pending", amount: "9000.00", easepayid: "E1" });
  const call = (body: unknown) =>
    verify(new Request("http://localhost/api/payments/verify", { method: "POST", body: JSON.stringify(body) }));
  assert.equal((await call({ txnid: "../x" })).status, 400);
  assert.equal((await call({ txnid: "t1", status: "success" })).status, 409);
});
