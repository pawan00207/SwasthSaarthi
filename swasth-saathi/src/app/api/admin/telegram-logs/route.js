import { requireUser } from "../../../../lib/api-auth";
import { getRecentTelegramLogs, isTelegramConfigured } from "../../../../lib/telegram";

export const dynamic = "force-dynamic";

const ALLOWED_ADMIN_ROLES = new Set(["hospital_admin", "admin", "super_admin", "emergency_admin"]);

export async function GET(request) {
  const context = await requireUser(request, { allowSupabaseFallback: true });
  if (context.response) return context.response;

  const role = String(context.profile?.role || "").toLowerCase();
  if (!ALLOWED_ADMIN_ROLES.has(role)) {
    return Response.json({ error: "Hospital administrator access required." }, { status: 403 });
  }

  const url = new URL(request.url);
  const filterType = url.searchParams.get("type") || null;

  let dbLogs = [];
  if (context.prisma) {
    try {
      const rows = await context.prisma.messageLog.findMany({
        where: {
          provider: "telegram",
          ...(filterType ? { messageType: filterType } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      });
      dbLogs = rows.map((row) => ({
        id: row.id,
        direction: row.direction,
        provider: row.provider,
        recipientMask: row.recipientMask,
        messageType: row.messageType,
        status: row.status,
        externalId: row.externalId,
        summary: row.messageType === "bed_request_telegram"
          ? "Hospital bed request alert"
          : row.messageType,
        createdAt: row.createdAt.toISOString(),
      }));
    } catch {
      dbLogs = [];
    }
  }

  const memLogs = getRecentTelegramLogs({ messageType: filterType, limit: 25 });
  const merged = [...memLogs];
  for (const row of dbLogs) {
    if (!merged.some((m) => (m.externalId && row.externalId && m.externalId === row.externalId) || m.id === row.id)) {
      merged.push(row);
    }
  }
  merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return Response.json(
    {
      configured: isTelegramConfigured(),
      logs: merged.slice(0, 25),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
