// [Layer: Libs/Map]
// Responsibility: High-accuracy geospatial tracking, reverse geocoding, distance matrix, and landmark reference grid
// for Katipunan, Zamboanga del Norte operational deployment and sensor geotagging.
// Strictly 100% arrow lambdas (=>), ZERO emojis, STRICT TypeScript with ZERO any.

export interface GeoCoordinate {
  latitude: number;
  longitude: number;
}

export interface LandmarkReference {
  id: string;
  name: string;
  category: 'government' | 'health' | 'fire' | 'police' | 'barangay';
  latitude: number;
  longitude: number;
  description?: string;
}

export interface BarangayReference {
  name: string;
  latitude: number;
  longitude: number;
  displayName: string;
  aliases: readonly string[];
}

export interface KatipunanBarangayZone {
  barangay: string;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  centerLat: number;
  centerLng: number;
}

// Katipunan, Zamboanga del Norte Operational Base Coordinates (8.5147° N, 123.2842° E)
export const KATIPUNAN_BASE_COORDS: GeoCoordinate = {
  latitude: 8.5147,
  longitude: 123.2842
};

// Katipunan Reference Landmark Grid
export const KATIPUNAN_LANDMARKS: LandmarkReference[] = [
  {
    id: 'katipunan-municipal-hall',
    name: 'Katipunan Municipal Hall',
    category: 'government',
    latitude: 8.5147,
    longitude: 123.2842,
    description: 'Municipal Hall Ground Zero / Command Base'
  },
  {
    id: 'katipunan-rhu-clinic',
    name: 'Katipunan Rural Health Unit (RHU Clinic)',
    category: 'health',
    latitude: 8.5152,
    longitude: 123.2835,
    description: 'Primary Municipal Health Center & Triage Facility'
  },
  {
    id: 'bfp-katipunan-station',
    name: 'BFP Katipunan Fire Station',
    category: 'fire',
    latitude: 8.5135,
    longitude: 123.2855,
    description: 'Bureau of Fire Protection Katipunan Station'
  },
  {
    id: 'pnp-katipunan-station',
    name: 'PNP Municipal Police Station',
    category: 'police',
    latitude: 8.5139,
    longitude: 123.2848,
    description: 'Philippine National Police Municipal Precinct'
  },
  {
    id: 'brgy-uno-coastal',
    name: 'Barangay Uno (Poblacion)',
    category: 'barangay',
    latitude: 8.5142,
    longitude: 123.2815,
    description: 'Poblacion Uno Urban & Coastal Sector'
  },
  {
    id: 'brgy-dos-central',
    name: 'Barangay Dos (Poblacion)',
    category: 'barangay',
    latitude: 8.5132,
    longitude: 123.2855,
    description: 'Poblacion Dos Commercial & Administrative Core'
  },
  {
    id: 'brgy-new-tambo',
    name: 'Barangay New Tambo',
    category: 'barangay',
    latitude: 8.5107,
    longitude: 123.2716,
    description: 'Western Riverbank Barangay Sector'
  },
  {
    id: 'brgy-dr-jose-rizal',
    name: 'Barangay Dr. Jose Rizal (Lower Mias)',
    category: 'barangay',
    latitude: 8.5089,
    longitude: 123.2940,
    description: 'Lower Mias / Riverside Sector'
  },
  {
    id: 'brgy-daanglungsod',
    name: 'Barangay Daanglungsod',
    category: 'barangay',
    latitude: 8.5092,
    longitude: 123.3065,
    description: 'Eastern Riverbank Barangay Sector'
  },
  {
    id: 'brgy-san-antonio',
    name: 'Barangay San Antonio',
    category: 'barangay',
    latitude: 8.5208,
    longitude: 123.3018,
    description: 'Northeast Highway & Bridge Approach Sector'
  }
];

