/**
 * Where an hour entry stands in the review by coordination (F7.2).
 *
 * An entry is born `pending`, except lesson hours, born `approved` while LESSON_HOURS_INITIAL_STATUS
 * says so (GUS-168), and only a pending entry can be removed by its person. `approved`, `adjusted`
 * (approved with other minutes, with a justification) and `rejected` (with a reason) are set by the
 * review, which is another card (GUS-164). A reviewed entry is not final: coordination revises its
 * validated minutes (GUS-208), which sends it to `adjusted`, or back to `approved` when they equal
 * the declared ones; a `rejected` entry is reopened that way, and none is revised into `rejected`.
 *
 * The values are stored in the Postgres enum `hour_entries_status_enum`, which the history
 * (`hour_entry_events.from_status` and `to_status`) reuses: a new status needs a migration with
 * `ALTER TYPE hour_entries_status_enum ADD VALUE`.
 */
export enum HourEntryStatus {
  PENDING = "pending",
  APPROVED = "approved",
  ADJUSTED = "adjusted",
  REJECTED = "rejected",
}
