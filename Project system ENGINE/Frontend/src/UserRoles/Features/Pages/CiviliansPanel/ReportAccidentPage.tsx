// [Layer: UserRoles/Features/Pages/CiviliansPanel]
// Responsibility: Detailed incident submission screen ("Report Incident") with live GPS tracking,
// auto-resolved Katipunan street address, live camera capture / image upload with clean un-watermarked AI vision analysis,
// visible AI Processing & Auto-Approve Evaluation indicator synced with fail-closed server rules,
// optional personal contact text field (no tel: links), pre-submission confirmation modal, and clean receipt.
// Strictly 100% arrow functions (=>), ZERO 'any', and ZERO emojis.

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Camera,
  Upload,
  Sparkles,
  Car,
  Flame,
  HeartPulse,
  ShieldAlert,
  Zap,
  Clock,
  MapPin,
  Radio,
  Users,
  Cpu,
  Check,
  User,
  Tag,
  Info,
  Compass
} from 'lucide-react';
import { ApiError } from '@/Endpoints/apiClient';
import {
  analyzeIncidentImage,
  CameraFovMode,
  createReport,
  CreateReportPayload,
  IncidentImageAiAnalysisResponse,
  IncidentPointerIconType,
  ReportItem,
  ResponderVisibilityScope,
  sendNonIncidentWarning
} from '@/Endpoints/reportsApi';
import { getDutyRoster, DutyUnit } from '@/Endpoints/responderOpsApi';
import { CameraCaptureModal, CameraCaptureMetadata, CanonicalResponderAgency } from '@/Shared/CameraCaptureModal';
import { SatelliteCommandMap, MapMarker } from '@/Shared/SatelliteCommandMap';
import {
  resolveAccuratePointerIconKey,
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses,
  AGENCY_BRAND_COLORS
} from '@/Shared/radarPointerCategories';
import { useGpsLocation } from '@/Hooks/useGpsLocation';
import { useSession } from '@/Hooks/useSession';
import { useReportEventBus } from '@/Hooks/useReportEventBus';
import { useDistressBeacon } from '@/Hooks/useDistressBeacon';
import {
  ensurePlusCodePrefix,
  isRawCoordinateLabel,
  isStaleOrGenericAddressForCoords,
  resolveDisplayLocationLabel,
  resolveStreetAddressSync
} from '@/Libs/Map/addressResolver';
import {
  isValidGeoCoords,
  isWithinKatipunanBounds,
  KATIPUNAN_BASE_COORDS
} from '@/Libs/Map/mapAccuracy';
import { extractLeadingPlusCode, formatLocationPlusCode } from '@/Libs/Map/plusCode';
import {
  computeLaplacianVariance,
  calculateDynamicClarityThreshold,
  DEFAULT_CLARITY_THRESHOLD
} from '@/Libs/Vision/cameraClarityHelper';
import { CivilianButton } from './Shared/CivilianButton';
import { CivilianModalCard } from './Shared/CivilianModalCard';

const RESYNC_ANIMATION_MS = 1200;
const CONTACT_STORAGE_KEY = 'resqtrack_reporter_contact_number';
const AI_VISION_CACHE_KEY = 'resqtrack_ai_vision_by_report';

const VALID_SEVERITIES = ['Critical', 'High', 'Medium', 'Low'] as const;

const ACTIVE_CATEGORY_LABELS: Record<string, string> = {
  VehicularAccident: 'Vehicular Accident',
  MedicalEmergency: 'Medical Emergency',
  StructuralFire: 'Structural Fire',
  CrimeOrSecurity: 'Crime / Security Incident'
};

const RESPONDER_AGENCY_OPTIONS: ReadonlyArray<{
  code: CanonicalResponderAgency;
  label: string;
  roleSummary: string;
}> = [
  { code: 'RHU', label: 'MEDIC (RHU)', roleSummary: 'Medics / Paramedics / Triage' },
  { code: 'FIRE', label: 'FIRE (BFP)', roleSummary: 'Fire Suppression / Rescue' },
  { code: 'PNP', label: 'PNP (Police)', roleSummary: 'Traffic / Patrol / Security' }
];

interface ResponderTagLegendRow {
  incidentType: string;
  tagsLabel: string;
  agencies: ReadonlyArray<CanonicalResponderAgency>;
}

const RESPONDER_TAG_LEGEND: ReadonlyArray<ResponderTagLegendRow> = [
  {
    incidentType: 'Vehicular Accident',
    tagsLabel: 'MEDIC (RHU) + PNP (Traffic)',
    agencies: ['RHU', 'PNP']
  },
  {
    incidentType: 'Medical Emergency',
    tagsLabel: 'MEDIC (RHU / Paramedics)',
    agencies: ['RHU']
  },
  {
    incidentType: 'Structural Fire',
    tagsLabel: 'FIRE (BFP) + MEDIC (Triage)',
    agencies: ['FIRE', 'RHU']
  },
  {
    incidentType: 'Crime / Security',
    tagsLabel: 'PNP (Patrol)',
    agencies: ['PNP']
  },
  {
    incidentType: 'Multi-Hazard (e.g., Flaming Car)',
    tagsLabel: 'FIRE + MEDIC + PNP',
    agencies: ['FIRE', 'RHU', 'PNP']
  }
];

const normalizeCanonicalAgencies = (
  raw?: ReadonlyArray<string> | null
): CanonicalResponderAgency[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<CanonicalResponderAgency>();
  const result: CanonicalResponderAgency[] = [];
  for (const item of raw) {
    const upper = (item || '').trim().toUpperCase();
    if (!upper || upper.includes('LDRRMO')) continue;
    let mapped: CanonicalResponderAgency | null = null;
    if (upper === 'RHU' || upper === 'MEDIC' || upper === 'MEDICS' || upper === 'PARAMEDICS') {
      mapped = 'RHU';
    } else if (upper === 'FIRE' || upper === 'BFP') {
      mapped = 'FIRE';
    } else if (upper === 'PNP' || upper === 'POLICE') {
      mapped = 'PNP';
    }
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      result.push(mapped);
    }
  }
  return result;
};

const getDefaultAgenciesForCategory = (catKey: string): CanonicalResponderAgency[] => {
  switch (catKey) {
    case 'MedicalEmergency':
      return ['RHU'];
    case 'StructuralFire':
      return ['FIRE', 'RHU'];
    case 'CrimeOrSecurity':
      return ['PNP'];
    case 'VehicularAccident':
    default:
      return ['RHU', 'PNP'];
  }
};

const computeVisibilityScopeFromAgencies = (
  agencies: ReadonlyArray<CanonicalResponderAgency>
): ResponderVisibilityScope => {
  const hasMedic = agencies.includes('RHU');
  const hasFire = agencies.includes('FIRE');
  const hasPnp = agencies.includes('PNP');

  if (hasMedic && hasFire && hasPnp) return 'AllResponders';
  if (hasFire && hasMedic) return 'FireAndMedic';
  if (hasPnp && hasMedic) return 'PnpAndMedic';
  if (hasFire && hasPnp) return 'FireAndPnp';
  if (hasMedic) return 'MedicOnly';
  if (hasFire) return 'FireOnly';
  if (hasPnp) return 'PnpOnly';
  return 'UnassignedOrAdminOnly';
};

const deriveCategoryFromAgencies = (
  agencies: ReadonlyArray<CanonicalResponderAgency>,
  fallbackCategory = 'VehicularAccident'
): string => {
  const hasMedic = agencies.includes('RHU');
  const hasFire = agencies.includes('FIRE');
  const hasPnp = agencies.includes('PNP');

  if (hasFire) return 'StructuralFire';
  if (hasMedic && hasPnp) return 'VehicularAccident';
  if (hasMedic) return 'MedicalEmergency';
  if (hasPnp) return 'CrimeOrSecurity';
  return fallbackCategory;
};

const formatAgencyTagLabel = (code: CanonicalResponderAgency): string =>
  RESPONDER_AGENCY_OPTIONS.find((opt) => opt.code === code)?.label || code;

const renderAgencyTagIcon = (code: CanonicalResponderAgency, isActive: boolean): React.ReactNode => {
  const colorClass = isActive ? 'text-white' : 'text-[#670626]';
  switch (code) {
    case 'FIRE':
      return <Flame className={`w-4 h-4 ${colorClass}`} />;
    case 'RHU':
      return <HeartPulse className={`w-4 h-4 ${colorClass}`} />;
    case 'PNP':
      return <ShieldAlert className={`w-4 h-4 ${colorClass}`} />;
  }
};

type ExtendedAiAnalysisResponse = IncidentImageAiAnalysisResponse & {
  autoApproveEligible?: boolean;
  aiVerificationStatus?: string | null;
};

type ExtendedReportItem = ReportItem & {
  aiAutoApproved?: boolean;
  aiVerificationStatus?: string | null;
};

const resolveValidCategoryKey = (candidate?: string | null): string | null => {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (trimmed in ACTIVE_CATEGORY_LABELS) return trimmed;
  const lower = trimmed.toLowerCase();
  for (const [key, label] of Object.entries(ACTIVE_CATEGORY_LABELS)) {
    if (key.toLowerCase() === lower || label.toLowerCase() === lower) {
      return key;
    }
  }
  if (lower.includes('road rage') || lower.includes('altercation') || lower.includes('confrontation')) {
    return 'CrimeOrSecurity';
  }
  if (lower.includes('vehicular') || lower.includes('accident') || lower.includes('collision') || lower.includes('crash')) {
    return 'VehicularAccident';
  }
  if (lower.includes('fire') || lower.includes('flame') || lower.includes('smoke')) {
    return 'StructuralFire';
  }
  if (lower.includes('medical') || lower.includes('injury') || lower.includes('cardiac') || lower.includes('trauma')) {
    return 'MedicalEmergency';
  }
  if (lower.includes('crime') || lower.includes('security') || lower.includes('police')) {
    return 'CrimeOrSecurity';
  }
  return null;
};

const resolveValidSeverity = (candidate?: string | null): string | null => {
  if (!candidate) return null;
  const lower = candidate.trim().toLowerCase();
  const matched = VALID_SEVERITIES.find((s) => s.toLowerCase() === lower);
  return matched || null;
};

const derivePointerIconFromCategory = (catKey: string): IncidentPointerIconType =>
  resolveAccuratePointerIconKey({ category: catKey });

const ICON_TO_CATEGORY_MAP: Record<IncidentPointerIconType, string> = {
  fire: 'StructuralFire',
  medical: 'MedicalEmergency',
  crime: 'CrimeOrSecurity',
  'car-crash': 'VehicularAccident',
  'non-incident': 'VehicularAccident'
};

const isAiNonIncidentResult = (res?: {
  isGenuineIncident?: boolean;
  detectedCategory?: string | null;
  pointerIconType?: string | null;
} | null): boolean =>
  Boolean(
    res &&
      (res.isGenuineIncident === false ||
        res.detectedCategory === 'NonIncident' ||
        res.pointerIconType === 'non-incident')
  );

const isFaceSceneText = (text?: string | null): boolean => {
  const lower = (text || '').toLowerCase();
  return lower.includes('face') || lower.includes('portrait') || lower.includes('selfie');
};

const resolveAiClassificationLabel = (
  res: ExtendedAiAnalysisResponse,
  fallbackTitle?: string
): string => {
  if (isAiNonIncidentResult(res)) {
    return isFaceSceneText(res.situationDescription)
      ? 'Normal Human Face — Non-Incident (No Emergency)'
      : 'Non-Incident — No Emergency Detected';
  }
  const iconKey = resolveAccuratePointerIconKey({
    category: res.detectedCategory,
    title: fallbackTitle,
    description: res.situationDescription,
    pointerIconType: res.pointerIconType
  });
  switch (iconKey) {
    case 'fire':
      return 'Structural Fire';
    case 'crime':
      return 'Road Rage / Security Threat';
    case 'medical':
      return 'Medical Emergency';
    case 'car-crash':
      return 'Vehicular Accident';
    case 'non-incident':
      return 'Non-Incident — No Emergency Detected';
  }
};

