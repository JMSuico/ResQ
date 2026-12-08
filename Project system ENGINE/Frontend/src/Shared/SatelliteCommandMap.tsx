// [Layer: Shared]
// Responsibility: Interactive Leaflet Google Maps command map with 17 Tactical Incident Pointer Categories,
// RHU Medic vs Non-Medic role filtering, Pale Non-Medic Pointer mode, Dynamic Centered Pointer Modal,
// IP Address + GPS + Street Address + Picture Evidence display, 5-Minute Verification Loading Timer,
// dynamic proximity circles and lines to closest on-duty units, and prominent pulsing red/amber markers for new incidents.
// Universal lambda expressions (=>). 100% pure Lucide icons (zero emojis).

import React, { FC, useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Filter,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  MapPin,
  Cpu,
  Navigation,
  CheckCircle2,
  Send,
  X,
  Camera,
  Lock,
  Layers,
  GripHorizontal,
  Plus,
  Minus,
  Crosshair,
  Map as MapIcon,
  SlidersHorizontal,
  AlertTriangle,
  Phone
} from 'lucide-react';
import {
  RADAR_POINTER_CATEGORIES,
  MEDIC_ALLOWED_POINTER_CATEGORIES,
  NON_MEDIC_POINTER_CATEGORIES,
  NON_INCIDENT_POINTER_META,
  SVG_NON_INCIDENT,
  RadarPointerCategoryMeta,
  resolvePointerCategory,
  resolveIncidentBeaconVisual,
  resolveResponderBadgeVisual,
  resolveIncidentInvolvedAgencies,
  isIncidentVisibleToViewer,
  getMedicPointerSettings,
  saveMedicPointerSettings,
  formatDateTimeWithSecondsAmPm,
  shouldPulseIncidentBeacon,
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses,
  AGENCY_BRAND_COLORS,
  WORKING_PROGRESS_COLOR
} from './radarPointerCategories';
import {
  normalizeIncidentId,
  isTerminalDispatchStatus,
  normalizeDispatchedAgency,
  computeActiveDispatchedUnits,
  isIncidentAlreadyDispatched,
  summarizeDispatchedAgencies
} from './dispatchStateHelpers';
import { ImageLightboxModal, LightboxMediaItem } from './ImageLightboxModal';
import { AuthenticatedImage } from './AuthenticatedImage';
import { DeployRespondersModal } from './DeployRespondersModal';
import { ResponderClosureEvidenceModal } from './ResponderClosureEvidenceModal';
import {
  ReportItem,
  TaggedColleagueItem,
  DispatchedUnitSummary,
  getReportDispatchedUnits,
  sendNonIncidentWarning
} from '@/Endpoints/reportsApi';
import {
  DutyUnit,
  DispatchRequestRecord,
  getDispatchRequests
} from '@/Endpoints/responderOpsApi';
import {
  calculateHaversineDistanceKm,
  calculateDynamicEtaMinutes,
  isValidGeoCoords,
  isWithinKatipunanBounds
} from '@/Libs/Map/mapAccuracy';
import { encodePlusCode } from '@/Libs/Map/plusCode';
import {
  isRawCoordinateLabel,
  isStaleOrGenericAddressForCoords,
  resolveDisplayLocationLabel,
  resolveStreetAddressAsync
} from '@/Libs/Map/addressResolver';
import { useFluidResposiveness, useDraggable } from '@/Hooks';

export interface IncidentPinData {
  id: string;
  title?: string;
  type: string;
  status: 'critical' | 'active' | 'resolved' | 'InProgress' | 'WorkingProgress' | 'Responded' | 'Verified' | 'Closed' | string;
  statusLabel?: string;
  place: string;
  locationLabel?: string;
  lat: number;
  lng: number;
  category?: string;
  pointerCategory?: string;
  pointerIconType?: string | null;
  severity?: string;
  ipAddress?: string;
  reporterContactNumber?: string | null;
  evidenceUrl?: string;
  evidenceImages?: Array<LightboxMediaItem | string>;
  verifiedAt?: string | number | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  aiVerificationStatus?: string | null;
  closureSummary?: string | null;
  closureApprovalMode?: string | null;
  taggedColleagues?: TaggedColleagueItem[];
  reportedAt?: string;
  isBlurry?: boolean;
  requiresManualVerification?: boolean;
  recommendedAgency?: string;
  gpsAccuracyMeters?: number;
  description?: string;
  allocatedUnitId?: string | null;
  allocatedUnitCode?: string | null;
  dispatchedUnits?: DispatchedUnitSummary[];
  displayPrefix?: string;
  isFixture?: boolean;
  rawReportedAt?: string | number | null;
  visibilityScope?: string | null;
  involvedAgencies?: string[];
  isOwnReport?: boolean;
}

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  title: string;
  displayPrefix?: string;
  locationLabel?: string;
  severity?: 'critical' | 'moderate' | 'low' | string;
  type?: 'gps' | 'fixture' | 'incident' | string;
  category?: string;
  pointerCategory?: string;
  pointerIconType?: string | null;
  agency?: string;
  description?: string;
  status?: string;
  ipAddress?: string;
  reporterContactNumber?: string | null;
  evidenceUrl?: string;
  reportedAt?: string | number | null;
  verifiedAt?: string | number | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  aiVerificationStatus?: string | null;
  closureSummary?: string | null;
  closureApprovalMode?: string | null;
  taggedColleagues?: TaggedColleagueItem[];
  isBlurry?: boolean;
  requiresManualVerification?: boolean;
  gpsAccuracyMeters?: number;
  allocatedUnitId?: string | null;
  allocatedUnitCode?: string | null;
  dispatchedUnits?: DispatchedUnitSummary[];
  visibilityScope?: string | null;
  involvedAgencies?: string[];
  isOwnReport?: boolean;
}

export interface ResponderMapUnit {
  id: string;
  unitCode?: string;
  name?: string;
  lat: number;
  lng: number;
  status?: string;
  agency?: string;
}

export interface SatelliteCommandMapProps {
  incidents?: IncidentPinData[];
  markers?: MapMarker[];
  responders?: ResponderMapUnit[];
  selectedIncidentId?: string | null;
  onSelectIncident?: (incident: IncidentPinData) => void;
  onRequestDeploy?: (incident: IncidentPinData) => void;
  onModifyDeploy?: (incident: IncidentPinData) => void;
  onOpenClosureEvidence?: (incident: IncidentPinData) => void;
  dispatchRequests?: DispatchRequestRecord[];
  onExpandMap?: () => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  centerLat?: number;
  centerLng?: number;
  height?: string | number;
  roleFilter?: string;
  isAdminViewer?: boolean;
  showMedicHud?: boolean;
  onMapReady?: (map: L.Map) => void;
  className?: string;
  isMinimap?: boolean;
  onCloseCallout?: () => void;
  hideZoomControls?: boolean;
}

interface PinLifecycleState {
  isWorkingProgress: boolean;
  isDone: boolean;
}

const computePinLifecycle = (
  inc: Pick<IncidentPinData, 'status' | 'resolvedAt' | 'closedAt'>
): PinLifecycleState => {
  const statusLower = (inc.status || '').trim().toLowerCase();
  const doneTsRaw = inc.resolvedAt || inc.closedAt || null;
  const isDone =
    statusLower === 'resolved' ||
    statusLower === 'closed' ||
    Boolean(doneTsRaw);
  const isWorkingProgress =
    !isDone &&
    (statusLower === 'inprogress' ||
      statusLower === 'workingprogress' ||
      statusLower === 'in_progress');

  return {
    isWorkingProgress,
    isDone
  };
};

const toCoordKey = (lat: number, lng: number): string => {
  const plusCode = encodePlusCode(lat, lng, 11);
  return plusCode || `${lat.toFixed(5)},${lng.toFixed(5)}`;
};

const isCivilianGpsMarker = (m: MapMarker, isCivilianViewer: boolean): boolean => {
  const lowerId = (m.id || '').trim().toLowerCase();
  const lowerTitle = (m.title || '').trim().toLowerCase();
  if (
    lowerId === 'citizen-gps' ||
    lowerId.startsWith('citizen-') ||
    lowerTitle.includes('your location') ||
    lowerTitle.includes('your live gps')
  ) {
    return true;
  }
  return m.type === 'gps' && isCivilianViewer && !lowerId.startsWith('unit-') && !m.agency;
};

const resolveCoordinateStreetAddress = (
  inc: Pick<IncidentPinData, 'lat' | 'lng' | 'locationLabel' | 'place' | 'isFixture'>,
  resolvedByCoord: Record<string, string>
): string => {
  const lat = Number(inc.lat);
  const lng = Number(inc.lng);
  const key = toCoordKey(lat, lng);
  const cachedAsync = resolvedByCoord[key];
  const validCachedAsync =
    cachedAsync &&
    !isRawCoordinateLabel(cachedAsync) &&
    !isStaleOrGenericAddressForCoords(cachedAsync, lat, lng)
      ? cachedAsync.trim()
      : null;

  const isLabelStaleOrRaw =
    !inc.locationLabel ||
    isRawCoordinateLabel(inc.locationLabel) ||
    isStaleOrGenericAddressForCoords(inc.locationLabel, lat, lng);

  if ((isLabelStaleOrRaw || inc.isFixture) && validCachedAsync) {
    return resolveDisplayLocationLabel(validCachedAsync, lat, lng);
  }

  if (!isLabelStaleOrRaw && inc.locationLabel) {
    return resolveDisplayLocationLabel(inc.locationLabel, lat, lng);
  }

  return resolveDisplayLocationLabel(inc.place, lat, lng);
};

const normalizeIncidentForAction = (inc: IncidentPinData): IncidentPinData => {
  const cleanId = normalizeIncidentId(inc.id);
  const trimmedContact = inc.reporterContactNumber?.trim() || null;
  if (cleanId === inc.id && trimmedContact === (inc.reporterContactNumber ?? null)) {
    return inc;
  }
  return {
    ...inc,
    id: cleanId,
    reporterContactNumber: trimmedContact
  };
};

const buildFallbackReportItem = (inc: IncidentPinData, displayPlace: string): ReportItem => ({
  id: inc.id,
  referenceCode: inc.id,
  reporterId: '',
  reporterName: 'Field Reporter',
  reporterRole: 'Civilian',
  title: inc.title || inc.type || 'Active Incident',
  note: inc.description || '',
  category: inc.category || 'MedicalEmergency',
  severity: inc.severity || 'High',
  status: inc.status || 'Active',
  latitude: inc.lat,
  longitude: inc.lng,
  locationLabel: displayPlace,
  hasImage: Boolean(inc.evidenceUrl),
  imageUrl: inc.evidenceUrl || null,
  allocatedUnitId: inc.allocatedUnitId || null,
  allocatedUnitCode: inc.allocatedUnitCode || null,
  createdAt: inc.reportedAt || new Date().toISOString(),
  verifiedAt: inc.verifiedAt ? String(inc.verifiedAt) : null,
  resolvedAt: inc.resolvedAt || null,
  closedAt: inc.closedAt || null,
  gpsAccuracyMeters: inc.gpsAccuracyMeters || null,
  isHardwareGeolocated: true,
  isBlurry: Boolean(inc.isBlurry),
  requiresManualVerification: Boolean(inc.requiresManualVerification),
  recommendedAgencyUnit: inc.recommendedAgency || null,
  pointerIconType: inc.pointerIconType ?? null,
  aiVerificationStatus: inc.aiVerificationStatus || null,
  closureSummary: inc.closureSummary || null,
  closureApprovalMode: inc.closureApprovalMode || null,
  reporterContactNumber: inc.reporterContactNumber?.trim() || null,
  taggedColleagues: inc.taggedColleagues || []
});

type GoogleMapLayerMode = 'hybrid' | 'roadmap' | 'satellite' | 'terrain';

const GOOGLE_MAP_LAYER_OPTIONS: ReadonlyArray<{
  mode: GoogleMapLayerMode;
  label: string;
  lyrs: string;
}> = [
  { mode: 'hybrid', label: 'Hybrid', lyrs: 'y' },
  { mode: 'roadmap', label: 'Roadmap', lyrs: 'm' },
  { mode: 'satellite', label: 'Satellite', lyrs: 's' },
  { mode: 'terrain', label: 'Terrain', lyrs: 'p' }
];

const GOOGLE_LAYER_LYRS_MAP: Record<GoogleMapLayerMode, string> = {
  hybrid: 'y',
  roadmap: 'm',
  satellite: 's',
  terrain: 'p'
};

const buildGoogleTileUrl = (lyrs: string): string =>
  `https://{s}.google.com/vt/lyrs=${lyrs}&x={x}&y={y}&z={z}`;

const GOOGLE_TILE_SUBDOMAINS: string[] = ['mt0', 'mt1', 'mt2', 'mt3'];

const createOptimizedGoogleTileLayer = (
  lyrs: string,
  opacity: number,
  zIndex: number,
  attribution: string
): L.TileLayer =>
  L.tileLayer(buildGoogleTileUrl(lyrs), {
    subdomains: GOOGLE_TILE_SUBDOMAINS,
    maxNativeZoom: MAX_KATIPUNAN_ZOOM,
    maxZoom: MAX_KATIPUNAN_ZOOM,
    keepBuffer: 4,
    updateWhenIdle: false,
    updateWhenZooming: false,
    detectRetina: false,
    opacity,
    zIndex,
    attribution
  });

// Katipunan, Zamboanga del Norte (7109) Municipal Sector Geofence & Strategic Bounding Box
// (Matching exact territorial boundary from Nabilid/Tuburan on the West to Malugas/Punta on the East)
export const KATIPUNAN_SECTOR_BOUNDS: [[number, number], [number, number]] = [
  [8.4720, 123.2100], // Southwest inland sector (encompassing Tuburan/Nabilid south)
  [8.5380, 123.3550]  // Northeast coastal sector (encompassing Punta/Malugas north)
];

// Max pan boundary box with strict viscosity (firmly locks camera inside Katipunan jurisdiction)
export const KATIPUNAN_MAX_PAN_BOUNDS: [[number, number], [number, number]] = [
  [8.4350, 123.1600], // Southwest hard boundary stop
  [8.5750, 123.3950]  // Northeast hard boundary stop
];

export const KATIPUNAN_CENTER: [number, number] = [8.51145, 123.28261];
export const DEFAULT_KATIPUNAN_ZOOM = 15.25;
export const MIN_KATIPUNAN_ZOOM = 12; // Strictly locks minimum zoom to Katipunan Municipal Sector
export const MAX_KATIPUNAN_ZOOM = 20; // Ultra-high resolution Google Maps zoom
const BOUNDS_PADDING: [number, number] = [16, 16];
const MIN_ACCURACY_RADIUS_METERS = 15;
const PAN_DURATION_SECONDS = 0.8;

