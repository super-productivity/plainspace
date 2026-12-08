-- items.updated_at: stamp with the statement's wall clock instead of now().
--
-- now() is the *transaction start* time, so a transaction that starts before an
-- integration poll but commits after it got a stamp below the poller's
-- high-water mark and was never returned by `?updatedSince=`. clock_timestamp()
-- narrows that window to the gap between the write and its commit. The trigger
-- now also fires on INSERT so new rows get the same stamp instead of the column
-- default (now()). Fully closing the window needs a commit-ordered cursor; see
-- issue #66.
CREATE OR REPLACE FUNCTION "set_items_updated_at"() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER "trg_items_updated_at" ON "items";--> statement-breakpoint
CREATE TRIGGER "trg_items_updated_at" BEFORE INSERT OR UPDATE ON "items" FOR EACH ROW EXECUTE FUNCTION "set_items_updated_at"();
