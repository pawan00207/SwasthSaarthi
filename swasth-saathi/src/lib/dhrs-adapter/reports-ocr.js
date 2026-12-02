import { ensureSupabaseBrowser } from "../supabase/browser";

/**
 * @param {File} file
 * @returns {Promise<{extractedText:string, confidence:number}>}
 */
export async function uploadReportToOcr(file) {
  const form = new FormData();
  form.append("report", file);

  const headers = {};
  try {
    const supabase = await ensureSupabaseBrowser();
    const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
    if (data?.session?.access_token) {
      headers.Authorization = `Bearer ${data.session.access_token}`;
    }
  } catch {
    // Allow pre-login device report OCR when session is unavailable
  }

  const response = await fetch("/api/dhrs/reports/ocr", {
    method: "POST",
    headers,
    body: form,
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || "OCR unavailable");
  }
  return data;
}