export const SatelliteCommandMap: FC<SatelliteCommandMapProps> = ({
  incidents = [],
  markers = [],
  responders = [],
  selectedIncidentId,
  onSelectIncident,
  onRequestDeploy,
  onModifyDeploy,
  onOpenClosureEvidence,
  dispatchRequests: dispatchRequestsProp,
  onExpandMap,
  isExpanded,
  onToggleExpand,
  centerLat,
  centerLng,
  height,
  roleFilter,
  isAdminViewer = false,
  showMedicHud = false,
  onMapReady,
  className = 'mapview__map',
  isMinimap: isMinimapProp = false,
  onCloseCallout,
  hideZoomControls = false
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const baseTileLayersRef = useRef<Partial<Record<GoogleMapLayerMode, L.TileLayer>>>({});
  const trafficTileLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const accuracyCirclesLayerRef = useRef<L.LayerGroup | null>(null);
  const dispatchRoutesLayerRef = useRef<L.LayerGroup | null>(null);
  const respondersLayerRef = useRef<L.LayerGroup | null>(null);
  const civilianGpsLayerRef = useRef<L.LayerGroup | null>(null);
  const radarRingsLayerRef = useRef<L.LayerGroup | null>(null);
  const closedIncidentIdRef = useRef<string | null>(null);
  const markerInstancesRef = useRef<
    Map<string, { marker: L.Marker; circle?: L.Circle; staticKey: string; lastZIndex: number }>
  >(new Map());
  const requestedGeocodeKeysRef = useRef<Set<string>>(new Set());
  const onSelectIncidentRef = useRef(onSelectIncident);
  onSelectIncidentRef.current = onSelectIncident;
  const prevSelectedIncidentIdRef = useRef<string | null | undefined>(selectedIncidentId);
  const latestIncidentByIdRef = useRef<
    Map<string, IncidentPinData & { categoryMeta: RadarPointerCategoryMeta }>
  >(new Map());

  const [sortMode, setSortMode] = useState<'ALL' | 'FOR_MEDICS'>('ALL');
  const [mapLayerMode, setMapLayerMode] = useState<GoogleMapLayerMode>('hybrid');
  const [showTrafficLayer, setShowTrafficLayer] = useState<boolean>(false);
  const [pointerSettings, setPointerSettings] = useState(() => getMedicPointerSettings());
  const [showLegendDrawer, setShowLegendDrawer] = useState<boolean>(false);
  const [isExpandedFullscreen, setIsExpandedFullscreen] = useState<boolean>(false);
  const [activePointer, setActivePointer] = useState<IncidentPinData | null>(null);
  const activePointerRef = useRef<IncidentPinData | null>(null);
  activePointerRef.current = activePointer;
  const [lightboxOpen, setLightboxOpen] = useState<boolean>(false);
  const [calloutPoint, setCalloutPoint] = useState<{ x: number; y: number } | null>(null);
  const [isDeployModalOpen, setIsDeployModalOpen] = useState<boolean>(false);
  const [deployModalMode, setDeployModalMode] = useState<'deploy' | 'modify'>('deploy');
  const [deployTargetIncident, setDeployTargetIncident] = useState<IncidentPinData | null>(null);
  const [closureTargetIncident, setClosureTargetIncident] = useState<IncidentPinData | null>(null);
  const [resolvedAddressesByCoord, setResolvedAddressesByCoord] = useState<Record<string, string>>({});
  const [internalDispatchRequests, setInternalDispatchRequests] = useState<DispatchRequestRecord[]>([]);
  const [hydratedDispatchedByReportId, setHydratedDispatchedByReportId] = useState<
    Record<string, DispatchedUnitSummary[]>
  >({});
  const [localPinOverrideById, setLocalPinOverrideById] = useState<
    Record<string, Partial<IncidentPinData>>
  >({});
  const [isSendingNonIncidentWarning, setIsSendingNonIncidentWarning] = useState<boolean>(false);
  const [nonIncidentWarningError, setNonIncidentWarningError] = useState<string | null>(null);
  const requestedDispatchedIdsRef = useRef<Set<string>>(new Set());

  const isCivilianViewer = useMemo(
    () => (roleFilter || '').trim().toLowerCase() === 'civilian',
    [roleFilter]
  );

  const isViewerMedic = useMemo(
    () =>
      !isAdminViewer &&
      ((roleFilter || '').toUpperCase().includes('MEDIC') ||
        (roleFilter || '').toUpperCase().includes('RHU')),
    [isAdminViewer, roleFilter]
  );

  const lastFocusedIdRef = useRef<string | null>(null);
  const animFrameRef = useRef<number | null>(null);

  const { position: dragOffset, dragHandleProps } = useDraggable({
    resetKey: activePointer?.id || null
  });

  const { isMobile, isTablet } = useFluidResposiveness();
  const effectiveExpanded = isExpanded !== undefined ? isExpanded : isExpandedFullscreen;
  const effectiveDispatchRequests =
    dispatchRequestsProp !== undefined ? dispatchRequestsProp : internalDispatchRequests;

  // Fetch active dispatch requests internally if parent didn't pass dispatchRequests prop
  useEffect(() => {
    if (isCivilianViewer) return;
    let isMounted = true;

    const refreshDispatchTelemetry = () => {
      if (dispatchRequestsProp === undefined) {
        getDispatchRequests()
          .then((records) => {
            if (isMounted) {
              setInternalDispatchRequests(Array.isArray(records) ? records : []);
            }
          })
          .catch(() => {
            // Non-blocking fallback
          });
      }

      const currentActive = activePointerRef.current;
      if (currentActive && !currentActive.isFixture) {
        const cleanId = normalizeIncidentId(currentActive.id);
        requestedDispatchedIdsRef.current.add(cleanId);
        getReportDispatchedUnits(cleanId)
          .then((units) => {
            if (isMounted && Array.isArray(units)) {
              const activeOnly = units.filter((u) => !isTerminalDispatchStatus(u.dispatchStatus));
              setHydratedDispatchedByReportId((prev) => ({
                ...prev,
                [cleanId]: activeOnly
              }));
              setLocalPinOverrideById((prev) => {
                const prevOverride = prev[cleanId];
                const curStatus = (prevOverride?.status || currentActive.status || '').trim();
                const curStatusLower = curStatus.toLowerCase();
                const nextStatus =
                  activeOnly.length === 0 &&
                  (curStatusLower === 'allocated' || curStatusLower === 'dispatched')
                    ? 'Verified'
                    : curStatus || (activeOnly.length > 0 ? 'Allocated' : 'Verified');
                return {
                  ...prev,
                  [cleanId]: {
                    ...prevOverride,
                    status: nextStatus,
                    allocatedUnitId: activeOnly[0]?.unitId ?? null,
                    allocatedUnitCode: activeOnly[0]?.unitCode ?? null,
                    dispatchedUnits: activeOnly
                  }
                };
              });
            }
          })
          .catch(() => {
            // Non-blocking fallback
          });
      }
    };

    if (dispatchRequestsProp === undefined) {
      getDispatchRequests()
        .then((records) => {
          if (isMounted) {
            setInternalDispatchRequests(Array.isArray(records) ? records : []);
          }
        })
        .catch(() => {
          // Non-blocking fallback
        });
    }

    const handleRealtimeEvent = (event: Event) => {
      requestedDispatchedIdsRef.current.clear();

      const customEvent = event as CustomEvent<Record<string, unknown> | undefined>;
      const detail = customEvent?.detail;
      const rawEventId =
        detail && typeof detail === 'object'
          ? String(detail.reportId || detail.incidentId || detail.id || '')
          : '';
      const eventReportId = normalizeIncidentId(rawEventId);

      if (eventReportId && detail && Array.isArray(detail.activeDispatchedUnits)) {
        const nextUnits = (detail.activeDispatchedUnits as DispatchedUnitSummary[]).filter(
          (u) => !isTerminalDispatchStatus(u.dispatchStatus)
        );
        const nextAllocId = nextUnits[0]?.unitId ?? null;
        const nextAllocCode = nextUnits[0]?.unitCode ?? null;
        const currentActiveStatus =
          activePointerRef.current && normalizeIncidentId(activePointerRef.current.id) === eventReportId
            ? (activePointerRef.current.status || '').trim()
            : '';
        const currentStatusLower = currentActiveStatus.toLowerCase();
        const isPreservedProgress =
          currentStatusLower === 'inprogress' ||
          currentStatusLower === 'workingprogress' ||
          currentStatusLower === 'in_progress';
        const nextStatus =
          nextUnits.length > 0
            ? isPreservedProgress
              ? currentActiveStatus
              : 'Allocated'
            : 'Verified';

        setHydratedDispatchedByReportId((prev) => ({
          ...prev,
          [eventReportId]: nextUnits
        }));
        setLocalPinOverrideById((prev) => ({
          ...prev,
          [eventReportId]: {
            status: nextStatus,
            allocatedUnitId: nextAllocId,
            allocatedUnitCode: nextAllocCode,
            dispatchedUnits: nextUnits
          }
        }));
        setActivePointer((prev) =>
          prev && normalizeIncidentId(prev.id) === eventReportId
            ? {
                ...prev,
                status: nextStatus,
                allocatedUnitId: nextAllocId,
                allocatedUnitCode: nextAllocCode,
                dispatchedUnits: nextUnits
              }
            : prev
        );
      } else if (eventReportId) {
        setHydratedDispatchedByReportId((prev) => {
          if (!(eventReportId in prev)) return prev;
          const next = { ...prev };
          delete next[eventReportId];
          return next;
        });
        setLocalPinOverrideById((prev) => {
          if (!(eventReportId in prev)) return prev;
          const next = { ...prev };
          delete next[eventReportId];
          return next;
        });
      }

      refreshDispatchTelemetry();
    };

    window.addEventListener('resqtrack:report', handleRealtimeEvent);
    window.addEventListener('resqtrack:notification', handleRealtimeEvent);

    return () => {
      isMounted = false;
      window.removeEventListener('resqtrack:report', handleRealtimeEvent);
      window.removeEventListener('resqtrack:notification', handleRealtimeEvent);
    };
  }, [dispatchRequestsProp, isCivilianViewer]);

  // Real-time calculation of callout pixel position anchored to active pointer with requestAnimationFrame throttling
  const updateCalloutPosition = useCallback(() => {
    if (!mapInstanceRef.current || !activePointer) {
      setCalloutPoint(null);
      return;
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
    }
    animFrameRef.current = requestAnimationFrame(() => {
      try {
        const map = mapInstanceRef.current;
        if (!map) return;
        const pt = map.latLngToContainerPoint([activePointer.lat, activePointer.lng]);
        setCalloutPoint((prev) => {
          if (prev && Math.abs(prev.x - pt.x) < 0.4 && Math.abs(prev.y - pt.y) < 0.4) {
            return prev;
          }
          return { x: pt.x, y: pt.y };
        });
      } catch {
        setCalloutPoint(null);
      }
    });
  }, [activePointer]);

  // Smooth, non-jittering single camera transition to focused incident with stability check
  const smoothlyFocusIncident = useCallback((inc: IncidentPinData, isUserClick = false) => {
    if (!mapInstanceRef.current) return;
    const map = mapInstanceRef.current;

    // Prevent duplicate camera interruptions if already focused on this incident
    if (lastFocusedIdRef.current === inc.id && !isUserClick) {
      return;
    }
    lastFocusedIdRef.current = inc.id;

    try {
      // Check if incident marker is already comfortably within visible map viewport
      const pt = map.latLngToContainerPoint([inc.lat, inc.lng]);
      const size = map.getSize();
      const padX = size.x * 0.12;
      const padY = size.y * 0.15;
      const isComfortablyInView =
        pt.x >= padX && pt.x <= size.x - padX &&
        pt.y >= padY && pt.y <= size.y - padY;

      // If already comfortably visible, keep the map rock-solid and stable with ZERO shaking
      if (isComfortablyInView) {
        return;
      }

      // If outside view, pan gently and stably to bring the marker into view
      map.panTo([inc.lat, inc.lng], {
        animate: true,
        duration: 0.32,
        easeLinearity: 0.2
      });
    } catch {
      // Safe pan fallback
    }
  }, []);

  const smoothlyFocusIncidentRef = useRef(smoothlyFocusIncident);
  smoothlyFocusIncidentRef.current = smoothlyFocusIncident;

  useEffect(() => {
    updateCalloutPosition();
    const map = mapInstanceRef.current;
    if (!map) return;
    map.on('move', updateCalloutPosition);
    map.on('moveend', updateCalloutPosition);
    map.on('zoom', updateCalloutPosition);
    map.on('zoomend', updateCalloutPosition);
    return () => {
      map.off('move', updateCalloutPosition);
      map.off('moveend', updateCalloutPosition);
      map.off('zoom', updateCalloutPosition);
      map.off('zoomend', updateCalloutPosition);
    };
  }, [updateCalloutPosition]);

  useEffect(() => {
    updateCalloutPosition();
  }, [activePointer, updateCalloutPosition]);

  useEffect(() => {
    if (!mapContainerRef.current) return;
    const observer = new ResizeObserver(() => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.invalidateSize();
        updateCalloutPosition();
      }
    });
    observer.observe(mapContainerRef.current);
    return () => observer.disconnect();
  }, [updateCalloutPosition]);

  useEffect(() => {
    const t1 = window.setTimeout(() => {
      mapInstanceRef.current?.invalidateSize();
      updateCalloutPosition();
    }, 60);
    const t2 = window.setTimeout(() => {
      mapInstanceRef.current?.invalidateSize();
      updateCalloutPosition();
    }, 240);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [effectiveExpanded]);

  // Sync medic pointer settings from localStorage / custom event
  useEffect(() => {
    const handleSettingsSync = () => {
      setPointerSettings(getMedicPointerSettings());
    };
    window.addEventListener('resqtrack:medic-pointer-settings', handleSettingsSync);
    window.addEventListener('storage', handleSettingsSync);
    return () => {
      window.removeEventListener('resqtrack:medic-pointer-settings', handleSettingsSync);
      window.removeEventListener('storage', handleSettingsSync);
    };
  }, []);

  // Extract civilian live GPS markers so Civilian maps always show the user's real position + accuracy circle
  const civilianGpsMarkers = useMemo(() => {
    const list: Array<{
      id: string;
      title: string;
      lat: number;
      lng: number;
      accuracyMeters: number;
      locationLabel?: string;
    }> = [];

    markers.forEach((m) => {
      if (!isCivilianGpsMarker(m, isCivilianViewer)) return;
      const lat = Number(m.lat);
      const lng = Number(m.lng);
      if (!isValidGeoCoords(lat, lng)) return;
      const rawAcc =
        typeof m.gpsAccuracyMeters === 'number' && Number.isFinite(m.gpsAccuracyMeters)
          ? m.gpsAccuracyMeters
          : 25;
      const accuracyMeters = Math.max(MIN_ACCURACY_RADIUS_METERS, Math.min(rawAcc, 500));
      list.push({
        id: m.id,
        title: m.title || 'Your Live GPS',
        lat,
        lng,
        accuracyMeters,
        locationLabel: m.locationLabel
      });
    });

    return list;
  }, [markers, isCivilianViewer]);

  // Normalizes all responder units from both `responders` prop and `markers` where type === 'gps' (excluding civilian GPS)
  const allResponderUnits = useMemo(() => {
    const list: Array<{
      id: string;
      name: string;
      lat: number;
      lng: number;
      agency?: string;
      status?: string;
    }> = [];

    if (responders && responders.length > 0) {
      responders.forEach((r) => {
        const lat = Number(r.lat);
        const lng = Number(r.lng);
        if (!Number.isNaN(lat) && !Number.isNaN(lng) && !(lat === 0 && lng === 0)) {
          list.push({
            id: r.id,
            name: r.unitCode || r.name || `Unit ${r.id}`,
            lat,
            lng,
            agency: r.agency,
            status: r.status
          });
        }
      });
    }

    markers.forEach((m) => {
      if (m.type === 'gps') {
        if (isCivilianGpsMarker(m, isCivilianViewer)) {
          return;
        }
        const lat = Number(m.lat);
        const lng = Number(m.lng);
        if (Number.isNaN(lat) || Number.isNaN(lng) || (lat === 0 && lng === 0)) return;
        const alreadyExists = list.some(
          (u) => u.id === m.id || u.id === m.id.replace('unit-', '') || `unit-${u.id}` === m.id
        );
        if (!alreadyExists) {
          list.push({
            id: m.id,
            name: m.title || `Unit ${m.id}`,
            lat,
            lng,
            agency: m.agency,
            status: m.status
          });
        }
      }
    });

    return list;
  }, [responders, markers, isCivilianViewer]);

  const getExtractedStreetAddress = useCallback(
    (inc: Pick<IncidentPinData, 'lat' | 'lng' | 'locationLabel' | 'place' | 'isFixture'>): string =>
      resolveCoordinateStreetAddress(inc, resolvedAddressesByCoord),
    [resolvedAddressesByCoord]
  );

  // Merge `incidents` and `markers` into a unified enriched list with 17-category resolution
  // Excludes responder units (type === 'gps') which are rendered separately
  const unifiedIncidents: Array<IncidentPinData & { categoryMeta: RadarPointerCategoryMeta }> =
    useMemo(() => {
      const combined: IncidentPinData[] = [];
      incidents.forEach((inc) => {
        const lat = Number(inc.lat);
        const lng = Number(inc.lng);
        if (Number.isNaN(lat) || Number.isNaN(lng) || (lat === 0 && lng === 0)) return;
        combined.push({
          ...inc,
          lat,
          lng,
          reporterContactNumber: inc.reporterContactNumber?.trim() || null,
          place: resolveCoordinateStreetAddress(
            {
              lat,
              lng,
              locationLabel: inc.locationLabel,
              place: inc.place,
              isFixture: inc.isFixture
            },
            resolvedAddressesByCoord
          )
        });
      });

      markers.forEach((m) => {
        if (m.type === 'gps' || isCivilianGpsMarker(m, isCivilianViewer)) return;
        if (!combined.some((inc) => inc.id === m.id)) {
          const lat = Number(m.lat);
          const lng = Number(m.lng);
          if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) return;

          const isFixture = m.type === 'fixture';
          const extractedPlace = resolveCoordinateStreetAddress(
            {
              lat,
              lng,
              locationLabel: m.locationLabel,
              place: '',
              isFixture
            },
            resolvedAddressesByCoord
          );

          combined.push({
            id: m.id,
            title: m.title,
            type: m.title,
            status: m.status || (m.severity === 'critical' ? 'critical' : 'active'),
            statusLabel: m.status || m.severity || 'Active',
            place: extractedPlace,
            locationLabel: m.locationLabel,
            lat,
            lng,
            category: m.category,
            pointerCategory: m.pointerCategory,
            pointerIconType: m.pointerIconType,
            severity: m.severity,
            ipAddress: m.ipAddress,
            reporterContactNumber: m.reporterContactNumber?.trim() || null,
            evidenceUrl: m.evidenceUrl,
            reportedAt: m.reportedAt ? String(m.reportedAt) : undefined,
            verifiedAt: m.verifiedAt,
            resolvedAt: m.resolvedAt,
            closedAt: m.closedAt,
            aiVerificationStatus: m.aiVerificationStatus,
            closureSummary: m.closureSummary,
            closureApprovalMode: m.closureApprovalMode,
            taggedColleagues: m.taggedColleagues,
            isBlurry: Boolean(m.isBlurry),
            requiresManualVerification: m.requiresManualVerification,
            recommendedAgency: m.agency,
            gpsAccuracyMeters: m.gpsAccuracyMeters,
            description: m.description,
            allocatedUnitId: m.allocatedUnitId,
            allocatedUnitCode: m.allocatedUnitCode,
            dispatchedUnits: m.dispatchedUnits,
            displayPrefix: m.displayPrefix,
            isFixture,
            visibilityScope: m.visibilityScope,
            involvedAgencies: m.involvedAgencies,
            isOwnReport: m.isOwnReport
          });
        }
      });

      return combined.map((inc, index) => {
        const explicitMatch =
          inc.pointerCategory ||
          inc.category ||
          inc.type ||
          inc.pointerIconType ||
          inc.aiVerificationStatus ||
          inc.description ||
          inc.title
            ? resolvePointerCategory({
                pointerCategory: inc.pointerCategory,
                category: inc.category,
                type: inc.type,
                title: inc.title || inc.place,
                description: inc.description,
                severity: inc.severity,
                pointerIconType: inc.pointerIconType,
                aiVerificationStatus: inc.aiVerificationStatus,
                id: inc.id
              })
            : RADAR_POINTER_CATEGORIES[index % RADAR_POINTER_CATEGORIES.length];

        const cleanId = normalizeIncidentId(inc.id);
        const hydratedUnits = hydratedDispatchedByReportId[cleanId];
        const pinOverride = localPinOverrideById[cleanId];
        const mergedDispatchedUnits =
          pinOverride?.dispatchedUnits !== undefined
            ? pinOverride.dispatchedUnits
            : hydratedUnits !== undefined
            ? hydratedUnits
            : inc.dispatchedUnits;

        return {
          ...inc,
          ...pinOverride,
          dispatchedUnits: mergedDispatchedUnits,
          ipAddress: inc.ipAddress,
          reporterContactNumber: inc.reporterContactNumber?.trim() || null,
          evidenceUrl: inc.evidenceUrl,
          rawReportedAt: inc.rawReportedAt ?? inc.reportedAt ?? null,
          reportedAt: inc.reportedAt ? formatDateTimeWithSecondsAmPm(inc.reportedAt) : undefined,
          categoryMeta: explicitMatch
        };
      });
    }, [incidents, markers, isCivilianViewer, resolvedAddressesByCoord, hydratedDispatchedByReportId, localPinOverrideById]);

  // Immediately remove solved/closed incidents and enforce strict visibility scope per viewer role
  const visibleIncidents = useMemo(() => {
    return unifiedIncidents.filter((inc) => {
      if (computePinLifecycle(inc).isDone) {
        return false;
      }

      if (
        !isIncidentVisibleToViewer(
          {
            ...inc,
            dispatchedUnits: inc.dispatchedUnits
          },
          roleFilter
        )
      ) {
        return false;
      }

      if (sortMode === 'FOR_MEDICS') {
        if (inc.categoryMeta.isMedicAllowed) return true;
        const involved = resolveIncidentInvolvedAgencies({
          ...inc,
          dispatchedUnits: inc.dispatchedUnits
        });
        return involved.includes('RHU');
      }

      if (isViewerMedic && pointerSettings.hideNonMedicOnSort && !inc.categoryMeta.isMedicAllowed) {
        const involved = resolveIncidentInvolvedAgencies({
          ...inc,
          dispatchedUnits: inc.dispatchedUnits
        });
        if (!involved.includes('RHU')) {
          return false;
        }
      }

      return true;
    });
  }, [unifiedIncidents, roleFilter, sortMode, isViewerMedic, pointerSettings.hideNonMedicOnSort]);

  useEffect(() => {
    const nextMap = new Map<string, IncidentPinData & { categoryMeta: RadarPointerCategoryMeta }>();
    visibleIncidents.forEach((inc) => {
      nextMap.set(inc.id, inc);
    });
    latestIncidentByIdRef.current = nextMap;
  }, [visibleIncidents]);

  // Lazily resolve OSM Nominatim street addresses for visible pins without blocking UI
  useEffect(() => {
    let isCancelled = false;
    visibleIncidents.forEach((inc) => {
      const needsAsyncResolution =
        !inc.locationLabel ||
        isRawCoordinateLabel(inc.locationLabel) ||
        isStaleOrGenericAddressForCoords(inc.locationLabel, inc.lat, inc.lng) ||
        Boolean(inc.isFixture);
      if (!needsAsyncResolution) return;

      const key = toCoordKey(inc.lat, inc.lng);
      const cached = resolvedAddressesByCoord[key];
      if (
        (cached &&
          !isRawCoordinateLabel(cached) &&
          !isStaleOrGenericAddressForCoords(cached, inc.lat, inc.lng)) ||
        requestedGeocodeKeysRef.current.has(key)
      ) {
        return;
      }
      requestedGeocodeKeysRef.current.add(key);

      void resolveStreetAddressAsync(inc.lat, inc.lng)
        .then((resolved) => {
          if (
            !isCancelled &&
            resolved &&
            !isRawCoordinateLabel(resolved) &&
            !isStaleOrGenericAddressForCoords(resolved, inc.lat, inc.lng)
          ) {
            setResolvedAddressesByCoord((prev) =>
              prev[key] === resolved ? prev : { ...prev, [key]: resolved }
            );
          }
        })
        .catch(() => {
          // Ignore transient reverse-geocoding errors; sync corridor address remains active
        });
    });

    return () => {
      isCancelled = true;
    };
  }, [visibleIncidents, resolvedAddressesByCoord]);

  // Auto-close callout immediately when an active pin is resolved/closed or no longer visible
  useEffect(() => {
    if (!activePointer) return;
    const latest = unifiedIncidents.find((i) => i.id === activePointer.id) || activePointer;
    if (computePinLifecycle(latest).isDone) {
      closedIncidentIdRef.current = activePointer.id;
      setActivePointer(null);
      onCloseCallout?.();
      return;
    }
    if (!visibleIncidents.some((inc) => inc.id === activePointer.id)) {
      setActivePointer(null);
    }
  }, [activePointer, unifiedIncidents, visibleIncidents, onCloseCallout]);

  // Initialize Leaflet map
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapInstanceRef.current) return;

    const katipunanBounds = L.latLngBounds(KATIPUNAN_MAX_PAN_BOUNDS[0], KATIPUNAN_MAX_PAN_BOUNDS[1]);
    const hasValidInitialCenter =
      typeof centerLat === 'number' &&
      typeof centerLng === 'number' &&
      isValidGeoCoords(centerLat, centerLng);
    const initialCenter: [number, number] = hasValidInitialCenter
      ? [centerLat, centerLng]
      : KATIPUNAN_CENTER;
    const isInitialOutsideKatipunan =
      hasValidInitialCenter && !isWithinKatipunanBounds(centerLat, centerLng);
    const initialMaxBounds = isInitialOutsideKatipunan
      ? L.latLngBounds(KATIPUNAN_MAX_PAN_BOUNDS[0], KATIPUNAN_MAX_PAN_BOUNDS[1])
          .extend([centerLat - 0.15, centerLng - 0.15])
          .extend([centerLat + 0.15, centerLng + 0.15])
      : katipunanBounds;

    const map = L.map(mapContainerRef.current, {
      zoomControl: false,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      minZoom: isInitialOutsideKatipunan ? 5 : MIN_KATIPUNAN_ZOOM,
      maxZoom: MAX_KATIPUNAN_ZOOM,
      maxBounds: initialMaxBounds,
      maxBoundsViscosity: isInitialOutsideKatipunan ? 0.5 : 0.95,
      attributionControl: true
    }).setView(initialCenter, DEFAULT_KATIPUNAN_ZOOM);

    map.attributionControl.setPosition('bottomleft');
    map.setMaxBounds(initialMaxBounds);

    const initialBaseLayer = createOptimizedGoogleTileLayer(
      GOOGLE_LAYER_LYRS_MAP[mapLayerMode],
      1,
      2,
      'Map data &copy; Google'
    ).addTo(map);
    baseTileLayersRef.current = { [mapLayerMode]: initialBaseLayer };

    const accuracyCirclesLayer = L.layerGroup().addTo(map);
    const dispatchRoutesLayer = L.layerGroup().addTo(map);
    const radarRingsLayer = L.layerGroup().addTo(map);
    const respondersLayer = L.layerGroup().addTo(map);
    const civilianGpsLayer = L.layerGroup().addTo(map);
    const markersLayer = L.layerGroup().addTo(map);

    accuracyCirclesLayerRef.current = accuracyCirclesLayer;
    dispatchRoutesLayerRef.current = dispatchRoutesLayer;
    radarRingsLayerRef.current = radarRingsLayer;
    respondersLayerRef.current = respondersLayer;
    civilianGpsLayerRef.current = civilianGpsLayer;
    markersLayerRef.current = markersLayer;
    mapInstanceRef.current = map;

    // Firmly center and frame Katipunan Sector & Poblacion cluster matching tactical satellite view
    map.setView(initialCenter, DEFAULT_KATIPUNAN_ZOOM, { animate: false });

    // Outer large concentric radar circles removed so only each UI pointer's own distress pulse waves remain visible.
    radarRingsLayer.clearLayers();

    // Staggered layout size invalidation passes to prevent partial tile clipping
    requestAnimationFrame(() => {
      map.invalidateSize();
      updateCalloutPosition();
    });
    const tInit1 = window.setTimeout(() => {
      map.invalidateSize();
      updateCalloutPosition();
    }, 80);
    const tInit2 = window.setTimeout(() => {
      map.invalidateSize();
      updateCalloutPosition();
    }, 240);
    const tInit3 = window.setTimeout(() => {
      map.invalidateSize();
      updateCalloutPosition();
    }, 650);

    if (onMapReady) {
      onMapReady(map);
    }

    return () => {
      window.clearTimeout(tInit1);
      window.clearTimeout(tInit2);
      window.clearTimeout(tInit3);
      try {
        const anyMap = map as unknown as { _panAnim?: { stop: () => void } };
        if (anyMap._panAnim) {
          anyMap._panAnim.stop();
          anyMap._panAnim = undefined;
        }
        map.off();
        map.stop();
        map.remove();
      } catch {
        // Safe disposal
      }
      mapInstanceRef.current = null;
      baseTileLayersRef.current = {};
      trafficTileLayerRef.current = null;
    };
  }, []);

  // Swap Google Maps base layer cleanly using cached tile layers (instant opacity switch)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    let targetLayer = baseTileLayersRef.current[mapLayerMode];
    if (!targetLayer) {
      targetLayer = createOptimizedGoogleTileLayer(
        GOOGLE_LAYER_LYRS_MAP[mapLayerMode],
        1,
        2,
        'Map data &copy; Google'
      ).addTo(map);
      baseTileLayersRef.current[mapLayerMode] = targetLayer;
    }

    (Object.keys(baseTileLayersRef.current) as GoogleMapLayerMode[]).forEach((modeKey) => {
      const layer = baseTileLayersRef.current[modeKey];
      if (!layer) return;
      const isSelected = modeKey === mapLayerMode;
      layer.setOpacity(isSelected ? 1 : 0);
      layer.setZIndex(isSelected ? 2 : 1);
    });

    if (trafficTileLayerRef.current) {
      trafficTileLayerRef.current.setZIndex(5);
    }
  }, [mapLayerMode]);

  // Toggle Google Maps real-time Traffic overlay without destroying cached traffic tiles
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    if (showTrafficLayer && !trafficTileLayerRef.current) {
      trafficTileLayerRef.current = createOptimizedGoogleTileLayer(
        'h,traffic',
        0.9,
        5,
        'Traffic &copy; Google'
      ).addTo(map);
    }
    if (trafficTileLayerRef.current) {
      trafficTileLayerRef.current.setOpacity(showTrafficLayer ? 0.9 : 0);
      if (showTrafficLayer) {
        trafficTileLayerRef.current.setZIndex(5);
      }
    }
  }, [showTrafficLayer]);

  // Dynamically adapt pan bounds so Katipunan stays framed when local, but real GPS outside Katipunan is never clamped
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const points: Array<[number, number]> = [];
    if (typeof centerLat === 'number' && typeof centerLng === 'number' && isValidGeoCoords(centerLat, centerLng)) {
      points.push([centerLat, centerLng]);
    }
    civilianGpsMarkers.forEach((g) => {
      if (isValidGeoCoords(g.lat, g.lng)) points.push([g.lat, g.lng]);
    });
    visibleIncidents.forEach((inc) => {
      if (isValidGeoCoords(inc.lat, inc.lng)) points.push([inc.lat, inc.lng]);
    });
    allResponderUnits.forEach((u) => {
      if (isValidGeoCoords(u.lat, u.lng)) points.push([u.lat, u.lng]);
    });

    const outsidePoints = points.filter(([lat, lng]) => !isWithinKatipunanBounds(lat, lng));

    if (outsidePoints.length === 0) {
      const katipunanBounds = L.latLngBounds(KATIPUNAN_MAX_PAN_BOUNDS[0], KATIPUNAN_MAX_PAN_BOUNDS[1]);
      map.setMaxBounds(katipunanBounds);
      map.setMinZoom(MIN_KATIPUNAN_ZOOM);
    } else {
      const expandedBounds = L.latLngBounds(KATIPUNAN_MAX_PAN_BOUNDS[0], KATIPUNAN_MAX_PAN_BOUNDS[1]);
      outsidePoints.forEach(([lat, lng]) => {
        expandedBounds.extend([lat - 0.15, lng - 0.15]);
        expandedBounds.extend([lat + 0.15, lng + 0.15]);
      });
      map.setMinZoom(5);
      map.setMaxBounds(expandedBounds);
    }
  }, [centerLat, centerLng, civilianGpsMarkers, visibleIncidents, allResponderUnits]);

  // Smoothly pan when center coordinates change dynamically from outside (never clamping real GPS outside Katipunan)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    if (typeof centerLat !== 'number' || typeof centerLng !== 'number') return;
    if (!isValidGeoCoords(centerLat, centerLng)) return;

    try {
      if (!isWithinKatipunanBounds(centerLat, centerLng)) {
        const expandedBounds = L.latLngBounds(KATIPUNAN_MAX_PAN_BOUNDS[0], KATIPUNAN_MAX_PAN_BOUNDS[1])
          .extend([centerLat - 0.15, centerLng - 0.15])
          .extend([centerLat + 0.15, centerLng + 0.15]);
        map.setMinZoom(5);
        map.setMaxBounds(expandedBounds);
      }

      const cur = map.getCenter();
      const dLat = Math.abs(cur.lat - centerLat);
      const dLng = Math.abs(cur.lng - centerLng);
      if (dLat > 0.25 || dLng > 0.25) {
        map.setView([centerLat, centerLng], Math.max(map.getZoom(), DEFAULT_KATIPUNAN_ZOOM), {
          animate: true
        });
      } else if (dLat > 0.001 || dLng > 0.001) {
        map.panTo([centerLat, centerLng], {
          animate: true,
          duration: 0.32,
          easeLinearity: 0.2
        });
      }
    } catch {
      // Safe fallback
    }
  }, [centerLat, centerLng]);

  const handleRecenterSector = useCallback(() => {
    if (!mapInstanceRef.current) return;
    if (isCivilianViewer) {
      if (civilianGpsMarkers.length > 0) {
        const gps = civilianGpsMarkers[0];
        mapInstanceRef.current.setView([gps.lat, gps.lng], DEFAULT_KATIPUNAN_ZOOM, { animate: true });
        return;
      }
      if (
        typeof centerLat === 'number' &&
        typeof centerLng === 'number' &&
        isValidGeoCoords(centerLat, centerLng)
      ) {
        mapInstanceRef.current.setView([centerLat, centerLng], DEFAULT_KATIPUNAN_ZOOM, { animate: true });
        return;
      }
    }
    mapInstanceRef.current.setView(KATIPUNAN_CENTER, DEFAULT_KATIPUNAN_ZOOM, { animate: true });
  }, [isCivilianViewer, civilianGpsMarkers, centerLat, centerLng]);

  const handleZoomIn = useCallback(() => {
    if (!mapInstanceRef.current) return;
    mapInstanceRef.current.zoomIn();
  }, []);

  const handleZoomOut = useCallback(() => {
    if (!mapInstanceRef.current) return;
    mapInstanceRef.current.zoomOut();
  }, []);

  const handleCloseCallout = useCallback((e?: React.MouseEvent | MouseEvent) => {
    if (e && 'stopPropagation' in e) {
      e.stopPropagation();
    }
    if (activePointer) {
      closedIncidentIdRef.current = activePointer.id;
    } else if (selectedIncidentId) {
      closedIncidentIdRef.current = selectedIncidentId;
    }
    setActivePointer(null);
    onCloseCallout?.();
  }, [activePointer, selectedIncidentId, onCloseCallout]);

  // Keep activePointer coordinates synced when underlying telemetry moves (e.g. 1-BPM beacon)
  useEffect(() => {
    if (!activePointer) return;
    const latest = visibleIncidents.find((i) => i.id === activePointer.id);
    if (
      latest &&
      (Math.abs(latest.lat - activePointer.lat) > 0.00001 ||
        Math.abs(latest.lng - activePointer.lng) > 0.00001)
    ) {
      setActivePointer(latest);
    }
  }, [visibleIncidents, activePointer]);

  // Sync external selectedIncidentId without wiping internal activePointer when parent omits or preserves null
  useEffect(() => {
    const didSelectedIdChange = prevSelectedIncidentIdRef.current !== selectedIncidentId;
    prevSelectedIncidentIdRef.current = selectedIncidentId;
    const currentActive = activePointerRef.current;

    if (!selectedIncidentId) {
      closedIncidentIdRef.current = null;
      if (didSelectedIdChange && lastFocusedIdRef.current !== null && !currentActive?.isFixture) {
        setActivePointer(null);
        lastFocusedIdRef.current = null;
      }
      return;
    }

    if (didSelectedIdChange && closedIncidentIdRef.current !== selectedIncidentId) {
      closedIncidentIdRef.current = null;
    }

    // If the user explicitly closed this callout, do not auto-reopen until closedIncidentIdRef is reset
    if (closedIncidentIdRef.current === selectedIncidentId) {
      return;
    }

    // Do not snap activePointer back if currently showing a fixture unless selectedIncidentId actively changed
    if (currentActive?.isFixture && !didSelectedIdChange) {
      return;
    }

    if (currentActive?.id === selectedIncidentId) {
      lastFocusedIdRef.current = selectedIncidentId;
      return;
    }

    const found = visibleIncidents.find((i) => i.id === selectedIncidentId);
    if (found && found.id !== currentActive?.id) {
      lastFocusedIdRef.current = selectedIncidentId;
      setActivePointer(found);
      if (didSelectedIdChange) {
        smoothlyFocusIncident(found, true);
      }
    }
  }, [
    selectedIncidentId,
    visibleIncidents,
    smoothlyFocusIncident
  ]);

  // Render static 17-category pointers onto Leaflet layer and bind click handlers ONCE per marker
  useEffect(() => {
    const markersLayer = markersLayerRef.current;
    const circlesLayer = accuracyCirclesLayerRef.current;
    if (!markersLayer || !circlesLayer) return;

    const latestMap = new Map<string, IncidentPinData & { categoryMeta: RadarPointerCategoryMeta }>();
    visibleIncidents.forEach((inc) => {
      latestMap.set(inc.id, inc);
    });
    latestIncidentByIdRef.current = latestMap;

    const activeIds = new Set<string>();

    visibleIncidents.forEach((inc) => {
      const lat = Number(inc.lat);
      const lng = Number(inc.lng);
      if (Number.isNaN(lat) || Number.isNaN(lng) || (lat === 0 && lng === 0)) return;
      activeIds.add(inc.id);

      const meta = inc.categoryMeta;
      const lifecycle = computePinLifecycle(inc);
      const isWorkingProgress = lifecycle.isWorkingProgress;

      const iconHintLower = (inc.pointerIconType || '').trim().toLowerCase();
      const catLower = (inc.category || '').trim().toLowerCase();
      const ptrCatLower = (inc.pointerCategory || '').trim().toLowerCase();
      const isNonIncidentPin =
        meta.code === 'NON_INCIDENT' ||
        iconHintLower === 'non-incident' ||
        iconHintLower === 'nonincident' ||
        catLower === 'nonincident' ||
        ptrCatLower === 'nonincident';
      const effectiveMeta = isNonIncidentPin ? NON_INCIDENT_POINTER_META : meta;

      const isRhuInvolved = isViewerMedic
        ? resolveIncidentInvolvedAgencies({
            ...inc,
            dispatchedUnits: inc.dispatchedUnits
          }).includes('RHU')
        : false;

      const isPaleNonMedic =
        isViewerMedic &&
        pointerSettings.paleNonMedicEnabled &&
        !effectiveMeta.isMedicAllowed &&
        !isRhuInvolved;

      const beacon = resolveIncidentBeaconVisual(
        {
          category: inc.category,
          pointerCategory: inc.pointerCategory,
          pointerIconType: inc.pointerIconType,
          aiVerificationStatus: inc.aiVerificationStatus,
          type: inc.type,
          title: inc.title,
          description: inc.description || inc.place,
          severity: inc.severity
        },
        effectiveMeta,
        false
      );

      const pointerBgColor = isWorkingProgress
        ? WORKING_PROGRESS_COLOR
        : isNonIncidentPin
        ? NON_INCIDENT_POINTER_META.color
        : beacon.bgColor;
      const svgMarkup = isNonIncidentPin ? SVG_NON_INCIDENT : beacon.svgMarkup;

      const paleStyle = isPaleNonMedic
        ? 'opacity: 0.38; filter: grayscale(82%);'
        : 'opacity: 1;';

      const statusLower = (inc.status || '').trim().toLowerCase();
      const pulseState = shouldPulseIncidentBeacon({
        status: inc.status,
        verifiedAt: inc.verifiedAt,
        reportedAt: inc.rawReportedAt,
        isResponded: false,
        isFixture: inc.isFixture
      });

      const isBlurryWarning = Boolean(inc.isBlurry) && !isWorkingProgress && !isNonIncidentPin;
      const shouldPulse =
        (pulseState.shouldPulse || isBlurryWarning) &&
        !isPaleNonMedic &&
        !isWorkingProgress &&
        !isNonIncidentPin;
      const isNewUpload = shouldPulse && pulseState.isNewUpload;
      const isFastPulse = isNewUpload || isBlurryWarning;
      const effectivePulseColor = isBlurryWarning ? '#F59E0B' : pointerBgColor;
      const effectiveRingColor = isBlurryWarning ? '#FCD34D' : beacon.ringColor;
      const showNewPill =
        shouldPulse &&
        !isBlurryWarning &&
        (pulseState.isRecentTimestamp ||
          !inc.verifiedAt ||
          statusLower === 'reported' ||
          statusLower === 'submitted');

      const wavePulseHtml = shouldPulse
        ? `
          <div class="resqtrack-wave-ring ${isFastPulse ? 'resqtrack-wave-ring--fast' : ''}" style="border:2px solid ${effectivePulseColor};box-shadow:0 0 14px ${effectivePulseColor};background:${effectivePulseColor}1F;"></div>
          <div class="resqtrack-beat-ring ${isFastPulse ? 'resqtrack-beat-ring--fast' : ''}" style="border:2px solid ${effectiveRingColor};box-shadow:0 0 10px ${effectivePulseColor};"></div>
        `
        : '';

      const statusBadgeHtml = isWorkingProgress
        ? `<span style="position:absolute;top:-14px;left:50%;transform:translateX(-50%);white-space:nowrap;padding:1px 5px;border-radius:9999px;background:${WORKING_PROGRESS_COLOR};color:#FFFFFF;border:1.5px solid #F7F1EA;font-family:monospace;font-size:7.5px;font-weight:800;letter-spacing:0.04em;line-height:1.25;box-shadow:0 2px 6px rgba(217,119,6,0.45);pointer-events:none;z-index:5;">WORKING PROGRESS</span>`
        : isBlurryWarning
        ? '<span class="resqtrack-blur-badge">BLURRY</span>'
        : showNewPill
        ? '<span class="resqtrack-new-badge">NEW</span>'
        : '';

      const dispatchHaloHtml = `<div class="resqtrack-dispatch-halo" data-resqtrack-halo="true" style="display:none;box-shadow:0 0 18px ${effectivePulseColor};"></div>`;

      const coreBadgeClass = isFastPulse ? 'resqtrack-core-beat' : '';
      const coreBoxShadow = isBlurryWarning
        ? '0 0 18px #F59E0B, 0 6px 16px rgba(20,4,10,0.55), 0 0 0 3px #FCD34D88'
        : isNewUpload
        ? `0 0 18px ${pointerBgColor}, 0 6px 16px rgba(20,4,10,0.55), 0 0 0 3px ${beacon.ringColor}88`
        : `0 6px 16px rgba(20,4,10,0.55), 0 0 0 2px ${pointerBgColor}55`;

      const markerZIndexOffset = isNewUpload
        ? 600
        : isBlurryWarning
        ? 450
        : shouldPulse
        ? 250
        : 0;

      const useAssetPng =
        !isNonIncidentPin &&
        !isWorkingProgress &&
        Boolean(beacon.iconImageUrl || effectiveMeta.iconImageUrl);
      const pointerImgUrl = useAssetPng ? beacon.iconImageUrl || effectiveMeta.iconImageUrl || '' : '';
      const pngDropShadow = isBlurryWarning
        ? 'drop-shadow(0 0 8px rgba(245,158,11,0.92))'
        : isNewUpload
        ? `drop-shadow(0 0 8px ${pointerBgColor})`
        : 'drop-shadow(0 4px 10px rgba(20,4,10,0.45))';

      const staticKey = [
        effectiveMeta.code,
        pointerBgColor,
        effectiveRingColor,
        beacon.ariaLabel,
        svgMarkup,
        pointerImgUrl,
        useAssetPng ? 'png' : 'vec',
        isWorkingProgress ? 'wp' : isBlurryWarning ? 'blurry' : isNonIncidentPin ? 'noninc' : 'active',
        isPaleNonMedic ? 'pale' : 'full',
        shouldPulse ? 'pulse' : 'still',
        isFastPulse ? 'new' : 'std',
        showNewPill ? 'pill' : 'nopill'
      ].join('|');

      const pinCoreHtml = useAssetPng
        ? `<img src="${pointerImgUrl}" alt="${beacon.ariaLabel}" class="${coreBadgeClass}" style="position:relative;width:44px;height:48px;object-fit:contain;display:block;pointer-events:none;z-index:2;filter:${pngDropShadow};" />`
        : `<div class="${coreBadgeClass}" style="position:relative;width:38px;height:38px;border-radius:9999px;background:${pointerBgColor};border:2.5px solid #F7F1EA;box-shadow:${coreBoxShadow};display:flex;align-items:center;justify-content:center;color:#FFFFFF;z-index:2;">
              <svg role="img" aria-label="${beacon.ariaLabel}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,0.45));">
                ${svgMarkup}
              </svg>
            </div>
            <div style="width:10px;height:10px;background:${pointerBgColor};border-right:2px solid #F7F1EA;border-bottom:2px solid #F7F1EA;transform:rotate(45deg);margin-top:-6px;z-index:1;box-shadow:2px 2px 6px rgba(0,0,0,0.35);"></div>`;

      const pinHtml = `
          <div data-resqtrack-pin-root="true" style="position:relative;width:44px;height:48px;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;overflow:visible;${paleStyle}transition:opacity 200ms ease;cursor:pointer;">
            ${wavePulseHtml}
            ${dispatchHaloHtml}
            ${statusBadgeHtml}
            ${pinCoreHtml}
          </div>
        `;

      const existing = markerInstancesRef.current.get(inc.id);
      if (existing) {
        const cur = existing.marker.getLatLng();
        if (Math.abs(cur.lat - lat) > 0.00001 || Math.abs(cur.lng - lng) > 0.00001) {
          existing.marker.setLatLng([lat, lng]);
          if (existing.circle) {
            existing.circle.setLatLng([lat, lng]);
          }
        }
        if (existing.staticKey !== staticKey) {
          existing.marker.setIcon(
            L.divIcon({
              className: 'resqtrack-tactical-pointer',
              html: pinHtml,
              iconSize: [44, 48],
              iconAnchor: [22, 46]
            })
          );
          existing.staticKey = staticKey;
        }
        return;
      }

      const pinIcon = L.divIcon({
        className: 'resqtrack-tactical-pointer',
        html: pinHtml,
        iconSize: [44, 48],
        iconAnchor: [22, 46]
      });

      const marker = L.marker([lat, lng], {
        icon: pinIcon,
        zIndexOffset: markerZIndexOffset,
        title: `${effectiveMeta.label} — ${inc.id}`
      });

      const incId = inc.id;
      marker.on('click', (e) => {
        if (e && e.originalEvent) {
          L.DomEvent.stopPropagation(e.originalEvent);
        } else {
          const stoppableEvent = e as unknown as { stopPropagation?: () => void };
          stoppableEvent.stopPropagation?.();
        }
        const latestInc = latestIncidentByIdRef.current.get(incId) || inc;
        closedIncidentIdRef.current = null;
        setActivePointer(latestInc);
        smoothlyFocusIncidentRef.current(latestInc, true);
        onSelectIncidentRef.current?.({
          ...latestInc,
          locationLabel: latestInc.place
        });
      });

      markersLayer.addLayer(marker);
      markerInstancesRef.current.set(inc.id, {
        marker,
        circle: undefined,
        staticKey,
        lastZIndex: markerZIndexOffset
      });
    });

    // Clean up removed or closed markers immediately
    markerInstancesRef.current.forEach((val, id) => {
      if (!activeIds.has(id)) {
        markersLayer.removeLayer(val.marker);
        if (val.circle) circlesLayer.removeLayer(val.circle);
        markerInstancesRef.current.delete(id);
      }
    });
  }, [visibleIncidents, pointerSettings.paleNonMedicEnabled, isViewerMedic]);

  // Lightweight DOM sync for active target halo & pale opacity without calling setIcon()
  useEffect(() => {
    visibleIncidents.forEach((inc) => {
      const entry = markerInstancesRef.current.get(inc.id);
      if (!entry) return;

      const meta = inc.categoryMeta;
      const lifecycle = computePinLifecycle(inc);
      const isWorkingProgress = lifecycle.isWorkingProgress;
      const isRhuInvolved = isViewerMedic
        ? resolveIncidentInvolvedAgencies({
            ...inc,
            dispatchedUnits: inc.dispatchedUnits
          }).includes('RHU')
        : false;
      const isPaleNonMedic =
        isViewerMedic &&
        pointerSettings.paleNonMedicEnabled &&
        !meta.isMedicAllowed &&
        !isRhuInvolved;

      const pulseState = shouldPulseIncidentBeacon({
        status: inc.status,
        verifiedAt: inc.verifiedAt,
        reportedAt: inc.rawReportedAt,
        isResponded: false,
        isFixture: inc.isFixture
      });
      const isNonIncidentPin = meta.code === 'NON_INCIDENT';
      const isBlurryWarning = Boolean(inc.isBlurry) && !isWorkingProgress && !isNonIncidentPin;
      const shouldPulse =
        (pulseState.shouldPulse || isBlurryWarning) &&
        !isPaleNonMedic &&
        !isWorkingProgress &&
        !isNonIncidentPin;
      const isNewUpload = shouldPulse && pulseState.isNewUpload;
      const isTargetDispatch = selectedIncidentId === inc.id || activePointer?.id === inc.id;

      const targetZIndex = isTargetDispatch
        ? 900
        : isNewUpload
        ? 600
        : isBlurryWarning
        ? 450
        : shouldPulse
        ? 250
        : 0;
      if (entry.lastZIndex !== targetZIndex) {
        entry.marker.setZIndexOffset(targetZIndex);
        entry.lastZIndex = targetZIndex;
      }

      const el = entry.marker.getElement();
      if (!el) return;

      const haloEl = el.querySelector('[data-resqtrack-halo="true"]') as HTMLElement | null;
      if (haloEl) {
        const nextDisplay = isTargetDispatch ? 'block' : 'none';
        if (haloEl.style.display !== nextDisplay) {
          haloEl.style.display = nextDisplay;
        }
      }

      const rootEl = el.querySelector('[data-resqtrack-pin-root="true"]') as HTMLElement | null;
      if (rootEl) {
        const nextOpacity = isPaleNonMedic ? '0.38' : '1';
        if (rootEl.style.opacity !== nextOpacity) {
          rootEl.style.opacity = nextOpacity;
        }
      }
    });
  }, [
    visibleIncidents,
    activePointer?.id,
    selectedIncidentId,
    pointerSettings.paleNonMedicEnabled,
    isViewerMedic
  ]);

  // Render pulsing blue/emerald "Your Live GPS" marker + accuracy circle for civilian live GPS pins
  useEffect(() => {
    const gpsLayer = civilianGpsLayerRef.current;
    if (!gpsLayer) return;

    gpsLayer.clearLayers();

    civilianGpsMarkers.forEach((gps) => {
      const accuracyCircle = L.circle([gps.lat, gps.lng], {
        radius: gps.accuracyMeters,
        color: '#0284C7',
        weight: 1.5,
        dashArray: '4, 4',
        fillColor: '#10B981',
        fillOpacity: 0.14,
        interactive: false
      });
      gpsLayer.addLayer(accuracyCircle);

      const gpsIcon = L.divIcon({
        className: 'resqtrack-civilian-gps-icon resqtrack-tactical-pointer',
        html: `
          <div style="position:relative;width:44px;height:44px;display:flex;align-items:center;justify-content:center;overflow:visible;">
            <div class="resqtrack-wave-ring resqtrack-wave-ring--fast" style="top:3px;left:3px;border:2px solid #0284C7;box-shadow:0 0 12px rgba(2,132,199,0.75);background:rgba(16,185,129,0.22);"></div>
            <div class="resqtrack-beat-ring" style="top:3px;left:3px;border:2px solid #10B981;box-shadow:0 0 10px rgba(16,185,129,0.7);"></div>
            <span style="position:absolute;top:-14px;left:50%;transform:translateX(-50%);white-space:nowrap;padding:1px 6px;border-radius:9999px;background:#0284C7;color:#FFFFFF;border:1.5px solid #F7F1EA;font-family:monospace;font-size:8px;font-weight:800;letter-spacing:0.05em;line-height:1.25;box-shadow:0 2px 8px rgba(2,132,199,0.45);pointer-events:none;z-index:4;">LIVE GPS</span>
            <div style="position:relative;width:20px;height:20px;border-radius:9999px;background:linear-gradient(135deg,#0284C7 0%,#10B981 100%);border:3px solid #FFFFFF;box-shadow:0 0 0 3px rgba(2,132,199,0.35),0 4px 12px rgba(2,132,199,0.55);z-index:3;"></div>
          </div>
        `,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });

      const marker = L.marker([gps.lat, gps.lng], {
        icon: gpsIcon,
        zIndexOffset: 750,
        title: gps.title || 'Your Live GPS'
      });

      const resolvedPlace = gps.locationLabel
        ? resolveDisplayLocationLabel(gps.locationLabel, gps.lat, gps.lng)
        : '';

      marker.bindTooltip(
        `<div style="text-align:left;">` +
          `<strong style="color:#0284C7;">Your Live GPS</strong><br/>` +
          `${gps.lat.toFixed(6)}, ${gps.lng.toFixed(6)}<br/>` +
          `Accuracy: <strong style="color:#047857;">&plusmn;${Math.round(gps.accuracyMeters)}m</strong>` +
          (resolvedPlace ? `<br/>${resolvedPlace}` : '') +
        `</div>`,
        { direction: 'top', className: 'tactical-map-tooltip' }
      );

      gpsLayer.addLayer(marker);
    });
  }, [civilianGpsMarkers]);

  // Render on-duty responder units on map with agency vehicle badges & emerald availability rings
  useEffect(() => {
    const respondersLayer = respondersLayerRef.current;
    if (!respondersLayer) return;

    respondersLayer.clearLayers();

    allResponderUnits.forEach((unit) => {
      const lat = Number(unit.lat);
      const lng = Number(unit.lng);
      if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) return;

      const badge = resolveResponderBadgeVisual(unit.agency, unit.name, unit.status);
      const availabilityRing = badge.isAvailable
        ? 'border:2.5px solid #10B981;box-shadow:0 0 0 3px rgba(16,185,129,0.35), 0 5px 14px rgba(0,0,0,0.5);'
        : 'border:2.5px solid #F7F1EA;box-shadow:0 5px 14px rgba(0,0,0,0.5);';
      const statusDotHtml = badge.isAvailable
        ? '<span style="position:absolute;top:1px;right:1px;width:10px;height:10px;border-radius:9999px;background:#10B981;border:2px solid #F7F1EA;z-index:3;"></span>'
        : '';

      const unitIcon = L.divIcon({
        className: 'resqtrack-responder-unit-icon resqtrack-tactical-pointer',
        html: `
          <div style="position:relative;width:44px;height:44px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
            ${statusDotHtml}
            <div style="position:relative;width:38px;height:38px;border-radius:12px;background:${badge.bgColor};${availabilityRing}display:flex;align-items:center;justify-content:center;color:#FFFFFF;transition:transform 200ms ease;">
              <svg role="img" aria-label="${badge.ariaLabel}" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,0.45));">
                ${badge.svgMarkup}
              </svg>
            </div>
          </div>
        `,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });

      const marker = L.marker([unit.lat, unit.lng], {
        icon: unitIcon,
        title: `${unit.name} (${badge.agencyLabel}) - ${unit.status || 'Active'}`
      });

      marker.bindTooltip(
        `<div style="text-align:left;">` +
          `<strong style="color:#670626;">${unit.name}</strong><br/>` +
          `Agency: ${unit.agency || badge.agencyLabel}<br/>` +
          `Status: <strong style="color:${badge.isAvailable ? '#047857' : '#A83B4D'};">${unit.status || 'OnDuty'}</strong>` +
        `</div>`,
        { direction: 'top', className: 'tactical-map-tooltip' }
      );

      respondersLayer.addLayer(marker);
    });
  }, [allResponderUnits]);

  // Clear standalone radar sonar layer
  useEffect(() => {
    const radarLayer = radarRingsLayerRef.current;
    if (!radarLayer) return;

    radarLayer.clearLayers();
  }, [activePointer, selectedIncidentId, visibleIncidents]);

  // When a report is clicked, dynamically center map and draw proximity circles or lines to closest on-duty units
  useEffect(() => {
    const dispatchLayer = dispatchRoutesLayerRef.current;
    if (!dispatchLayer) return;

    dispatchLayer.clearLayers();

    const selectedInc =
      activePointer || visibleIncidents.find((i) => i.id === selectedIncidentId);
    if (!selectedInc || typeof selectedInc.lat !== 'number' || typeof selectedInc.lng !== 'number') {
      return;
    }

    // Filter available on-duty responder units
    const eligibleUnits = allResponderUnits.filter((u) => {
      const statusLower = (u.status || '').toLowerCase();
      return statusLower !== 'offduty' && typeof u.lat === 'number' && typeof u.lng === 'number';
    });

    if (eligibleUnits.length === 0) {
      // Standalone tactical perimeter
      const perimeter = L.circle([selectedInc.lat, selectedInc.lng], {
        radius: 300,
        color: '#f43f5e',
        weight: 2,
        dashArray: '5, 5',
        fillColor: '#f43f5e',
        fillOpacity: 0.08,
        interactive: false
      });
      dispatchLayer.addLayer(perimeter);
      return;
    }

    // Calculate dynamic Haversine distance and ETA
    const ranked = eligibleUnits
      .map((unit) => {
        const distanceKm = calculateHaversineDistanceKm(
          selectedInc.lat,
          selectedInc.lng,
          unit.lat,
          unit.lng
        );
        return {
          unit,
          distanceKm,
          etaMinutes: calculateDynamicEtaMinutes(distanceKm)
        };
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);

    const closestUnits = ranked.slice(0, 3);
    const nearestUnit = closestUnits[0];

    // Draw proximity radius circle encompassing closest responder range
    if (nearestUnit) {
      const radiusMeters = Math.max(300, Math.min(nearestUnit.distanceKm * 1000, 15000));
      const proximityCircle = L.circle([selectedInc.lat, selectedInc.lng], {
        radius: radiusMeters,
        color: '#f43f5e',
        weight: 1.5,
        dashArray: '6, 6',
        fillColor: '#f43f5e',
        fillOpacity: 0.04,
        interactive: false
      });
      dispatchLayer.addLayer(proximityCircle);
    }

    // Draw inner tactical cordon perimeter
    const innerCordon = L.circle([selectedInc.lat, selectedInc.lng], {
      radius: 200,
      color: '#38bdf8',
      weight: 2,
      fillColor: '#38bdf8',
      fillOpacity: 0.12,
      interactive: false
    });
    dispatchLayer.addLayer(innerCordon);

    // Draw proximity lines to closest on-duty units
    closestUnits.forEach((rUnit, idx) => {
      const isPrimary = idx === 0;
      const lineColor = isPrimary ? '#38bdf8' : '#94a3b8';
      const lineWeight = isPrimary ? 3 : 2;

      const polyline = L.polyline(
        [
          [selectedInc.lat, selectedInc.lng],
          [rUnit.unit.lat, rUnit.unit.lng]
        ],
        {
          color: lineColor,
          weight: lineWeight,
          dashArray: isPrimary ? '8, 8' : '5, 5',
          opacity: isPrimary ? 0.9 : 0.65
        }
      );

      polyline.bindTooltip(
        `<div style="text-align:left;">` +
          `<strong style="color:#670626;">${rUnit.unit.name}</strong> (${rUnit.unit.agency || 'Unit'})<br/>` +
          `Distance: <strong>${rUnit.distanceKm} km</strong><br/>` +
          `Est. ETA: <strong style="color:#A83B4D;">~${rUnit.etaMinutes} min</strong>` +
        `</div>`,
        {
          permanent: false,
          direction: 'center',
          className: 'tactical-map-tooltip'
        }
      );

      dispatchLayer.addLayer(polyline);
    });
  }, [activePointer, selectedIncidentId, visibleIncidents, allResponderUnits]);

  const handleTogglePaleNonMedic = () => {
    const updated = saveMedicPointerSettings({
      paleNonMedicEnabled: !pointerSettings.paleNonMedicEnabled
    });
    setPointerSettings(updated);
  };

  const handleExpandMap = () => {
    if (onToggleExpand) {
      onToggleExpand();
    } else if (onExpandMap) {
      onExpandMap();
    } else {
      setIsExpandedFullscreen((prev) => !prev);
      window.setTimeout(() => {
        mapInstanceRef.current?.invalidateSize();
      }, 150);
    }
  };

  const buildSyncedIncidentForAction = useCallback(
    (inc: IncidentPinData): IncidentPinData => {
      const latest =
        latestIncidentByIdRef.current.get(inc.id) ||
        visibleIncidents.find((i) => normalizeIncidentId(i.id) === normalizeIncidentId(inc.id)) ||
        inc;
      const resolvedPlace = getExtractedStreetAddress(latest);
      return normalizeIncidentForAction({
        ...latest,
        place: resolvedPlace,
        locationLabel: resolvedPlace
      });
    },
    [visibleIncidents, getExtractedStreetAddress]
  );

  const handleOpenClosureEvidenceClick = (inc: IncidentPinData) => {
    const cleanInc = buildSyncedIncidentForAction(inc);
    if (onOpenClosureEvidence) {
      onOpenClosureEvidence(cleanInc);
    } else {
      setClosureTargetIncident(cleanInc);
    }
  };

  const handleRequestDeployClick = (inc: IncidentPinData) => {
    const cleanInc = buildSyncedIncidentForAction(inc);
    if (onRequestDeploy) {
      onRequestDeploy(cleanInc);
    } else {
      // In-place modal deployment without navigation or session drop
      setDeployTargetIncident(cleanInc);
      setDeployModalMode('deploy');
      setIsDeployModalOpen(true);
    }
  };

  const handleModifyDeployClick = (inc: IncidentPinData) => {
    const cleanInc = buildSyncedIncidentForAction(inc);
    if (onModifyDeploy) {
      onModifyDeploy(cleanInc);
    } else {
      setDeployTargetIncident(cleanInc);
      setDeployModalMode('modify');
      setIsDeployModalOpen(true);
    }
  };

  const reactiveDeployIncident = useMemo(() => {
    if (!deployTargetIncident) return null;
    return buildSyncedIncidentForAction(deployTargetIncident);
  }, [deployTargetIncident, buildSyncedIncidentForAction]);

  const reactiveClosureReportItem = useMemo(() => {
    if (!closureTargetIncident) return null;
    const synced = buildSyncedIncidentForAction(closureTargetIncident);
    return buildFallbackReportItem(synced, synced.place);
  }, [closureTargetIncident, buildSyncedIncidentForAction]);

  const resolvedActivePointer = activePointer
    ? visibleIncidents.find((i) => i.id === activePointer.id) || null
    : null;

  const activeCategoryMeta = resolvedActivePointer
    ? resolvePointerCategory({
        pointerCategory: resolvedActivePointer.pointerCategory,
        category: resolvedActivePointer.category,
        type: resolvedActivePointer.type,
        title: resolvedActivePointer.title || resolvedActivePointer.place,
        description: resolvedActivePointer.description,
        severity: resolvedActivePointer.severity,
        pointerIconType: resolvedActivePointer.pointerIconType,
        aiVerificationStatus: resolvedActivePointer.aiVerificationStatus,
        id: resolvedActivePointer.id
      })
    : null;

  const activeInvolvedAgencies = resolvedActivePointer
    ? resolveIncidentInvolvedAgencies({
        visibilityScope: resolvedActivePointer.visibilityScope,
        involvedAgencies: resolvedActivePointer.involvedAgencies,
        recommendedAgency: resolvedActivePointer.recommendedAgency,
        category: resolvedActivePointer.category,
        title: resolvedActivePointer.title,
        description: resolvedActivePointer.description,
        severity: resolvedActivePointer.severity,
        allocatedUnitCode: resolvedActivePointer.allocatedUnitCode,
        dispatchedUnits: resolvedActivePointer.dispatchedUnits
      })
    : [];

  const activeLifecycle = resolvedActivePointer
    ? computePinLifecycle(resolvedActivePointer)
    : null;

  const activeIsWorkingProgress = Boolean(activeLifecycle?.isWorkingProgress);
  const activePointerAddress = resolvedActivePointer
    ? getExtractedStreetAddress(resolvedActivePointer)
    : 'Katipunan, Zamboanga del Norte';

  const isActiveNonIncident = Boolean(
    activeCategoryMeta &&
      resolvedActivePointer &&
      (activeCategoryMeta.code === 'NON_INCIDENT' ||
        (resolvedActivePointer.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
        (resolvedActivePointer.pointerIconType || '').trim().toLowerCase() === 'nonincident' ||
        (resolvedActivePointer.aiVerificationStatus || '').trim().toUpperCase() ===
          'AI_NON_INCIDENT_FLAGGED')
  );

  useEffect(() => {
    setNonIncidentWarningError(null);
  }, [activePointer?.id]);

  const handleSendNonIncidentWarning = async (inc: IncidentPinData) => {
    if (isSendingNonIncidentWarning) return;
    const cleanId = normalizeIncidentId(inc.id);
    if (!cleanId) return;
    setIsSendingNonIncidentWarning(true);
    setNonIncidentWarningError(null);
    try {
      await sendNonIncidentWarning({
        reportId: cleanId,
        reason: 'Non-incident, selfie, groupie, or joke image flagged by command.'
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: cleanId,
              reportId: cleanId,
              incidentId: cleanId,
              referenceCode: cleanId,
              type: 'NON_INCIDENT_WARNING',
              status: 'Rejected'
            }
          })
        );
      }
      handleCloseCallout();
    } catch (err: unknown) {
      setNonIncidentWarningError(
        err instanceof Error ? err.message : 'Failed to send civilian warning.'
      );
    } finally {
      setIsSendingNonIncidentWarning(false);
    }
  };

  // Non-blocking hydration of exact multi-unit dispatched list when pointer opens
  useEffect(() => {
    if (
      !resolvedActivePointer ||
      isCivilianViewer ||
      resolvedActivePointer.isFixture ||
      (resolvedActivePointer.dispatchedUnits && resolvedActivePointer.dispatchedUnits.length > 0)
    ) {
      return;
    }
    const cleanId = normalizeIncidentId(resolvedActivePointer.id);
    if (!cleanId || requestedDispatchedIdsRef.current.has(cleanId)) return;
    requestedDispatchedIdsRef.current.add(cleanId);

    let cancelled = false;
    getReportDispatchedUnits(cleanId)
      .then((units) => {
        if (!cancelled && Array.isArray(units)) {
          setHydratedDispatchedByReportId((prev) => ({
            ...prev,
            [cleanId]: units
          }));
        }
      })
      .catch(() => {
        // Non-blocking fallback
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedActivePointer, isCivilianViewer]);

  const activeCleanId = resolvedActivePointer ? normalizeIncidentId(resolvedActivePointer.id) : '';
  const hasAuthoritativeLocalUnits = Boolean(
    activeCleanId && localPinOverrideById[activeCleanId]?.dispatchedUnits !== undefined
  );

  const activeDispatchedUnits = useMemo(
    () =>
      resolvedActivePointer
        ? computeActiveDispatchedUnits(
            resolvedActivePointer,
            hasAuthoritativeLocalUnits ? [] : effectiveDispatchRequests
          )
        : [],
    [resolvedActivePointer, hasAuthoritativeLocalUnits, effectiveDispatchRequests]
  );

  const activeDispatchedAgencies = useMemo(
    () => summarizeDispatchedAgencies(activeDispatchedUnits),
    [activeDispatchedUnits]
  );

  const activePointerIsDispatched = useMemo(
    () =>
      resolvedActivePointer
        ? isIncidentAlreadyDispatched(
            resolvedActivePointer,
            hasAuthoritativeLocalUnits ? [] : effectiveDispatchRequests,
            activeDispatchedUnits
          )
        : false,
    [
      resolvedActivePointer,
      hasAuthoritativeLocalUnits,
      effectiveDispatchRequests,
      activeDispatchedUnits
    ]
  );

  const containerW = mapContainerRef.current?.clientWidth || 700;
  const containerH = mapContainerRef.current?.clientHeight || 500;
  const isCompactMinimap =
    !effectiveExpanded && (isMinimapProp || containerH < 330 || containerW < 340);
  const shouldUsePortalModal = isCompactMinimap;

  const activeNormalizedSeverity = resolvedActivePointer
    ? normalizeIncidentSeverity(resolvedActivePointer.severity || activeCategoryMeta?.severityLevel)
    : 'Medium';
  const activeSeverityBadgeClasses = resolveSeverityBadgeClasses(activeNormalizedSeverity);

  useEffect(() => {
    if (!shouldUsePortalModal || !resolvedActivePointer) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !lightboxOpen && !isDeployModalOpen && !closureTargetIncident) {
        handleCloseCallout();
      }
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [
    shouldUsePortalModal,
    resolvedActivePointer,
    lightboxOpen,
    isDeployModalOpen,
    closureTargetIncident,
    handleCloseCallout
  ]);

  return (
    <div
      className={`min-h-0 flex flex-col overflow-hidden rounded-2xl bg-[#F7F1EA] transition-all duration-300 ${
        effectiveExpanded
          ? 'fixed inset-2 md:inset-4 z-[100001] border-2 border-[#670626] shadow-[0_24px_60px_rgba(103,6,38,0.45)]'
          : 'relative w-full h-full flex-1 border border-[#E9D9D0]'
      }`}
      style={
        !effectiveExpanded && height
          ? { height: typeof height === 'number' ? `${height}px` : height }
          : undefined
      }
    >
      {/* Global CSS for pulsing beacon animations & Stitch Claymorphism tooltips */}
      <style>{`
        .leaflet-marker-icon.resqtrack-tactical-pointer {
          overflow: visible !important;
          transition: transform 1.2s cubic-bezier(0.25, 1, 0.5, 1);
        }
        @keyframes resqtrackPulseRing {
          0% { transform: scale(0.95); opacity: 0.95; }
          50% { transform: scale(1.35); opacity: 0.4; }
          100% { transform: scale(1.75); opacity: 0; }
        }
        @keyframes resqtrackWavePulse {
          0% { transform: scale(0.95); opacity: 0.92; }
          55% { opacity: 0.36; }
          100% { transform: scale(2.45); opacity: 0; }
        }
        @keyframes resqtrackBeatPulse {
          0% { transform: scale(0.96); opacity: 0.95; }
          18% { transform: scale(1.44); opacity: 0.68; }
          35% { transform: scale(1.08); opacity: 0.85; }
          52% { transform: scale(1.82); opacity: 0.42; }
          100% { transform: scale(2.1); opacity: 0; }
        }
        @keyframes resqtrackCoreBeat {
          0%, 100% { transform: scale(1); filter: brightness(1); }
          18% { transform: scale(1.1); filter: brightness(1.14); }
          35% { transform: scale(1.02); filter: brightness(1.04); }
          52% { transform: scale(1.08); filter: brightness(1.12); }
        }
        .resqtrack-wave-ring {
          position: absolute;
          top: 0;
          left: 3px;
          width: 38px;
          height: 38px;
          border-radius: 9999px;
          pointer-events: none;
          transform-origin: center center;
          animation: resqtrackWavePulse 1.8s cubic-bezier(0.2, 0.7, 0.2, 1) infinite;
          z-index: 0;
        }
        .resqtrack-wave-ring--fast {
          animation-duration: 1.35s;
        }
        .resqtrack-beat-ring {
          position: absolute;
          top: 0;
          left: 3px;
          width: 38px;
          height: 38px;
          border-radius: 9999px;
          pointer-events: none;
          transform-origin: center center;
          animation: resqtrackBeatPulse 1.8s ease-out 0.45s infinite;
          z-index: 0;
        }
        .resqtrack-beat-ring--fast {
          animation: resqtrackBeatPulse 1.35s ease-out 0.35s infinite;
        }
        .resqtrack-core-beat {
          transform-origin: center center;
          animation: resqtrackCoreBeat 1.35s ease-in-out infinite;
        }
        .resqtrack-new-badge {
          position: absolute;
          top: -9px;
          right: -8px;
          padding: 1px 5px;
          border-radius: 9999px;
          background: #DC2626;
          color: #FFFFFF;
          border: 1.5px solid #F7F1EA;
          font-family: monospace;
          font-size: 8px;
          font-weight: 800;
          letter-spacing: 0.06em;
          line-height: 1.2;
          box-shadow: 0 2px 8px rgba(220, 38, 38, 0.55);
          pointer-events: none;
          z-index: 4;
        }
        .resqtrack-blur-badge {
          position: absolute;
          top: -11px;
          left: 50%;
          transform: translateX(-50%);
          white-space: nowrap;
          padding: 1px 5px;
          border-radius: 9999px;
          background: #F59E0B;
          color: #1F080E;
          border: 1.5px solid #F7F1EA;
          font-family: monospace;
          font-size: 7.5px;
          font-weight: 900;
          letter-spacing: 0.05em;
          line-height: 1.2;
          box-shadow: 0 2px 8px rgba(245, 158, 11, 0.65);
          pointer-events: none;
          z-index: 5;
        }
        .resqtrack-dispatch-halo {
          position: absolute;
          top: -4px;
          left: -1px;
          width: 46px;
          height: 46px;
          border-radius: 9999px;
          border: 2.5px dashed #F7F1EA;
          pointer-events: none;
          transform-origin: center center;
          animation: resqtrackPulseRing 1.8s ease-out infinite;
          z-index: 1;
        }
        @keyframes resqtrackRadarBreathe {
          0%, 100% {
            opacity: 0.88;
            stroke-opacity: 0.88;
            stroke-width: 1.8px;
            transform: scale(0.985);
          }
          50% {
            opacity: 0.42;
            stroke-opacity: 0.42;
            stroke-width: 2.6px;
            transform: scale(1.025);
          }
        }
        .resqtrack-radar-concentric-ring {
          transform-box: fill-box;
          transform-origin: center center;
          animation: resqtrackRadarBreathe 4s ease-in-out infinite;
          pointer-events: none !important;
        }
        .resqtrack-ring-1 {
          animation-delay: 0.9s;
        }
        .resqtrack-ring-2 {
          animation-delay: 1.8s;
        }
        .leaflet-control-attribution {
          background: rgba(247, 241, 234, 0.92) !important;
          color: #670626 !important;
          font-size: 10px !important;
          padding: 3px 8px !important;
          border-radius: 6px !important;
          margin: 0 0 5px 6px !important;
          backdrop-filter: blur(4px) !important;
          border: 1px solid #E9D9D0 !important;
        }
        .leaflet-control-attribution a {
          color: #A83B4D !important;
          text-decoration: none !important;
        }
        .tactical-map-tooltip {
          background: #F7F1EA !important;
          border: 1.5px solid #E9D9D0 !important;
          color: #3B1722 !important;
          font-family: monospace !important;
          font-size: 11px !important;
          border-radius: 10px !important;
          padding: 6px 10px !important;
          box-shadow: 0 10px 24px rgba(103, 6, 38, 0.22) !important;
        }
        .tactical-map-tooltip::before {
          border-top-color: #E9D9D0 !important;
        }
        .resqtrack-tactical-pointer,
        .leaflet-marker-icon {
          overflow: visible !important;
        }
        .leaflet-zoom-anim .resqtrack-tactical-pointer,
        .leaflet-zoom-anim .leaflet-marker-icon {
          transition: transform 0.25s cubic-bezier(0, 0, 0.25, 1) !important;
        }
        .tactical-modal-scroll {
          scrollbar-width: thin !important;
          scrollbar-color: rgba(103, 6, 38, 0.35) transparent !important;
        }
        .tactical-modal-scroll::-webkit-scrollbar {
          width: 5px !important;
          height: 5px !important;
        }
        .tactical-modal-scroll::-webkit-scrollbar-track {
          background: transparent !important;
        }
        .tactical-modal-scroll::-webkit-scrollbar-thumb {
          background: rgba(103, 6, 38, 0.32) !important;
          border-radius: 9999px !important;
        }
        .tactical-modal-scroll::-webkit-scrollbar-thumb:hover {
          background: rgba(103, 6, 38, 0.55) !important;
        }
      `}</style>

      {/* Top RHU Medic Radar HUD Overlay */}
      {showMedicHud && (
        <div className="absolute top-3 left-3 z-[450] flex items-center gap-1.5 pointer-events-none">
          <div className="clay-surface flex items-center gap-1.5 bg-[#F7F1EA]/95 border border-[#E9D9D0] backdrop-blur-md px-2 py-1.5 rounded-xl shadow-[0_10px_24px_-6px_rgba(103,6,38,0.22),inset_0_2px_4px_rgba(255,255,255,0.85)] pointer-events-auto">
            <button
              type="button"
              onClick={() => setSortMode((prev) => (prev === 'ALL' ? 'FOR_MEDICS' : 'ALL'))}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all flex items-center gap-1 cursor-pointer ${
                sortMode === 'FOR_MEDICS'
                  ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                  : 'bg-[#E9D9D0]/80 text-[#670626] hover:bg-[#DFC9BE]'
              }`}
            >
              <Filter className="w-3 h-3" />
              <span>
                {sortMode === 'FOR_MEDICS'
                  ? `MEDICS ONLY (${MEDIC_ALLOWED_POINTER_CATEGORIES.length})`
                  : `ALL (${RADAR_POINTER_CATEGORIES.length})`}
              </span>
            </button>

            <button
              type="button"
              onClick={handleTogglePaleNonMedic}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all flex items-center gap-1 border cursor-pointer ${
                pointerSettings.paleNonMedicEnabled
                  ? 'bg-amber-100 border-amber-400 text-amber-900'
                  : 'bg-[#E9D9D0]/80 border-[#D4B8AA] text-[#670626] hover:bg-[#DFC9BE]'
              }`}
              title="Toggle pale non-medic pointers"
            >
              {pointerSettings.paleNonMedicEnabled ? (
                <EyeOff className="w-3 h-3 text-amber-700" />
              ) : (
                <Eye className="w-3 h-3" />
              )}
              <span>PALE: {pointerSettings.paleNonMedicEnabled ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowLegendDrawer((prev) => !prev)}
              className="px-2.5 py-1 rounded-lg text-xs font-mono font-bold bg-[#E9D9D0]/80 hover:bg-[#DFC9BE] text-[#670626] border border-[#D4B8AA] flex items-center gap-1 cursor-pointer"
            >
              <Layers className="w-3 h-3 text-[#A83B4D]" />
              <span>LEGEND</span>
            </button>
          </div>
        </div>
      )}

      {/* Compact Google Maps Layer & Traffic Switcher */}
      <div
        className={`absolute ${
          showMedicHud ? 'top-14' : 'top-3'
        } left-3 z-[450] max-w-[calc(100%-6.5rem)] pointer-events-none`}
      >
        <div className="clay-surface inline-flex flex-wrap items-center gap-1 bg-[#F7F1EA]/95 border border-[#E9D9D0] backdrop-blur-md px-1.5 py-1 rounded-xl shadow-[0_10px_24px_-6px_rgba(103,6,38,0.22),inset_0_2px_4px_rgba(255,255,255,0.85)] pointer-events-auto">
          <MapIcon className="w-3.5 h-3.5 text-[#670626] mx-1 flex-shrink-0" />
          {GOOGLE_MAP_LAYER_OPTIONS.map((opt) => {
            const isActive = mapLayerMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                onClick={() => setMapLayerMode(opt.mode)}
                className={`px-2 py-0.5 rounded-lg text-[11px] font-mono font-bold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                    : 'bg-[#E9D9D0]/75 text-[#670626] hover:bg-[#DFC9BE]'
                }`}
                aria-pressed={isActive}
              >
                {opt.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setShowTrafficLayer((prev) => !prev)}
            className={`px-2 py-0.5 rounded-lg text-[11px] font-mono font-bold transition-all border cursor-pointer ${
              showTrafficLayer
                ? 'bg-amber-600 text-white border-amber-500 shadow-sm'
                : 'bg-[#E9D9D0]/75 text-[#670626] border-[#D4B8AA] hover:bg-[#DFC9BE]'
            }`}
            aria-pressed={showTrafficLayer}
            title="Toggle traffic"
          >
            Traffic
          </button>
        </div>
      </div>

      {/* 17 Pointer Categories Legend Drawer */}
      {showLegendDrawer && (
        <div className="clay-surface absolute top-16 right-3 z-[460] w-80 max-h-[75%] overflow-y-auto bg-[#F7F1EA]/95 border border-[#E9D9D0] rounded-2xl p-3.5 shadow-[0_18px_40px_-10px_rgba(103,6,38,0.28)] backdrop-blur-md space-y-3 text-[#3B1722]">
          <div className="flex items-center justify-between border-b border-[#E9D9D0] pb-2">
            <span className="text-sm font-extrabold uppercase tracking-wider text-[#670626]">
              Pointer Legend ({RADAR_POINTER_CATEGORIES.length})
            </span>
            <button
              type="button"
              onClick={() => setShowLegendDrawer(false)}
              className="p-1 rounded-lg text-[#7A4E59] hover:text-[#670626] hover:bg-[#E9D9D0]/60 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-mono uppercase tracking-wider text-emerald-700 font-bold">
              {`Medic-Allowed (${MEDIC_ALLOWED_POINTER_CATEGORIES.length})`}
            </div>
            {RADAR_POINTER_CATEGORIES.filter((c) => c.isMedicAllowed).map((c) => {
              const IconComp = c.icon;
              return (
                <div
                  key={c.code}
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#E9D9D0]/60 border border-[#D8C1B5] text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center text-white flex-shrink-0"
                      style={{ backgroundColor: c.color }}
                    >
                      <IconComp className="w-3 h-3" />
                    </span>
                    <span className="text-[#3B1722] font-medium truncate">{c.label}</span>
                  </div>
                  <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold">
                    MEDIC
                  </span>
                </div>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-2 border-t border-[#E9D9D0]">
            <div className="text-xs font-mono uppercase tracking-wider text-amber-800 font-bold">
              {`View-Only (${NON_MEDIC_POINTER_CATEGORIES.length})`}
            </div>
            {RADAR_POINTER_CATEGORIES.filter((c) => !c.isMedicAllowed).map((c) => {
              const IconComp = c.icon;
              return (
                <div
                  key={c.code}
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#E9D9D0]/45 border border-[#E9D9D0] text-xs opacity-90"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center text-white flex-shrink-0"
                      style={{ backgroundColor: c.color }}
                    >
                      <IconComp className="w-3 h-3" />
                    </span>
                    <span className="text-[#5C313E] truncate">{c.label}</span>
                  </div>
                  <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[#E9D9D0] text-[#670626] font-bold">
                    VIEW ONLY
                  </span>
                </div>
              );
            })}
          </div>

          <div className="pt-2 border-t border-[#E9D9D0] flex items-center gap-2 text-xs text-amber-800 font-mono font-bold">
            <span
              className="w-3.5 h-3.5 rounded-full inline-block"
              style={{ backgroundColor: WORKING_PROGRESS_COLOR }}
            />
            <span>AMBER = Working Progress</span>
          </div>
        </div>
      )}

      {/* Tactical Pointer Callout (Portaled Full Modal on Mini-Map / Anchored Cloud Box on Full Map) */}
      {resolvedActivePointer && activeCategoryMeta && (shouldUsePortalModal || calloutPoint) && (() => {
        const headerAccentColor = activeIsWorkingProgress
          ? WORKING_PROGRESS_COLOR
          : activeCategoryMeta.color;

        const renderPointerHeader = (isDraggable: boolean) => (
          <div
            {...(isDraggable ? dragHandleProps : {})}
            onPointerDown={
              isDraggable
                ? (e) => {
                    e.stopPropagation();
                    dragHandleProps.onPointerDown(e);
                  }
                : undefined
            }
            className={`flex-shrink-0 px-3.5 py-2.5 border-b border-[#E9D9D0] flex items-center justify-between gap-2 select-none ${
              isDraggable ? 'cursor-grab active:cursor-grabbing' : ''
            }`}
            title={isDraggable ? 'Drag card' : undefined}
            style={{
              ...(isDraggable ? dragHandleProps.style : {}),
              background: `linear-gradient(90deg, ${headerAccentColor}1A 0%, #F7F1EA 100%)`
            }}
          >
            <div className="flex items-center gap-2 min-w-0 pointer-events-none">
              <div
                className="w-7 h-7 rounded-full flex items-center justify-center text-white border-2 border-[#F7F1EA] flex-shrink-0 shadow"
                style={{ backgroundColor: headerAccentColor }}
              >
                {React.createElement(activeCategoryMeta.icon, { className: 'w-3.5 h-3.5' })}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#D4B8AA] text-[#670626] font-bold">
                    {resolvedActivePointer.displayPrefix
                      ? `${resolvedActivePointer.displayPrefix} · ${resolvedActivePointer.id}`
                      : resolvedActivePointer.id}
                  </span>
                  {activeIsWorkingProgress ? (
                    <span
                      className="text-[11px] font-mono font-extrabold uppercase px-1.5 py-0.5 rounded text-white border border-amber-300"
                      style={{ backgroundColor: WORKING_PROGRESS_COLOR }}
                    >
                      WORKING PROGRESS
                    </span>
                  ) : (
                    !isCivilianViewer &&
                    activeCategoryMeta.code !== 'NON_INCIDENT' && (
                      <span
                        className={`text-xs font-mono font-bold uppercase px-1.5 py-0.5 rounded border ${
                          activeCategoryMeta.isMedicAllowed
                            ? 'bg-emerald-100 border-emerald-300 text-emerald-800'
                            : 'bg-amber-100 border-amber-300 text-amber-900'
                        }`}
                      >
                        {activeCategoryMeta.isMedicAllowed ? 'MEDIC ALLOWED' : 'VIEW-ONLY'}
                      </span>
                    )
                  )}
                  {activeInvolvedAgencies.length === 3 ? (
                    <span
                      className="text-[10px] font-mono font-extrabold uppercase px-1.5 py-0.5 rounded text-white"
                      style={{ backgroundColor: AGENCY_BRAND_COLORS.LDRRMO }}
                    >
                      ALL RESPONDERS
                    </span>
                  ) : (
                    activeInvolvedAgencies.map((ag) => (
                      <span
                        key={ag}
                        className="text-[10px] font-mono font-extrabold uppercase px-1.5 py-0.5 rounded text-white"
                        style={{ backgroundColor: AGENCY_BRAND_COLORS[ag] }}
                      >
                        {ag === 'RHU' ? 'MEDIC' : ag}
                      </span>
                    ))
                  )}
                </div>
                <h4 className="text-sm font-extrabold text-[#670626] truncate mt-0.5">
                  {activeCategoryMeta.label}
                </h4>
              </div>
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {isDraggable && (
                <div className="p-1 text-[#7A4E59] hover:text-[#670626]" title="Drag card">
                  <GripHorizontal className="w-4 h-4 opacity-75" />
                </div>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  handleCloseCallout(e);
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                }}
                className="p-1 rounded-lg text-[#7A4E59] hover:text-[#670626] hover:bg-[#E9D9D0]/70 cursor-pointer pointer-events-auto"
                title="Close Callout"
                aria-label="Close pointer details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        );

        const renderPointerBody = (showEnlargeCta: boolean) => (
          <div className="p-3 space-y-2.5 text-xs">
            {/* Picture Evidence Preview */}
            {resolvedActivePointer.evidenceUrl ? (
              <div className="relative rounded-xl overflow-hidden border border-[#D4B8AA] bg-[#3B1722] group">
                <AuthenticatedImage
                  src={resolvedActivePointer.evidenceUrl}
                  cacheKey={resolvedActivePointer.id}
                  alt={activeCategoryMeta.label}
                  className="w-full h-32 object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#240812]/90 via-black/15 to-transparent flex flex-col justify-between p-2">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-[#F7F1EA]/95 border border-[#E9D9D0] text-xs font-mono font-bold text-[#670626]">
                      {resolvedActivePointer.reportedAt || 'Live Incident'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLightboxOpen(true)}
                      className="px-2 py-0.5 rounded bg-[#670626] hover:bg-[#7D0A30] text-[#F7F1EA] text-xs font-mono font-bold flex items-center gap-1 cursor-pointer shadow"
                    >
                      <Camera className="w-3 h-3" />
                      <span>INSPECT</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between text-xs font-mono text-[#F7F1EA] gap-1.5">
                    <span className="truncate font-semibold">{resolvedActivePointer.type}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-xs font-bold shrink-0 ${
                        activeIsWorkingProgress
                          ? 'bg-[#D97706] text-white'
                          : activeSeverityBadgeClasses
                      }`}
                    >
                      {activeIsWorkingProgress ? 'WORKING PROGRESS' : activeNormalizedSeverity}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#D4B8AA] bg-[#E9D9D0]/65 p-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#F7F1EA] border border-[#D4B8AA] flex items-center justify-center text-[#A83B4D] shrink-0">
                    <Camera className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#3B1722] truncate">
                      {resolvedActivePointer.type || activeCategoryMeta.shortLabel}
                    </div>
                    <div className="text-xs font-mono text-[#7A4E59] truncate">
                      {resolvedActivePointer.reportedAt || 'Live Incident'}
                    </div>
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-xs font-mono font-bold shrink-0 ${
                    activeIsWorkingProgress
                      ? 'bg-[#D97706] text-white'
                      : activeSeverityBadgeClasses
                  }`}
                >
                  {activeIsWorkingProgress ? 'WORKING PROGRESS' : activeNormalizedSeverity}
                </span>
              </div>
            )}

            {/* Telemetry Grid (IP Address strictly hidden for Civilian viewers) */}
            <div className="grid grid-cols-2 gap-1.5 text-xs">
              {!isCivilianViewer && (
                <div className="p-2 rounded-xl bg-[#E9D9D0]/60 border border-[#D8C1B5]">
                  <div className="flex items-center gap-1 text-xs font-mono uppercase text-[#7A4E59]">
                    <Cpu className="w-3 h-3 text-[#A83B4D]" />
                    <span>IP ADDRESS</span>
                  </div>
                  <div className="font-mono font-bold text-[#670626] mt-0.5 truncate text-xs">
                    {resolvedActivePointer.ipAddress || 'Direct GPS'}
                  </div>
                </div>
              )}

              <div
                className={`p-2 rounded-xl bg-[#E9D9D0]/60 border border-[#D8C1B5] ${
                  isCivilianViewer ? 'col-span-2' : ''
                }`}
              >
                <div className="flex items-center gap-1 text-xs font-mono uppercase text-[#7A4E59]">
                  <Navigation className="w-3 h-3 text-emerald-700" />
                  <span>EXACT COORDS</span>
                </div>
                <div className="font-mono font-bold text-emerald-800 mt-0.5 truncate text-[11px]">
                  {resolvedActivePointer.lat.toFixed(6)}, {resolvedActivePointer.lng.toFixed(6)}
                </div>
              </div>

              {!isCivilianViewer && (
                <div className="col-span-2 p-2 rounded-xl bg-[#E9D9D0]/60 border border-[#D8C1B5] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 text-xs font-mono uppercase text-[#7A4E59] shrink-0">
                    <Phone className="w-3 h-3 text-[#670626]" />
                    <span>Contact No.</span>
                  </div>
                  {resolvedActivePointer.reporterContactNumber ? (
                    <a
                      href={`tel:${resolvedActivePointer.reporterContactNumber.replace(/\s+/g, '')}`}
                      className="font-mono font-bold text-[#670626] hover:underline truncate text-xs"
                    >
                      {resolvedActivePointer.reporterContactNumber}
                    </a>
                  ) : (
                    <span className="font-mono font-semibold text-[#7A4E59] text-xs">
                      Not provided
                    </span>
                  )}
                </div>
              )}

              <div className="col-span-2 p-2 rounded-xl bg-[#E9D9D0]/60 border border-[#D8C1B5] flex items-start justify-between gap-1.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-xs font-mono uppercase text-[#7A4E59]">
                    <MapPin className="w-3 h-3 text-[#670626]" />
                    <span>PLUS CODE ADDRESS</span>
                  </div>
                  <div className="font-semibold text-[#3B1722] mt-0.5 leading-snug text-xs">
                    {activePointerAddress}
                  </div>
                </div>
                {!isCivilianViewer && (
                  <span className="px-1.5 py-0.5 rounded bg-[#F7F1EA] border border-[#D4B8AA] text-xs font-mono font-bold text-[#670626] flex-shrink-0">
                    {activeCategoryMeta.agency}
                  </span>
                )}
              </div>
            </div>

            {/* Working Progress Status Card */}
            {activeIsWorkingProgress && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="px-2 py-0.5 rounded text-white text-[11px] font-mono font-extrabold"
                    style={{ backgroundColor: WORKING_PROGRESS_COLOR }}
                  >
                    WORKING PROGRESS
                  </span>
                  {resolvedActivePointer.closureApprovalMode && (
                    <span className="text-[11px] font-mono font-bold text-amber-900">
                      {resolvedActivePointer.closureApprovalMode}
                    </span>
                  )}
                </div>
                {resolvedActivePointer.closureSummary && (
                  <p className="text-xs text-amber-950 font-medium leading-snug">
                    {resolvedActivePointer.closureSummary}
                  </p>
                )}
              </div>
            )}

            {/* Situation Details */}
            {resolvedActivePointer.description && (
              <div className="p-2 rounded-xl bg-[#EFE5DC]/70 border border-[#D8C1B5] text-xs text-[#3B1722] leading-snug">
                {resolvedActivePointer.description}
              </div>
            )}

            {/* Action Footer: Non-Incident Guard + Role-Based Operational Actions */}
            {(isActiveNonIncident ||
              (!isCivilianViewer && !resolvedActivePointer.isFixture) ||
              (showEnlargeCta && Boolean(onExpandMap))) && (
              <div className="pt-0.5 flex flex-col gap-1.5">
                {isActiveNonIncident ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="w-full py-2 px-2.5 rounded-xl bg-amber-100 border border-amber-400 text-amber-950 text-xs font-mono font-bold flex items-center justify-center gap-1.5 text-center">
                      <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-800" />
                      <span>Not an Incident — Selfie / Non-Emergency</span>
                    </div>

                    {!isCivilianViewer && !resolvedActivePointer.isFixture && (
                      <>
                        {nonIncidentWarningError && (
                          <div className="px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-300 text-[#991B1B] text-[11px] font-mono font-semibold">
                            {nonIncidentWarningError}
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={isSendingNonIncidentWarning}
                          onClick={() => void handleSendNonIncidentWarning(resolvedActivePointer)}
                          className="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-extrabold text-xs uppercase tracking-wider shadow-sm border border-amber-500 flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>
                            {isSendingNonIncidentWarning
                              ? 'Sending Warning...'
                              : 'Send Civilian Warning'}
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  !isCivilianViewer &&
                  !resolvedActivePointer.isFixture && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenClosureEvidenceClick(resolvedActivePointer)}
                        className="w-full py-1.5 px-2.5 rounded-lg text-xs font-mono font-bold border bg-emerald-600 hover:bg-emerald-700 border-emerald-500 text-white transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>CLOSE / EVIDENCE</span>
                      </button>

                      {(!isViewerMedic || activeCategoryMeta.isMedicAllowed) ? (
                        activePointerIsDispatched ? (
                          <div className="flex flex-col gap-1.5">
                            {activeDispatchedUnits.length > 0 && (
                              <div className="p-2 rounded-xl bg-emerald-50/90 border border-emerald-300 space-y-1">
                                <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                  <span className="text-[11px] font-mono font-extrabold uppercase text-emerald-900">
                                    Deployed Units ({activeDispatchedUnits.length})
                                  </span>
                                  <div className="flex items-center gap-1 flex-wrap">
                                    {activeDispatchedAgencies.map((item) => (
                                      <span
                                        key={item.agency}
                                        className="px-1.5 py-0.5 rounded bg-white border border-emerald-300 text-emerald-900 font-mono font-extrabold text-[11px]"
                                      >
                                        {item.count} {item.agency}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 flex-wrap">
                                  {activeDispatchedUnits.slice(0, 4).map((unit) => (
                                    <span
                                      key={unit.unitId || unit.unitCode}
                                      className="px-1.5 py-0.5 rounded bg-[#F7F1EA] border border-[#D4B8AA] text-[#670626] font-mono font-bold text-[11px]"
                                    >
                                      {unit.unitCode}
                                    </span>
                                  ))}
                                  {activeDispatchedUnits.length > 4 && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 border border-emerald-300 text-emerald-900 font-mono font-extrabold text-[11px]">
                                      +{activeDispatchedUnits.length - 4}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}

                            {!isViewerMedic ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleModifyDeployClick(resolvedActivePointer)}
                                  className="w-full py-2 px-3 rounded-xl bg-emerald-100 hover:bg-emerald-200/90 text-emerald-900 font-extrabold text-xs uppercase tracking-wider border border-emerald-400 flex items-center justify-center gap-1.5 cursor-pointer transition-all shadow-sm"
                                  title="Open Modify Deploy to manage or add responders"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                                  <span>
                                    {activeDispatchedUnits.length > 0
                                      ? `ALREADY DISPATCHED (${activeDispatchedUnits.length})`
                                      : 'ALREADY DISPATCHED'}
                                  </span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleModifyDeployClick(resolvedActivePointer)}
                                  className="w-full py-2 px-3 rounded-xl bg-[#670626] hover:bg-[#7D0A30] text-[#F7F1EA] font-extrabold text-xs uppercase tracking-wider shadow-[0_8px_18px_-4px_rgba(103,6,38,0.45)] border border-[#A83B4D]/50 flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                                >
                                  <SlidersHorizontal className="w-3.5 h-3.5" />
                                  <span>
                                    {activeDispatchedUnits.length > 0
                                      ? `MODIFY DEPLOY (${activeDispatchedUnits.length})`
                                      : 'MODIFY DEPLOY'}
                                  </span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled
                                aria-disabled="true"
                                className="w-full py-2 px-3 rounded-xl bg-emerald-100 text-emerald-900 font-extrabold text-xs uppercase tracking-wider border border-emerald-400/80 flex items-center justify-center gap-1.5 cursor-not-allowed opacity-90"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                                <Lock className="w-3.5 h-3.5 text-emerald-700" />
                                <span>ALREADY DISPATCHED</span>
                              </button>
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleRequestDeployClick(resolvedActivePointer)}
                            className="w-full py-2 px-3 rounded-xl bg-[#670626] hover:bg-[#7D0A30] text-[#F7F1EA] font-extrabold text-xs uppercase tracking-wider shadow-[0_8px_18px_-4px_rgba(103,6,38,0.45)] border border-[#A83B4D]/50 flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>DISPATCH UNIT</span>
                          </button>
                        )
                      ) : (
                        <div className="w-full py-1.5 px-2 rounded-xl bg-amber-100 border border-amber-300 text-amber-900 text-xs font-mono font-bold flex items-center justify-center gap-1.5 text-center">
                          <Lock className="w-3.5 h-3.5 flex-shrink-0 text-amber-800" />
                          <span>NON-MEDIC // {activeCategoryMeta.agency}</span>
                        </div>
                      )}
                    </>
                  )
                )}

                {showEnlargeCta && onExpandMap && (
                  <button
                    type="button"
                    onClick={() => {
                      handleCloseCallout();
                      onExpandMap();
                    }}
                    className="w-full py-1.5 px-3 rounded-xl bg-[#E9D9D0] hover:bg-[#DFC9BE] text-[#670626] border border-[#D4B8AA] text-xs font-mono font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span>ENLARGE MAP</span>
                  </button>
                )}
              </div>
            )}
          </div>
        );

        if (shouldUsePortalModal) {
          return createPortal(
            <div
              className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px] animate-fadeIn"
              onClick={() => handleCloseCallout()}
              role="presentation"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={activeCategoryMeta.label}
                onClick={(e) => e.stopPropagation()}
                className="clay-surface relative w-full max-w-md max-h-[88vh] bg-[#F7F1EA] border-2 border-[#670626]/75 rounded-2xl shadow-[0_24px_60px_-12px_rgba(103,6,38,0.42),inset_0_2px_4px_rgba(255,255,255,0.85)] text-[#3B1722] flex flex-col overflow-hidden"
              >
                {renderPointerHeader(false)}
                <div className="overflow-y-auto flex-1 min-h-0 tactical-modal-scroll">
                  {renderPointerBody(Boolean(onExpandMap))}
                </div>
              </div>
            </div>,
            document.body
          );
        }

        if (!calloutPoint) {
          return null;
        }

        const cardW = isMobile
          ? Math.min(310, containerW - 24)
          : isTablet
          ? Math.min(350, containerW - 32)
          : Math.min(400, Math.max(345, Math.round(containerW * 0.38)));
        const halfW = cardW / 2;

        const rawX = calloutPoint.x;
        const rawY = calloutPoint.y;
        const safeMargin = 12;

        const cardMaxH = Math.max(160, containerH - safeMargin * 2);
        const targetCardH = Math.min(450, cardMaxH);

        const clampX = Math.round(containerW / 2);
        const clampedTop = Math.max(safeMargin, Math.round((containerH - targetCardH) / 2));
        const isPlacedAbove = rawY > clampedTop + targetCardH / 2;

        const boundedDragX = Math.max(
          -clampX + halfW + safeMargin,
          Math.min(containerW - clampX - halfW - safeMargin, dragOffset.x)
        );
        const boundedDragY = Math.max(
          -clampedTop + safeMargin,
          Math.min(containerH - clampedTop - targetCardH - safeMargin, dragOffset.y)
        );

        const arrowOffset = Math.max(-halfW + 28, Math.min(halfW - 28, rawX - clampX));

        return (
          <div
            className="absolute z-[1200] pointer-events-auto transition-transform duration-75 select-none"
            style={{
              left: `${clampX}px`,
              top: `${clampedTop}px`,
              transform: `translate(calc(-50% + ${boundedDragX}px), ${boundedDragY}px)`
            }}
          >
            <div
              className="clay-surface relative bg-[#F7F1EA] border-2 border-[#670626]/70 rounded-2xl shadow-[0_18px_42px_-10px_rgba(103,6,38,0.32),inset_0_2px_4px_rgba(255,255,255,0.85)] text-[#3B1722] flex flex-col overflow-hidden animate-fadeIn"
              style={{
                width: `${cardW}px`,
                maxHeight: `${targetCardH}px`
              }}
            >
              {renderPointerHeader(true)}
              <div
                className="overflow-y-auto flex-1 min-h-0 tactical-modal-scroll"
                style={{
                  maxHeight: `${cardMaxH - 52}px`
                }}
              >
                {renderPointerBody(false)}
              </div>

              {/* Cloud Message Box Caret / Tail */}
              <div
                className={`absolute w-3.5 h-3.5 bg-[#F7F1EA] ${
                  isPlacedAbove
                    ? '-bottom-1.5 border-r-2 border-b-2 border-[#670626]/70'
                    : '-top-1.5 border-l-2 border-t-2 border-[#670626]/70'
                }`}
                style={{
                  left: `calc(50% + ${arrowOffset}px)`,
                  transform: 'translateX(-50%) rotate(45deg)'
                }}
              />
            </div>
          </div>
        );
      })()}

      {/* Underlying Leaflet Map Canvas (isolated CSS stacking context so Leaflet panes never bleed over overlays) */}
      <div className="relative z-0 flex-1 w-full h-full min-h-0 isolate">
        <div
          ref={mapContainerRef}
          role="application"
          aria-label="Satellite map of Katipunan, Zamboanga del Norte"
          className={`absolute inset-0 w-full h-full ${className || ''}`}
          style={{
            width: '100%',
            height: '100%',
            minHeight: '100%',
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0
          }}
        />
      </div>

      {/* Floating Tactical Zoom & Recenter Controls Bar */}
      {!hideZoomControls && (
        <div className="clay-surface absolute bottom-4 right-4 z-[450] flex flex-col items-center bg-[#F7F1EA]/95 border border-[#E9D9D0] backdrop-blur-md rounded-xl shadow-[0_12px_28px_-6px_rgba(103,6,38,0.28),inset_0_2px_4px_rgba(255,255,255,0.85)] p-0.5 pointer-events-auto select-none divide-y divide-[#E9D9D0]">
          <button
            type="button"
            onClick={handleZoomIn}
            className="w-8 h-8 flex items-center justify-center text-[#670626] hover:text-[#3B1722] hover:bg-[#E9D9D0]/70 rounded-lg transition-all cursor-pointer"
            title="Zoom In (+)"
            aria-label="Zoom in"
          >
            <Plus className="w-4 h-4 stroke-[2.2]" />
          </button>
          <button
            type="button"
            onClick={handleZoomOut}
            className="w-8 h-8 flex items-center justify-center text-[#670626] hover:text-[#3B1722] hover:bg-[#E9D9D0]/70 rounded-lg transition-all cursor-pointer"
            title="Zoom Out (-)"
            aria-label="Zoom out"
          >
            <Minus className="w-4 h-4 stroke-[2.2]" />
          </button>
          <button
            type="button"
            onClick={handleRecenterSector}
            className="w-8 h-8 flex items-center justify-center text-[#A83B4D] hover:text-[#670626] hover:bg-[#E9D9D0]/70 rounded-lg transition-all cursor-pointer"
            title="Recenter Katipunan"
            aria-label="Recenter Katipunan"
          >
            <Crosshair className="w-4 h-4 stroke-[2.2] text-[#A83B4D]" />
          </button>
          <button
            type="button"
            onClick={handleExpandMap}
            className="w-8 h-8 flex items-center justify-center text-[#670626] hover:text-[#3B1722] hover:bg-[#E9D9D0]/70 rounded-lg transition-all cursor-pointer"
            title={effectiveExpanded ? 'Minimize Map' : 'Maximize Map'}
            aria-label="Toggle map size"
          >
            {effectiveExpanded ? (
              <Minimize2 className="w-4 h-4 stroke-[2.2]" />
            ) : (
              <Maximize2 className="w-4 h-4 stroke-[2.2]" />
            )}
          </button>
        </div>
      )}

      {/* Multi-Media Evidence Lightbox */}
      <ImageLightboxModal
        isOpen={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        imageUrl={resolvedActivePointer?.evidenceUrl || null}
        images={resolvedActivePointer?.evidenceImages}
        timestamp={resolvedActivePointer?.reportedAt}
        title={
          resolvedActivePointer && activeCategoryMeta
            ? `${activeCategoryMeta.label} — ${resolvedActivePointer.id}`
            : 'Evidence Inspection'
        }
      />

      {/* Tactical Multi-Agency Responder Deployment & Workload Optimization Deck */}
      <DeployRespondersModal
        isOpen={isDeployModalOpen}
        onClose={() => {
          setIsDeployModalOpen(false);
          setDeployTargetIncident(null);
        }}
        incident={reactiveDeployIncident}
        rosterProp={responders as unknown as DutyUnit[]}
        mode={deployModalMode}
        onDeploySuccess={(unit, inc) => {
          const cleanId = normalizeIncidentId(inc.id);
          const nextUnits = inc.dispatchedUnits || [
            {
              unitId: unit.id,
              unitCode: unit.unitCode,
              unitName: unit.unitName || unit.unitCode,
              agency: normalizeDispatchedAgency(unit.agency, unit.unitCode),
              unitStatus: 'Dispatched',
              dispatchStatus: 'TO BE DEPLOYED',
              isPrimary: true
            }
          ];
          setHydratedDispatchedByReportId((prev) => ({
            ...prev,
            [cleanId]: nextUnits
          }));
          setLocalPinOverrideById((prev) => ({
            ...prev,
            [cleanId]: {
              status: inc.status || 'Allocated',
              allocatedUnitCode: inc.allocatedUnitCode ?? unit.unitCode,
              allocatedUnitId: inc.allocatedUnitId ?? unit.id,
              dispatchedUnits: nextUnits
            }
          }));
          setActivePointer((prev) =>
            prev && normalizeIncidentId(prev.id) === cleanId
              ? {
                  ...prev,
                  status: inc.status || 'Allocated',
                  allocatedUnitCode: inc.allocatedUnitCode ?? unit.unitCode,
                  allocatedUnitId: inc.allocatedUnitId ?? unit.id,
                  dispatchedUnits: nextUnits
                }
              : prev
          );
        }}
        onModifySuccess={(inc, remainingCount) => {
          const cleanId = normalizeIncidentId(inc.id);
          const nextUnits = inc.dispatchedUnits || [];
          const nextStatus =
            remainingCount > 0 ? inc.status || 'Allocated' : inc.status || 'Verified';
          const nextAllocId = remainingCount > 0 ? inc.allocatedUnitId ?? null : null;
          const nextAllocCode = remainingCount > 0 ? inc.allocatedUnitCode ?? null : null;

          setHydratedDispatchedByReportId((prev) => ({
            ...prev,
            [cleanId]: nextUnits
          }));
          setLocalPinOverrideById((prev) => ({
            ...prev,
            [cleanId]: {
              status: nextStatus,
              allocatedUnitId: nextAllocId,
              allocatedUnitCode: nextAllocCode,
              dispatchedUnits: nextUnits
            }
          }));

          if (dispatchRequestsProp === undefined) {
            const activeUnitIds = new Set(nextUnits.map((u) => u.unitId.trim().toUpperCase()));
            const activeUnitCodes = new Set(
              nextUnits.map((u) => (u.unitCode || '').trim().toUpperCase()).filter(Boolean)
            );
            setInternalDispatchRequests((prev) =>
              prev.map((rec) => {
                const sameInc =
                  normalizeIncidentId(rec.incidentId) === cleanId ||
                  normalizeIncidentId(rec.incidentCode) === cleanId;
                if (!sameInc) return rec;
                const recId = (rec.allocatedUnitId || rec.responderId || '').trim().toUpperCase();
                const recCode = (rec.targetUnit || '').trim().toUpperCase();
                const stillActive =
                  (recId && activeUnitIds.has(recId)) || (recCode && activeUnitCodes.has(recCode));
                return stillActive ? rec : { ...rec, status: 'DECLINED' };
              })
            );
            getDispatchRequests()
              .then((records) => {
                setInternalDispatchRequests(Array.isArray(records) ? records : []);
              })
              .catch(() => {
                // Non-blocking fallback
              });
          }

          setActivePointer((prev) =>
            prev && normalizeIncidentId(prev.id) === cleanId
              ? {
                  ...prev,
                  status: nextStatus,
                  allocatedUnitId: nextAllocId,
                  allocatedUnitCode: nextAllocCode,
                  dispatchedUnits: nextUnits
                }
              : prev
          );
        }}
      />

      {/* Embedded Responder Closure Evidence Modal Fallback */}
      <ResponderClosureEvidenceModal
        isOpen={Boolean(closureTargetIncident)}
        onClose={() => setClosureTargetIncident(null)}
        incident={reactiveClosureReportItem}
        responderUnit={roleFilter}
        onSubmitted={(result) => {
          if (!result.report) return;
          const isClosedNow = computePinLifecycle({
            status: result.report.status,
            resolvedAt: result.report.resolvedAt || null,
            closedAt: result.report.closedAt || null
          }).isDone;
          if (isClosedNow) {
            if (
              activePointer &&
              normalizeIncidentId(activePointer.id) === normalizeIncidentId(result.report.id)
            ) {
              closedIncidentIdRef.current = activePointer.id;
              setActivePointer(null);
              onCloseCallout?.();
            }
            return;
          }
          setActivePointer((prev) =>
            prev &&
            normalizeIncidentId(prev.id) === normalizeIncidentId(result.report.id)
              ? {
                  ...prev,
                  status: result.report.status,
                  resolvedAt: result.report.resolvedAt || null,
                  closedAt: result.report.closedAt || null,
                  closureSummary: result.report.closureSummary || null,
                  closureApprovalMode: result.report.closureApprovalMode || result.approvalMode,
                  taggedColleagues: result.report.taggedColleagues || prev.taggedColleagues
                }
              : prev
          );
        }}
      />
    </div>
  );
};

export default SatelliteCommandMap;
