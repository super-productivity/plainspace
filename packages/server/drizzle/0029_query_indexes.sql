-- Indexes for lookups the app actually issues (previously full scans):
-- checklist lists by panel (project load, panel delete), items by assignee
-- (integration polls across Spaces), activity by target (item-delete scrub).
-- idx_lists_project already exists (0000) and is now declared in schema.ts;
-- idx_scratchpads_project (0001) duplicates idx_scratchpads_project_unique.
CREATE INDEX "idx_lists_panel" ON "lists" USING btree ("panel_id") WHERE "panel_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_items_assigned_to" ON "items" USING btree ("assigned_to") WHERE assigned_to IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_activity_target" ON "activity" USING btree ("target_id");--> statement-breakpoint
DROP INDEX IF EXISTS "idx_scratchpads_project";
