// [Layer: Libs/Map]
// Responsibility: Official Google Open Location Code (Plus Codes) encoder, decoder, shortener,
// recovery, and coordinate verification engine (~2.8m x 3.5m 11-character grid precision).
// Universal arrow lambdas (=>). ZERO 'any', ZERO emojis.

export interface PlusCodeArea {
  southLatitude: number;
  westLongitude: number;
  northLatitude: number;
  eastLongitude: number;
  centerLatitude: number;
  centerLongitude: number;
  codeLength: number;
}

export const OLC_CODE_ALPHABET = '23456789CFGHJMPQRVWX';
const SEPARATOR = '+';
const SEPARATOR_POSITION = 8;
const PADDING_CHARACTER = '0';
const ENCODING_BASE = 20;
const LATITUDE_MAX = 90;
const LONGITUDE_MAX = 180;
const MIN_DIGIT_COUNT = 2;
const PAIR_CODE_LENGTH = 10;
const MAX_DIGIT_COUNT = 15;
const PAIR_FIRST_PLACE_VALUE = ENCODING_BASE ** (PAIR_CODE_LENGTH / 2 - 1);
const PAIR_PRECISION = ENCODING_BASE ** 3;
const GRID_CODE_LENGTH = MAX_DIGIT_COUNT - PAIR_CODE_LENGTH;
const GRID_ROWS = 5;
const GRID_COLUMNS = 4;
const GRID_LAT_FIRST_PLACE_VALUE = GRID_ROWS ** (GRID_CODE_LENGTH - 1);
const GRID_LNG_FIRST_PLACE_VALUE = GRID_COLUMNS ** (GRID_CODE_LENGTH - 1);
const FINAL_LAT_PRECISION = PAIR_PRECISION * GRID_ROWS ** GRID_CODE_LENGTH;
const FINAL_LNG_PRECISION = PAIR_PRECISION * GRID_COLUMNS ** GRID_CODE_LENGTH;

const KATIPUNAN_REF_LAT = 8.5147;
const KATIPUNAN_REF_LNG = 123.2842;
const SHORTEN_MAX_DEGREE_DELTA = 0.3;
const COORD_BOUNDS_EPSILON = 1e-5;

const LEADING_PLUS_CODE_REGEX =
  /^(?:[23456789CFGHJMPQRVWX]{8}|[23456789CFGHJMPQRVWX]{6}|[23456789CFGHJMPQRVWX]{4}|[23456789CFGHJMPQRVWX]{2})\+[23456789CFGHJMPQRVWX]{2,5}(?=$|[\s,])/;

export const clipLatitude = (lat: number): number =>
  Math.min(LATITUDE_MAX, Math.max(-LATITUDE_MAX, lat));

export const normalizeLongitude = (lng: number): number => {
  let normalized = lng;
  while (normalized < -LONGITUDE_MAX) {
    normalized += 360;
  }
  while (normalized >= LONGITUDE_MAX) {
    normalized -= 360;
  }
  return normalized;
};

const computeLatitudePrecision = (codeLength: number): number => {
  if (codeLength <= PAIR_CODE_LENGTH) {
    return ENCODING_BASE ** Math.floor(codeLength / -2 + 2);
  }
  return ENCODING_BASE ** -3 / GRID_ROWS ** (codeLength - PAIR_CODE_LENGTH);
};

const normalizeCodeLength = (codeLength: number): number => {
  if (!Number.isFinite(codeLength)) return 11;
  let length = Math.floor(codeLength);
  if (length < MIN_DIGIT_COUNT) return MIN_DIGIT_COUNT;
  if (length > MAX_DIGIT_COUNT) return MAX_DIGIT_COUNT;
  if (length < PAIR_CODE_LENGTH && length % 2 === 1) {
    length += 1;
  }
  return length;
};

const isValidAlphabetSequence = (sequence: string): boolean => {
  for (let i = 0; i < sequence.length; i += 1) {
    if (OLC_CODE_ALPHABET.indexOf(sequence.charAt(i)) === -1) {
      return false;
    }
  }
  return true;
};

