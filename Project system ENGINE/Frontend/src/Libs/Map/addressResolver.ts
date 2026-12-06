// [Layer: Libs/Map]
// Responsibility: Deterministic Google Open Location Code (Plus Code) + administrative hierarchy
// address resolution with OSM Nominatim reverse-geocoding cache and offline barangay fallback.
// Universal arrow lambdas (=>). ZERO 'any', ZERO emojis.

import {
  BarangayReference,
  KATIPUNAN_BARANGAYS,
  KatipunanBarangayZone,
  KATIPUNAN_BARANGAY_ZONES,
  calculateHaversineDistanceKm,
  findBestKatipunanBarangayZone,
  findMatchingKatipunanBarangayZones,
  findNearestKatipunanBarangay,
  isValidGeoCoords
} from './mapAccuracy';
import {
  encodePlusCode,
  formatLocationPlusCode,
  isPlusCodeMatchingCoords
} from './plusCode';

export type { KatipunanBarangayZone };
export { KATIPUNAN_BARANGAY_ZONES };

interface CachedAddressEntry {
  address: string;
  timestamp: number;
}

const MUNICIPAL_SUFFIX = 'Katipunan, Zamboanga del Norte';
const LEGACY_GEOCODE_STORAGE_KEYS = [
  'resqtrack_nominatim_address_cache_v1',
  'resqtrack_nominatim_address_cache_v2'
] as const;
const GEOCODE_STORAGE_KEY = 'resqtrack_pluscode_address_cache_v3';
const GEOCODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_LOCAL_CACHE_ENTRIES = 200;
const NOMINATIM_TIMEOUT_MS = 4500;
const NEW_TAMBO_MAX_MISMATCH_KM = 0.75;
const BARANGAY_MAX_MISMATCH_KM = 2.5;

const inMemoryAddressCache = new Map<string, CachedAddressEntry>();
const inFlightRequests = new Map<string, Promise<string>>();
let legacyCacheCleaned = false;

const RAW_COORDINATE_PATTERN =
  /^-?\d{1,3}(?:\.\d+)?(?:\s*°\s*[NS])?\s*,\s*-?\d{1,3}(?:\.\d+)?(?:\s*°\s*[EW])?(?:\s*\([^)]*\))?$/i;

export const isRawCoordinateLabel = (label?: string | null): boolean => {
  if (!label) return true;
  const trimmed = label.trim();
  if (!trimmed) return true;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('gps:') ||
    lower === 'katipunan tactical sector' ||
    lower === 'katipunan municipal sector' ||
    lower === 'katipunan c2 area' ||
    lower === 'pending / direct gps'
  ) {
    return true;
  }

  return RAW_COORDINATE_PATTERN.test(trimmed);
};

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeQuarterLabel = (quarter?: string | null): string | null => {
  if (!quarter) return null;
  const cleaned = quarter
    .trim()
    .toLowerCase()
    .replace(/^(?:brgy\.?|barangay)\s+/i, '')
    .trim();

  if (
    cleaned === 'uno' ||
    cleaned === 'poblacion uno' ||
    cleaned === 'uno (poblacion)' ||
    cleaned === 'uno (poblacion coastal)' ||
    cleaned === 'poblacion i'
  ) {
    return 'Barangay Uno (Poblacion)';
  }

  if (
    cleaned === 'dos' ||
    cleaned === 'poblacion dos' ||
    cleaned === 'dos (poblacion)' ||
    cleaned === 'dos (poblacion central)' ||
    cleaned === 'poblacion ii'
  ) {
    return 'Barangay Dos (Poblacion)';
  }

  if (cleaned === 'poblacion') {
    return 'Poblacion';
  }

  return null;
};

interface BarangayAliasMatcher {
  alias: string;
  regex: RegExp;
  barangay: BarangayReference;
}

const BARANGAY_ALIAS_MATCHERS: BarangayAliasMatcher[] = KATIPUNAN_BARANGAYS
  .flatMap((barangay) =>
    barangay.aliases.map((alias) => ({
      alias,
      regex: new RegExp(`\\b${escapeRegex(alias)}\\b`, 'i'),
      barangay
    }))
  )
  .sort((a, b) => b.alias.length - a.alias.length);

