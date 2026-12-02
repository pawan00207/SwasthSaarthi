export const LOCAL_RAZORPAY_STORAGE_KEY = "swasth_settled_razorpay_payments";

export function computeInvoiceTotalInr(bill) {
  if (bill?.total != null && Number.isFinite(Number(bill.total))) {
    return Number(bill.total);
  }
  const raw = (bill?.items || []).reduce(
    (sum, item) => sum + Number(item.amount || 0) * (1 + Number(item.taxRate || 0) / 100),
    0,
  );
  return Math.max(0, raw - Number(bill?.discount || 0));
}

export function extractSuccessfulRazorpayPayments(bills) {
  if (!Array.isArray(bills)) return [];
  const seenIds = new Set();
  const list = [];

  for (const bill of bills) {
    const paymentStatus = String(bill?.payment_status || bill?.paymentStatus || (bill?.paid ? "paid" : "pending")).toLowerCase();
    const paymentId = bill?.razorpay_payment_id || bill?.razorpayPaymentId || "";
    if (paymentStatus !== "paid" || !paymentId) continue;

    const dedupeKey = String(paymentId);
    if (seenIds.has(dedupeKey)) continue;
    seenIds.add(dedupeKey);

    const paidAt = bill.paid_at || bill.paidAt || bill.date || bill.created_at || bill.createdAt || new Date().toISOString();
    list.push({
      transactionId: paymentId,
      invoiceRef: bill.id || bill.bill_number || bill.billNumber || "INV",
      hospital: bill.hospital || bill.hospitalName || bill.hospitals?.name || "Partner Hospital",
      method: bill.payment_method || bill.paymentMethod || "Razorpay",
      paidAt,
      amountInr: computeInvoiceTotalInr(bill),
    });
  }

  return list.sort((a, b) => new Date(b.paidAt).getTime() - new Date(a.paidAt).getTime());
}
