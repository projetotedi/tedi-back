/**
 * Token of the monthly cap of planning hours of a member, in minutes (RF-069, GUS-200): a provider
 * of `hours.module.ts`, not an env, as LESSON_HOURS_INITIAL_STATUS, so a test swaps it and the value
 * changes in one line. An alert only: nothing is blocked and no entry is refused. Null means no cap.
 * The same for every member and every period; editing it (by coordination, per lesson or period) is
 * another card.
 */
export const PLANNING_CAP_MINUTES = "PLANNING_CAP_MINUTES";

/** 20 hours a month, the "de 20h" of the member record in Figma. */
export const DEFAULT_PLANNING_CAP_MINUTES = 1200;

export type PlanningCapMinutes = number | null;
