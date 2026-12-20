-- Stage C1 Additive Migration: Authoritative Source Links, Field-Level Evidence & Review Queue
-- SAFETY: Strictly additive. ZERO deletes, ZERO overwrites of existing Hospital IDs or user data.
-- DO NOT RUN ON PRODUCTION UNTIL C1 VALIDATION REPORT IS APPROVED.

CREATE TABLE IF NOT EXISTS "HospitalSourceLink" (
  "id" TEXT NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "externalSourceId" TEXT NOT NULL,
  "osmType" TEXT,
  "matchStatus" TEXT NOT NULL DEFAULT 'CONFIDENT_UNIQUE',
  "matchDistanceMeters" DOUBLE PRECISION,
  "sourceLicense" TEXT NOT NULL DEFAULT 'ODbL-1.0',
  "rawTags" JSONB,
  "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "enrichmentBatchId" TEXT,
  CONSTRAINT "HospitalSourceLink_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HospitalSourceLink_hospitalId_fkey"
    FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalSourceLink_source_externalSourceId_key"
  ON "HospitalSourceLink" ("source", "externalSourceId");
CREATE INDEX IF NOT EXISTS "HospitalSourceLink_hospitalId_idx"
  ON "HospitalSourceLink" ("hospitalId");
CREATE INDEX IF NOT EXISTS "HospitalSourceLink_enrichmentBatchId_idx"
  ON "HospitalSourceLink" ("enrichmentBatchId");

CREATE TABLE IF NOT EXISTS "HospitalFieldEvidence" (
  "id" TEXT NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "fieldName" TEXT NOT NULL,
  "fieldValue" TEXT,
  "previousValue" TEXT,
  "source" TEXT NOT NULL,
  "trustLevel" TEXT NOT NULL, -- VERIFIED | EXISTING_NON_GENERIC | SOURCE_REPORTED_OSM | INFERRED | UNKNOWN
  "status" TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | CONFLICT | SUPERSEDED
  "enrichmentBatchId" TEXT,
  "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HospitalFieldEvidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HospitalFieldEvidence_hospitalId_fkey"
    FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "HospitalFieldEvidence_hospitalId_fieldName_idx"
  ON "HospitalFieldEvidence" ("hospitalId", "fieldName");
CREATE INDEX IF NOT EXISTS "HospitalFieldEvidence_enrichmentBatchId_idx"
  ON "HospitalFieldEvidence" ("enrichmentBatchId");

CREATE TABLE IF NOT EXISTS "HospitalReviewQueue" (
  "id" TEXT NOT NULL,
  "hospitalId" TEXT,
  "sourceKey" TEXT,
  "queueType" TEXT NOT NULL, -- C1_DUPLICATE_OSM | C1_FIELD_CONFLICT | C2_EVAL_REVIEW | C3_AMBIGUOUS_CANDIDATE | USER_REPORT
  "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN', -- OPEN | RESOLVED | DISMISSED
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "HospitalReviewQueue_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HospitalReviewQueue_queueType_status_idx"
  ON "HospitalReviewQueue" ("queueType", "status");
CREATE INDEX IF NOT EXISTS "HospitalReviewQueue_sourceKey_idx"
  ON "HospitalReviewQueue" ("sourceKey");
