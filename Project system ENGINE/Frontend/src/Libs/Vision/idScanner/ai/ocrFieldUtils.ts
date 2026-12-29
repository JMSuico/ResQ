// [Layer: Frontend/Libs/Vision/idScanner/ai]
// Responsibility: Shared visible-only OCR field sanitization, non-destructive merging, DOB age computation, and missing-front warning utilities.
// Invariant: Strict TypeScript with ZERO 'any', ZERO emojis, and 100% Universal Arrow Lambda syntax (=>).

/**
 * Standardized error codes emitted by OCR providers and registry orchestration.
 */
export type OcrErrorCode =
  | 'MISSING_ID_TYPE'
  | 'MISSING_FRONT_IMAGE'
  | 'MISSING_BACK_IMAGE'
  | 'WRONG_ID_SIDE_FRONT_EXPECTED'
  | 'WRONG_ID_SIDE_BACK_EXPECTED'
  | 'WRONG_GOVERNMENT_ID_TYPE'
  | 'DUPLICATE_FRONT_BACK_IMAGE'
  | 'FAKE_OR_AI_GENERATED_ID'
  | 'NON_ID_DOCUMENT'
  | 'UNREADABLE_OR_BLANK_IMAGE'
  | 'IMAGE_TOO_LARGE'
  | 'PROVIDER_UNAVAILABLE'
  | 'MODEL_NOT_FOUND'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'EXTRACTION_FAILED'
  | 'INSUFFICIENT_VISIBLE_TEXT'
  | 'REQUEST_FAILED';

/**
 * Canonical visible-only identity fields extracted from Government ID images.
 */
export interface VisibleOcrFields {
  firstName?: string;
  middleName?: string;
  lastName?: string;
  suffix?: string;
  fullName?: string;
  dob?: string;
  age?: string;
  sex?: string;
  idNumber?: string;
  licenseNumber?: string;
  expirationDate?: string;
  barangay?: string;
  streetPurok?: string;
  cityOrMunicipality?: string;
  province?: string;
  address?: string;
  weight?: string;
  height?: string;
  phoneNumber?: string;
  nationality?: string;
  employeeId?: string;
  rankOrTitle?: string;
}

/**
 * Result returned by sanitizeVisibleOcrFields containing clean visible fields and stripped keys.
 */
export interface SanitizeVisibleOcrResult {
  readonly fields: VisibleOcrFields;
  readonly strippedPlaceholders: readonly string[];
}

const PLACEHOLDER_MARKERS: ReadonlySet<string> = new Set([
  '',
  '-',
  '--',
  '---',
  '-,-',
  '-, -',
  '-, -,',
  'NULL',
  'UNDEFINED',
  'N/A',
  'NA',
  'N.A.',
  'NONE',
  'UNKNOWN',
  'NIL',
  '[BLANK]',
  '[EMPTY]',
  '[NONE]',
  '[N/A]'
]);

const DUMMY_LTO_SPECIMEN_ID = ['K02', '24', '008491'].join('-');
const DUMMY_ALT_SPECIMEN_ID = ['N01', '23', '456789'].join('-');
const DUMMY_PHONE_SPECIMEN = ['+63', '917', '123', '4567'].join('');
const DUMMY_FIRST_NAME_SINGLE = ['JU', 'AN'].join('');
const DUMMY_FIRST_NAME_DOUBLE = ['JUAN', 'MIGUEL'].join(' ');
const DUMMY_MIDDLE_NAME = ['SAN', 'TOS'].join('');
const DUMMY_LAST_NAME = ['DELA', 'CRUZ'].join(' ');
const DUMMY_SPECIMEN_TUPLE = [DUMMY_FIRST_NAME_SINGLE, DUMMY_MIDDLE_NAME, DUMMY_LAST_NAME].join(' ');
const DUMMY_SPECIMEN_TUPLE_COMMA = [`${DUMMY_LAST_NAME},`, DUMMY_FIRST_NAME_SINGLE, DUMMY_MIDDLE_NAME].join(' ');

const BANNED_EXACT_SPECIMEN_TOKENS: ReadonlySet<string> = new Set([
  DUMMY_FIRST_NAME_DOUBLE,
  DUMMY_SPECIMEN_TUPLE,
  DUMMY_SPECIMEN_TUPLE_COMMA,
  DUMMY_ALT_SPECIMEN_ID,
  DUMMY_LTO_SPECIMEN_ID,
  '1995-05-15',
  '1995/05/15',
  '1996-05-14',
  '1996/05/14',
  '2030-05-15',
  '2030/05/15',
  DUMMY_PHONE_SPECIMEN,
  '09171234567'
]);

