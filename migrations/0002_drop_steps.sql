-- Remove the milestone steps / checklist feature (single-layer D-Day model).
-- Deploy the Worker that no longer reads milestone_steps BEFORE applying this migration.
-- The milestones table (including its legacy `mode` column) is intentionally left untouched.
DROP INDEX IF EXISTS idx_steps_milestone;
DROP TABLE IF EXISTS milestone_steps;
