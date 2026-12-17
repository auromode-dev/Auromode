import { database } from "@/lib/server";
import { retrieveTransaction } from "@/lib/easebuzz";

/**
 * Reconciles an Easebuzz transaction with its reservation. Status and amount are
 * fetched from Easebuzz server-to-server; client callbacks only trigger the check.
 * The database compares the amount with the stored stay total and is idempotent.
 */
export async function capturePayment(txnid: string) {
  if (!/^[a-zA-Z0-9]{1,40}$/.test(txnid)) throw new Error("Invalid transaction");
  const db = database();
  if (!db) throw new Error("Database not configured");
  const paid = (await retrieveTransaction(txnid)).find(
    (t) => t.status === "success" && t.paymentId && t.amount !== null,
  );
  if (!paid) throw new Error("Payment is not successful");
  const { data, error } = await db.rpc("confirm_payment", {
    p_order_id: txnid,
    p_payment_id: paid.paymentId,
    p_amount: paid.amount,
  });
  if (error) throw error;
  return data as { status: string; id: string };
}