const isValidFullPlusCode = (code: string): boolean => {
  if (!code || code.length < SEPARATOR_POSITION + 1 || code.length > MAX_DIGIT_COUNT + 1) {
    return false;
  }
  const sepIndex = code.indexOf(SEPARATOR);
  if (sepIndex !== SEPARATOR_POSITION || code.lastIndexOf(SEPARATOR) !== sepIndex) {
    return false;
  }
  // Single character after '+' is invalid in OLC
  if (code.length === SEPARATOR_POSITION + 2) {
    return false;
  }

  const prefix = code.slice(0, SEPARATOR_POSITION);
  const suffix = code.slice(SEPARATOR_POSITION + 1);
  const padIndex = prefix.indexOf(PADDING_CHARACTER);

  if (padIndex !== -1) {
    if (padIndex === 0 || padIndex % 2 === 1 || suffix.length > 0) {
      return false;
    }
    const nonPadded = prefix.slice(0, padIndex);
    const padding = prefix.slice(padIndex);
    if (!isValidAlphabetSequence(nonPadded)) {
      return false;
    }
    for (let i = 0; i < padding.length; i += 1) {
      if (padding.charAt(i) !== PADDING_CHARACTER) {
        return false;
      }
    }
    return true;
  }

  return isValidAlphabetSequence(prefix) && isValidAlphabetSequence(suffix);
};

const isValidShortPlusCode = (code: string): boolean => {
  if (!code) return false;
  const sepIndex = code.indexOf(SEPARATOR);
  if (sepIndex === -1 || sepIndex >= SEPARATOR_POSITION || code.lastIndexOf(SEPARATOR) !== sepIndex) {
    return false;
  }
  if (sepIndex < 2 || sepIndex % 2 === 1) {
    return false;
  }
  const prefix = code.slice(0, sepIndex);
  const suffix = code.slice(sepIndex + 1);
  if (suffix.length < 2 || suffix.length > MAX_DIGIT_COUNT - SEPARATOR_POSITION) {
    return false;
  }
  return isValidAlphabetSequence(prefix) && isValidAlphabetSequence(suffix);
};

/**
 * Encodes (lat, lng) into an official Google Open Location Code (Plus Code).
 * Default codeLength = 11 (~2.8m x 3.5m accuracy).
 */
export const encodePlusCode = (
  lat: number,
  lng: number,
  codeLength = 11
): string => {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return '';
  }

  const targetLength = normalizeCodeLength(codeLength);
  let clippedLat = clipLatitude(lat);
  const normalizedLng = normalizeLongitude(lng);

  // Per OLC spec: if latitude is +90, subtract precision of requested code length
  if (clippedLat === LATITUDE_MAX) {
    clippedLat -= computeLatitudePrecision(targetLength);
  }

  let latVal = Math.floor((clippedLat + LATITUDE_MAX) * FINAL_LAT_PRECISION + 1e-9);
  let lngVal = Math.floor((normalizedLng + LONGITUDE_MAX) * FINAL_LNG_PRECISION + 1e-9);

  const maxLatVal = LATITUDE_MAX * 2 * FINAL_LAT_PRECISION - 1;
  const maxLngVal = LONGITUDE_MAX * 2 * FINAL_LNG_PRECISION - 1;
  if (latVal > maxLatVal) latVal = maxLatVal;
  if (latVal < 0) latVal = 0;
  if (lngVal > maxLngVal) lngVal = maxLngVal;
  if (lngVal < 0) lngVal = 0;

  let code = '';
  for (let i = 0; i < GRID_CODE_LENGTH; i += 1) {
    const latDigit = latVal % GRID_ROWS;
    const lngDigit = lngVal % GRID_COLUMNS;
    const ndx = latDigit * GRID_COLUMNS + lngDigit;
    code = OLC_CODE_ALPHABET.charAt(ndx) + code;
    latVal = Math.floor(latVal / GRID_ROWS);
    lngVal = Math.floor(lngVal / GRID_COLUMNS);
  }

  for (let i = 0; i < PAIR_CODE_LENGTH / 2; i += 1) {
    const latNdx = latVal % ENCODING_BASE;
    const lngNdx = lngVal % ENCODING_BASE;
    code = OLC_CODE_ALPHABET.charAt(latNdx) + OLC_CODE_ALPHABET.charAt(lngNdx) + code;
    latVal = Math.floor(latVal / ENCODING_BASE);
    lngVal = Math.floor(lngVal / ENCODING_BASE);
  }

  const fullCode =
    code.slice(0, SEPARATOR_POSITION) + SEPARATOR + code.slice(SEPARATOR_POSITION);

  if (targetLength >= SEPARATOR_POSITION) {
    return fullCode.slice(0, targetLength + 1);
  }

  return (
    fullCode.slice(0, targetLength) +
    PADDING_CHARACTER.repeat(SEPARATOR_POSITION - targetLength) +
    SEPARATOR
  );
};

