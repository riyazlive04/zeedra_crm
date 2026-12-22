-- T3: fixed values for a broadcast template's own variables. IF NOT EXISTS: production can differ from migration history.
ALTER TABLE "Broadcast" ADD COLUMN IF NOT EXISTS "params" JSONB;
