"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Search } from "lucide-react";
import { extractSuccessfulRazorpayPayments } from "../lib/razorpay-payments";
import { useI18n } from "./I18nProvider";

export default function SuccessfulRazorpayPayments({ bills = [], title = "Successful Razorpay Payments" }) {
  const { formatCurrency, formatDateTime } = useI18n();
  const [query, setQuery] = useState("");

  const payments = useMemo(() => {
    const extracted = extractSuccessfulRazorpayPayments(bills);
    const q = query.trim().toLowerCase();
    if (!q) return extracted;
    return extracted.filter(
      (item) =>
        item.transactionId.toLowerCase().includes(q) ||
        item.hospital.toLowerCase().includes(q) ||
        item.invoiceRef.toLowerCase().includes(q),
    );
  }, [bills, query]);

  const totalSettledInr = useMemo(
    () => payments.reduce((sum, item) => sum + Number(item.amountInr || 0), 0),
    [payments],
  );

  return (
    <section
      aria-label="Successful Razorpay payments"
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
            <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
            <span>{title}</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
            {payments.length} verified transaction{payments.length === 1 ? "" : "s"} · Total settled{" "}
            {formatCurrency(totalSettledInr)}
          </p>
        </div>

        <label className="relative flex items-center text-xs">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            aria-label="Filter payments by transaction ID or hospital"
            placeholder="Filter transaction ID or hospital..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-h-[36px] rounded-lg border border-slate-300 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 focus:border-teal-700 focus:bg-white"
          />
        </label>
      </div>

      {payments.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-600">
          No completed Razorpay transactions match your filter yet.
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-semibold">Transaction ID</th>
                <th className="py-2 pr-3 font-semibold">Hospital &amp; Invoice</th>
                <th className="py-2 pr-3 font-semibold">Date</th>
                <th className="py-2 text-right font-semibold">Amount (INR)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((payment) => (
                <tr key={payment.transactionId} className="hover:bg-slate-50">
                  <td className="py-2.5 pr-3 font-mono font-semibold text-slate-950">
                    {payment.transactionId}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-800">
                    <p className="font-semibold text-slate-900">{payment.hospital}</p>
                    <p className="text-[11px] text-slate-500">
                      {payment.invoiceRef} · {payment.method}
                    </p>
                  </td>
                  <td className="tabular-nums py-2.5 pr-3 text-slate-700">
                    {formatDateTime(payment.paidAt)}
                  </td>
                  <td className="tabular-nums py-2.5 text-right font-extrabold text-emerald-900">
                    {formatCurrency(payment.amountInr)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
