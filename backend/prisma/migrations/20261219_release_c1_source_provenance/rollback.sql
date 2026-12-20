-- Rollback for Stage C1 Additive Migration (20261219_release_c1_source_provenance)
-- Reverses C1 metadata enrichment without touching Hospital IDs, user data, or Release A/B columns.
DROP TABLE IF EXISTS "HospitalFieldEvidence";
DROP TABLE IF EXISTS "HospitalSourceLink";
DROP TABLE IF EXISTS "HospitalReviewQueue";
