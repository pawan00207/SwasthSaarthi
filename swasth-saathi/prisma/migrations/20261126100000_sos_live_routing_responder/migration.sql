-- Additive migration for SOS live GPS accuracy/timestamp, Telegram message linking, route summary, and responder live location tracking
ALTER TABLE "sos_events" ADD COLUMN IF NOT EXISTS "location_accuracy" DOUBLE PRECISION;
ALTER TABLE "sos_events" ADD COLUMN IF NOT EXISTS "location_updated_at" TIMESTAMP(3);
ALTER TABLE "sos_events" ADD COLUMN IF NOT EXISTS "telegram_message_id" TEXT;
ALTER TABLE "sos_events" ADD COLUMN IF NOT EXISTS "telegram_chat_id" TEXT;
ALTER TABLE "sos_events" ADD COLUMN IF NOT EXISTS "route_summary" JSONB;

CREATE TABLE IF NOT EXISTS "sos_responder_locations" (
  "id" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "chat_id" TEXT,
  "responder_label" TEXT NOT NULL DEFAULT 'Responder',
  "latitude" DOUBLE PRECISION NOT NULL,
  "longitude" DOUBLE PRECISION NOT NULL,
  "accuracy" DOUBLE PRECISION,
  "is_live" BOOLEAN NOT NULL DEFAULT true,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_responder_locations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sos_responder_locations_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "sos_events"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "sos_responder_locations_event_id_updated_at_idx" ON "sos_responder_locations" ("event_id", "updated_at");
