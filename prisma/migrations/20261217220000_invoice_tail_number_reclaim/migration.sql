-- Allow one eligible invoice tail number to be reclaimed while keeping
-- permanent reservation history. Claimed numbers stay unique.

DROP INDEX IF EXISTS "DocumentNumberReservation_shop_documentType_documentNumber_key";
DROP INDEX IF EXISTS "DocumentNumberReservation_shop_documentType_seriesKey_sequence_key";

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentNumberReservation_claimed_documentNumber_key"
  ON "DocumentNumberReservation"("shop", "documentType", "documentNumber")
  WHERE "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released');

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentNumberReservation_claimed_sequence_key"
  ON "DocumentNumberReservation"("shop", "documentType", "seriesKey", "sequence")
  WHERE "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released');

CREATE INDEX IF NOT EXISTS "DocumentNumberReservation_shop_documentType_documentNumber_idx"
  ON "DocumentNumberReservation"("shop", "documentType", "documentNumber");

CREATE INDEX IF NOT EXISTS "DocumentNumberReservation_shop_documentType_seriesKey_sequence_idx"
  ON "DocumentNumberReservation"("shop", "documentType", "seriesKey", "sequence");