/**
 * Decodes a full Open Location Code into its exact bounding box and center coordinates.
 */
export const decodePlusCode = (code: string): PlusCodeArea | null => {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  if (!isValidFullPlusCode(upper)) {
    return null;
  }

  const clean = upper.replace(/\+/g, '').replace(/0/g, '');
  let normalLat = -LATITUDE_MAX * PAIR_PRECISION;
  let normalLng = -LONGITUDE_MAX * PAIR_PRECISION;
  let gridLat = 0;
  let gridLng = 0;

  const pairDigits = Math.min(clean.length, PAIR_CODE_LENGTH);
  let pv = PAIR_FIRST_PLACE_VALUE;
  for (let i = 0; i < pairDigits; i += 2) {
    normalLat += OLC_CODE_ALPHABET.indexOf(clean.charAt(i)) * pv;
    normalLng += OLC_CODE_ALPHABET.indexOf(clean.charAt(i + 1)) * pv;
    if (i < pairDigits - 2) {
      pv /= ENCODING_BASE;
    }
  }

  let latPrecision = pv / PAIR_PRECISION;
  let lngPrecision = pv / PAIR_PRECISION;

  if (clean.length > PAIR_CODE_LENGTH) {
    const gridDigits = Math.min(clean.length, MAX_DIGIT_COUNT);
    let rowPv = GRID_LAT_FIRST_PLACE_VALUE;
    let colPv = GRID_LNG_FIRST_PLACE_VALUE;

    for (let i = PAIR_CODE_LENGTH; i < gridDigits; i += 1) {
      const digitVal = OLC_CODE_ALPHABET.indexOf(clean.charAt(i));
      const row = Math.floor(digitVal / GRID_COLUMNS);
      const col = digitVal % GRID_COLUMNS;
      gridLat += row * rowPv;
      gridLng += col * colPv;
      if (i < gridDigits - 1) {
        rowPv /= GRID_ROWS;
        colPv /= GRID_COLUMNS;
      }
    }

    latPrecision = rowPv / FINAL_LAT_PRECISION;
    lngPrecision = colPv / FINAL_LNG_PRECISION;
  }

  const southLatitude = normalLat / PAIR_PRECISION + gridLat / FINAL_LAT_PRECISION;
  const westLongitude = normalLng / PAIR_PRECISION + gridLng / FINAL_LNG_PRECISION;
  const northLatitude = southLatitude + latPrecision;
  const eastLongitude = westLongitude + lngPrecision;
  const centerLatitude = Math.min(LATITUDE_MAX, southLatitude + latPrecision / 2);
  const centerLongitude = Math.min(LONGITUDE_MAX, westLongitude + lngPrecision / 2);

  return {
    southLatitude,
    westLongitude,
    northLatitude,
    eastLongitude,
    centerLatitude,
    centerLongitude,
    codeLength: Math.min(clean.length, MAX_DIGIT_COUNT)
  };
};

/**
 * Strips the 4-character area prefix when max(|centerLat - refLat|, |centerLng - refLng|) < 0.3
 * (matching Google Maps local short Plus Codes like G77M+VMP).
 */
export const shortenPlusCode = (
  fullCode: string,
  refLat: number,
  refLng: number
): string => {
  const upper = fullCode.trim().toUpperCase();
  if (!Number.isFinite(refLat) || !Number.isFinite(refLng)) {
    return upper;
  }
  const area = decodePlusCode(upper);
  if (!area || upper.includes(PADDING_CHARACTER) || area.codeLength < 6) {
    return upper;
  }

  const clippedRefLat = clipLatitude(refLat);
  const normalizedRefLng = normalizeLongitude(refLng);
  const latDiff = Math.abs(area.centerLatitude - clippedRefLat);
  let lngDiff = Math.abs(area.centerLongitude - normalizedRefLng);
  if (lngDiff > LONGITUDE_MAX) {
    lngDiff = 360 - lngDiff;
  }

  if (Math.max(latDiff, lngDiff) < SHORTEN_MAX_DEGREE_DELTA) {
    return upper.slice(4);
  }

  return upper;
};

/**
 * Recovers a full Plus Code from a short Plus Code using a reference location and OLC wraparound adjustment.
 */
