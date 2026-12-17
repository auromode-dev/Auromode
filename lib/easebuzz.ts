import { createHash, timingSafeEqual } from "node:crypto";

// Easebuzz Payment Gateway helpers. Endpoints and hash sequences follow the
// official Easebuzz Node.js kit (github.com/easebuzz/paywitheasebuzz-nodejs-lib).
const hosts = {
  test: { pay: "https://testpay.easebuzz.in", dashboard: "https://testdashboard.easebuzz.in" },
  prod: { pay: "https://pay.easebuzz.in", dashboard: "https://dashboard.easebuzz.in" },
} as const;

export type EasebuzzEnv = keyof typeof hosts;

export function easebuzzConfig() {
  const key = process.env.EASEBUZZ_KEY,
    salt = process.env.EASEBUZZ_SALT;
  if (!key || !salt) return null;
  const env: EasebuzzEnv = process.env.EASEBUZZ_ENV === "prod" ? "prod" : "test";
  return { key, salt, env };
}

export function sha512(value: string) {
  return createHash("sha512").update(value).digest("hex");
}

/** Integer paise -> Easebuzz amount string with exactly two decimals. */
export function paiseToAmount(paise: number) {
  if (!Number.isSafeInteger(paise) || paise <= 0) throw new Error("Invalid amount");
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
}

/** Easebuzz amount string -> integer paise, or null when not a plain decimal. */
export function amountToPaise(amount: unknown) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount ?? "").trim());
  if (!match) return null;
  const paise = Number(match[1]) * 100 + Number((match[2] || "0").padEnd(2, "0"));
  return Number.isSafeInteger(paise) ? paise : null;
}

/** Booking UUID -> Easebuzz txnid (alphanumeric, max 40 characters). */
export function bookingTxnId(bookingId: string) {
  const txnid = bookingId.replace(/[^a-zA-Z0-9]/g, "");
  if (!txnid || txnid.length > 40) throw new Error("Invalid transaction id");
  return txnid;
}

const udfs = ["udf1", "udf2", "udf3", "udf4", "udf5", "udf6", "udf7", "udf8", "udf9", "udf10"];

export type PaymentRequest = {
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  phone: string;
  surl: string;
  furl: string;
  udf1?: string;
};

export function requestHash(key: string, salt: string, p: PaymentRequest) {
  const fields = p as unknown as Record<string, string | undefined>;
  return sha512(
    [key, p.txnid, p.amount, p.productinfo, p.firstname, p.email, ...udfs.map((u) => fields[u] || ""), salt].join("|"),
  );
}

/** Verifies the reverse hash Easebuzz sends with checkout responses, return URLs and webhooks. */
export function validResponseHash(salt: string, body: Record<string, unknown>) {
  const value = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  const received = value("hash").toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(received)) return false;
  const expected = sha512(
    [salt, value("status"), ...[...udfs].reverse().map(value), value("email"), value("firstname"), value("productinfo"), value("amount"), value("txnid"), value("key")].join("|"),
  );
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(received, "hex"));
}

/** Easebuzz restricts these fields to a small character set; keep them hash-safe. */
export function safeName(name: string) {
  const cleaned = name.replace(/[^a-zA-Z0-9&'._() /,@-]/g, "").replace(/\s+/g, " ").trim().slice(0, 150);
  return cleaned || "Guest";
}

export function safePhone(phone: string) {
  const cleaned = phone.replace(/[\s()]/g, "");
  return /^(\+\d{1,4}-?)?\d{5,20}$/.test(cleaned) ? cleaned : cleaned.replace(/\D/g, "").slice(-20);
}

async function post(url: string, form: Record<string, string>) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form),
    cache: "no-store",
  });
  if (!r.ok) throw new Error("Payment provider unavailable");
  return r.json();
}

/** Creates an Easebuzz payment and returns its access key for checkout. */
export async function initiatePayment(p: PaymentRequest) {
  const config = easebuzzConfig();
  if (!config) throw new Error("Payments are not configured");
  const form: Record<string, string> = { key: config.key, ...(p as Record<string, string>), hash: requestHash(config.key, config.salt, p) };
  const result = await post(hosts[config.env].pay + "/payment/initiateLink", form);
  if (result?.status !== 1 || typeof result.data !== "string" || !result.data)
    throw new Error("Payment could not be started");
  return { accessKey: result.data as string, key: config.key, env: config.env };
}

export type EasebuzzTransaction = {
  txnid: string;
  status: string;
  amount: number | null;
  paymentId: string;
};

/** Looks up a transaction directly with Easebuzz. This is the source of truth, never the browser. */
export async function retrieveTransaction(txnid: string): Promise<EasebuzzTransaction[]> {
  const config = easebuzzConfig();
  if (!config) throw new Error("Payments are not configured");
  const result = await post(hosts[config.env].dashboard + "/transaction/v2/retrieve", {
    key: config.key,
    txnid,
    hash: sha512([config.key, txnid, config.salt].join("|")),
  });
  // The retrieve API returns either one transaction object or a list of attempts.
  const raw = result?.msg ?? result?.data;
  const list: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  return list.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const t = item as Record<string, unknown>;
    if (String(t.txnid ?? "") !== txnid) return [];
    return [
      {
        txnid,
        status: String(t.status ?? "").toLowerCase(),
        amount: amountToPaise(t.amount),
        paymentId: String(t.easepayid ?? t.easebuzz_id ?? ""),
      },
    ];
  });
}
