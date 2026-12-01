/**
 * Progress of a class (turma) as the lesson plan detail shows it (GUS-175, RF-034): the class that
 * already used the plan is `planned`, `in_progress`, `completed` or `cancelled`.
 *
 * It mirrors `ClassStatus` of `classes`, which the catalog cannot import (a module is a closed box,
 * and the arrow is `classes -> catalog`, docs/ARCHITECTURE.md section 3). The values must stay the
 * same as the ones of `ClassStatus`: whoever reads the classes for the catalog (the reader in
 * `lessons`) converts one into the other with a map that has to name every `ClassStatus`, so a
 * status added there stops the typecheck until it is added here too.
 *
 * It says nothing about archiving, which stays in `archivedAt` (RN-27): an archived class keeps the
 * status it had.
 */
export enum LessonPlanClassStatus {
  PLANNED = "planned",
  IN_PROGRESS = "in_progress",
  COMPLETED = "completed",
  CANCELLED = "cancelled",
}