export const recoverNearestPlusCode = (
  shortCode: string,
  refLat: number,
  refLng: number
): string | null => {
  if (!shortCode || !Number.isFinite(refLat) || !Number.isFinite(refLng)) {
    return null;
  }

  const upper = shortCode.trim().toUpperCase();
  if (isValidFullPlusCode(upper)) {
    return upper;
  }
  if (!isValidShortPlusCode(upper)) {
    return null;
  }

  const sepIndex = upper.indexOf(SEPARATOR);
  const paddingLength = SEPARATOR_POSITION - sepIndex;
  const resolution = ENCODING_BASE ** (2 - paddingLength / 2);
  const halfResolution = resolution / 2;

  const clippedRefLat = clipLatitude(refLat);
  const normalizedRefLng = normalizeLongitude(refLng);
  const refPrefix = encodePlusCode(clippedRefLat, normalizedRefLng, PAIR_CODE_LENGTH).slice(
    0,
    paddingLength
  );

  const candidateFull = refPrefix + upper;
  const area = decodePlusCode(candidateFull);
  if (!area) {
    return null;
  }

  let centerLat = area.centerLatitude;
  let centerLng = area.centerLongitude;

  if (clippedRefLat + halfResolution < centerLat && centerLat - resolution >= -LATITUDE_MAX) {
    centerLat -= resolution;
  } else if (clippedRefLat - halfResolution > centerLat && centerLat + resolution <= LATITUDE_MAX) {
    centerLat += resolution;
  }

  let dLng = centerLng - normalizedRefLng;
  if (dLng > LONGITUDE_MAX) dLng -= 360;
  if (dLng < -LONGITUDE_MAX) dLng += 360;

  if (dLng > halfResolution) {
    centerLng -= resolution;
  } else if (dLng < -halfResolution) {
    centerLng += resolution;
  }

  return encodePlusCode(centerLat, centerLng, area.codeLength);
};

/**
 * Extracts a leading short (e.g. G77M+VMP) or full (e.g. 6QW5G77M+VMP) Plus Code from a label.
 */
export const extractLeadingPlusCode = (label?: string | null): string | null => {
  if (!label) return null;
  const trimmed = label.trim().toUpperCase();
  if (!trimmed) return null;

  const match = LEADING_PLUS_CODE_REGEX.exec(trimmed);
  return match ? match[0] : null;
};

/**
 * Formats an exact 11-character Plus Code for (lat, lng), shortening relative to Katipunan
 * when isLocalTownContext is true and the coordinate lies within 0.3 degrees of Katipunan base.
 */
export const formatLocationPlusCode = (
  lat: number,
  lng: number,
  isLocalTownContext = false
): string => {
  const fullCode = encodePlusCode(lat, lng, 11);
  if (!fullCode) return '';
  if (!isLocalTownContext) return fullCode;
  return shortenPlusCode(fullCode, KATIPUNAN_REF_LAT, KATIPUNAN_REF_LNG);
};

/**
 * Verifies that a label's leading Plus Code decodes to a cell containing (lat, lng) within 1e-5 degrees.
 */
export const isPlusCodeMatchingCoords = (
  label: string | null | undefined,
  lat: number,
  lng: number,
  refLat = KATIPUNAN_REF_LAT,
  refLng = KATIPUNAN_REF_LNG
): boolean => {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return false;
  }

  const leadingCode = extractLeadingPlusCode(label);
  if (!leadingCode) {
    return false;
  }

  const recoveredFull = recoverNearestPlusCode(leadingCode, refLat, refLng);
  if (!recoveredFull) {
    return false;
  }

  const area = decodePlusCode(recoveredFull);
  if (!area) {
    return false;
  }

  const clippedLat = clipLatitude(lat);
  const normalizedLng = normalizeLongitude(lng);

  const latMatches =
    clippedLat >= area.southLatitude - COORD_BOUNDS_EPSILON &&
    clippedLat <= area.northLatitude + COORD_BOUNDS_EPSILON;

  const lngMatchesDirect =
    normalizedLng >= area.westLongitude - COORD_BOUNDS_EPSILON &&
    normalizedLng <= area.eastLongitude + COORD_BOUNDS_EPSILON;

  const lngMatchesAntimeridian =
    area.eastLongitude >= LONGITUDE_MAX - COORD_BOUNDS_EPSILON &&
    normalizedLng <= -LONGITUDE_MAX + COORD_BOUNDS_EPSILON;

  return latMatches && (lngMatchesDirect || lngMatchesAntimeridian);
};
