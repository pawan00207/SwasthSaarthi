export const HEALTH_JOURNAL_STORAGE_KEY = "swasth_health_journal_v1";

export const HEALTH_JOURNAL_CATEGORIES = [
  { id: "symptoms", label: "Symptoms" },
  { id: "doctor_notes", label: "Doctor Notes" },
  { id: "medication", label: "Medication" },
  { id: "vitals_note", label: "Vitals Note" },
];

const ALLOWED_CATEGORY_IDS = new Set(HEALTH_JOURNAL_CATEGORIES.map((c) => c.id));

export function sanitizeHealthJournalEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawNote = typeof raw.note === "string" ? raw.note.replace(/\s+/g, " ").trim() : "";
  if (!rawNote) return null;

  const id = typeof raw.id === "string" && raw.id.trim()
    ? raw.id.trim().slice(0, 80)
    : `hj-${Date.now()}`;
  const category = ALLOWED_CATEGORY_IDS.has(raw.category) ? raw.category : "symptoms";
  const transcriptSource = raw.transcriptSource === "voice" ? "voice" : "typed";
  const recordedAtRaw = typeof raw.recordedAt === "string" ? raw.recordedAt.trim() : "";
  const recordedAtMs = Date.parse(recordedAtRaw);
  const recordedAt = Number.isFinite(recordedAtMs)
    ? new Date(recordedAtMs).toISOString()
    : new Date().toISOString();

  return {
    id,
    category,
    note: rawNote.slice(0, 1000),
    transcriptSource,
    recordedAt,
  };
}

export function sanitizeHealthJournalList(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const out = [];
  for (const item of input) {
    const clean = sanitizeHealthJournalEntry(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  out.sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
  return out.slice(0, 50);
}

export function mergeHealthJournalEntries(existingList, newEntry) {
  const cleanEntry = sanitizeHealthJournalEntry(newEntry);
  const base = sanitizeHealthJournalList(existingList);
  if (!cleanEntry) return base;
  return sanitizeHealthJournalList([cleanEntry, ...base.filter((e) => e.id !== cleanEntry.id)]);
}
