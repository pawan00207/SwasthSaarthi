import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function readLocalEnvOverrides() {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return {};
  try {
    const envPath = path.join(process.cwd(), ".env.local");
    if (!existsSync(envPath)) return {};
    const out = {};
    for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (key === "GEMINI_API_KEY" || key === "GOOGLE_GEMINI_API_KEY" || key === "GEMINI_MODEL") {
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (val) out[key] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getGeminiKeys() {
  const local = readLocalEnvOverrides();
  const keys = [
    local.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_GEMINI_API_KEY,
    local.GOOGLE_GEMINI_API_KEY,
  ]
    .map((k) => (k || "").trim())
    .filter(Boolean);
  return [...new Set(keys)];
}

export function getGeminiCandidateModels(defaultModel = "gemini-4-hydrogen") {
  const local = readLocalEnvOverrides();
  const explicit = (local.GEMINI_MODEL || process.env.GEMINI_MODEL || "").trim();
  if (explicit && !process.env.VITEST && process.env.NODE_ENV !== "test") {
    return [...new Set([explicit, "gemini-3.1-flash-lite"])];
  }
  const primary = explicit || defaultModel;
  return [...new Set([primary, defaultModel, "gemini-3.1-flash-lite"])];
}
