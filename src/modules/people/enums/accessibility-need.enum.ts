/**
 * Category of what the person needs in class, never a diagnosis (RNF-13). A student has a list of
 * them (`accessibilityNeeds`): an empty list means no need, so there is no "none" category.
 * The order of the declaration is the order in which a list is stored and answered.
 */
export enum AccessibilityNeed {
  VISUAL = "visual",
  HEARING = "hearing",
  MOTOR = "motor",
  COGNITIVE = "cognitive",
  OTHER = "other",
}

/**
 * The schema `AccessibilityNeed` of the contract describes ONE category. Swagger names an enum
 * schema after the description of the first property that uses it, which here is a list with its
 * own rules; every `accessibilityNeeds` property passes this as `enumSchema`, which the later ones
 * merge over it, so the schema keeps this description and the rules of the list stay on the
 * properties.
 */
export const ACCESSIBILITY_NEED_ENUM_SCHEMA = {
  description:
    "One category of accessibility need: what the person needs in class, never a diagnosis (RNF-13).",
};

const DECLARATION_ORDER: readonly AccessibilityNeed[] = Object.values(AccessibilityNeed);

/**
 * The list of categories as it is stored and answered: each category once, in the order of the
 * declaration of the enum. Two lists with the same categories are then equal element by element,
 * whatever the order the client sent.
 */
export function normalizeAccessibilityNeeds(
  needs: readonly AccessibilityNeed[],
): AccessibilityNeed[] {
  return DECLARATION_ORDER.filter((need) => needs.includes(need));
}

/** Whether two normalized lists of categories are the same. */
export function sameAccessibilityNeeds(
  a: readonly AccessibilityNeed[],
  b: readonly AccessibilityNeed[],
): boolean {
  return a.length === b.length && a.every((need, index) => need === b[index]);
}