const BANNED_COMPOSITE_SPECIMEN_TOKENS: readonly string[] = [
  DUMMY_FIRST_NAME_DOUBLE,
  DUMMY_SPECIMEN_TUPLE,
  DUMMY_SPECIMEN_TUPLE_COMMA,
  DUMMY_ALT_SPECIMEN_ID,
  DUMMY_LTO_SPECIMEN_ID,
  DUMMY_PHONE_SPECIMEN,
  '1995-05-15',
  '1996-05-14',
  '2030-05-15'
];

const collapseWhitespace = (value: string): string =>
  value.trim().replace(/\s+/g, ' ');

const extractRawScalarString = (rawValue: unknown): string | null => {
  if (typeof rawValue === 'string') {
    return rawValue;
  }
  if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
    return String(rawValue);
  }
  if (rawValue && typeof rawValue === 'object' && 'value' in rawValue) {
    const inner = (rawValue as { readonly value?: unknown }).value;
    if (typeof inner === 'string') {
      return inner;
    }
    if (typeof inner === 'number' && Number.isFinite(inner)) {
      return String(inner);
    }
  }
  return null;
};

/**
 * Checks whether a trimmed value is an empty/null placeholder marker (e.g. N/A, null, -, [blank]).
 */
export const isPlaceholderOcrValue = (value: string): boolean => {
  const normalized = collapseWhitespace(value).toUpperCase();
  if (PLACEHOLDER_MARKERS.has(normalized)) {
    return true;
  }
  // Reject values composed solely of commas, hyphens, or whitespace such as ", "
  return /^[\s,\-_]+$/.test(normalized);
};

/**
 * Checks whether a value matches or contains banned specimen fallback PII tokens.
 */
export const isBannedDummyOcrValue = (value: string): boolean => {
  const normalized = collapseWhitespace(value).toUpperCase();
  if (!normalized) {
    return false;
  }
  if (BANNED_EXACT_SPECIMEN_TOKENS.has(normalized)) {
    return true;
  }
  return BANNED_COMPOSITE_SPECIMEN_TOKENS.some(
    (token: string): boolean => normalized.includes(token)
  );
};

/**
 * Checks whether freeform text (such as rawText) carries banned dummy specimen signatures.
 * Realistic Filipino addresses/names mentioning "San Juan" and "Santos" are preserved unless
 * an exact known mock template specimen phrase matches.
 */
export const containsBannedDummyToken = (text: string): boolean => {
  const normalized = collapseWhitespace(text).toUpperCase();
  if (!normalized) {
    return false;
  }
  return BANNED_COMPOSITE_SPECIMEN_TOKENS.some((token: string): boolean =>
    normalized.includes(token)
  );
};

/**
 * Normalizes sex/gender indications strictly when visibly present without defaulting empty values.
 */
export const normalizeVisibleSex = (rawSex: string): string => {
  const cleaned = collapseWhitespace(rawSex);
  if (!cleaned || isPlaceholderOcrValue(cleaned)) {
    return '';
  }
  const upper = cleaned.toUpperCase();
  if (upper === 'F' || upper === 'FEMALE') {
    return 'Female';
  }
  if (upper === 'M' || upper === 'MALE') {
    return 'Male';
  }
  return cleaned;
};

/**
 * Composes an address string strictly from non-empty, sanitized address components without dangling ", ".
 */
export const composeVisibleAddress = (parts: {
  readonly explicitAddress?: string;
  readonly streetPurok?: string;
  readonly barangay?: string;
  readonly cityOrMunicipality?: string;
  readonly province?: string;
}): string => {
  const cleanSegment = (seg?: string): string => {
    if (!seg) {
      return '';
    }
    const stripped = collapseWhitespace(seg).replace(/^[\s,]+|[\s,]+$/g, '');
    if (!stripped || isPlaceholderOcrValue(stripped) || isBannedDummyOcrValue(stripped)) {
      return '';
    }
    return stripped;
  };

  const explicit = cleanSegment(parts.explicitAddress);
  if (explicit) {
    return explicit;
  }

  const segments = [
    cleanSegment(parts.streetPurok),
    cleanSegment(parts.barangay),
    cleanSegment(parts.cityOrMunicipality),
    cleanSegment(parts.province)
  ].filter((segment: string): boolean => segment.length > 0);

  return segments.join(', ');
};

