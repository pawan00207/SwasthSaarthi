import directoryDoctors from "../../../features/teleconsult/data/doctors.json";
import { getPrisma } from "../../../lib/prisma";
import { warnThrottled } from "../../../lib/logger";

export async function GET() {
  const prisma = getPrisma();
  if (prisma) {
    try {
      const doctors = await prisma.doctor.findMany({ orderBy: { name: "asc" } });
      if (doctors.length) return Response.json({ doctors, source: "prisma" });
    } catch (error) {
      warnThrottled("doctors:prisma", 300_000, "Could not load Prisma doctor directory", error.name || "database error");
    }
  }
  return Response.json({ doctors: directoryDoctors, source: "nmc-verified-directory" });
}