const matchSegmentExactBarangay = (segment: string): BarangayReference | null => {
  const normalizedQuarter = normalizeQuarterLabel(segment);
  if (normalizedQuarter === 'Barangay Uno (Poblacion)') {
    return KATIPUNAN_BARANGAYS.find((b) => b.name === 'Barangay Uno (Poblacion)') ?? null;
  }
  if (normalizedQuarter === 'Barangay Dos (Poblacion)') {
    return KATIPUNAN_BARANGAYS.find((b) => b.name === 'Barangay Dos (Poblacion)') ?? null;
  }

  const stripped = segment
    .trim()
    .toLowerCase()
    .replace(/^(?:brgy\.?|barangay)\s+/i, '')
    .replace(/\s*\([^)]*\)\s*/g, '')
    .trim();

  if (!stripped) return null;

  for (const matcher of BARANGAY_ALIAS_MATCHERS) {
    const cleanAlias = matcher.alias.replace(/^(?:brgy\.?|barangay)\s+/i, '').trim();
    if (stripped === matcher.alias || stripped === cleanAlias) {
      return matcher.barangay;
    }
  }

  return null;
};

const matchKatipunanBarangayInText = (text?: string | null): BarangayReference | null => {
  if (!text) return null;
  const segments = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  // 1. Prefer explicit Barangay / Brgy segment or exact barangay segment match
  for (const seg of segments) {
    if (/^(?:brgy\.?|barangay)\b/i.test(seg)) {
      const exact = matchSegmentExactBarangay(seg);
      if (exact) return exact;
      for (const matcher of BARANGAY_ALIAS_MATCHERS) {
        if (matcher.regex.test(seg)) return matcher.barangay;
      }
    }
  }

  for (const seg of segments) {
    const exact = matchSegmentExactBarangay(seg);
    if (exact) return exact;
  }

  // 2. Fallback scan across non-municipal segments (longest aliases first)
  const searchable = segments
    .filter((seg) => {
      const lower = seg.toLowerCase();
      return lower !== 'katipunan' && !lower.includes('zamboanga');
    })
    .join(', ');

  if (!searchable) return null;

  for (const matcher of BARANGAY_ALIAS_MATCHERS) {
    if (matcher.regex.test(searchable)) {
      return matcher.barangay;
    }
  }

  return null;
};

const isMismatchedKatipunanAreaForCoords = (
  text: string,
  lat: number,
  lng: number
): boolean => {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  const matchingZones = findMatchingKatipunanBarangayZones(lat, lng);
  const isInsidePoblacionZone = matchingZones.some(
    (entry) =>
      entry.zone.barangay === 'Barangay Uno (Poblacion)' ||
      entry.zone.barangay === 'Barangay Dos (Poblacion)'
  );

  // Guard against poisoned OSM Nominatim "New Tambo" labels in Poblacion or > 0.75km away
  if (lower.includes('new tambo')) {
    const newTambo = KATIPUNAN_BARANGAYS.find((b) => b.name === 'Barangay New Tambo');
    if (isInsidePoblacionZone) return true;
    if (newTambo) {
      const distToNewTambo = calculateHaversineDistanceKm(
        lat,
        lng,
        newTambo.latitude,
        newTambo.longitude
      );
      if (distToNewTambo > NEW_TAMBO_MAX_MISMATCH_KM) return true;
    }
  }

  const mentionedBarangay = matchKatipunanBarangayInText(trimmed);
  if (mentionedBarangay) {
    if (matchingZones.length > 0) {
      const matchesAnyContainingZone = matchingZones.some(
        (entry) => entry.zone.barangay === mentionedBarangay.name
      );
      if (!matchesAnyContainingZone) {
        return true;
      }
    }

    const distToMentioned = calculateHaversineDistanceKm(
      lat,
      lng,
      mentionedBarangay.latitude,
      mentionedBarangay.longitude
    );
    if (distToMentioned > BARANGAY_MAX_MISMATCH_KM) {
      return true;
    }
  }

  return false;
};

export const isStaleOrGenericAddressForCoords = (
  label: string | null | undefined,
  lat: number,
  lng: number
): boolean => {
  if (isRawCoordinateLabel(label)) return true;
  if (!isValidGeoCoords(lat, lng)) return false;

  const trimmed = (label ?? '').trim();
  if (!isPlusCodeMatchingCoords(trimmed, lat, lng)) {
    return true;
  }

  return isMismatchedKatipunanAreaForCoords(trimmed, lat, lng);
};