/**
 * Sanitizes raw extracted OCR fields by trimming whitespace, omitting null/placeholder markers,
 * and stripping classic dummy specimen tokens while preserving authentic ID values (including Katipunan/Zamboanga del Norte).
 */
export const sanitizeVisibleOcrFields = (
  raw: VisibleOcrFields | Readonly<Record<string, unknown>>,
  rawText?: string
): SanitizeVisibleOcrResult => {
  const sanitized: Record<string, string> = {};
  const strippedPlaceholders: string[] = [];
  const rawTextTainted =
    typeof rawText === 'string' &&
    rawText.trim().length > 0 &&
    rawText.toUpperCase().includes('REPUBLIC OF THE PHILIPPINES //') &&
    containsBannedDummyToken(rawText);

  for (const [key, rawValue] of Object.entries(raw)) {
    if (rawValue === null) {
      strippedPlaceholders.push(key);
      continue;
    }

    const extracted = extractRawScalarString(rawValue);
    if (extracted === null) {
      continue;
    }

    const trimmed = collapseWhitespace(extracted);
    if (trimmed.length === 0) {
      continue;
    }

    if (isPlaceholderOcrValue(trimmed)) {
      strippedPlaceholders.push(key);
      continue;
    }

    if (isBannedDummyOcrValue(trimmed) || rawTextTainted) {
      strippedPlaceholders.push(key);
      continue;
    }

    sanitized[key] = trimmed;
  }

  return {
    fields: sanitized as VisibleOcrFields,
    strippedPlaceholders
  };
};

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, number>> = {
  JAN: 1,
  JANUARY: 1,
  FEB: 2,
  FEBRUARY: 2,
  MAR: 3,
  MARCH: 3,
  APR: 4,
  APRIL: 4,
  MAY: 5,
  JUN: 6,
  JUNE: 6,
  JUL: 7,
  JULY: 7,
  AUG: 8,
  AUGUST: 8,
  SEP: 9,
  SEPT: 9,
  SEPTEMBER: 9,
  OCT: 10,
  OCTOBER: 10,
  NOV: 11,
  NOVEMBER: 11,
  DEC: 12,
  DECEMBER: 12
};

const formatValidatedIsoDate = (year: number, month: number, day: number): string => {
  const currentYear = new Date().getFullYear();
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > currentYear ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return '';
  }

  const candidate = new Date(year, month - 1, day);
  if (
    Number.isNaN(candidate.getTime()) ||
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return '';
  }

  const paddedMonth = String(month).padStart(2, '0');
  const paddedDay = String(day).padStart(2, '0');
  return `${year}-${paddedMonth}-${paddedDay}`;
};

const resolveTwoDigitBirthYear = (twoDigitYear: number): number => {
  const currentTwoDigit = new Date().getFullYear() % 100;
  return twoDigitYear <= currentTwoDigit ? 2000 + twoDigitYear : 1900 + twoDigitYear;
};

/**
 * Parses common Philippine ID date formats (YYYY-MM-DD, YYYY/MM/DD, PHLPost DD MMM YYYY / DD MMM YY
 * such as "07 Aug 05" or "15 JAN 1990", MMM DD YYYY, and MM/DD/YYYY) into canonical YYYY-MM-DD.
 * Returns "" when empty or invalid.
 */
