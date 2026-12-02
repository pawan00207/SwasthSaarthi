import { describe, expect, it } from "vitest";
import {
  computeMetricStats,
  detectMetricDeviations,
  filterEntriesWithinDays,
  sortMetricEntries,
} from "../src/lib/health-metrics";
import {
  mergeHealthJournalEntries,
  sanitizeHealthJournalEntry,
  sanitizeHealthJournalList,
} from "../src/lib/health-journal";
import { extractUpcomingAppointments, formatReminderCountdown } from "../src/lib/appointment-reminders";
import { extractSuccessfulRazorpayPayments } from "../src/lib/razorpay-payments";
import {
  buildWeeklyMedicationMatrix,
  computeWeeklyAdherenceStats,
  findDueMedicationReminders,
  getNextIntakeOccurrence,
  getWeekDays,
  makeDoseSlotKey,
  sanitizeMedicationReminder,
} from "../src/lib/medication-reminders";
import {
  buildEmergencyQrUrl,
  decodeEmergencySummaryPayload,
  encodeEmergencySummaryPayload,
  sanitizeEmergencyHealthSummary,
} from "../src/lib/emergency-qr";
import { billingSeed } from "../src/features/billing/seed";

describe("Patient health metrics, appointment reminders, and Razorpay payments helpers", () => {
  it("computes blood pressure and scalar health metric trends chronologically", () => {
    const sorted = sortMetricEntries([
      { recordedAt: "2026-11-20", systolic: 118, diastolic: 78 },
      { recordedAt: "2026-11-10", systolic: 126, diastolic: 84 },
    ]);
    expect(sorted[0].recordedAt).toBe("2026-11-10");

    const bpStats = computeMetricStats("bp", sorted);
    expect(bpStats.latestLabel).toBe("118/78 mmHg");
    expect(bpStats.averageLabel).toBe("122/81 mmHg");
    expect(bpStats.deltaLabel).toBe("-8 mmHg vs prior");

    const hrStats = computeMetricStats("hr", [
      { recordedAt: "2026-11-10", value: 76 },
      { recordedAt: "2026-11-20", value: 72 },
    ]);
    expect(hrStats.latestLabel).toBe("72 bpm");
    expect(hrStats.deltaLabel).toBe("-4 bpm vs prior");
  });

  it("filters upcoming non-cancelled appointments within reminder window and sorts soonest first", () => {
    const nowMs = new Date("2026-11-26T10:00:00Z").getTime();
    const upcoming = extractUpcomingAppointments(
      [
        { id: "past", doctor: "Dr Past", startsAt: "2026-11-25T10:00:00Z", status: "confirmed" },
        { id: "cancelled", doctor: "Dr Cancel", startsAt: "2026-11-26T15:00:00Z", status: "cancelled" },
        { id: "later", doctor: "Dr Later", startsAt: "2026-11-27T14:00:00Z", status: "confirmed" },
        { id: "soon", doctor: "Dr Soon", startsAt: "2026-11-26T12:30:00Z", status: "booked" },
        { id: "far", doctor: "Dr Far", startsAt: "2026-12-05T10:00:00Z", status: "confirmed" },
      ],
      nowMs,
      72,
    );

    expect(upcoming.map((a) => a.id)).toEqual(["soon", "later"]);
    expect(formatReminderCountdown(upcoming[0].startsMs, nowMs)).toBe("In 2h 30m");
  });

  it("extracts only paid Razorpay transactions sorted newest first without duplicates", () => {
    const payments = extractSuccessfulRazorpayPayments([
      ...billingSeed,
      {
        id: "INV-NEW-1",
        hospital: "Max Saket",
        payment_status: "paid",
        razorpay_payment_id: "pay_TestUnique99",
        total: 2625,
        paid_at: "2026-11-26T09:30:00Z",
      },
      // Duplicate transaction ID ignored
      {
        id: "INV-NEW-1-DUP",
        hospital: "Max Saket",
        payment_status: "paid",
        razorpay_payment_id: "pay_TestUnique99",
        total: 2625,
        paid_at: "2026-11-26T09:30:00Z",
      },
    ]);

    expect(payments.length).toBe(3);
    expect(payments[0].transactionId).toBe("pay_TestUnique99");
    expect(payments[0].amountInr).toBe(2625);
    expect(payments.map((p) => p.transactionId)).toEqual([
      "pay_TestUnique99",
      "pay_P8xK2mN9vLqW41",
      "pay_P7wJ9kR3nMpQ18",
    ]);
  });

  it("filters blood pressure and glucose entries strictly within the last 30 days", () => {
    const entries = [
      { id: "old", recordedAt: "2026-10-01", value: 132 },
      { id: "edge", recordedAt: "2026-10-29", value: 118 },
      { id: "recent", recordedAt: "2026-11-27", value: 97 },
    ];
    const last30 = filterEntriesWithinDays(entries, 30, new Date("2026-11-27T12:00:00Z"));
    expect(last30.map((e) => e.id)).toEqual(["edge", "recent"]);
  });

  it("sanitizes, deduplicates, and merges voice-dictated health journal notes", () => {
    expect(sanitizeHealthJournalEntry({ note: "   " })).toBeNull();
    const voiceEntry = sanitizeHealthJournalEntry({
      id: "hj-voice-1",
      category: "doctor_notes",
      note: "  Continue   Metformin 500mg daily after lunch. ",
      transcriptSource: "voice",
      recordedAt: "2026-11-27T08:00:00Z",
    });
    expect(voiceEntry).toMatchObject({
      id: "hj-voice-1",
      category: "doctor_notes",
      note: "Continue Metformin 500mg daily after lunch.",
      transcriptSource: "voice",
    });

    const merged = mergeHealthJournalEntries(
      sanitizeHealthJournalList([
        { id: "hj-old", category: "symptoms", note: "Mild fatigue", recordedAt: "2026-11-20T08:00:00Z" },
      ]),
      voiceEntry,
    );
    expect(merged.map((e) => e.id)).toEqual(["hj-voice-1", "hj-old"]);
  });

  it("sanitizes medication schedules, calculates next intake, and matches due push reminders", () => {
    expect(sanitizeMedicationReminder({ medicineName: "  ", intakeTimes: ["08:00"] })).toBeNull();
    const med = sanitizeMedicationReminder({
      id: "med-metformin",
      medicineName: " Metformin 500mg ",
      dosage: "1 tablet",
      intakeTimes: ["20:00", "8:00", "invalid"],
      mealTiming: "after_meal",
      pushEnabled: true,
    });
    expect(med).toMatchObject({
      id: "med-metformin",
      medicineName: "Metformin 500mg",
      intakeTimes: ["08:00", "20:00"],
      pushEnabled: true,
    });

    const morningNow = new Date(2026, 10, 27, 7, 45, 0, 0);
    const next = getNextIntakeOccurrence(med, morningNow);
    expect(next?.time).toBe("08:00");
    expect(next?.countdownLabel).toBe("In 15 min");

    const dueAt8 = new Date(2026, 10, 27, 8, 0, 0, 0);
    const due = findDueMedicationReminders([med], dueAt8, {});
    expect(due.length).toBe(1);
    expect(due[0].reminder.medicineName).toBe("Metformin 500mg");
    expect(due[0].time12h).toBe("8:00 AM");

    // Deduplicated once notified for that slot
    const alreadyNotified = { [due[0].slotKey]: dueAt8.toISOString() };
    expect(findDueMedicationReminders([med], dueAt8, alreadyNotified)).toEqual([]);
  });

  it("encodes and decodes ABHA-linked emergency health summary QR URLs losslessly", () => {
    const clean = sanitizeEmergencyHealthSummary({
      fullName: "Aarav Sharma",
      bloodGroup: "O+",
      abhaAddress: "aarav.sharma@abdm",
      abhaNumber: "91-4821-7734-9012",
      allergies: "Penicillin",
      conditions: "Type 2 Diabetes",
      medications: "Metformin 500mg",
      emergencyContactName: "Priya Sharma",
      emergencyContactPhone: "+91 9876543210",
    });

    const url = buildEmergencyQrUrl(clean, "https://swasth.example.com");
    expect(url.startsWith("https://swasth.example.com/e/summary?d=")).toBe(true);

    const token = new URL(url).searchParams.get("d");
    const decoded = decodeEmergencySummaryPayload(token);
    expect(decoded).toMatchObject({
      fullName: "Aarav Sharma",
      bloodGroup: "O+",
      abhaAddress: "aarav.sharma@abdm",
      abhaNumber: "91-4821-7734-9012",
      allergies: "Penicillin",
      conditions: "Type 2 Diabetes",
      medications: "Metformin 500mg",
      emergencyContactName: "Priya Sharma",
      emergencyContactPhone: "+91 9876543210",
    });
    expect(encodeEmergencySummaryPayload(clean)).toBe(token);
  });

  it("triggers automated BP and Glucose deviation alerts only on significant swings from 30-day average", () => {
    const refDate = new Date("2026-11-28T12:00:00Z");
    const healthy = {
      bp: [
        { id: "1", recordedAt: "2026-11-01", systolic: 122, diastolic: 80 },
        { id: "2", recordedAt: "2026-11-15", systolic: 120, diastolic: 79 },
        { id: "3", recordedAt: "2026-11-27", systolic: 118, diastolic: 78 },
      ],
      glucose: [
        { id: "g1", recordedAt: "2026-11-01", value: 105 },
        { id: "g2", recordedAt: "2026-11-15", value: 102 },
        { id: "g3", recordedAt: "2026-11-27", value: 98 },
      ],
    };
    expect(detectMetricDeviations(healthy, refDate)).toEqual([]);

    const spiked = {
      bp: [
        ...healthy.bp,
        { id: "4", recordedAt: "2026-11-28", systolic: 158, diastolic: 98 },
      ],
      glucose: [
        ...healthy.glucose,
        { id: "g4", recordedAt: "2026-11-28", value: 168 },
      ],
    };
    const alerts = detectMetricDeviations(spiked, refDate);
    expect(alerts.length).toBe(2);
    expect(alerts[0]).toMatchObject({
      metricKey: "bp",
      severity: "high",
      direction: "elevated",
      latestValueLabel: "158/98 mmHg",
      baselineLabel: "120/79 mmHg",
    });
    expect(alerts[1]).toMatchObject({
      metricKey: "glucose",
      severity: "high",
      direction: "elevated",
      latestValueLabel: "168 mg/dL",
      baselineLabel: "101.7 mg/dL",
    });
  });

  it("overlays scheduled medicines across a 7-day weekly calendar and computes adherence stats", () => {
    const anchor = new Date(2026, 10, 27, 10, 0, 0, 0); // Friday Nov 27, 2026
    const weekDays = getWeekDays(anchor, 0);
    expect(weekDays.length).toBe(7);
    expect(weekDays[0].dateIso).toBe("2026-11-23"); // Monday
    expect(weekDays[6].dateIso).toBe("2026-11-29"); // Sunday
    expect(weekDays.find((d) => d.dateIso === "2026-11-27")?.isToday).toBe(true);

    const med = sanitizeMedicationReminder({
      id: "med-cal-1",
      medicineName: "Metformin 500mg",
      dosage: "1 tablet",
      intakeTimes: ["08:00", "20:00"],
      mealTiming: "after_meal",
    });

    const doseLog = {
      [makeDoseSlotKey("2026-11-23", "med-cal-1", "08:00")]: "taken",
      [makeDoseSlotKey("2026-11-23", "med-cal-1", "20:00")]: "taken",
      [makeDoseSlotKey("2026-11-24", "med-cal-1", "08:00")]: "missed",
    };

    const matrix = buildWeeklyMedicationMatrix([med], weekDays, doseLog, {});
    expect(matrix[0].doses.map((d) => d.status)).toEqual(["taken", "taken"]);
    expect(matrix[1].doses.map((d) => d.status)).toEqual(["missed", "pending"]);

    const stats = computeWeeklyAdherenceStats(matrix);
    expect(stats).toEqual({
      totalScheduled: 14,
      takenCount: 2,
      missedCount: 1,
      pendingCount: 11,
      loggedCount: 3,
      adherencePercent: 67,
    });
  });
});
