/**
 * Checks a form field before it is sent, with the same rules the server applies (shared/validation.ts),
 * so a typo is explained on the spot instead of after a round trip. Each function answers with a
 * translation key (or null when the value is fine); the screen shows `t(key)` under the field.
 * The server still checks everything again: these are for the person's convenience, not for security.
 */
import {
  ageInYears,
  checkPassword,
  isValidDisplayName,
  isValidEmail,
  isValidUsername,
  normalizeDisplayName,
  normalizeEmail,
  normalizePhone,
  normalizeUsername,
  MINIMUM_AGE,
} from "@shared/validation";

export function validateUsername(raw: string): string | null {
  const username = normalizeUsername(raw);
  if (username === "") return "validation.required";
  return isValidUsername(username) ? null : "validation.username";
}

export function validateDisplayName(raw: string): string | null {
  const name = normalizeDisplayName(raw);
  if (name === "") return "validation.required";
  return isValidDisplayName(name) ? null : "validation.displayName";
}

/** Optional unless `required`. */
export function validateEmail(raw: string, required = false): string | null {
  const email = normalizeEmail(raw);
  if (email === "") return required ? "validation.required" : null;
  return isValidEmail(email) ? null : "validation.email";
}

/** Optional: an empty field is fine, a filled one must be a real number. */
export function validatePhone(raw: string): string | null {
  if (raw.trim() === "") return null;
  return normalizePhone(raw) ? null : "errors.PHONE_INVALID";
}

export function validateNewPassword(password: string, context: { username?: string; staff?: boolean } = {}): string | null {
  if (password === "") return "validation.required";
  const problem = checkPassword(password, context);
  return problem ? `errors.${problem}` : null;
}

export function validateConfirmation(password: string, confirmation: string): string | null {
  if (confirmation === "") return "validation.required";
  return password === confirmation ? null : "validation.passwordMismatch";
}

export function validateRequired(raw: string): string | null {
  return raw.trim() === "" ? "validation.required" : null;
}

/** Drops fields without a problem, so `Object.keys(result).length === 0` means "all good". */
export function onlyProblems(checks: Record<string, string | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, problem] of Object.entries(checks)) if (problem) out[field] = problem;
  return out;
}

/**
 * A date of birth as people in India write it ("15-08-1996", "15/08/1996", "15.08.1996") or as the server
 * stores it ("1996-08-15"). Answers YYYY-MM-DD, or null when it is not a real calendar date.
 */
export function normaliseDateOfBirth(raw: string): string | null {
  const text = raw.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (match) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text))) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "Today" on India's calendar, which is the day the server checks the age against. */
export function indiaToday(now = Date.now()): string {
  return new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10);
}

/** Required unless `optional`; must be a real date and at least MINIMUM_AGE (18) years ago (Terms 2.1). */
export function validateDateOfBirth(raw: string, opts: { optional?: boolean; today?: string } = {}): string | null {
  if (raw.trim() === "") return opts.optional ? null : "validation.required";
  const day = normaliseDateOfBirth(raw);
  if (!day) return "validation.dateOfBirth";
  const age = ageInYears(day, opts.today ?? indiaToday());
  if (age === null || age < 0 || age > 100) return "errors.DATE_OF_BIRTH_INVALID";
  return age < MINIMUM_AGE ? "errors.UNDER_18" : null;
}

/** 6 digits, as sent by SMS (spaces are ignored). */
export function validateSmsCode(raw: string): string | null {
  const code = raw.replace(/\s+/g, "");
  if (code === "") return "validation.required";
  return /^\d{6}$/.test(code) ? null : "validation.smsCode";
}

/** Required: a mobile number the server can send a code to. */
export function validateMobile(raw: string): string | null {
  if (raw.trim() === "") return "validation.required";
  return normalizePhone(raw) ? null : "errors.PHONE_INVALID";
}
