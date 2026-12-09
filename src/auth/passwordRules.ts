/** The master password rule (TLP-001). It runs only in the browser: Cognito sees the Auth Hash. */
export interface RuleCheck {
  length: boolean;
  upper: boolean;
  lower: boolean;
  number: boolean;
  allMet: boolean;
}

export const MIN_LENGTH = 12;

export function checkRules(pw: string): RuleCheck {
  const length = [...pw].length >= MIN_LENGTH;
  const upper = /\p{Lu}/u.test(pw);
  const lower = /\p{Ll}/u.test(pw);
  const number = /\p{Nd}/u.test(pw);
  return { length, upper, lower, number, allMet: length && upper && lower && number };
}
