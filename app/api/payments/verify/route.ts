import { NextResponse } from "next/server";
import { capturePayment } from "@/lib/payment";
import { paymentsEnabled } from "@/lib/server";

// Called by the browser after Easebuzz checkout responds. The browser only supplies
// the transaction id; the server confirms status and amount with Easebuzz itself.
export async function POST(request: Request) {
  if (!paymentsEnabled())
    return NextResponse.json(
      { error: "Payments are unavailable" },
      { status: 503 },
    );
  try {
    const p = await request.json();
    if (typeof p.txnid !== "string" || !/^[a-zA-Z0-9]{1,40}$/.test(p.txnid))
      return NextResponse.json(
        { error: "Invalid payment reference" },
        { status: 400 },
      );
    return NextResponse.json(await capturePayment(p.txnid));
  } catch {
    return NextResponse.json(
      {
        error:
          "Payment confirmation is pending. Please contact reception before paying again.",
      },
      { status: 409 },
    );
  }
}
