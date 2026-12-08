-- Index the remaining member FKs so deleting a member (ON DELETE SET NULL /
-- CASCADE) doesn't seq-scan each referencing table. Nullable columns get
-- partial indexes. poll_votes / timeslot_responses' unique indexes lead with
-- panel_id, so they can't serve a member_id lookup.
CREATE INDEX "idx_activity_member" ON "activity" USING btree ("member_id") WHERE member_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_items_checked_by" ON "items" USING btree ("checked_by") WHERE checked_by IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_items_created_by" ON "items" USING btree ("created_by") WHERE created_by IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_poll_votes_member" ON "poll_votes" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "idx_timeslot_responses_member" ON "timeslot_responses" USING btree ("member_id");
