-- Rollback for 20261217_gate4_provenance_and_geo_index
DROP INDEX IF EXISTS "Hospital_latitude_longitude_idx";

ALTER TABLE "HospitalSpecialty"
  DROP COLUMN IF EXISTS "provenance",
  DROP COLUMN IF EXISTS "costVerified",
  DROP COLUMN IF EXISTS "scheduleVerified",
  DROP COLUMN IF EXISTS "verifiedAt";

ALTER TABLE "Hospital"
  DROP COLUMN IF EXISTS "dataSource",
  DROP COLUMN IF EXISTS "sourceUpdatedAt",
  DROP COLUMN IF EXISTS "osmType",
  DROP COLUMN IF EXISTS "osmId",
  DROP COLUMN IF EXISTS "ratingSource",
  DROP COLUMN IF EXISTS "emergencyVerified",
  DROP COLUMN IF EXISTS "hoursVerified",
  DROP COLUMN IF EXISTS "emergencyVerifiedAt",
  DROP COLUMN IF EXISTS "hoursVerifiedAt";