// Canonical Katipunan barangay reference grid (single source of truth for mapAccuracy and addressResolver)
export const KATIPUNAN_BARANGAYS: BarangayReference[] = [
  {
    name: 'Barangay Uno (Poblacion)',
    displayName: 'Brgy. Uno (Poblacion)',
    latitude: 8.5142,
    longitude: 123.2815,
    aliases: ['barangay uno', 'brgy. uno', 'brgy uno', 'poblacion uno', 'uno (poblacion)', 'uno (poblacion coastal)']
  },
  {
    name: 'Barangay Dos (Poblacion)',
    displayName: 'Brgy. Dos (Poblacion)',
    latitude: 8.5132,
    longitude: 123.2855,
    aliases: ['barangay dos', 'brgy. dos', 'brgy dos', 'poblacion dos', 'dos (poblacion)', 'dos (poblacion central)']
  },
  {
    name: 'Barangay New Tambo',
    displayName: 'Brgy. New Tambo',
    latitude: 8.5107,
    longitude: 123.2716,
    aliases: ['new tambo']
  },
  {
    name: 'Barangay Dr. Jose Rizal (Lower Mias)',
    displayName: 'Brgy. Dr. Jose Rizal (Lower Mias)',
    latitude: 8.5089,
    longitude: 123.2940,
    aliases: ['dr. jose rizal', 'dr jose rizal', 'jose rizal', 'lower mias']
  },
  {
    name: 'Barangay Daanglungsod',
    displayName: 'Brgy. Daanglungsod',
    latitude: 8.5092,
    longitude: 123.3065,
    aliases: ['daanglungsod', 'daang lungsod']
  },
  {
    name: 'Barangay San Antonio',
    displayName: 'Brgy. San Antonio',
    latitude: 8.5208,
    longitude: 123.3018,
    aliases: ['san antonio']
  },
  {
    name: 'Barangay Mias',
    displayName: 'Brgy. Mias',
    latitude: 8.4971,
    longitude: 123.2803,
    aliases: ['mias']
  },
  {
    name: 'Barangay Basagan',
    displayName: 'Brgy. Basagan',
    latitude: 8.4865,
    longitude: 123.2735,
    aliases: ['basagan']
  },
  {
    name: 'Barangay Seres',
    displayName: 'Brgy. Seres',
    latitude: 8.4745,
    longitude: 123.2685,
    aliases: ['seres']
  },
  {
    name: 'Barangay Situbo',
    displayName: 'Brgy. Situbo',
    latitude: 8.4585,
    longitude: 123.2625,
    aliases: ['situbo']
  },
  {
    name: 'Barangay Miatan',
    displayName: 'Brgy. Miatan',
    latitude: 8.4955,
    longitude: 123.2985,
    aliases: ['miatan']
  },
  {
    name: 'Barangay Loyuran',
    displayName: 'Brgy. Loyuran',
    latitude: 8.4825,
    longitude: 123.2925,
    aliases: ['loyuran']
  },
  {
    name: 'Barangay Balok',
    displayName: 'Brgy. Balok',
    latitude: 8.4685,
    longitude: 123.2845,
    aliases: ['balok']
  },
  {
    name: 'Barangay Tuburan',
    displayName: 'Brgy. Tuburan',
    latitude: 8.5188,
    longitude: 123.2915,
    aliases: ['tuburan']
  },
  {
    name: 'Barangay Dabiak',
    displayName: 'Brgy. Dabiak',
    latitude: 8.4620,
    longitude: 123.2750,
    aliases: ['dabiak']
  },
  {
    name: 'Barangay Malugas',
    displayName: 'Brgy. Malugas',
    latitude: 8.4785,
    longitude: 123.3040,
    aliases: ['malugas']
  },
  {
    name: 'Barangay Sitog',
    displayName: 'Brgy. Sitog',
    latitude: 8.4495,
    longitude: 123.2590,
    aliases: ['sitog']
  },
  {
    name: 'Barangay Sinuyak',
    displayName: 'Brgy. Sinuyak',
    latitude: 8.4885,
    longitude: 123.2640,
    aliases: ['sinuyak']
  }
];

// Katipunan, Zamboanga del Norte Municipal Bounding Box
export const KATIPUNAN_MUNICIPAL_BOUNDS = {
  minLat: 8.435,
  maxLat: 8.575,
  minLng: 123.160,
  maxLng: 123.360
} as const;