export const resolveStreetAddressSync = (lat: number, lng: number): string => {
  if (!isValidGeoCoords(lat, lng)) {
    return MUNICIPAL_SUFFIX;
  }

  const key = buildCoordCacheKey(lat, lng);
  const cached = readFromCaches(key, lat, lng);
  if (cached) return cached;

  // 1. Check explicit Katipunan barangay disambiguation bounding zones
  const bestZone = findBestKatipunanBarangayZone(lat, lng);
  if (bestZone) {
    const plusCode = formatLocationPlusCode(lat, lng, true);
    return `${plusCode}, ${bestZone.barangay}, ${MUNICIPAL_SUFFIX}`;
  }

  // 2. Fallback to nearest canonical Katipunan barangay anchor within municipal perimeter (<= 18 km)
  const nearest = findNearestKatipunanBarangay(lat, lng, 18);
  if (nearest) {
    const plusCode = formatLocationPlusCode(lat, lng, true);
    return `${plusCode}, ${nearest.barangay.name}, ${MUNICIPAL_SUFFIX}`;
  }

  // 3. Outside Katipunan (> 18 km): emit exact full 11-char Plus Code until async locality resolves
  return formatLocationPlusCode(lat, lng, false);
};

export const resolvePlusCodeAddressSync = resolveStreetAddressSync;

export const resolveDisplayLocationLabel = (
  storedLabel: string | null | undefined,
  lat: number,
  lng: number
): string => {
  if (storedLabel && !isStaleOrGenericAddressForCoords(storedLabel, lat, lng)) {
    return storedLabel.trim();
  }
  return resolveStreetAddressSync(lat, lng);
};

interface NominatimAddress {
  quarter?: string;
  suburb?: string;
  village?: string;
  town?: string;
  city?: string;
  municipality?: string;
  state?: string;
  province?: string;
}

interface NominatimResponse {
  address?: NominatimAddress;
}

const buildCoordCacheKey = (lat: number, lng: number): string =>
  encodePlusCode(lat, lng, 11) || `${lat.toFixed(5)},${lng.toFixed(5)}`;

const clearLegacyGeocodeCache = (): void => {
  if (legacyCacheCleaned || typeof window === 'undefined') return;
  legacyCacheCleaned = true;
  try {
    for (const legacyKey of LEGACY_GEOCODE_STORAGE_KEYS) {
      window.localStorage.removeItem(legacyKey);
    }
  } catch {
    // Ignore storage access errors
  }
};

const isFreshCacheEntry = (entry: unknown, now: number): entry is CachedAddressEntry => {
  if (!entry || typeof entry !== 'object') return false;
  const candidate = entry as Record<string, unknown>;
  return (
    typeof candidate.address === 'string' &&
    candidate.address.trim().length > 0 &&
    typeof candidate.timestamp === 'number' &&
    Number.isFinite(candidate.timestamp) &&
    now - candidate.timestamp < GEOCODE_CACHE_TTL_MS
  );
};

