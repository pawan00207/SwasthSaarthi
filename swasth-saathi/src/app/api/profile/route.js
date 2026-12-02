import { requireUser } from "../../../lib/api-auth";
import { normalizeLanguage } from "../../../lib/i18n";
import {
  mergeHealthJournalEntries,
  sanitizeHealthJournalList,
} from "../../../lib/health-journal";
import {
  mergeMedicationReminders,
  sanitizeDoseStatusMap,
  sanitizeMedicationReminderList,
} from "../../../lib/medication-reminders";
import { sanitizeEmergencyHealthSummary } from "../../../lib/emergency-qr";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const context = await requireUser(request, { allowSupabaseFallback: true });
  if (context.response) return context.response;
  const { profile, user } = context;
  const prefs = user?.user_metadata?.patient_preferences || {};

  return Response.json({
    profile: {
      userId: profile.userId,
      displayName: profile.displayName,
      role: profile.role,
      hospitalId: profile.hospitalId,
      emergencyContact: profile.emergencyContact || "",
      preferredLanguage: profile.preferredLanguage || prefs.preferredLanguage || "en",
      savedHospitals: Array.isArray(prefs.savedHospitals) ? prefs.savedHospitals : [],
      preferredCity: typeof prefs.preferredCity === "string" ? prefs.preferredCity : "",
      healthJournal: sanitizeHealthJournalList(prefs.healthJournal),
      medicationReminders: sanitizeMedicationReminderList(prefs.medicationReminders),
      medicationDoseLog: sanitizeDoseStatusMap(prefs.medicationDoseLog),
      emergencyAbhaSummary: prefs.emergencyAbhaSummary
        ? sanitizeEmergencyHealthSummary(prefs.emergencyAbhaSummary)
        : null,
    },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request) {
  const context = await requireUser(request, { allowSupabaseFallback: true });
  if (context.response) return context.response;
  const body = await request.json().catch(() => ({}));
  const data = {};
  if (body.emergencyContact !== undefined) {
    if (typeof body.emergencyContact !== "string" || body.emergencyContact.length > 80) {
      return Response.json({ error: "Emergency contact must be a text value of 80 characters or fewer." }, { status: 400 });
    }
    data.emergencyContact = body.emergencyContact.trim() || null;
  }
  if (body.preferredLanguage !== undefined) {
    if (typeof body.preferredLanguage !== "string") {
      return Response.json({ error: "Preferred language must be a valid language code." }, { status: 400 });
    }
    data.preferredLanguage = normalizeLanguage(body.preferredLanguage);
  }

  const existingPrefs = context.user?.user_metadata?.patient_preferences || {};
  let nextJournal = null;
  if (body.appendJournalEntry !== undefined) {
    nextJournal = mergeHealthJournalEntries(existingPrefs.healthJournal, body.appendJournalEntry);
  } else if (typeof body.deleteJournalEntryId === "string" && body.deleteJournalEntryId.trim()) {
    const targetId = body.deleteJournalEntryId.trim();
    nextJournal = sanitizeHealthJournalList(existingPrefs.healthJournal).filter((e) => e.id !== targetId);
  } else if (body.healthJournal !== undefined) {
    nextJournal = sanitizeHealthJournalList(body.healthJournal);
  }

  let nextMedications = null;
  if (body.appendMedicationReminder !== undefined) {
    nextMedications = mergeMedicationReminders(existingPrefs.medicationReminders, body.appendMedicationReminder);
  } else if (typeof body.deleteMedicationReminderId === "string" && body.deleteMedicationReminderId.trim()) {
    const targetId = body.deleteMedicationReminderId.trim();
    nextMedications = sanitizeMedicationReminderList(existingPrefs.medicationReminders).filter((m) => m.id !== targetId);
  } else if (body.medicationReminders !== undefined) {
    nextMedications = sanitizeMedicationReminderList(body.medicationReminders);
  }

  let nextDoseLog = null;
  if (body.medicationDoseLog && typeof body.medicationDoseLog === "object") {
    nextDoseLog = sanitizeDoseStatusMap(body.medicationDoseLog);
  }

  let nextEmergencySummary = null;
  if (body.emergencyAbhaSummary && typeof body.emergencyAbhaSummary === "object") {
    nextEmergencySummary = sanitizeEmergencyHealthSummary(body.emergencyAbhaSummary);
  }

  if (
    Object.keys(data).length === 0 &&
    nextJournal === null &&
    nextMedications === null &&
    nextDoseLog === null &&
    nextEmergencySummary === null
  ) {
    return Response.json({ error: "No valid profile fields provided." }, { status: 400 });
  }

  let updated = {
    emergencyContact: data.emergencyContact ?? context.profile.emergencyContact ?? null,
    preferredLanguage: data.preferredLanguage ?? context.profile.preferredLanguage ?? "en",
    healthJournal: nextJournal ?? sanitizeHealthJournalList(existingPrefs.healthJournal),
    medicationReminders: nextMedications ?? sanitizeMedicationReminderList(existingPrefs.medicationReminders),
    medicationDoseLog: nextDoseLog ?? sanitizeDoseStatusMap(existingPrefs.medicationDoseLog),
    emergencyAbhaSummary:
      nextEmergencySummary ??
      (existingPrefs.emergencyAbhaSummary
        ? sanitizeEmergencyHealthSummary(existingPrefs.emergencyAbhaSummary)
        : null),
  };

  if (
    (nextJournal !== null ||
      nextMedications !== null ||
      nextDoseLog !== null ||
      nextEmergencySummary !== null) &&
    context.supabase?.auth?.admin
  ) {
    const { error } = await context.supabase.auth.admin.updateUserById(context.user.id, {
      user_metadata: {
        ...(context.user.user_metadata || {}),
        patient_preferences: {
          ...existingPrefs,
          ...(nextJournal !== null ? { healthJournal: nextJournal } : {}),
          ...(nextMedications !== null ? { medicationReminders: nextMedications } : {}),
          ...(nextDoseLog !== null ? { medicationDoseLog: nextDoseLog } : {}),
          ...(nextEmergencySummary !== null ? { emergencyAbhaSummary: nextEmergencySummary } : {}),
          updatedAt: new Date().toISOString(),
        },
      },
    });
    if (error) {
      return Response.json({ error: "Could not save profile health preferences." }, { status: 502 });
    }
  }

  if (Object.keys(data).length > 0 && context.prisma) {
    try {
      const profile = await context.prisma.profile.update({
        where: { userId: context.user.id },
        data,
      });
      updated = {
        ...updated,
        emergencyContact: profile.emergencyContact,
        preferredLanguage: profile.preferredLanguage,
      };
    } catch {
      // Fall back to Supabase REST update
    }
  }

  if (Object.keys(data).length > 0 && context.supabase) {
    await context.supabase
      .from("profiles")
      .upsert({
        id: context.user.id,
        display_name: context.profile.displayName || "",
        emergency_contact: updated.emergencyContact,
      }, { onConflict: "id" })
      .catch(() => {});
  }

  return Response.json(updated);
}