// Canonical Katipunan barangay disambiguation bounding boxes (administrative barangay boundaries only)
export const KATIPUNAN_BARANGAY_ZONES: KatipunanBarangayZone[] = [
  {
    barangay: 'Barangay Uno (Poblacion)',
    minLat: 8.5100,
    maxLat: 8.5192,
    minLng: 123.2792,
    maxLng: 123.2836,
    centerLat: 8.5142,
    centerLng: 123.2815
  },
  {
    barangay: 'Barangay Dos (Poblacion)',
    minLat: 8.5110,
    maxLat: 8.5160,
    minLng: 123.2836,
    maxLng: 123.2895,
    centerLat: 8.5132,
    centerLng: 123.2855
  },
  {
    barangay: 'Barangay San Antonio',
    minLat: 8.515001,
    maxLat: 8.5235,
    minLng: 123.2920,
    maxLng: 123.3040,
    centerLat: 8.5208,
    centerLng: 123.3018
  },
  {
    barangay: 'Barangay Daanglungsod',
    minLat: 8.5050,
    maxLat: 8.5150,
    minLng: 123.3010,
    maxLng: 123.3120,
    centerLat: 8.5092,
    centerLng: 123.3065
  },
  {
    barangay: 'Barangay Dr. Jose Rizal (Lower Mias)',
    minLat: 8.5030,
    maxLat: 8.5110,
    minLng: 123.2860,
    maxLng: 123.2995,
    centerLat: 8.5089,
    centerLng: 123.2940
  },
  {
    barangay: 'Barangay New Tambo',
    minLat: 8.5070,
    maxLat: 8.5145,
    minLng: 123.2665,
    maxLng: 123.2765,
    centerLat: 8.5107,
    centerLng: 123.2716
  }
];

/**
 * Calculates raw unrounded great-circle Haversine distance in kilometers between two GPS points.
 * Earth radius R = 6371 km. Used internally for exact zone and barangay tie-breaking.
 */
