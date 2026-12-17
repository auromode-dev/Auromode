import { NextResponse } from "next/server";
import { capturePayment } from "@/lib/payment";
import { easebuzzConfig, validResponseHash } from "@/lib/easebuzz";

// Easebuzz transaction webhook. The payload is authenticated with the response
// hash, then status and amount are re-fetched from Easebuzz before confirming.
async function payload(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if ((request.headers.get("content-type") || "").includes("application/json"))
    return JSON.parse(raw);
  return Object.fromEntries(new URLSearchParams(raw));
}

export async function POST(request: Request) {
  const config = easebuzzConfig();
  if (!config)
    return NextResponse.json(
      { error: "Webhook not configured" },
      { status: 503 },
    );
  let body: Record<string, unknown>;
  try {
    body = await payload(request);
  } catch {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
  if (body.key !== config.key || !validResponseHash(config.salt, body))
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  if (String(body.status).toLowerCase() !== "success")
    return NextResponse.json({ ok: true });
  try {
    await capturePayment(String(body.txnid));
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "Payment could not be reconciled" },
      { status: 500 },
    );
  }
}