const renderPointerTypeIcon = (pointerType?: string | null): React.ReactNode => {
  const resolved = resolveAccuratePointerIconKey({ pointerIconType: pointerType });
  switch (resolved) {
    case 'car-crash':
      return <Car className="w-4 h-4 text-[#670626]" />;
    case 'fire':
      return <Flame className="w-4 h-4 text-[#670626]" />;
    case 'medical':
      return <HeartPulse className="w-4 h-4 text-[#670626]" />;
    case 'crime':
      return <ShieldAlert className="w-4 h-4 text-[#670626]" />;
    case 'non-incident':
    default:
      return <User className="w-4 h-4 text-[#670626]" />;
  }
};

interface CivilianCreateReportPayload extends CreateReportPayload {
  reporterContactNumber?: string;
}

const getInitialStoredContact = (): string => {
  try {
    return localStorage.getItem(CONTACT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
};

export const ReportAccidentPage: React.FC = () => {
  const { session } = useSession();
  const {
    coords,
    isHardwareGeolocated,
    signalQuality,
    error: gpsError,
    resolvedAddress,
    refreshGps,
    refreshLocation
  } = useGpsLocation();
  const { dispatchReportEvent } = useReportEventBus();
  const navigate = useNavigate();

  const safeLat = isValidGeoCoords(coords.latitude, coords.longitude)
    ? coords.latitude
    : KATIPUNAN_BASE_COORDS.latitude;
  const safeLng = isValidGeoCoords(coords.latitude, coords.longitude)
    ? coords.longitude
    : KATIPUNAN_BASE_COORDS.longitude;

  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [captureMetadata, setCaptureMetadata] = useState<CameraCaptureMetadata | null>(null);
  const [evidenceMode, setEvidenceMode] = useState<'NONE' | 'LIVE_CAMERA' | 'MANUAL_UPLOAD'>('NONE');
  const [responderSelectionMode, setResponderSelectionMode] = useState<'AI_AUTO' | 'MANUAL'>('AI_AUTO');
  const [selectedResponderAgencies, setSelectedResponderAgencies] = useState<CanonicalResponderAgency[]>([
    'RHU',
    'PNP'
  ]);
  const [selectedResponderUnitIds, setSelectedResponderUnitIds] = useState<string[]>([]);
  const [availableDutyUnits, setAvailableDutyUnits] = useState<DutyUnit[]>([]);
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [isAnalyzingAi, setIsAnalyzingAi] = useState<boolean>(false);
  const [aiAnalysis, setAiAnalysis] = useState<ExtendedAiAnalysisResponse | null>(null);
  const [aiAnalysisUnavailable, setAiAnalysisUnavailable] = useState<string | null>(null);
  const [isNonIncidentModalOpen, setIsNonIncidentModalOpen] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionExpiredError, setSessionExpiredError] = useState<boolean>(false);
  const [isResyncing, setIsResyncing] = useState<boolean>(false);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(false);
  const [submittedReport, setSubmittedReport] = useState<ExtendedReportItem | null>(null);

  const hasCaptureHardwareCoords = Boolean(
    captureMetadata &&
      captureMetadata.isHardwareGeolocated &&
      isValidGeoCoords(captureMetadata.latitude, captureMetadata.longitude)
  );

  const effectiveCoords = useMemo(
    () =>
      hasCaptureHardwareCoords && captureMetadata
        ? {
            latitude: captureMetadata.latitude,
            longitude: captureMetadata.longitude,
            accuracy: captureMetadata.accuracyMeters,
            isFallback: false
          }
        : {
            latitude: safeLat,
            longitude: safeLng,
            accuracy: coords.accuracy,
            isFallback: !isHardwareGeolocated || coords.isFallback
          },
    [
      hasCaptureHardwareCoords,
      captureMetadata,
      safeLat,
      safeLng,
      coords.accuracy,
      isHardwareGeolocated,
      coords.isFallback
    ]
  );

  const autoResolvedStreet = useMemo(
    () => resolveDisplayLocationLabel(resolvedAddress, effectiveCoords.latitude, effectiveCoords.longitude),
    [resolvedAddress, effectiveCoords.latitude, effectiveCoords.longitude]
  );

  const [title, setTitle] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [category, setCategory] = useState<string>('VehicularAccident');
  const [hasUserSelectedCategory, setHasUserSelectedCategory] = useState<boolean>(false);
  const [severity, setSeverity] = useState<string>('Critical');
  const [locationLabel, setLocationLabel] = useState<string>(() =>
    resolveStreetAddressSync(safeLat, safeLng)
  );
  const [hasEditedLocation, setHasEditedLocation] = useState<boolean>(false);

  const effectiveStreetAddress = useMemo(() => {
    const trimmed = locationLabel.trim();
    if (
      trimmed &&
      (hasEditedLocation ||
        (!isRawCoordinateLabel(trimmed) &&
          !isStaleOrGenericAddressForCoords(trimmed, effectiveCoords.latitude, effectiveCoords.longitude)))
    ) {
      return trimmed;
    }
    return autoResolvedStreet || resolveStreetAddressSync(effectiveCoords.latitude, effectiveCoords.longitude);
  }, [
    locationLabel,
    hasEditedLocation,
    effectiveCoords.latitude,
    effectiveCoords.longitude,
    autoResolvedStreet
  ]);

  const resolvedLocationContextLabel = useMemo(
    () =>
      ensurePlusCodePrefix(
        hasEditedLocation ? locationLabel : effectiveStreetAddress,
        effectiveCoords.latitude,
        effectiveCoords.longitude
      ),
    [
      hasEditedLocation,
      locationLabel,
      effectiveStreetAddress,
      effectiveCoords.latitude,
      effectiveCoords.longitude
    ]
  );

  const resolvedPlusCode = useMemo(() => {
    const leading = extractLeadingPlusCode(resolvedLocationContextLabel);
    if (leading) return leading;
    if (isValidGeoCoords(effectiveCoords.latitude, effectiveCoords.longitude)) {
      return (
        formatLocationPlusCode(
          effectiveCoords.latitude,
          effectiveCoords.longitude,
          isWithinKatipunanBounds(effectiveCoords.latitude, effectiveCoords.longitude)
        ) || undefined
      );
    }
    return undefined;
  }, [resolvedLocationContextLabel, effectiveCoords.latitude, effectiveCoords.longitude]);

  const uploadPreviewMarkers = useMemo<MapMarker[]>(
    () => [
      {
        id: 'citizen-gps',
        lat: effectiveCoords.latitude,
        lng: effectiveCoords.longitude,
        title: 'Your Current Position',
        locationLabel: effectiveStreetAddress,
        type: 'gps',
        gpsAccuracyMeters: effectiveCoords.accuracy
      }
    ],
    [
      effectiveCoords.latitude,
      effectiveCoords.longitude,
      effectiveCoords.accuracy,
      effectiveStreetAddress
    ]
  );

  const [reporterContactNumber, setReporterContactNumber] = useState<string>(() =>
    getInitialStoredContact()
  );

  const isSubmittedReportActive = Boolean(
    submittedReport?.id &&
      !['responded', 'resolved', 'closed', 'rejected'].includes(
        (submittedReport.status || '').trim().toLowerCase()
      )
  );

  const distressBeacon = useDistressBeacon({
    activeIncidentId: isSubmittedReportActive ? submittedReport?.id ?? null : null,
    intervalMs: 60000,
    enabled: isSubmittedReportActive
  });

  const stepGpsRef = useRef<HTMLDivElement>(null);
  const stepCameraRef = useRef<HTMLDivElement>(null);
  const stepTriageRef = useRef<HTMLDivElement>(null);
  const fileUploadInputRef = useRef<HTMLInputElement>(null);
  const prevCoordsRef = useRef<{ latitude: number; longitude: number; isFallback: boolean }>({
    latitude: effectiveCoords.latitude,
    longitude: effectiveCoords.longitude,
    isFallback: effectiveCoords.isFallback
  });
  const lastAutoLiveTitleRef = useRef<string>('');
  const lastWarnedNonIncidentKeyRef = useRef<string | null>(null);

  const isLiveCameraMode =
    Boolean(imageDataUrl) &&
    (evidenceMode === 'LIVE_CAMERA' || captureMetadata?.captureSource === 'LIVE_CAMERA');

  useEffect(() => {
    const prev = prevCoordsRef.current;
    const isFallbackTransition = prev.isFallback && !effectiveCoords.isFallback;
    const hasMovedSignificantly =
      Math.abs(effectiveCoords.latitude - prev.latitude) > 0.0005 ||
      Math.abs(effectiveCoords.longitude - prev.longitude) > 0.0005;

    prevCoordsRef.current = {
      latitude: effectiveCoords.latitude,
      longitude: effectiveCoords.longitude,
      isFallback: effectiveCoords.isFallback
    };

    const shouldResetManualEdit = isFallbackTransition || hasMovedSignificantly;
    if (shouldResetManualEdit && hasEditedLocation) {
      setHasEditedLocation(false);
    }

    if ((!hasEditedLocation || shouldResetManualEdit) && autoResolvedStreet) {
      setLocationLabel(autoResolvedStreet);
    }
  }, [
    effectiveCoords.latitude,
    effectiveCoords.longitude,
    effectiveCoords.isFallback,
    hasEditedLocation,
    autoResolvedStreet
  ]);

  useEffect(() => {
    if (!isLiveCameraMode || !effectiveStreetAddress) return;
    if (!title.trim() || title === lastAutoLiveTitleRef.current) {
      const prefix = title.includes(' — ') ? title.split(' — ')[0] : 'Live Camera Incident';
      const nextTitle = `${prefix} — ${effectiveStreetAddress}`.slice(0, 140);
      if (nextTitle !== title) {
        lastAutoLiveTitleRef.current = nextTitle;
        setTitle(nextTitle);
      }
    }
  }, [isLiveCameraMode, effectiveStreetAddress, title]);

  useEffect(() => {
    const roleUpper = (session?.role || '').trim().toUpperCase();
    const canQueryDutyRoster =
      roleUpper === 'RESPONDER' || roleUpper === 'LDRRMO_ADMIN' || roleUpper.includes('ADMIN');

    if (!canQueryDutyRoster) {
      setAvailableDutyUnits([]);
      return;
    }

    let isMounted = true;
    const loadRosterSafely = async (): Promise<void> => {
      try {
        const units = await getDutyRoster();
        if (isMounted && Array.isArray(units)) {
          setAvailableDutyUnits(
            units.filter((u) => {
              if (u.status === 'OffDuty') return false;
              const agencyUpper = (u.agency || '').trim().toUpperCase();
              return agencyUpper !== 'LDRRMO' && !agencyUpper.includes('LDRRMO');
            })
          );
        }
      } catch {
        // Guard against transient auth changes; fail gracefully
        if (isMounted) {
          setAvailableDutyUnits([]);
        }
      }
    };
    void loadRosterSafely();
    return () => {
      isMounted = false;
    };
  }, [session?.role]);

  const scrollToStep = (ref: React.RefObject<HTMLDivElement | null>): void => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const toggleResponderAgency = (agencyCode: CanonicalResponderAgency): void => {
    setHasUserSelectedCategory(true);
    setSelectedResponderAgencies((prev) => {
      const next = prev.includes(agencyCode)
        ? prev.filter((item) => item !== agencyCode)
        : [...prev, agencyCode];
      if (next.length > 0) {
        setCategory(deriveCategoryFromAgencies(next, category));
      }
      return next;
    });
  };

  const toggleResponderUnit = (unitId: string): void => {
    setSelectedResponderUnitIds((prev) =>
      prev.includes(unitId) ? prev.filter((item) => item !== unitId) : [...prev, unitId]
    );
  };

  const applyAiAnalysisResult = (
    res: ExtendedAiAnalysisResponse,
    isLiveCameraOverride?: boolean,
    explicitCapturedAgencies?: CanonicalResponderAgency[]
  ): void => {
    setAiAnalysisUnavailable(null);
    setAiAnalysis(res);

    const nonIncident = isAiNonIncidentResult(res) || Boolean(res.isNonIncidentRejection);
    let resolvedCat = category;

    if (nonIncident && !res.isBlurryImage) {
      setSeverity('Low');
    } else {
      const matchedCategory =
        resolveValidCategoryKey(res.detectedCategory) ||
        ICON_TO_CATEGORY_MAP[
          resolveAccuratePointerIconKey({
            category: res.detectedCategory,
            description: res.situationDescription,
            pointerIconType: res.pointerIconType
          })
        ];
      if (matchedCategory) {
        resolvedCat = matchedCategory;
        setCategory(matchedCategory);
      }
      const matchedSeverity = resolveValidSeverity(res.recommendedSeverity);
      if (matchedSeverity) {
        setSeverity(matchedSeverity);
      }

      if (explicitCapturedAgencies && explicitCapturedAgencies.length > 0) {
        setSelectedResponderAgencies(explicitCapturedAgencies);
      } else {
        const aiTaggedAgencies = normalizeCanonicalAgencies(res.recommendedAgencies);
        if (aiTaggedAgencies.length > 0) {
          setSelectedResponderAgencies(aiTaggedAgencies);
          setHasUserSelectedCategory(false);
        } else if (matchedCategory) {
          setSelectedResponderAgencies(getDefaultAgenciesForCategory(matchedCategory));
        }
      }
    }

    const useLiveAutoFill =
      typeof isLiveCameraOverride === 'boolean' ? isLiveCameraOverride : isLiveCameraMode;

    if (useLiveAutoFill) {
      const street = effectiveStreetAddress;
      const catLabel = ACTIVE_CATEGORY_LABELS[resolvedCat] || 'Live Camera Incident';
      const generatedTitle = (
        nonIncident && !res.isBlurryImage
          ? isFaceSceneText(res.situationDescription)
            ? `Normal Human Face (Non-Incident) — ${street}`
            : `Non-Incident Scene — ${street}`
          : `${catLabel} — ${street}`
      ).slice(0, 140);
      lastAutoLiveTitleRef.current = generatedTitle;
      setTitle(generatedTitle);

      const noteParts = [
        res.situationDescription?.trim(),
        res.visibleHazards?.trim() ? `Hazards: ${res.visibleHazards.trim()}` : ''
      ].filter(Boolean);
      if (noteParts.length > 0) {
        setNote(noteParts.join('\n').slice(0, 2000));
      }
    }
  };

  const triggerDualAiVisionAnalysis = async (
    nextImageDataUrl: string,
    preserveExistingOnFailure = false,
    captureSourceOverride?: 'LIVE_CAMERA' | 'MANUAL_UPLOAD',
    useCategoryHintOverride?: boolean,
    isBlurryOverride?: boolean,
    cameraFovModeOverride?: CameraFovMode
  ): Promise<void> => {
    setIsAnalyzingAi(true);
    setAiAnalysisUnavailable(null);
    const captureSource =
      captureSourceOverride || captureMetadata?.captureSource || 'MANUAL_UPLOAD';
    const shouldSendHint =
      typeof useCategoryHintOverride === 'boolean'
        ? useCategoryHintOverride
        : hasUserSelectedCategory;
    const isBlurryFlag =
      typeof isBlurryOverride === 'boolean'
        ? isBlurryOverride
        : Boolean(captureMetadata?.isBlurry);
    const resolvedFovMode: CameraFovMode =
      cameraFovModeOverride ||
      captureMetadata?.cameraFovMode ||
      (captureSource === 'LIVE_CAMERA' ? 'WIDE_ANGLE' : 'STANDARD');
    try {
      const res = (await analyzeIncidentImage({
        imageDataUrl: nextImageDataUrl,
        captureSource,
        titleHint: title.trim() || undefined,
        noteHint: note.trim() || undefined,
        categoryHint: shouldSendHint ? category : undefined,
        isBlurry: isBlurryFlag,
        latitude: Number.isFinite(effectiveCoords.latitude) ? effectiveCoords.latitude : null,
        longitude: Number.isFinite(effectiveCoords.longitude) ? effectiveCoords.longitude : null,
        gpsAccuracyMeters: Number.isFinite(effectiveCoords.accuracy)
          ? effectiveCoords.accuracy
          : null,
        plusCode: resolvedPlusCode ?? null,
        locationLabel: resolvedLocationContextLabel || null,
        cameraFovMode: resolvedFovMode
      })) as ExtendedAiAnalysisResponse;
      applyAiAnalysisResult(res, captureSource === 'LIVE_CAMERA');
    } catch {
      if (!preserveExistingOnFailure) {
        setAiAnalysis(null);
      }
      if (captureSource === 'LIVE_CAMERA') {
        const street = effectiveStreetAddress;
        const fallbackTitle = `Live Camera Incident — ${street}`.slice(0, 140);
        setTitle((prev) => {
          if (prev.trim()) return prev;
          lastAutoLiveTitleRef.current = fallbackTitle;
          return fallbackTitle;
        });
      }
      setAiAnalysisUnavailable('AI unavailable — Command Review.');
    } finally {
      setIsAnalyzingAi(false);
    }
  };

  const handleCaptureComplete = (dataUrl: string, meta: CameraCaptureMetadata): void => {
    if (!dataUrl || !dataUrl.trim()) return;
    setError(null);
    setIsNonIncidentModalOpen(false);
    lastWarnedNonIncidentKeyRef.current = null;
    const resolvedSource = meta.captureSource || 'LIVE_CAMERA';
    const isLive = resolvedSource === 'LIVE_CAMERA';
    const normalizedCapturedAgencies = normalizeCanonicalAgencies(meta.selectedResponderAgencies);
    setEvidenceMode(isLive ? 'LIVE_CAMERA' : 'MANUAL_UPLOAD');
    setResponderSelectionMode(meta.responderSelectionMode || 'AI_AUTO');
    if (normalizedCapturedAgencies.length > 0) {
      setSelectedResponderAgencies(normalizedCapturedAgencies);
    }
    setSelectedResponderUnitIds(meta.selectedResponderUnitIds ?? []);

    setImageDataUrl(dataUrl);
    setCaptureMetadata({
      ...meta,
      captureSource: resolvedSource
    });

    if (isLive) {
      const nextStreet =
        meta.isHardwareGeolocated && isValidGeoCoords(meta.latitude, meta.longitude)
          ? resolveDisplayLocationLabel(resolvedAddress, meta.latitude, meta.longitude)
          : effectiveStreetAddress;
      const nextLiveTitle = `Live Camera Incident — ${nextStreet}`.slice(0, 140);
      lastAutoLiveTitleRef.current = nextLiveTitle;
      setTitle(nextLiveTitle);
    }

    if (meta.aiPreview) {
      applyAiAnalysisResult(
        meta.aiPreview,
        isLive,
        meta.responderSelectionMode === 'MANUAL' && normalizedCapturedAgencies.length > 0
          ? normalizedCapturedAgencies
          : undefined
      );
      setIsAnalyzingAi(false);
      return;
    }
    setAiAnalysis(null);
    void triggerDualAiVisionAnalysis(
      meta.analysisImageDataUrl || dataUrl,
      false,
      resolvedSource,
      undefined,
      meta.isBlurry,
      meta.cameraFovMode
    );
  };

  const handleFileUploadChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawDataUrl) return;

      const img = new Image();
      img.onload = () => {
        const maxW = 1280;
        const maxH = 720;
        const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth), maxH / Math.max(1, img.naturalHeight));
        const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
        const targetH = Math.max(1, Math.round(img.naturalHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        let varianceScore = 0;
        let dynamicThreshold = DEFAULT_CLARITY_THRESHOLD;
        let thresholdReasoning = 'Uploaded Photo · Canvas unavailable';
        let isBlurry = false;
        let compressedDataUrl = rawDataUrl;

        if (ctx) {
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const lap = computeLaplacianVariance(ctx, targetW, targetH);
          const dyn = calculateDynamicClarityThreshold(targetW, targetH, lap.meanLuminance);
          varianceScore = lap.variance;
          dynamicThreshold = dyn.threshold;
          thresholdReasoning = `Uploaded Photo · ${dyn.reasoning}`;
          isBlurry = varianceScore < dynamicThreshold;
          compressedDataUrl = canvas.toDataURL('image/jpeg', 0.90);
        } else if (rawDataUrl.length > 3_500_000) {
          setError('Uploaded photo exceeds size limit and could not be compressed in this browser.');
          return;
        }

        if (compressedDataUrl.length > 3_500_000) {
          setError('Uploaded photo is too large even after compression. Please choose a smaller image.');
          return;
        }

        setAiAnalysis(null);
        setIsNonIncidentModalOpen(false);
        lastWarnedNonIncidentKeyRef.current = null;
        setHasUserSelectedCategory(false);
        setEvidenceMode('MANUAL_UPLOAD');
        setImageDataUrl(compressedDataUrl);
        setCaptureMetadata({
          varianceScore,
          isBlurry,
          requiresManualVerification: isBlurry,
          dynamicThreshold,
          thresholdReasoning,
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracyMeters: coords.accuracy,
          isHardwareGeolocated,
          captureSource: 'MANUAL_UPLOAD',
          cameraFovMode: 'STANDARD',
          analysisImageDataUrl: compressedDataUrl
        });
        void triggerDualAiVisionAnalysis(
          compressedDataUrl,
          false,
          'MANUAL_UPLOAD',
          false,
          isBlurry,
          'STANDARD'
        );
      };
      img.onerror = () => {
        setError('Unable to decode uploaded image file.');
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleForceResync = (): void => {
    setIsResyncing(true);
    setHasEditedLocation(false);
    const immediateStreet = resolveDisplayLocationLabel(resolvedAddress, safeLat, safeLng);
    setLocationLabel(immediateStreet);
    refreshLocation();
    refreshGps();
    setTimeout(() => setIsResyncing(false), RESYNC_ANIMATION_MS);
  };

  const handleContactInput = (val: string) => {
    setReporterContactNumber(val);
    try {
      localStorage.setItem(CONTACT_STORAGE_KEY, val);
    } catch {
      // Storage guard
    }
  };

  const isBlurryPhoto = Boolean(captureMetadata?.isBlurry || aiAnalysis?.isBlurryImage);
  const isAiNonIncident = isAiNonIncidentResult(aiAnalysis);
  const isBlockedNonIncident =
    Boolean(aiAnalysis?.isNonIncidentRejection || isAiNonIncident);

  useEffect(() => {
    if (!isBlockedNonIncident || isAnalyzingAi) {
      return;
    }
    const imageFingerprint = `${(captureMetadata?.analysisImageDataUrl || imageDataUrl || '').slice(0, 128)}|${aiAnalysis?.nonIncidentReason || aiAnalysis?.situationDescription || 'non-incident'}`;
    if (lastWarnedNonIncidentKeyRef.current === imageFingerprint) {
      return;
    }
    lastWarnedNonIncidentKeyRef.current = imageFingerprint;
    setIsNonIncidentModalOpen(true);

    const warningReason =
      aiAnalysis?.nonIncidentReason?.trim() ||
      'This is not an incident (selfie, groupie, or joke image detected).';

    void sendNonIncidentWarning({
      reason: warningReason,
      imageSummary: aiAnalysis?.situationDescription || undefined
    })
      .catch(() => undefined)
      .finally(() => {
        window.dispatchEvent(new CustomEvent('resqtrack:alerts-updated'));
      });

    window.dispatchEvent(
      new CustomEvent('resqtrack:notification', {
        detail: {
          id: `non-incident-warning-${Date.now()}`,
          sourceKind: 'live',
          referenceCode: 'WARN-AI',
          targetAudience: 'Civilian',
          reporterId: session?.userId || undefined,
          title: 'This is not an incident',
          message: warningReason,
          severity: 'Low',
          status: 'Rejected',
          statusLabel: 'Non-Incident Warning',
          incidentCategory: 'NonIncident',
          isNonIncidentWarning: true,
          timestamp: new Date().toISOString()
        }
      })
    );
    window.dispatchEvent(new CustomEvent('resqtrack:alerts-updated'));
  }, [
    isBlockedNonIncident,
    isAnalyzingAi,
    captureMetadata?.analysisImageDataUrl,
    imageDataUrl,
    aiAnalysis?.nonIncidentReason,
    aiAnalysis?.situationDescription,
    session?.userId
  ]);

  const handleOpenConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (isAnalyzingAi || isBlockedNonIncident) {
      if (isBlockedNonIncident) {
        setIsNonIncidentModalOpen(true);
      }
      return;
    }
    if (!title.trim()) {
      if (isLiveCameraMode) {
        const nextLiveTitle = `Live Camera Incident — ${effectiveStreetAddress}`.slice(0, 140);
        lastAutoLiveTitleRef.current = nextLiveTitle;
        setTitle(nextLiveTitle);
      } else {
        setError('Incident title is required.');
        scrollToStep(stepTriageRef);
        return;
      }
    }
    setError(null);
    setIsConfirmModalOpen(true);
  };

  const isAutoApproveEligible = Boolean(
    aiAnalysis &&
      aiAnalysis.isGenuineIncident === true &&
      !isBlurryPhoto &&
      !isBlockedNonIncident &&
      aiAnalysis.detectedCategory !== 'NonIncident' &&
      (typeof aiAnalysis.autoApproveEligible === 'boolean'
        ? aiAnalysis.autoApproveEligible
        : !aiAnalysis.roboflowNeedsReview)
  );

  const handleFinalSubmit = async () => {
    if (isAnalyzingAi || isBlockedNonIncident) {
      if (isBlockedNonIncident) {
        setIsConfirmModalOpen(false);
        setIsNonIncidentModalOpen(true);
      }
      return;
    }
    setIsLoading(true);
    setError(null);
    setSessionExpiredError(false);

    try {
      const trimmedContact = reporterContactNumber.trim();
      const finalLat = effectiveCoords.latitude;
      const finalLng = effectiveCoords.longitude;
      const finalAccuracy = effectiveCoords.accuracy;
      const isFallbackGps = effectiveCoords.isFallback;
      const requiresManualVerification =
        isFallbackGps ||
        isBlurryPhoto ||
        (aiAnalysis ? !isAutoApproveEligible : Boolean(captureMetadata?.requiresManualVerification));

      const finalLocationLabel = ensurePlusCodePrefix(
        hasEditedLocation ? locationLabel : effectiveStreetAddress,
        finalLat,
        finalLng
      );

      const effectiveTitle =
        title.trim() ||
        (isLiveCameraMode
          ? `Live Camera Incident — ${finalLocationLabel}`.slice(0, 140)
          : '');

      const aiDetectedValidCategory = !isAiNonIncident
        ? resolveValidCategoryKey(aiAnalysis?.detectedCategory)
        : null;

      const resolvedAgencies: CanonicalResponderAgency[] =
        selectedResponderAgencies.length > 0
          ? selectedResponderAgencies
          : normalizeCanonicalAgencies(aiAnalysis?.recommendedAgencies).length > 0
          ? normalizeCanonicalAgencies(aiAnalysis?.recommendedAgencies)
          : getDefaultAgenciesForCategory(aiDetectedValidCategory || category);

      const computedVisibilityScope = computeVisibilityScopeFromAgencies(resolvedAgencies);

      const derivedCategoryFromTags = deriveCategoryFromAgencies(
        resolvedAgencies,
        aiDetectedValidCategory || category
      );

      const resolvedIconKey: IncidentPointerIconType = resolveAccuratePointerIconKey({
        category: hasUserSelectedCategory
          ? derivedCategoryFromTags
          : aiDetectedValidCategory || derivedCategoryFromTags,
        title: effectiveTitle,
        description: aiAnalysis?.situationDescription || note.trim(),
        pointerIconType: isBlurryPhoto ? undefined : aiAnalysis?.pointerIconType
      });

      const effectiveCategory = hasUserSelectedCategory
        ? derivedCategoryFromTags
        : aiDetectedValidCategory || ICON_TO_CATEGORY_MAP[resolvedIconKey] || derivedCategoryFromTags;

      const effectiveSeverity = severity;

      const hasManualResponderSelection =
        hasUserSelectedCategory ||
        responderSelectionMode === 'MANUAL' ||
        selectedResponderUnitIds.length > 0;

      const payload: CivilianCreateReportPayload = {
        title: effectiveTitle,
        note: note.trim(),
        category: effectiveCategory,
        severity: effectiveSeverity,
        latitude: finalLat,
        longitude: finalLng,
        gpsAccuracyMeters: finalAccuracy,
        isHardwareGeolocated: !isFallbackGps,
        isBlurry: isBlurryPhoto,
        requiresManualVerification,
        locationLabel: finalLocationLabel,
        imageDataUrl: captureMetadata?.analysisImageDataUrl || imageDataUrl || undefined,
        captureSource: captureMetadata?.captureSource || 'MANUAL_UPLOAD',
        reporterContactNumber: trimmedContact || undefined,
        roboflowModelId: aiAnalysis?.roboflowModelId ?? null,
        roboflowPrediction: aiAnalysis?.roboflowPrediction ?? null,
        roboflowConfidence:
          typeof aiAnalysis?.roboflowConfidence === 'number' ? aiAnalysis.roboflowConfidence : null,
        roboflowNeedsReview: aiAnalysis?.roboflowNeedsReview ?? false,
        claudeModelUsed: aiAnalysis?.claudeModelUsed ?? null,
        claudeIncidentCategory: isBlurryPhoto
          ? effectiveCategory
          : (aiAnalysis?.detectedCategory ?? effectiveCategory),
        claudeSituationSummary: aiAnalysis?.situationDescription ?? null,
        claudeVisibleHazards: aiAnalysis?.visibleHazards ?? null,
        claudeUncertaintyNotes: aiAnalysis?.uncertaintyNotes ?? null,
        pointerIconType: resolvedIconKey ?? derivePointerIconFromCategory(effectiveCategory),
        visibilityScope: computedVisibilityScope,
        autoSelectRespondersWithAi: !hasManualResponderSelection,
        requestedResponderAgencies: resolvedAgencies,
        requestedResponderUnitIds:
          selectedResponderUnitIds.length > 0 ? selectedResponderUnitIds : undefined
      };

      const res = await createReport(payload);
      const rawReport = res.report as ExtendedReportItem;
      const enrichedReport: ExtendedReportItem = {
        ...rawReport,
        roboflowModelId: rawReport.roboflowModelId ?? payload.roboflowModelId,
        roboflowPrediction: rawReport.roboflowPrediction ?? payload.roboflowPrediction,
        roboflowConfidence: rawReport.roboflowConfidence ?? payload.roboflowConfidence,
        roboflowNeedsReview: rawReport.roboflowNeedsReview ?? payload.roboflowNeedsReview,
        claudeModelUsed: rawReport.claudeModelUsed ?? payload.claudeModelUsed,
        claudeIncidentCategory: rawReport.claudeIncidentCategory ?? payload.claudeIncidentCategory,
        claudeSituationSummary: rawReport.claudeSituationSummary ?? payload.claudeSituationSummary,
        claudeVisibleHazards: rawReport.claudeVisibleHazards ?? payload.claudeVisibleHazards,
        claudeUncertaintyNotes: rawReport.claudeUncertaintyNotes ?? payload.claudeUncertaintyNotes,
        pointerIconType: rawReport.pointerIconType ?? payload.pointerIconType
      };
      dispatchReportEvent(enrichedReport);

      try {
        const existing = JSON.parse(localStorage.getItem('resqtrack_submitted_report_ids') || '[]') as string[];
        if (!existing.includes(enrichedReport.id)) {
          existing.unshift(enrichedReport.id);
        }
        localStorage.setItem('resqtrack_submitted_report_ids', JSON.stringify(existing));
        localStorage.setItem('resqtrack_active_distress_incident_id', enrichedReport.id);
        if (enrichedReport.reporterId) {
          localStorage.setItem('resqtrack_reporter_id', enrichedReport.reporterId);
        }
        if (aiAnalysis) {
          const cachedRaw = localStorage.getItem(AI_VISION_CACHE_KEY);
          const cachedMap = cachedRaw ? (JSON.parse(cachedRaw) as Record<string, Partial<ExtendedReportItem>>) : {};
          const aiEntry: Partial<ExtendedReportItem> = {
            roboflowModelId: enrichedReport.roboflowModelId,
            roboflowPrediction: enrichedReport.roboflowPrediction,
            roboflowConfidence: enrichedReport.roboflowConfidence,
            roboflowNeedsReview: enrichedReport.roboflowNeedsReview,
            claudeModelUsed: enrichedReport.claudeModelUsed,
            claudeIncidentCategory: enrichedReport.claudeIncidentCategory,
            claudeSituationSummary: enrichedReport.claudeSituationSummary,
            claudeVisibleHazards: enrichedReport.claudeVisibleHazards,
            claudeUncertaintyNotes: enrichedReport.claudeUncertaintyNotes,
            pointerIconType: enrichedReport.pointerIconType
          };
          cachedMap[enrichedReport.id] = aiEntry;
          if (enrichedReport.referenceCode) {
            cachedMap[enrichedReport.referenceCode] = aiEntry;
          }
          localStorage.setItem(AI_VISION_CACHE_KEY, JSON.stringify(cachedMap));
        }
      } catch {
        // Storage access safeguard
      }

      setIsConfirmModalOpen(false);
      setSubmittedReport(enrichedReport);
    } catch (err: unknown) {
      const isUnauthorized =
        (err instanceof ApiError && err.status === 401) ||
        (err instanceof Error &&
          (err.message.toLowerCase().includes('401') ||
            err.message.toLowerCase().includes('unauthorized') ||
            err.message.toLowerCase().includes('session expired')));
      if (isUnauthorized) {
        setSessionExpiredError(true);
        setError('Your session has expired (401 Unauthorized). Please sign in again to submit your report.');
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to submit report.';
        setError(msg);
      }
      setIsConfirmModalOpen(false);
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetForNewReport = (): void => {
    setSubmittedReport(null);
    setTitle('');
    setNote('');
    setCategory('VehicularAccident');
    setHasUserSelectedCategory(false);
    setSeverity('Critical');
    setHasEditedLocation(false);
    setLocationLabel(autoResolvedStreet);
    lastAutoLiveTitleRef.current = '';
    setImageDataUrl(null);
    setCaptureMetadata(null);
    setEvidenceMode('NONE');
    setResponderSelectionMode('AI_AUTO');
    setSelectedResponderAgencies(['RHU', 'PNP']);
    setSelectedResponderUnitIds([]);
    setAiAnalysis(null);
    setAiAnalysisUnavailable(null);
    setIsNonIncidentModalOpen(false);
    lastWarnedNonIncidentKeyRef.current = null;
    setIsAnalyzingAi(false);
    setError(null);
  };

  const getCategoryRoutingTag = (catKey: string): { agencies: string[]; desc: string } => {
    switch (catKey) {
      case 'MedicalEmergency':
        return { agencies: ['MEDIC (RHU)'], desc: 'Medical routing' };
      case 'StructuralFire':
        return { agencies: ['FIRE (BFP)', 'MEDIC (RHU)'], desc: 'Fire & triage routing' };
      case 'CrimeOrSecurity':
        return { agencies: ['PNP (Police)'], desc: 'Police patrol routing' };
      case 'VehicularAccident':
      default:
        return { agencies: ['MEDIC (RHU)', 'PNP (Police)'], desc: 'Trauma & traffic routing' };
    }
  };

  const resolvedRoutingIcon: IncidentPointerIconType = isBlockedNonIncident
    ? 'non-incident'
    : resolveAccuratePointerIconKey({
        category: hasUserSelectedCategory
          ? deriveCategoryFromAgencies(selectedResponderAgencies, category)
          : aiAnalysis?.detectedCategory || category,
        title: title.trim(),
        description: aiAnalysis?.situationDescription || note.trim(),
        pointerIconType: isBlurryPhoto ? undefined : aiAnalysis?.pointerIconType
      });
  const effectiveRoutingCategory = isBlockedNonIncident
    ? category
    : hasUserSelectedCategory
    ? deriveCategoryFromAgencies(selectedResponderAgencies, category)
    : ICON_TO_CATEGORY_MAP[resolvedRoutingIcon] || category;
  const routingInfo = getCategoryRoutingTag(effectiveRoutingCategory);
  const activeTaggedAgencies: CanonicalResponderAgency[] =
    selectedResponderAgencies.length > 0
      ? selectedResponderAgencies
      : normalizeCanonicalAgencies(aiAnalysis?.recommendedAgencies).length > 0
      ? normalizeCanonicalAgencies(aiAnalysis?.recommendedAgencies)
      : getDefaultAgenciesForCategory(effectiveRoutingCategory);
  const activeVisibilityScope = computeVisibilityScopeFromAgencies(activeTaggedAgencies);

  if (submittedReport) {
    const isReceiptVerified =
      submittedReport.status === 'Verified' || Boolean(submittedReport.aiAutoApproved);
    const receiptStatusLabel = isReceiptVerified
      ? 'AI Verified'
      : submittedReport.aiVerificationStatus || 'Command Review';

    return (
      <div className="flex flex-col gap-6 w-full pb-12">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#F7F1EA]/20 pb-4">
          <div>
            <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#E9D9D0]">
              Submission Receipt
            </span>
            <h1 className="text-2xl md:text-3xl font-black text-[#F7F1EA] tracking-tight mt-0.5">
              Report Incident Logged
            </h1>
          </div>
          <CivilianButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigate('/civilian/dashboard')}
            icon={<ArrowLeft className="w-4 h-4" />}
          >
            Dashboard
          </CivilianButton>
        </div>

        <div className="clay-surface p-6 sm:p-8 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/20 shadow-[0_18px_42px_rgba(74,4,26,0.28)] flex flex-col gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#670626]/15 pb-4">
            <div className="flex items-center gap-3">
              <div
                className={`w-11 h-11 rounded-xl border flex items-center justify-center flex-shrink-0 ${
                  isReceiptVerified
                    ? 'bg-emerald-100 border-emerald-400 text-emerald-800'
                    : 'bg-[#E9D9D0] border-[#670626]/20 text-[#670626]'
                }`}
              >
                {isReceiptVerified ? (
                  <CheckCircle2 className="w-6 h-6" />
                ) : (
                  <Clock className="w-6 h-6" />
                )}
              </div>
              <div>
                <span className="text-xs font-mono font-bold uppercase text-[#A83B4D] block">
                  Reference #{submittedReport.referenceCode}
                </span>
                <h2 className="text-xl font-black text-[#670626]">
                  {submittedReport.title}
                </h2>
              </div>
            </div>

            <span
              className={`px-4 py-1.5 rounded-full border text-xs font-mono font-bold uppercase self-start sm:self-auto ${
                isReceiptVerified
                  ? 'bg-emerald-100 text-emerald-900 border-emerald-400'
                  : 'bg-[#E9D9D0] text-[#670626] border-[#A83B4D]/50'
              }`}
            >
              {receiptStatusLabel}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2.5 text-sm font-mono">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#A83B4D]">Status</span>
              <span className={isReceiptVerified ? 'text-emerald-800 font-black' : 'text-[#670626] font-black'}>
                {receiptStatusLabel}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#A83B4D]">Plus Code Location</span>
              <span className="text-[#670626] font-bold text-right">
                {hasEditedLocation
                  ? submittedReport.locationLabel || autoResolvedStreet
                  : resolveDisplayLocationLabel(
                      submittedReport.locationLabel,
                      Number.isFinite(Number(submittedReport.latitude))
                        ? Number(submittedReport.latitude)
                        : safeLat,
                      Number.isFinite(Number(submittedReport.longitude))
                        ? Number(submittedReport.longitude)
                        : safeLng
                    )}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#A83B4D]">Coordinates</span>
              <span className="text-[#670626] font-bold">
                {Number(submittedReport.latitude).toFixed(5)}° N,{' '}
                {Number(submittedReport.longitude).toFixed(5)}° E
              </span>
            </div>
            {reporterContactNumber.trim() && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#A83B4D]">Contact</span>
                <span className="text-[#670626] font-bold">
                  {reporterContactNumber.trim()}
                </span>
              </div>
            )}
            {distressBeacon.isBeaconsActive && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#A83B4D]">1-BPM GPS Beacon</span>
                <span className="text-rose-800 font-bold inline-flex items-center gap-1.5">
                  <Radio className="w-3.5 h-3.5 animate-pulse" />
                  <span>
                    Active (Ping #{distressBeacon.beaconCount} / 60s cadence)
                  </span>
                </span>
              </div>
            )}
          </div>

          <p className={`text-sm leading-relaxed font-medium ${isReceiptVerified ? 'text-emerald-900' : 'text-[#A83B4D]'}`}>
            {isReceiptVerified
              ? 'AI verified and dispatched.'
              : 'Queued for Command Review.'}
          </p>

          <div className="flex flex-col sm:flex-row items-center gap-3 pt-2">
            <CivilianButton
              type="button"
              variant="primary"
              size="lg"
              onClick={() => navigate('/civilian/my-reports')}
              icon={<ArrowRight className="w-4 h-4" />}
              iconPosition="right"
              className="w-full sm:flex-1"
            >
              Track in My Reports
            </CivilianButton>
            <CivilianButton
              type="button"
              variant="outline"
              size="lg"
              onClick={handleResetForNewReport}
              className="w-full sm:w-auto"
            >
              Submit Another Report
            </CivilianButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 w-full pb-12">
      {/* 1. Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#F7F1EA]/20 pb-4">
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#E9D9D0]">
            Katipunan Incident Filing
          </span>
          <h1 className="text-2xl md:text-3xl font-black text-[#F7F1EA] tracking-tight mt-0.5">
            Report Incident
          </h1>
          <p className="text-sm text-[#E9D9D0] mt-1">
            Direct to LDRRMO, RHU, BFP, and PNP.
          </p>
        </div>

        <CivilianButton
          type="button"
          variant="outline"
          size="sm"
          onClick={() => navigate('/civilian/dashboard')}
          icon={<ArrowLeft className="w-4 h-4" />}
          className="self-start sm:self-auto"
        >
          Back
        </CivilianButton>
      </div>

      {/* 2. Stepped Progress Track */}
      <div className="clay-surface grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 text-sm font-mono shadow-[0_12px_28px_rgba(74,4,26,0.22)]">
        <button
          type="button"
          onClick={() => scrollToStep(stepGpsRef)}
          className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-left hover:border-[#670626] transition-colors cursor-pointer"
        >
          <span className="w-6 h-6 rounded-full bg-[#670626] text-[#F7F1EA] flex items-center justify-center font-bold text-xs flex-shrink-0">
            1
          </span>
          <span className="text-[#670626] text-sm font-bold truncate">1. GPS Location</span>
        </button>

        <button
          type="button"
          onClick={() => scrollToStep(stepCameraRef)}
          className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
            imageDataUrl
              ? 'bg-[#E9D9D0] border-[#670626]/35'
              : 'bg-[#E9D9D0] border-[#A83B4D]/50 hover:border-[#670626]'
          }`}
        >
          <span
            className={`w-6 h-6 rounded-full flex items-center justify-center font-bold text-xs flex-shrink-0 ${
              imageDataUrl ? 'bg-[#670626] text-[#F7F1EA]' : 'bg-[#A83B4D] text-[#F7F1EA]'
            }`}
          >
            {imageDataUrl ? <CheckCircle2 className="w-4 h-4" /> : '2'}
          </span>
          <span className="text-[#670626] text-sm font-bold truncate">2. Scene Photo</span>
        </button>

        <button
          type="button"
          onClick={() => scrollToStep(stepTriageRef)}
          className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-left hover:border-[#670626] transition-colors cursor-pointer"
        >
          <span className="w-6 h-6 rounded-full bg-[#670626] text-[#F7F1EA] flex items-center justify-center font-bold text-xs flex-shrink-0">
            3
          </span>
          <span className="text-[#670626] text-sm font-bold truncate">
            {isLiveCameraMode ? '3. Auto-Dispatch' : '3. Details'}
          </span>
        </button>
      </div>

      {/* 3. Auth Session & Error Callouts */}
      {(!session || sessionExpiredError) && (
        <div className="clay-surface p-4 rounded-xl bg-amber-50 border-2 border-amber-400 text-sm text-amber-950 font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0" />
            <span>
              {sessionExpiredError
                ? 'Session expired (401). Sign in again.'
                : 'Sign in required to submit.'}
            </span>
          </div>
          <CivilianButton
            type="button"
            variant="primary"
            size="sm"
            onClick={() => navigate('/login')}
            className="whitespace-nowrap self-start sm:self-auto"
          >
            Sign In Again
          </CivilianButton>
        </div>
      )}

      {error && (
        <div className="clay-surface p-4 rounded-xl bg-[#F7F1EA] border-2 border-[#670626] text-sm text-[#670626] font-bold flex items-center gap-3 shadow-lg">
          <AlertTriangle className="w-5 h-5 text-[#670626] flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 4. Form Container */}
      <form onSubmit={handleOpenConfirm} className="flex flex-col gap-6">
        {/* STEP 1: GPS LOCATION */}
        <div
          ref={stepGpsRef}
          className="clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 flex flex-col gap-4 shadow-[0_14px_34px_rgba(74,4,26,0.22)]"
        >
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-3">
            <div className="flex items-center gap-2.5">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  isHardwareGeolocated ? 'bg-emerald-600 animate-pulse' : 'bg-[#A83B4D]'
                }`}
              />
              <h2 className="text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                1. GPS Location
              </h2>
            </div>
            <button
              type="button"
              onClick={handleForceResync}
              className="text-xs font-mono font-bold text-[#670626] hover:text-[#4A041A] flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 hover:border-[#670626] transition-colors cursor-pointer"
              title="Resync GPS"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isResyncing ? 'animate-spin' : ''}`} />
              <span>{isResyncing ? 'Resyncing...' : 'Resync'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
            <div className="flex flex-col">
              <span className="text-xs font-mono uppercase font-bold text-[#A83B4D]">
                Coordinates
              </span>
              <span className="text-base sm:text-lg font-mono font-black text-[#670626] mt-1">
                {effectiveCoords.latitude.toFixed(6)}° N, {effectiveCoords.longitude.toFixed(6)}° E
              </span>
              <span className="text-xs font-sans font-semibold text-[#670626]/90 mt-1 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                <span>{effectiveStreetAddress}</span>
              </span>
            </div>

            <div className="flex flex-col sm:items-end justify-center">
              <span className="text-xs font-mono uppercase font-bold text-[#A83B4D]">
                Accuracy
              </span>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-sm font-mono text-[#670626]">
                  ±<strong>{Math.round(effectiveCoords.accuracy)}</strong> m
                </span>
                <span className="px-2.5 py-0.5 rounded-lg text-xs font-mono font-bold uppercase bg-[#F7F1EA] text-[#670626] border border-[#670626]/25">
                  {signalQuality}
                </span>
              </div>
            </div>
          </div>

          {/* Interactive Live GPS Pin Preview synced with exact coordinates & Plus Code */}
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <span className="font-bold uppercase text-[#A83B4D] flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#670626]" />
                <span>Live GPS Pin Preview</span>
              </span>
              <span className="font-bold text-[#670626]">
                {effectiveCoords.latitude.toFixed(5)}° N, {effectiveCoords.longitude.toFixed(5)}° E
              </span>
            </div>
            <div className="h-[220px] w-full rounded-xl overflow-hidden border border-[#670626]/20 bg-[#E9D9D0] relative">
              <SatelliteCommandMap
                markers={uploadPreviewMarkers}
                centerLat={effectiveCoords.latitude}
                centerLng={effectiveCoords.longitude}
                roleFilter="Civilian"
                isMinimap={true}
                className="h-full w-full"
              />
            </div>
          </div>

          {(gpsError || (!isHardwareGeolocated && coords.isFallback)) && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-mono flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0 mt-0.5" />
              <span>
                {gpsError || 'Fallback GPS active — flagged for review.'}
              </span>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="incident-plus-code-location" className="text-sm font-bold text-[#670626]">
                Plus Code Location
              </label>
              {hasEditedLocation && (
                <button
                  type="button"
                  onClick={() => {
                    setHasEditedLocation(false);
                    setLocationLabel(autoResolvedStreet);
                  }}
                  className="text-xs font-mono font-bold text-[#A83B4D] hover:text-[#670626] underline cursor-pointer"
                >
                  Use GPS Plus Code
                </button>
              )}
            </div>
            <input
              id="incident-plus-code-location"
              name="incident-plus-code-location"
              type="text"
              value={locationLabel}
              maxLength={255}
              onChange={(e) => {
                setHasEditedLocation(true);
                setLocationLabel(e.target.value);
              }}
              placeholder="e.g. G77M+VMP, Barangay Dos (Poblacion), Katipunan, Zamboanga del Norte"
              className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626]"
            />
          </div>
        </div>

        {/* STEP 2: LIVE PHOTO OR IMAGE UPLOAD + DUAL-AI VISION ANALYSIS */}
        <div
          ref={stepCameraRef}
          className="clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 flex flex-col gap-4 shadow-[0_14px_34px_rgba(74,4,26,0.22)]"
        >
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#670626] animate-pulse" />
              <h2 className="text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                2. Scene Photo
              </h2>
            </div>
            <span className="text-xs font-mono font-bold text-[#A83B4D] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#670626] flex-shrink-0" />
              <span>AI Scene Vision</span>
            </span>
          </div>

          <input
            ref={fileUploadInputRef}
            id="incident-image-upload-input"
            name="incident-image-upload-input"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleFileUploadChange}
            className="hidden"
          />

          <div className="flex flex-col sm:flex-row items-center gap-5 p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
            {imageDataUrl ? (
              <div className="relative w-full sm:w-64 h-44 rounded-xl overflow-hidden border-2 border-[#670626] shadow-md flex-shrink-0">
                <img
                  src={imageDataUrl}
                  alt="Captured emergency scene"
                  className="w-full h-full object-cover"
                />

                <div className="absolute top-0 inset-x-0 bg-[#2B010E]/85 px-2.5 py-1 text-xs font-mono text-[#F7F1EA] flex items-center justify-between">
                  <span>
                    {effectiveCoords.latitude.toFixed(4)}°, {effectiveCoords.longitude.toFixed(4)}°
                  </span>
                  <span>±{Math.round(effectiveCoords.accuracy)}m</span>
                </div>

                {isAnalyzingAi && (
                  <div className="absolute inset-0 bg-[#2B010E]/60 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 text-[#F7F1EA] px-3 text-center">
                    <RefreshCw className="w-5 h-5 animate-spin" />
                    <span className="text-xs font-mono font-black uppercase">AI Analyzing...</span>
                  </div>
                )}

                {captureMetadata?.isBlurry ? (
                  <div className="absolute bottom-1 left-1 right-1 px-2.5 py-1 bg-[#670626] text-[#F7F1EA] text-xs font-mono font-bold rounded flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>BLUR: {captureMetadata.varianceScore.toFixed(1)}</span>
                  </div>
                ) : (
                  <div className="absolute bottom-1 left-1 right-1 px-2.5 py-1 bg-[#2B010E]/90 text-[#F7F1EA] text-xs font-mono font-bold rounded flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>
                      {captureMetadata
                        ? `CLARITY: ${captureMetadata.varianceScore.toFixed(1)}`
                        : 'CLARITY OK'}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="relative w-full sm:w-64 h-44 rounded-xl bg-[#F7F1EA] border-2 border-dashed border-[#670626]/30 flex flex-col items-center justify-center p-4 text-center flex-shrink-0">
                <div className="w-12 h-12 rounded-full border border-[#670626]/35 flex items-center justify-center mb-2">
                  <Camera className="w-5 h-5 text-[#670626]" />
                </div>
                <span className="text-sm font-mono font-bold text-[#670626]">Camera or Photo Ready</span>
              </div>
            )}

            <div className="flex flex-col gap-3 w-full">
              {!imageDataUrl ? (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <CivilianButton
                    type="button"
                    variant="danger"
                    size="lg"
                    onClick={() => {
                      if (!isHardwareGeolocated && coords.isFallback) {
                        refreshLocation();
                      }
                      setIsCameraOpen(true);
                    }}
                    icon={<Camera className="w-5 h-5" />}
                    className="w-full sm:w-auto min-h-[50px] uppercase tracking-wider"
                  >
                    OPEN LIVE CAMERA
                  </CivilianButton>

                  <CivilianButton
                    type="button"
                    variant="outline"
                    size="lg"
                    onClick={() => fileUploadInputRef.current?.click()}
                    icon={<Upload className="w-5 h-5" />}
                    className="w-full sm:w-auto min-h-[50px] uppercase tracking-wider"
                  >
                    UPLOAD INCIDENT PHOTO
                  </CivilianButton>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-mono font-bold text-[#670626] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Photo Attached</span>
                    </span>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setIsCameraOpen(true);
                        }}
                        className="text-sm font-mono text-[#670626] hover:text-[#4A041A] underline font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>OPEN LIVE CAMERA</span>
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => fileUploadInputRef.current?.click()}
                        className="text-sm font-mono text-[#670626] hover:text-[#4A041A] underline font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>UPLOAD INCIDENT PHOTO</span>
                        <Upload className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <p className="text-sm text-[#A83B4D] leading-relaxed font-medium">
                    {isBlurryPhoto
                      ? `Low clarity (${captureMetadata?.varianceScore.toFixed(1) ?? '0.0'}) — Manual Verification enabled.`
                      : captureMetadata
                      ? `Clarity OK (${captureMetadata.varianceScore.toFixed(1)})`
                      : 'Clarity OK'}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Blurry Image Info Banner — Allows submission into Manual Verification */}
          {imageDataUrl && !isAnalyzingAi && isBlurryPhoto && !isBlockedNonIncident && (
            <div
              id="incident-blurry-manual-verification-banner"
              className="p-3.5 rounded-xl bg-amber-50 border-2 border-amber-400 text-amber-950 text-xs font-mono font-bold flex items-center gap-2.5 shadow-sm"
              role="status"
            >
              <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0" />
              <span>Blurry image detected — proceeding to Manual Verification</span>
            </div>
          )}

          {/* Non-Incident Blocker Banner — Disables submit for selfie/groupie/joke photos */}
          {imageDataUrl && !isAnalyzingAi && isBlockedNonIncident && (
            <div
              id="incident-non-incident-blocker-banner"
              className="p-4 rounded-xl bg-rose-50 border-2 border-[#670626] text-[#670626] text-xs flex flex-col gap-1.5 shadow-sm"
              role="alert"
            >
              <div className="flex items-center gap-2 font-mono font-black uppercase">
                <AlertTriangle className="w-4 h-4 text-[#670626] flex-shrink-0" />
                <span>This is not an incident — Selfie, groupie, or joke images cannot be submitted.</span>
              </div>
              <p className="font-sans text-xs text-[#5C313E]">
                {aiAnalysis?.nonIncidentReason ||
                  aiAnalysis?.situationDescription ||
                  'Please capture or upload a genuine emergency scene photo to enable submission.'}
              </p>
            </div>
          )}

          {/* High-Visibility AI Processing & Auto-Approve Evaluation Banner */}
          {isAnalyzingAi && (
            <div
              id="incident-ai-analyzing-banner"
              className="p-4 rounded-xl bg-[#670626] border border-[#2B010E] text-[#F7F1EA] font-mono flex flex-col gap-2.5 shadow-lg"
            >
              <div className="flex items-center gap-3">
                <RefreshCw className="w-5 h-5 text-[#F7F1EA] animate-spin flex-shrink-0" />
                <div className="flex flex-col">
                  <span className="text-sm font-black uppercase tracking-wide">
                    AI Verifying Scene...
                  </span>
                  <span className="text-xs text-[#E9D9D0]">
                    Clarity &amp; Scene Vision
                  </span>
                </div>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#F7F1EA]/25 overflow-hidden">
                <div className="h-full w-2/3 bg-[#F7F1EA] rounded-full animate-pulse" />
              </div>
            </div>
          )}

          {/* AI Service Unavailable Notice */}
          {aiAnalysisUnavailable && !isAnalyzingAi && !aiAnalysis && (
            <div
              id="incident-ai-unavailable-banner"
              className="p-4 rounded-xl bg-[#E9D9D0] border border-[#A83B4D]/45 text-[#670626] font-mono text-xs flex items-center gap-3"
              role="status"
            >
              <AlertTriangle className="w-4 h-4 text-[#A83B4D] flex-shrink-0" />
              <span>{aiAnalysisUnavailable}</span>
            </div>
          )}

          {/* Single-Column Claude AI Scene Vision & Automatic Dispatch Panel */}
          {aiAnalysis && !isAnalyzingAi && (
            <div
              id="incident-ai-vision-card"
              className="p-4 sm:p-5 rounded-2xl bg-[#F7F1EA] border-2 border-[#670626]/25 shadow-[0_10px_26px_rgba(74,4,26,0.16)] flex flex-col gap-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#670626]/15 pb-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#670626]" />
                  <h3 className="text-xs sm:text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                    AI Scene Vision
                  </h3>
                </div>
                <span
                  className={`px-3 py-1 rounded-full font-mono text-xs font-bold border ${
                    isBlockedNonIncident
                      ? 'bg-rose-100 border-[#670626] text-[#670626]'
                      : isBlurryPhoto
                      ? 'bg-amber-100 border-amber-400 text-amber-900'
                      : isAutoApproveEligible
                      ? 'bg-emerald-100 border-emerald-400 text-emerald-900'
                      : 'bg-[#E9D9D0] border-[#A83B4D]/50 text-[#670626]'
                  }`}
                >
                  {isBlockedNonIncident
                    ? 'Blocked · Non-Incident'
                    : isBlurryPhoto
                    ? 'Manual Verification'
                    : isAutoApproveEligible
                    ? 'AI Verified'
                    : 'Command Review'}
                </span>
              </div>

              {/* Clean Single-Column Claude Haiku 4.5 Vision Analysis */}
              <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2.5 text-xs font-mono">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#A83B4D] font-bold uppercase">Claude Haiku 4.5</span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded font-bold uppercase ${resolveSeverityBadgeClasses(
                        isAiNonIncident ? 'Low' : aiAnalysis.recommendedSeverity
                      )}`}
                    >
                      {normalizeIncidentSeverity(isAiNonIncident ? 'Low' : aiAnalysis.recommendedSeverity)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold">
                      {aiAnalysis.claudeRanOnline === false
                        ? 'Standby Offline'
                        : aiAnalysis.claudeModelUsed || 'Unavailable'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                  <div className="flex items-center justify-between sm:flex-col sm:items-start gap-1">
                    <span className="text-[#A83B4D]">Classification:</span>
                    <span className="text-[#670626] font-black">
                      {resolveAiClassificationLabel(aiAnalysis, title.trim())}
                    </span>
                  </div>
                  <div className="flex items-center justify-between sm:flex-col sm:items-start gap-1">
                    <span className="text-[#A83B4D]">Map Icon:</span>
                    {(() => {
                      const aiIconKey: IncidentPointerIconType = isAiNonIncident
                        ? 'non-incident'
                        : resolveAccuratePointerIconKey({
                            category: aiAnalysis.detectedCategory,
                            title: title.trim(),
                            description: aiAnalysis.situationDescription,
                            pointerIconType: aiAnalysis.pointerIconType
                          });
                      return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/25 text-[#670626] font-bold uppercase">
                          {renderPointerTypeIcon(aiIconKey)}
                          <span>{aiIconKey}</span>
                        </span>
                      );
                    })()}
                  </div>
                  <div className="flex items-center justify-between sm:flex-col sm:items-start gap-1">
                    <span className="text-[#A83B4D]">AI Unit:</span>
                    <span className="text-[#670626] font-bold">
                      {isBlockedNonIncident
                        ? 'Blocked (Not an Incident)'
                        : isBlurryPhoto
                        ? 'Manual Verification'
                        : activeTaggedAgencies.map(formatAgencyTagLabel).join(' + ')}
                    </span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Situation
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis.situationDescription}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Hazards
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis.visibleHazards}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Notes
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis.uncertaintyNotes}
                  </p>
                </div>
              </div>

              {(aiAnalysis.visibleLandmarks?.trim() ||
                aiAnalysis.roadContext?.trim() ||
                aiAnalysis.locationContextUsed?.trim()) && (
                <div
                  id="incident-ai-location-context-card"
                  className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 flex flex-col gap-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold uppercase text-[#670626] flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                      <span>AI Location &amp; Surroundings Context</span>
                    </span>
                    {captureMetadata?.cameraFovMode && (
                      <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-[11px] font-mono font-bold text-[#670626] uppercase">
                        {captureMetadata.cameraFovMode === 'WIDE_ANGLE' ? 'Wide 4:3' : 'Standard'}
                      </span>
                    )}
                  </div>
                  {(aiAnalysis.visibleLandmarks?.trim() || aiAnalysis.roadContext?.trim()) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {aiAnalysis.visibleLandmarks?.trim() && (
                        <div className="p-2.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/15">
                          <span className="font-mono font-bold uppercase text-[11px] text-[#A83B4D] block mb-0.5">
                            Visible Landmarks
                          </span>
                          <p className="text-[#670626] font-medium leading-relaxed">
                            {aiAnalysis.visibleLandmarks.trim()}
                          </p>
                        </div>
                      )}
                      {aiAnalysis.roadContext?.trim() && (
                        <div className="p-2.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/15">
                          <span className="font-mono font-bold uppercase text-[11px] text-[#A83B4D] block mb-0.5">
                            Road &amp; Area Context
                          </span>
                          <p className="text-[#670626] font-medium leading-relaxed">
                            {aiAnalysis.roadContext.trim()}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                  {aiAnalysis.locationContextUsed?.trim() && (
                    <div className="text-[11px] font-mono text-[#A83B4D] flex items-center gap-1.5">
                      <Compass className="w-3.5 h-3.5 text-[#670626] flex-shrink-0" />
                      <span>Location Context: {aiAnalysis.locationContextUsed.trim()}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Responder Dispatch Selection Control (Step 2 AI Vision Dispatch Panel) */}
          {imageDataUrl && !isAnalyzingAi && (
            <div
              id="incident-responder-dispatch-panel"
              className="p-4 rounded-2xl bg-[#E9D9D0] border border-[#670626]/20 flex flex-col gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs sm:text-sm font-mono font-black uppercase text-[#670626] flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#670626]" />
                  <span>Dispatch Target</span>
                </span>
                <span className="text-xs font-mono font-bold text-[#A83B4D]">
                  {responderSelectionMode === 'AI_AUTO'
                    ? 'AI Auto-Dispatch'
                    : 'Select Unit(s)'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setResponderSelectionMode('AI_AUTO')}
                  className={`p-3 rounded-xl border text-left font-mono text-xs transition-all cursor-pointer flex items-center gap-2.5 ${
                    responderSelectionMode === 'AI_AUTO'
                      ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] font-bold shadow-sm'
                      : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:border-[#670626]'
                  }`}
                >
                  <Cpu className="w-4 h-4 flex-shrink-0" />
                  <span>AI Auto-Dispatch</span>
                </button>

                <button
                  type="button"
                  onClick={() => setResponderSelectionMode('MANUAL')}
                  className={`p-3 rounded-xl border text-left font-mono text-xs transition-all cursor-pointer flex items-center gap-2.5 ${
                    responderSelectionMode === 'MANUAL'
                      ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] font-bold shadow-sm'
                      : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:border-[#670626]'
                  }`}
                >
                  <Users className="w-4 h-4 flex-shrink-0" />
                  <span>Select Unit(s)</span>
                </button>
              </div>

              {responderSelectionMode === 'AI_AUTO' ? (
                <div className="p-3 rounded-xl bg-[#F7F1EA] border border-[#670626]/15 text-xs font-mono flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#A83B4D] font-bold">AI Tagged Agencies:</span>
                  <span className="text-[#670626] font-black">
                    {isBlockedNonIncident
                      ? 'Submission Blocked (Non-Incident)'
                      : activeTaggedAgencies.map(formatAgencyTagLabel).join(' + ')}
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap gap-2">
                    {RESPONDER_AGENCY_OPTIONS.map((opt) => {
                      const isSelected = selectedResponderAgencies.includes(opt.code);
                      const brandColor = AGENCY_BRAND_COLORS[opt.code];
                      return (
                        <button
                          key={opt.code}
                          type="button"
                          onClick={() => toggleResponderAgency(opt.code)}
                          style={
                            isSelected
                              ? { backgroundColor: brandColor, borderColor: brandColor, color: '#FFFFFF' }
                              : { borderColor: brandColor }
                          }
                          className={`px-3 py-2 rounded-xl border font-mono font-bold text-xs transition-all cursor-pointer flex items-center gap-1.5 ${
                            isSelected ? 'shadow-sm' : 'bg-[#F7F1EA] text-[#670626] hover:bg-white'
                          }`}
                        >
                          {isSelected && <Check className="w-3.5 h-3.5" />}
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {availableDutyUnits.length > 0 && (
                    <div className="flex flex-col gap-1.5 pt-2 border-t border-[#670626]/15">
                      <span className="text-[11px] font-mono font-bold uppercase text-[#A83B4D]">
                        Active Units (Optional)
                      </span>
                      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                        {(selectedResponderAgencies.length > 0
                          ? availableDutyUnits.filter((u) =>
                              selectedResponderAgencies.some(
                                (ag) => u.agency.toUpperCase() === ag || (ag === 'FIRE' && u.agency.toUpperCase() === 'BFP')
                              )
                            )
                          : availableDutyUnits
                        ).map((unit) => {
                          const isUnitSelected = selectedResponderUnitIds.includes(unit.id);
                          return (
                            <button
                              key={unit.id}
                              type="button"
                              onClick={() => toggleResponderUnit(unit.id)}
                              className={`px-2.5 py-1.5 rounded-lg border text-xs font-mono font-bold cursor-pointer transition-colors ${
                                isUnitSelected
                                  ? 'bg-[#670626] text-[#F7F1EA] border-[#670626]'
                                  : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:border-[#670626]'
                              }`}
                            >
                              {unit.unitCode} · {unit.unitName} ({unit.agency})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {selectedResponderAgencies.length === 0 && selectedResponderUnitIds.length === 0 && (
                    <p className="text-[11px] font-mono text-[#A83B4D]">
                      Select unit(s), or leave blank for AI Auto-Dispatch.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* STEP 3: AI AUTO-DISPATCH SUMMARY (LIVE CAMERA) OR MANUAL DETAILS (UPLOAD / NONE) */}
        <div
          ref={stepTriageRef}
          className="clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 flex flex-col gap-4 shadow-[0_14px_34px_rgba(74,4,26,0.22)]"
        >
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#A83B4D]" />
              <h2 className="text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                {isLiveCameraMode ? '3. AI Auto-Dispatch' : '3. Details'}
              </h2>
            </div>
            {isLiveCameraMode && (
              <span
                className={`px-2.5 py-1 rounded-full border text-xs font-mono font-bold uppercase ${
                  isAiNonIncident
                    ? 'bg-amber-100 border-amber-400 text-amber-900'
                    : 'bg-emerald-100 border-emerald-400 text-emerald-900'
                }`}
              >
                {isAnalyzingAi
                  ? 'AI Verifying Scene...'
                  : isAiNonIncident
                  ? 'Command Review'
                  : 'AI Auto-Dispatch'}
              </span>
            )}
          </div>

          {isLiveCameraMode ? (
            <div
              id="live-camera-auto-dispatch-summary"
              className="flex flex-col gap-3.5 text-xs font-mono"
            >
              <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-1.5">
                <span className="text-[#A83B4D] font-bold uppercase">Scene Title</span>
                <p className="text-sm font-black text-[#670626]">
                  {title.trim() ||
                    `Live Camera — ${effectiveStreetAddress}`}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-1">
                  <span className="text-[#A83B4D] font-bold uppercase">Classification</span>
                  <span className="text-sm font-black text-[#670626]">
                    {aiAnalysis
                      ? resolveAiClassificationLabel(aiAnalysis, title.trim())
                      : ACTIVE_CATEGORY_LABELS[effectiveRoutingCategory] || effectiveRoutingCategory}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-1">
                  <span className="text-[#A83B4D] font-bold uppercase">Severity</span>
                  <div>
                    <span
                      className={`inline-block px-2.5 py-0.5 rounded-md font-black uppercase ${resolveSeverityBadgeClasses(
                        isAiNonIncident ? 'Low' : aiAnalysis?.recommendedSeverity || severity
                      )}`}
                    >
                      {normalizeIncidentSeverity(
                        isAiNonIncident ? 'Low' : aiAnalysis?.recommendedSeverity || severity
                      )}
                    </span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-1">
                  <span className="text-[#A83B4D] font-bold uppercase">Map Icon</span>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold uppercase self-start">
                    {renderPointerTypeIcon(resolvedRoutingIcon)}
                    <span>{resolvedRoutingIcon}</span>
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-sans">
                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Situation
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis?.situationDescription ||
                      (isAnalyzingAi ? 'AI Verifying Scene...' : 'Live scene captured.')}
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Hazards
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis?.visibleHazards || 'None reported.'}
                  </p>
                </div>
              </div>

              {(aiAnalysis?.visibleLandmarks?.trim() || aiAnalysis?.roadContext?.trim()) && (
                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-1.5 text-xs font-sans">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-[#670626] flex-shrink-0" />
                    <span>AI Surroundings &amp; Road Context</span>
                  </span>
                  {aiAnalysis.visibleLandmarks?.trim() && (
                    <p className="text-[#670626] font-medium leading-relaxed">
                      <span className="font-mono font-bold text-[#A83B4D]">Landmarks: </span>
                      {aiAnalysis.visibleLandmarks.trim()}
                    </p>
                  )}
                  {aiAnalysis.roadContext?.trim() && (
                    <p className="text-[#670626] font-medium leading-relaxed">
                      <span className="font-mono font-bold text-[#A83B4D]">Road / Area: </span>
                      {aiAnalysis.roadContext.trim()}
                    </p>
                  )}
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#A83B4D] font-bold uppercase flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-[#670626]" />
                    <span>Responder Agency Tags</span>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold">
                    Scope: {activeVisibilityScope}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  {RESPONDER_AGENCY_OPTIONS.map((opt) => {
                    const isSelected = selectedResponderAgencies.includes(opt.code);
                    const brandColor = AGENCY_BRAND_COLORS[opt.code];
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        onClick={() => toggleResponderAgency(opt.code)}
                        style={
                          isSelected
                            ? { backgroundColor: brandColor, borderColor: brandColor, color: '#FFFFFF' }
                            : { borderColor: brandColor }
                        }
                        className={`px-3 py-1.5 rounded-lg border font-mono font-bold text-xs transition-all cursor-pointer flex items-center gap-1.5 ${
                          isSelected ? 'shadow-sm' : 'bg-[#F7F1EA] text-[#670626] hover:bg-white'
                        }`}
                      >
                        {isSelected ? <Check className="w-3.5 h-3.5" /> : renderAgencyTagIcon(opt.code, false)}
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                  {selectedResponderUnitIds.map((unitId) => {
                    const unit = availableDutyUnits.find((u) => u.id === unitId);
                    return (
                      <span
                        key={unitId}
                        className="px-2.5 py-1 rounded-lg bg-[#670626] text-[#F7F1EA] font-bold text-xs"
                      >
                        {unit ? `${unit.unitCode} (${unit.agency})` : unitId}
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="incident-title" className="text-sm font-bold text-[#670626]">
                  Title <span className="text-[#A83B4D]">*</span>
                </label>
                <input
                  id="incident-title"
                  name="incident-title"
                  type="text"
                  value={title}
                  maxLength={200}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Motorcycle collision along National Hwy"
                  required
                  className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-base text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626]"
                />
              </div>

              {/* Multi-Select Responder TAG Chips (Replaces Incident Category Cards & Dropdown) */}
              <div className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-bold text-[#670626] flex items-center gap-1.5">
                    <Tag className="w-4 h-4 text-[#670626]" />
                    <span>Responder Agency Tags (Multi-Select)</span>
                  </span>
                  <span className="text-xs font-mono font-bold text-[#A83B4D]">
                    {selectedResponderAgencies.length > 0
                      ? `${selectedResponderAgencies.length} Active`
                      : 'AI Auto-Routed'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {RESPONDER_AGENCY_OPTIONS.map((opt) => {
                    const isSelected = selectedResponderAgencies.includes(opt.code);
                    const brandColor = AGENCY_BRAND_COLORS[opt.code];
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        onClick={() => toggleResponderAgency(opt.code)}
                        style={
                          isSelected
                            ? { backgroundColor: brandColor, borderColor: brandColor, color: '#FFFFFF' }
                            : { borderColor: brandColor }
                        }
                        className={`p-3.5 rounded-xl border-2 text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
                          isSelected
                            ? 'shadow-md'
                            : 'bg-[#E9D9D0] text-[#670626] hover:bg-[#F7F1EA]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                              isSelected ? 'bg-white/20' : 'bg-[#F7F1EA] border border-[#670626]/20'
                            }`}
                          >
                            {renderAgencyTagIcon(opt.code, isSelected)}
                          </div>
                          <div className="min-w-0">
                            <span className="text-xs font-mono font-black block leading-tight truncate">
                              {opt.label}
                            </span>
                            <span
                              className={`text-[11px] font-sans block mt-0.5 truncate ${
                                isSelected ? 'text-white/90' : 'text-[#A83B4D]'
                              }`}
                            >
                              {opt.roleSummary}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                            isSelected
                              ? 'bg-white/25 border-white text-white'
                              : 'bg-[#F7F1EA] border-[#670626]/30 text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Active Dispatch Routing Summary */}
                <div className="p-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 text-xs font-mono flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[#A83B4D]">Active Dispatch Tags: </span>
                    <span className="text-[#670626] font-black">
                      {activeTaggedAgencies.map(formatAgencyTagLabel).join(' + ')}
                    </span>
                  </div>
                  <span className="text-[#A83B4D] font-bold">
                    Category: {ACTIVE_CATEGORY_LABELS[effectiveRoutingCategory] || effectiveRoutingCategory}
                  </span>
                </div>

                {/* Crisp Responder Tag Legend Card */}
                <div className="p-3.5 rounded-xl bg-[#E9D9D0]/75 border border-[#670626]/20 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 border-b border-[#670626]/15 pb-1.5">
                    <span className="text-xs font-mono font-black uppercase text-[#670626] flex items-center gap-1.5">
                      <Info className="w-3.5 h-3.5 text-[#A83B4D]" />
                      <span>Responder Tag Legend</span>
                    </span>
                    <span className="text-[11px] font-mono text-[#A83B4D]">
                      Tap multiple tags for multi-hazard scenes
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                    {RESPONDER_TAG_LEGEND.map((row) => (
                      <div
                        key={row.incidentType}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/15"
                      >
                        <span className="font-bold text-[#670626]">{row.incidentType}</span>
                        <span className="font-mono font-bold text-[#A83B4D] text-right">
                          {row.tagsLabel}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="incident-severity" className="text-sm font-bold text-[#670626]">Severity</label>
                  <select
                    id="incident-severity"
                    name="incident-severity"
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value)}
                    className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] font-bold focus:outline-none focus:border-[#670626]"
                  >
                    <option value="Critical">Critical — Immediate</option>
                    <option value="High">High — Injuries / Hazard</option>
                    <option value="Medium">Medium — Assistance</option>
                    <option value="Low">Low — Minor</option>
                  </select>
                </div>

                {/* Personal Contact Number Text Input (Strictly text only, ZERO tel: links) */}
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="incident-contact-number" className="text-sm font-bold text-[#670626]">
                    Contact Number{' '}
                    <span className="text-[#A83B4D] font-normal">(Optional)</span>
                  </label>
                  <input
                    id="incident-contact-number"
                    name="incident-contact-number"
                    type="text"
                    value={reporterContactNumber}
                    maxLength={40}
                    onChange={(e) => handleContactInput(e.target.value)}
                    placeholder="e.g. 0917 123 4567"
                    className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm font-mono text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626]"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="incident-notes" className="text-sm font-bold text-[#670626]">
                  Notes <span className="text-[#A83B4D] font-normal">(Optional)</span>
                </label>
                <textarea
                  id="incident-notes"
                  name="incident-notes"
                  value={note}
                  maxLength={2000}
                  onChange={(e) => setNote(e.target.value)}
                  rows={3}
                  placeholder="Injuries, hazards, or traffic details..."
                  className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626] leading-relaxed"
                />
              </div>
            </>
          )}
        </div>

        {/* Submit Review Button */}
        <div className="flex flex-col gap-2">
          {isBlockedNonIncident && (
            <div className="p-3 rounded-xl bg-[#F7F1EA] border border-[#670626]/40 text-xs font-mono font-bold text-[#670626] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#A83B4D] flex-shrink-0" />
              <span>Submission disabled: This is not an incident. Upload a genuine emergency photo to continue.</span>
            </div>
          )}
          <CivilianButton
            type="submit"
            variant="danger"
            size="lg"
            isLoading={isLoading}
            disabled={isLoading || isAnalyzingAi || isBlockedNonIncident}
            className={`w-full !py-4 font-black uppercase tracking-wider text-base rounded-xl ${
              isBlockedNonIncident
                ? '!bg-[#E9D9D0] !text-[#A83B4D]/60 !border-[#A83B4D]/30 !shadow-none opacity-60 cursor-not-allowed hover:!bg-[#E9D9D0]'
                : ''
            }`}
            icon={<Zap className="w-5 h-5" />}
          >
            {isLoading
              ? 'Submitting...'
              : isAnalyzingAi
              ? 'AI Verifying Scene...'
              : isBlockedNonIncident
              ? 'Submission Blocked — Not an Incident'
              : isLiveCameraMode
              ? 'Send Auto-Dispatch'
              : 'Submit Report'}
          </CivilianButton>
        </div>
      </form>

      {/* Pre-submission Confirmation Modal */}
      <CivilianModalCard
        isOpen={isConfirmModalOpen}
        onClose={() => setIsConfirmModalOpen(false)}
        title="Confirm Report Incident"
        size="md"
      >
        {(() => {
          const hasHardwareGpsLock = !effectiveCoords.isFallback;
          const isConfirmAutoApproveReady = isAutoApproveEligible && hasHardwareGpsLock;
          const confirmLocationLabel = ensurePlusCodePrefix(
            hasEditedLocation ? locationLabel : effectiveStreetAddress,
            effectiveCoords.latitude,
            effectiveCoords.longitude
          );

          return (
            <div className="flex flex-col gap-4 text-[#670626]">
              {!hasHardwareGpsLock && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-mono flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0 mt-0.5" />
                  <span>Fallback GPS active — flagged for Command Review.</span>
                </div>
              )}

              {isBlurryPhoto && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-mono flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0 mt-0.5" />
                  <span>Blurry image detected — proceeding to Manual Verification.</span>
                </div>
              )}

              <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-3 text-sm font-mono">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Title</span>
                  <span className="text-[#670626] font-bold truncate max-w-[240px]">
                    {title.trim() ||
                      `Live Camera Incident — ${confirmLocationLabel}`}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Verification</span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full border font-bold text-xs ${
                      isConfirmAutoApproveReady
                        ? 'bg-emerald-100 border-emerald-400 text-emerald-900'
                        : isBlurryPhoto || (isAutoApproveEligible && !hasHardwareGpsLock)
                        ? 'bg-amber-100 border-amber-400 text-amber-900'
                        : 'bg-[#F7F1EA] border-[#A83B4D]/45 text-[#670626]'
                    }`}
                  >
                    {isConfirmAutoApproveReady
                      ? 'AI Verified'
                      : isBlurryPhoto
                      ? 'Manual Verification'
                      : 'Command Review'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Dispatch Tags</span>
                  <span className="text-[#670626] font-bold text-right">
                    {[
                      ...activeTaggedAgencies.map(formatAgencyTagLabel),
                      ...selectedResponderUnitIds.map(
                        (uid) => availableDutyUnits.find((u) => u.id === uid)?.unitCode || uid
                      )
                    ].join(' + ')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Severity</span>
                  <span className="text-[#670626] font-black uppercase">
                    {severity}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Plus Code Address</span>
                  <span className="text-[#670626] font-bold text-right truncate max-w-[240px]">
                    {confirmLocationLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Location</span>
                  <span className="text-[#670626] font-bold">
                    {effectiveCoords.latitude.toFixed(5)}° N, {effectiveCoords.longitude.toFixed(5)}° E (±
                    {Math.round(effectiveCoords.accuracy)}m)
                  </span>
                </div>
                {reporterContactNumber.trim() && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D]">Contact</span>
                    <span className="text-[#670626] font-bold">{reporterContactNumber.trim()}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Photo</span>
                  <span className="text-[#670626] font-bold flex items-center gap-1.5">
                    {imageDataUrl ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          Attached ({captureMetadata?.captureSource === 'LIVE_CAMERA' ? 'Live Camera' : 'Manual Upload'})
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-4 h-4 text-[#A83B4D]" />
                        <span>None</span>
                      </>
                    )}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <CivilianButton
                  variant="danger"
                  size="lg"
                  isLoading={isLoading}
                  disabled={isLoading || isAnalyzingAi || isBlockedNonIncident}
                  onClick={handleFinalSubmit}
                  className={`flex-1 !py-3.5 font-black uppercase tracking-wider text-sm ${
                    isBlockedNonIncident
                      ? '!bg-[#E9D9D0] !text-[#A83B4D]/60 !border-[#A83B4D]/30 !shadow-none opacity-60 cursor-not-allowed hover:!bg-[#E9D9D0]'
                      : ''
                  }`}
                >
                  {isLoading
                    ? 'Submitting...'
                    : isLiveCameraMode
                    ? 'Send Auto-Dispatch'
                    : 'Submit Report'}
                </CivilianButton>
                <CivilianButton
                  variant="outline"
                  size="md"
                  onClick={() => setIsConfirmModalOpen(false)}
                >
                  Cancel
                </CivilianButton>
              </div>
            </div>
          );
        })()}
      </CivilianModalCard>

      {/* Non-Incident Warning Modal Card (Selfie / Groupie / Joke Blocker) */}
      <CivilianModalCard
        isOpen={isNonIncidentModalOpen}
        onClose={() => setIsNonIncidentModalOpen(false)}
        title="This is not an incident"
        size="md"
      >
        <div className="flex flex-col gap-4 text-[#670626]">
          <div className="p-4 rounded-xl bg-rose-50 border-2 border-[#670626]/35 flex items-start gap-3">
            <AlertTriangle className="w-6 h-6 text-[#670626] flex-shrink-0 mt-0.5" />
            <div className="flex flex-col gap-1.5">
              <p className="text-sm font-black uppercase font-mono text-[#670626]">
                This is not an incident
              </p>
              <p className="text-sm text-[#5C313E] leading-relaxed">
                Simple people, groupie, selfie, or joke photos cannot be submitted as emergency incidents. Please capture or upload a genuine emergency incident photo instead.
              </p>
              {(aiAnalysis?.nonIncidentReason || aiAnalysis?.situationDescription) && (
                <p className="text-xs font-mono text-[#A83B4D] bg-[#F7F1EA] px-3 py-2 rounded-lg border border-[#670626]/15 mt-1">
                  AI Detection: {aiAnalysis?.nonIncidentReason || aiAnalysis?.situationDescription}
                </p>
              )}
            </div>
          </div>

          <p className="text-xs font-mono text-[#A83B4D]">
            A non-incident warning notice has been recorded in your notification bell.
          </p>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
            <CivilianButton
              type="button"
              variant="primary"
              size="md"
              onClick={() => {
                setIsNonIncidentModalOpen(false);
                fileUploadInputRef.current?.click();
              }}
              icon={<Upload className="w-4 h-4" />}
              className="flex-1"
            >
              Upload Genuine Photo
            </CivilianButton>
            <CivilianButton
              type="button"
              variant="outline"
              size="md"
              onClick={() => {
                setIsNonIncidentModalOpen(false);
                setIsCameraOpen(true);
              }}
              icon={<Camera className="w-4 h-4" />}
              className="flex-1"
            >
              Open Live Camera
            </CivilianButton>
            <CivilianButton
              type="button"
              variant="ghost"
              size="md"
              onClick={() => setIsNonIncidentModalOpen(false)}
            >
              Close
            </CivilianButton>
          </div>
        </div>
      </CivilianModalCard>

      {/* Incident Camera Capture Modal */}
      <CameraCaptureModal
        isOpen={isCameraOpen}
        onClose={() => {
          setIsCameraOpen(false);
        }}
        onCapture={handleCaptureComplete}
        title="Report Incident Camera"
        categoryHint={hasUserSelectedCategory ? category : undefined}
        titleHint={title}
        noteHint={note}
        externalCoords={coords}
        locationLabel={resolvedLocationContextLabel}
        plusCode={resolvedPlusCode}
        gpsAccuracyMeters={effectiveCoords.accuracy}
      />
    </div>
  );
};

export default ReportAccidentPage;
