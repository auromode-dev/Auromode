import { NextResponse } from "next/server";
import { capturePayment } from "@/lib/payment";
import { easebuzzConfig, validResponseHash } from "@/lib/easebuzz";

// Easebuzz success/failure return URL (surl/furl). The embedded checkout normally
// reports through the browser callback; this covers redirect-style completion.
export async function POST(request: Request) {
  const config = easebuzzConfig();
  const site = (
    process.env.NEXT_PUBLIC_SITE_URL || new URL(request.url).origin
  ).replace(/\/$/, "");
  let status = "pending";
  try {
    const body = Object.fromEntries(await request.formData());
    if (
      config &&
      body.key === config.key &&
      validResponseHash(config.salt, body) &&
      String(body.status).toLowerCase() === "success"
    ) {
      const result = await capturePayment(String(body.txnid));
      status = result.status === "confirmed" ? "confirmed" : "review";
    } else if (config && validResponseHash(config.salt, body)) status = "failed";
  } catch {
    status = "pending";
  }
  return NextResponse.redirect(site + "/book?payment=" + status, 303);
}