const readStorageMap = (): Record<string, CachedAddressEntry> => {
  if (typeof window === 'undefined') return {};
  clearLegacyGeocodeCache();
  try {
    const raw = window.localStorage.getItem(GEOCODE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: Record<string, CachedAddressEntry> = {};
    const now = Date.now();
    for (const [k, v] of Object.entries(parsed)) {
      if (isFreshCacheEntry(v, now)) {
        clean[k] = { address: v.address.trim(), timestamp: v.timestamp };
      }
    }
    return clean;
  } catch {
    return {};
  }
};

const readFromCaches = (key: string, lat: number, lng: number): string | null => {
  const now = Date.now();
  const mem = inMemoryAddressCache.get(key);
  if (mem) {
    if (
      now - mem.timestamp < GEOCODE_CACHE_TTL_MS &&
      !isStaleOrGenericAddressForCoords(mem.address, lat, lng)
    ) {
      return mem.address;
    }
    inMemoryAddressCache.delete(key);
  }

  const stored = readStorageMap();
  const storedEntry = stored[key];
  if (storedEntry && !isStaleOrGenericAddressForCoords(storedEntry.address, lat, lng)) {
    inMemoryAddressCache.set(key, storedEntry);
    return storedEntry.address;
  }
  return null;
};

const writeToCaches = (key: string, address: string): void => {
  const entry: CachedAddressEntry = { address, timestamp: Date.now() };
  inMemoryAddressCache.set(key, entry);
  if (typeof window === 'undefined') return;
  clearLegacyGeocodeCache();
  try {
    const stored = readStorageMap();
    stored[key] = entry;
    const keys = Object.keys(stored);
    if (keys.length > MAX_LOCAL_CACHE_ENTRIES) {
      keys.sort((a, b) => stored[a].timestamp - stored[b].timestamp);
      const overflow = keys.length - MAX_LOCAL_CACHE_ENTRIES;
      for (let i = 0; i < overflow; i += 1) {
        delete stored[keys[i]];
      }
    }
    window.localStorage.setItem(GEOCODE_STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Ignore storage quota errors
  }
};

const pushUniquePart = (parts: string[], candidate?: string | null): void => {
  if (!candidate) return;
  const trimmed = candidate.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (!parts.some((existing) => existing.toLowerCase() === lower)) {
    parts.push(trimmed);
  }
};

export const formatNominatimAddress = (
  payload: NominatimResponse,
  fallbackLat: number,
  fallbackLng: number
): string => {
  const addr = payload.address;
  if (!addr) {
    return resolveStreetAddressSync(fallbackLat, fallbackLng);
  }

  const bestZone = findBestKatipunanBarangayZone(fallbackLat, fallbackLng);
  const nearestBarangay = findNearestKatipunanBarangay(fallbackLat, fallbackLng, 18);
  const town = addr.town || addr.municipality || addr.city;
  const isKatipunanTown = Boolean(town && town.toLowerCase().includes('katipunan'));
  const isKatipunanSector =
    isKatipunanTown || (!town && Boolean(bestZone || nearestBarangay));
  const province = addr.province || addr.state;

  // Prefer urban quarter (Uno / Dos / Poblacion) over overlapping coarse Nominatim village (e.g. New Tambo)
  const normalizedQuarter =
    normalizeQuarterLabel(addr.quarter) ?? normalizeQuarterLabel(addr.suburb);
  let barangayOrArea: string | undefined;

  if (normalizedQuarter) {
    if (normalizedQuarter === 'Poblacion' && bestZone) {
      barangayOrArea = bestZone.barangay;
    } else {
      barangayOrArea = normalizedQuarter;
    }
  } else {
    const candidateArea = (addr.suburb || addr.village || addr.quarter || '').trim();
    if (
      candidateArea &&
      !isRawCoordinateLabel(candidateArea) &&
      !isMismatchedKatipunanAreaForCoords(candidateArea, fallbackLat, fallbackLng)
    ) {
      barangayOrArea = candidateArea;
    } else if (isKatipunanSector) {
      if (bestZone) {
        barangayOrArea = bestZone.barangay;
      } else if (nearestBarangay) {
        barangayOrArea = nearestBarangay.barangay.name;
      }
    }
  }

  const plusCode = formatLocationPlusCode(fallbackLat, fallbackLng, isKatipunanSector);
  const parts: string[] = [];
  pushUniquePart(parts, plusCode);
  pushUniquePart(parts, barangayOrArea);

  if (isKatipunanTown || isKatipunanSector) {
    pushUniquePart(parts, 'Katipunan');
    const resolvedProvince =
      addr.province && addr.province.toLowerCase().includes('zamboanga')
        ? addr.province.trim()
        : 'Zamboanga del Norte';
    pushUniquePart(parts, resolvedProvince);
  } else if (town) {
    pushUniquePart(parts, town);
    pushUniquePart(parts, province);
  } else if (province) {
    pushUniquePart(parts, province);
  }

  const formatted = parts.filter(Boolean).join(', ');
  if (!formatted || isStaleOrGenericAddressForCoords(formatted, fallbackLat, fallbackLng)) {
    return resolveStreetAddressSync(fallbackLat, fallbackLng);
  }

  return formatted;
};

export const resolveStreetAddressAsync = async (lat: number, lng: number): Promise<string> => {
  const syncFallback = resolveStreetAddressSync(lat, lng);
  if (!isValidGeoCoords(lat, lng)) {
    return syncFallback;
  }

  const key = buildCoordCacheKey(lat, lng);
  const cached = readFromCaches(key, lat, lng);
  if (cached) return cached;

  const existingRequest = inFlightRequests.get(key);
  if (existingRequest) return existingRequest;

  const fetchPromise = (async (): Promise<string> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS)
        : null;

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        String(lat)
      )}&lon=${encodeURIComponent(String(lng))}&zoom=18&addressdetails=1`;

      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        },
        signal: controller?.signal
      });

      if (!response.ok) {
        return syncFallback;
      }

      const data = (await response.json()) as NominatimResponse;
      const addr = data?.address;
      const hasNominatimLocality = Boolean(
        addr &&
          (addr.village ||
            addr.suburb ||
            addr.quarter ||
            addr.town ||
            addr.municipality ||
            addr.city ||
            addr.province ||
            addr.state)
      );
      const formatted = formatNominatimAddress(data, lat, lng);
      if (hasNominatimLocality && !isStaleOrGenericAddressForCoords(formatted, lat, lng)) {
        writeToCaches(key, formatted);
      }
      return formatted;
    } catch {
      return syncFallback;
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
      inFlightRequests.delete(key);
    }
  })();

  inFlightRequests.set(key, fetchPromise);
  return fetchPromise;
};

export const resolvePlusCodeAddressAsync = resolveStreetAddressAsync;