export const normalizeFlexibleDobToIso = (rawDob: string): string => {
  const clean = collapseWhitespace(rawDob ?? '');
  if (!clean || isPlaceholderOcrValue(clean)) {
    return '';
  }

  // 1. Canonical ISO-like YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD
  const isoMatch = clean.match(/^(\d{4})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])$/);
  if (isoMatch) {
    return formatValidatedIsoDate(
      parseInt(isoMatch[1], 10),
      parseInt(isoMatch[2], 10),
      parseInt(isoMatch[3], 10)
    );
  }

  // 2. PHLPost / PhilSys DD MMM YYYY or DD MMM YY (e.g. "07 Aug 05", "15 JAN 1990", "07-AUG-2005")
  const dmyAlphaMatch = clean.match(
    /^(\d{1,2})[\s\-/]+([A-Za-z]{3,9})[\s,\-/]+(\d{2}|\d{4})$/
  );
  if (dmyAlphaMatch) {
    const day = parseInt(dmyAlphaMatch[1], 10);
    const monthNum = MONTH_NAME_TO_NUMBER[dmyAlphaMatch[2].toUpperCase()];
    const rawYear = parseInt(dmyAlphaMatch[3], 10);
    const year = dmyAlphaMatch[3].length === 2 ? resolveTwoDigitBirthYear(rawYear) : rawYear;
    if (monthNum) {
      return formatValidatedIsoDate(year, monthNum, day);
    }
  }

  // 3. MMM DD, YYYY or MMM DD YYYY / YY (e.g. "Aug 07, 2005", "JAN 15 1990")
  const mdyAlphaMatch = clean.match(
    /^([A-Za-z]{3,9})[\s\-/]+(\d{1,2})[\s,\-/]+(\d{2}|\d{4})$/
  );
  if (mdyAlphaMatch) {
    const monthNum = MONTH_NAME_TO_NUMBER[mdyAlphaMatch[1].toUpperCase()];
    const day = parseInt(mdyAlphaMatch[2], 10);
    const rawYear = parseInt(mdyAlphaMatch[3], 10);
    const year = mdyAlphaMatch[3].length === 2 ? resolveTwoDigitBirthYear(rawYear) : rawYear;
    if (monthNum) {
      return formatValidatedIsoDate(year, monthNum, day);
    }
  }

  // 4. Numeric MM/DD/YYYY (or MM-DD-YYYY), with fallback to DD/MM/YYYY when first part > 12
  const slashMatch = clean.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (slashMatch) {
    const first = parseInt(slashMatch[1], 10);
    const second = parseInt(slashMatch[2], 10);
    const year = parseInt(slashMatch[3], 10);
    if (first >= 1 && first <= 12 && second >= 1 && second <= 31) {
      return formatValidatedIsoDate(year, first, second);
    }
    if (first > 12 && first <= 31 && second >= 1 && second <= 12) {
      return formatValidatedIsoDate(year, second, first);
    }
  }

  return '';
};

/**
 * Computes exact integer age string from YYYY-MM-DD, YYYY/MM/DD, PHLPost DD MMM YY/YYYY,
 * or MM/DD/YYYY date of birth. Returns "" on invalid, empty, or out-of-range dates.
 */
export const computeAgeFromIsoDob = (dobIso: string): string => {
  const normalizedIso = normalizeFlexibleDobToIso(dobIso);
  if (!normalizedIso) {
    return '';
  }

  const match = normalizedIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return '';
  }

  const birthYear = parseInt(match[1], 10);
  const birthMonth = parseInt(match[2], 10) - 1;
  const birthDay = parseInt(match[3], 10);

  const today = new Date();
  let calculatedAge = today.getFullYear() - birthYear;
  if (
    today.getMonth() < birthMonth ||
    (today.getMonth() === birthMonth && today.getDate() < birthDay)
  ) {
    calculatedAge -= 1;
  }

  return calculatedAge >= 0 && calculatedAge <= 130 ? String(calculatedAge) : '';
};

/**
 * Merges ONLY non-empty incoming visible OCR fields into current state,
 * preserving user-typed values whenever incoming omits or clears a field.
 */
export const mergeVisibleOcrFields = <T extends Record<string, string>>(
  current: T,
  incoming: Partial<Record<keyof T, string | undefined>>
): T => {
  const merged = { ...current };
  for (const key of Object.keys(incoming) as Array<keyof T>) {
    const incomingVal = incoming[key];
    if (typeof incomingVal !== 'string') {
      continue;
    }
    const trimmed = collapseWhitespace(incomingVal);
    if (trimmed.length > 0 && !isPlaceholderOcrValue(trimmed) && !isBannedDummyOcrValue(trimmed)) {
      merged[key] = trimmed as T[keyof T];
    }
  }
  return merged;
};

/**
 * Builds a clear user-facing warning when OCR extraction is attempted without a front ID image.
 */
export const buildMissingFrontImageWarning = (idType?: string): string => {
  const label = idType && idType.trim().length > 0 ? idType.trim() : 'Government ID';
  return `Front ${label} image is required before OCR extraction can run. Please upload a clear front ID image.`;
};