export const calculateExactHaversineDistanceKm = (
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number => {
  if (
    typeof lat1 !== 'number' ||
    typeof lng1 !== 'number' ||
    typeof lat2 !== 'number' ||
    typeof lng2 !== 'number' ||
    Number.isNaN(lat1) ||
    Number.isNaN(lng1) ||
    Number.isNaN(lat2) ||
    Number.isNaN(lng2)
  ) {
    return 0;
  }

  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

/**
 * Calculates great-circle Haversine distance in kilometers between two GPS points.
 * Earth radius R = 6371 km. Output formatted to 2 decimal places for display callers.
 */
export const calculateHaversineDistanceKm = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number => Number(calculateExactHaversineDistanceKm(lat1, lon1, lat2, lon2).toFixed(2));

/**
 * Estimates response vehicle dynamic ETA in minutes based on distance and average transit speed.
 * Default average speed: 40 km/h (Katipunan provincial road conditions).
 */
export const calculateDynamicEtaMinutes = (
  distanceKm: number,
  averageSpeedKmH = 40
): number => {
  if (distanceKm <= 0 || isNaN(distanceKm)) return 1;
  const speed = averageSpeedKmH > 0 ? averageSpeedKmH : 40;
  const hours = distanceKm / speed;
  return Math.max(1, Math.round(hours * 60));
};

/**
 * Validates that latitude and longitude are finite non-zero coordinates.
 */
export const isValidGeoCoords = (lat: number, lng: number): boolean =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  !(lat === 0 && lng === 0);

/**
 * Checks whether (lat, lng) lies inside Katipunan, Zamboanga del Norte municipal bounds.
 */
export const isWithinKatipunanBounds = (lat: number, lng: number): boolean =>
  isValidGeoCoords(lat, lng) &&
  lat >= KATIPUNAN_MUNICIPAL_BOUNDS.minLat &&
  lat <= KATIPUNAN_MUNICIPAL_BOUNDS.maxLat &&
  lng >= KATIPUNAN_MUNICIPAL_BOUNDS.minLng &&
  lng <= KATIPUNAN_MUNICIPAL_BOUNDS.maxLng;

/**
 * Returns all Katipunan barangay disambiguation zones containing (lat, lng), ordered closest to center first.
 */
export const findMatchingKatipunanBarangayZones = (
  lat: number,
  lng: number
): Array<{ zone: KatipunanBarangayZone; distanceKm: number }> => {
  if (!isValidGeoCoords(lat, lng)) return [];

  const matches: Array<{ zone: KatipunanBarangayZone; distanceKm: number }> = [];
  for (const zone of KATIPUNAN_BARANGAY_ZONES) {
    if (
      lat >= zone.minLat &&
      lat <= zone.maxLat &&
      lng >= zone.minLng &&
      lng <= zone.maxLng
    ) {
      const distanceKm = calculateExactHaversineDistanceKm(
        lat,
        lng,
        zone.centerLat,
        zone.centerLng
      );
      matches.push({ zone, distanceKm });
    }
  }

  return matches.sort((a, b) => a.distanceKm - b.distanceKm);
};

/**
 * Returns the closest Katipunan barangay zone containing (lat, lng), or null when outside zones.
 */
export const findBestKatipunanBarangayZone = (
  lat: number,
  lng: number
): KatipunanBarangayZone | null => {
  const matches = findMatchingKatipunanBarangayZones(lat, lng);
  return matches.length > 0 ? matches[0].zone : null;
};

/**
 * Finds the nearest canonical Katipunan barangay within maxDistanceKm (default 4.5 km).
 */
export const findNearestKatipunanBarangay = (
  lat: number,
  lng: number,
  maxDistanceKm = 4.5
): { barangay: BarangayReference; distanceKm: number } | null => {
  if (!isValidGeoCoords(lat, lng)) return null;

  let nearestBarangay: BarangayReference | null = null;
  let minDistanceKm = Infinity;

  for (const brgy of KATIPUNAN_BARANGAYS) {
    const dist = calculateExactHaversineDistanceKm(lat, lng, brgy.latitude, brgy.longitude);
    if (dist < minDistanceKm) {
      minDistanceKm = dist;
      nearestBarangay = brgy;
    }
  }

  if (nearestBarangay && minDistanceKm <= maxDistanceKm) {
    return { barangay: nearestBarangay, distanceKm: minDistanceKm };
  }
  return null;
};

/**
 * Reverse geocodes coordinates to the closest Katipunan barangay or landmark.
 * Defaults to "Katipunan, Zamboanga del Norte" if outside the municipal sector.
 */
export const getKatipunanBarangay = (lat: number, lng: number): string => {
  if (!isWithinKatipunanBounds(lat, lng)) {
    return 'Katipunan, Zamboanga del Norte';
  }

  const zone = findBestKatipunanBarangayZone(lat, lng);
  if (zone) {
    const zoneBrgy = KATIPUNAN_BARANGAYS.find((b) => b.name === zone.barangay);
    if (zoneBrgy) {
      return `${zoneBrgy.displayName}, Katipunan, ZDN`;
    }
  }

  const nearest = findNearestKatipunanBarangay(lat, lng, 4.5);
  if (nearest) {
    return `${nearest.barangay.displayName}, Katipunan, ZDN`;
  }

  return 'Katipunan, Zamboanga del Norte';
};

/**
 * Calculates initial compass bearing from (lat1, lon1) towards (lat2, lon2).
 * Returns 8-point compass sector: N, NE, E, SE, S, SW, W, NW.
 */
export const calculateBearing = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): string => {
  if (
    typeof lat1 !== 'number' ||
    typeof lon1 !== 'number' ||
    typeof lat2 !== 'number' ||
    typeof lon2 !== 'number' ||
    isNaN(lat1) ||
    isNaN(lon1) ||
    isNaN(lat2) ||
    isNaN(lon2)
  ) {
    return 'N';
  }

  const lat1Rad = (lat1 * Math.PI) / 180;
  const lat2Rad = (lat2 * Math.PI) / 180;
  const dLonRad = ((lon2 - lon1) * Math.PI) / 180;

  const y = Math.sin(dLonRad) * Math.cos(lat2Rad);
  const x =
    Math.cos(lat1Rad) * Math.sin(lat2Rad) -
    Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLonRad);
  let deg = (Math.atan2(y, x) * 180) / Math.PI;
  deg = (deg + 360) % 360;

  const compassSectors = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
  const sectorIndex = Math.round(deg / 45) % 8;
  return compassSectors[sectorIndex];
};
