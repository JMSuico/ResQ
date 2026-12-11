// [Layer: UserRoles/Features/Pages/RespondersPanel]
// Responsibility: Tactical field operations console for RHU, BFP Fire, and PNP units with live dispatches,
// closure evidence submission, and satellite GPS radar
// strictly backed by PostgreSQL /api/reports, /api/incidents/fixtures, and /api/responder-ops/roster.
// Stitch Official Cherry (#670626) / Warm Ivory (#F7F1EA) / Soft Beige (#E9D9D0) / Muted Cherry (#A83B4D) Clay Design System.
// Strictly 100% arrow lambdas (=>), ZERO 'any', ZERO emojis, ZERO external Unsplash URLs.

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useSession } from '@/Hooks/useSession';
import {
  getAllReports,
  getAgencyReports,
  uploadReportEvidence,
  ReportItem,
  DispatchedUnitSummary,
  ResponderVisibilityScope,
  TaggedColleagueItem,
  ClosureEvidenceSubmissionResult
} from '@/Endpoints/reportsApi';
import {
  getRoleAnalyticsDashboard,
  toManilaParts,
  RoleAnalyticsDashboardDto
} from '@/Endpoints/analyticsApi';
import { resolveDisplayLocationLabel, resolveStreetAddressSync } from '@/Libs/Map/addressResolver';
import {
  isIncidentVisibleToViewer,
  isMedicAllowedCategory,
  NON_INCIDENT_POINTER_META,
  normalizeIncidentSeverity,
  resolvePointerCategory,
  resolveSeverityBadgeClasses
} from '@/Shared/radarPointerCategories';
import { getIncidentFixtures, IncidentFixture } from '@/Endpoints/adminGovernanceApi';
import {
  getDutyRoster,
  updateUnitDutyStatus,
  updateDutyStatus,
  DutyUnit
} from '@/Endpoints/responderOpsApi';
import {
  SatelliteCommandMap,
  MapMarker,
  IncidentPinData,
  ResponderMapUnit,
  SearchBar,
  TableCardToggle,
  useTableCardView,
  PoliceBlotterModal,
  ResponderClosureEvidenceModal,
  Dropdown,
  LinearCurveyChart,
  BarGraphChart,
  HeatmapChart,
  AuthenticatedImage
} from '@/Shared';
import {
  useGpsLocation,
  useReportEventBus,
  useValueRefreshAuto,
  useDebounce,
  usePagination
} from '@/Hooks';
import {
  formatGpsCoord,
  formatRelativeTime,
  formatIsoTimestamp
} from '@/Libs/Assets/formatters';
import { ResponderButton } from './Shared/ResponderButton';
import { ResponderModalCard } from './Shared/ResponderModalCard';
import {
  Ambulance,
  Flame,
  Shield,
  AlertTriangle,
  Radio,
  MapPin,
  ArrowUpRight,
  Clock,
  Maximize2,
  CheckCircle2,
  XCircle,
  Filter,
  Crosshair,
  Send,
  Activity,
  Users,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  User,
  Camera,
  Upload,
  Phone
} from 'lucide-react';

export type FieldStatusType = 'AVAILABLE' | 'EN ROUTE' | 'ON SCENE' | 'RETURNING';

export interface TacticalRadarPointer {
  id: string;
  referenceCode: string;
  title: string;
  category: string;
  pointerIconType?: string | null;
  visibilityScope?: ResponderVisibilityScope | string | null;
  involvedAgencies?: string[];
  isMedicAllowed: boolean;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  status: string;
  latitude: number;
  longitude: number;
  physicalAddress: string;
  locationLabel: string;
  resolvedAt?: string | null;
  closedAt?: string | null;
  aiVerificationStatus?: string | null;
  closureSummary?: string | null;
  closureApprovalMode?: string | null;
  taggedColleagues?: TaggedColleagueItem[];
  ipAddress: string;
  reporterContactNumber?: string | null;
  imageUrl: string;
  note: string;
  createdAt: string;
  agency: 'RHU' | 'FIRE' | 'PNP' | 'MDRRMO' | 'JOINT';
  allocatedUnitId?: string | null;
  allocatedUnitCode?: string | null;
  dispatchedUnits?: DispatchedUnitSummary[];
}

type TacticalMapMarker = MapMarker & {
  dispatchedUnits?: DispatchedUnitSummary[];
};

const isSolvedStatus = (
  status?: string | null,
  resolvedAt?: string | null,
  closedAt?: string | null
): boolean => {
  const st = (status || '').trim().toLowerCase();
  return (
    st === 'resolved' ||
    st === 'closed' ||
    st === 'completed' ||
    st === 'rejected' ||
    st === 'declined' ||
    Boolean(resolvedAt || closedAt)
  );
};

const MAX_EVIDENCE_IMAGE_WIDTH = 1280;
const EVIDENCE_JPEG_QUALITY = 0.82;

const compressDashboardEvidenceFile = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read evidence photo file.'));
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawDataUrl) {
        reject(new Error('Empty image data.'));
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawDataUrl);
      img.onload = () => {
        const scale = img.width > MAX_EVIDENCE_IMAGE_WIDTH ? MAX_EVIDENCE_IMAGE_WIDTH / img.width : 1;
        const targetW = Math.max(1, Math.round(img.width * scale));
        const targetH = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        resolve(canvas.toDataURL('image/jpeg', EVIDENCE_JPEG_QUALITY));
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });

const isReportNonIncident = (item: {
  pointerIconType?: string | null;
  aiVerificationStatus?: string | null;
  category?: string | null;
  title?: string | null;
  note?: string | null;
}): boolean =>
  (item.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
  (item.aiVerificationStatus || '').trim().toLowerCase() === 'ai_non_incident_flagged' ||
  resolvePointerCategory({
    category: item.category ?? undefined,
    title: item.title ?? undefined,
    description: item.note ?? undefined,
    pointerIconType: item.pointerIconType,
    aiVerificationStatus: item.aiVerificationStatus
  }).code === 'NON_INCIDENT';

const hasRhuPointerAssignment = (ptr: TacticalRadarPointer): boolean => {
  const inInvolved = Array.isArray(ptr.involvedAgencies)
    ? ptr.involvedAgencies.some((a) => {
        const u = String(a || '').trim().toUpperCase();
        return u === 'RHU' || u.includes('RHU') || u.includes('MEDIC') || u.includes('EMS');
      })
    : false;
  const inDispatched = Array.isArray(ptr.dispatchedUnits)
    ? ptr.dispatchedUnits.some((u) => {
        const st = String(u.dispatchStatus || '').trim().toUpperCase();
        if (st === 'CANCELLED' || st === 'DECLINED' || st === 'CLOSED') return false;
        const agencyStr = `${u.agency || ''} ${u.unitCode || ''}`.toUpperCase();
        return agencyStr.includes('RHU') || agencyStr.includes('MEDIC') || agencyStr.includes('AMB');
      })
    : false;
  return inInvolved || inDispatched;
};

const renderPointerIconPill = (
  pointerIconType?: string | null,
  category?: string | null,
  title?: string | null,
  description?: string | null
): React.ReactNode => {
  const resolved = resolvePointerCategory({
    category: category ?? undefined,
    title: title ?? undefined,
    description: description ?? undefined,
    pointerIconType
  });
  const isNonIncident =
    (pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
    resolved.code === 'NON_INCIDENT';

  if (isNonIncident) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 font-bold">
        <User className="w-3 h-3" />
        <span>{NON_INCIDENT_POINTER_META.shortLabel}</span>
      </span>
    );
  }

  if (!pointerIconType) return null;
  return (
    <span className="px-2 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-bold uppercase">
      {pointerIconType}
    </span>
  );
};

const resolvePointerAgency = (
  recommendedUnit?: string | null,
  isMedic?: boolean,
  category?: string | null
): 'RHU' | 'FIRE' | 'PNP' | 'MDRRMO' | 'JOINT' => {
  const upper = String(recommendedUnit ?? '').trim().toUpperCase();
  if (upper.includes('JOINT DISPATCH')) return 'JOINT';
  if (upper.includes('RHU') || upper.includes('MEDIC')) return 'RHU';
  if (upper.includes('FIRE') || upper.includes('BFP')) return 'FIRE';
  if (upper.includes('PNP') || upper.includes('POLICE') || upper.includes('SECURITY')) return 'PNP';
  if (upper.includes('MDRRMO') || upper.includes('LDRRMO')) return 'MDRRMO';

  const catNorm = String(category ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (
    catNorm === 'medicalemergency' ||
    catNorm.includes('medical') ||
    catNorm.includes('cardiac') ||
    catNorm.includes('trauma') ||
    catNorm.includes('obstetric') ||
    catNorm.includes('drowning')
  ) {
    return 'RHU';
  }
  if (
    catNorm === 'structuralfire' ||
    catNorm.includes('fire') ||
    catNorm.includes('arson') ||
    catNorm.includes('hazmat')
  ) {
    return 'FIRE';
  }
  if (
    catNorm === 'crimeorsecurity' ||
    catNorm === 'vehicularaccident' ||
    catNorm.includes('crime') ||
    catNorm.includes('security') ||
    catNorm.includes('police') ||
    catNorm.includes('vehicular') ||
    catNorm.includes('accident')
  ) {
    return 'PNP';
  }

  return isMedic ? 'RHU' : 'MDRRMO';
};

const SEVERITY_PRIORITY_WEIGHT: Record<string, number> = {
  Critical: 4,
  High: 3,
  Medium: 2,
  Moderate: 2,
  Low: 1
};

const isSubmittedStatus = (status?: string | null): boolean => {
  const normalized = (status || 'Reported').trim().toLowerCase();
  return (
    normalized === 'reported' ||
    normalized === 'submitted' ||
    normalized === 'active triage' ||
    normalized === 'immediate response' ||
    normalized === 'active'
  );
};

const formatQueueStatusBadge = (
  status?: string | null,
  allocatedUnitCode?: string | null,
  verifiedAt?: string | null,
  resolvedAt?: string | null,
  closedAt?: string | null,
  aiAutoApproved?: boolean,
  aiVerificationStatus?: string | null
): { label: string; pillClass: string } => {
  const raw = (status || 'Reported').trim().toUpperCase();

  if (raw === 'REJECTED' || raw === 'DECLINED') {
    return {
      label: 'Rejected',
      pillClass: 'bg-[#670626] text-[#F7F1EA] border border-[#4A041A]'
    };
  }
  if (raw === 'RESOLVED' || raw === 'CLOSED' || raw === 'COMPLETED' || Boolean(resolvedAt || closedAt)) {
    return {
      label: 'Done',
      pillClass: 'bg-emerald-100 text-emerald-900 border border-emerald-700/30'
    };
  }
  if (raw === 'INPROGRESS' || raw === 'IN_PROGRESS' || raw === 'WORKING PROGRESS') {
    return {
      label: 'Working Progress',
      pillClass: 'bg-amber-100 text-amber-900 border border-amber-700/35'
    };
  }
  if (
    raw === 'ALLOCATED' ||
    raw === 'ENROUTE' ||
    raw === 'ONSCENE' ||
    raw === 'DISPATCHED' ||
    Boolean(allocatedUnitCode)
  ) {
    return {
      label: 'Dispatched',
      pillClass: 'bg-[#A83B4D] text-[#F7F1EA] border border-[#A83B4D]'
    };
  }
  if (raw === 'VERIFIED' || raw === 'RESPONDED' || Boolean(verifiedAt)) {
    const isAiApproved =
      Boolean(aiAutoApproved) ||
      String(aiVerificationStatus || '').trim().toLowerCase() === 'autoapproved';
    return {
      label: isAiApproved ? 'AI Auto-Approved' : 'Manual Approved',
      pillClass: 'bg-sky-100 text-sky-900 border border-sky-700/30'
    };
  }
  return {
    label: 'Submitted',
    pillClass: 'bg-[#E9D9D0] text-[#670626] border border-[#A83B4D]/45'
  };
};

export const ResponderDashboard: React.FC = () => {
  const { session } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const { coords, isLocating, refreshGps } = useGpsLocation();
  const { dispatchReportEvent } = useReportEventBus();

  const [allReports, setAllReports] = useState<ReportItem[]>([]);
  const [dispatches, setDispatches] = useState<ReportItem[]>([]);
  const [fixtures, setFixtures] = useState<IncidentFixture[]>([]);
  const [roster, setRoster] = useState<DutyUnit[]>([]);
  const [fieldStatus, setFieldStatus] = useState<FieldStatusType>('AVAILABLE');
  const [pendingStatusTarget, setPendingStatusTarget] = useState<FieldStatusType | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState<boolean>(false);

  const [radarSortMode, setRadarSortMode] = useState<'ALL' | 'UNIT_SCOPE'>('ALL');
  const [mapCenterOverride, setMapCenterOverride] = useState<{ lat: number; lng: number } | null>(
    null
  );
  const [selectedPointer, setSelectedPointer] = useState<TacticalRadarPointer | null>(null);
  const [isExpandMapOpen, setIsExpandMapOpen] = useState<boolean>(false);

  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const debouncedSearch = useDebounce(searchQuery, 250);
  const [severityFilter, setSeverityFilter] = useState<string>('ALL');
  const [selectedIncident, setSelectedIncident] = useState<ReportItem | null>(null);
  const [isBlotterModalOpen, setIsBlotterModalOpen] = useState<boolean>(false);
  const [closureTargetIncident, setClosureTargetIncident] = useState<ReportItem | null>(null);
  const [quickEvidenceTarget, setQuickEvidenceTarget] = useState<ReportItem | null>(null);
  const [quickEvidenceDataUrl, setQuickEvidenceDataUrl] = useState<string>('');
  const [quickEvidenceCaption, setQuickEvidenceCaption] = useState<string>('');
  const [isCompressingQuickEvidence, setIsCompressingQuickEvidence] = useState<boolean>(false);
  const [isUploadingQuickEvidence, setIsUploadingQuickEvidence] = useState<boolean>(false);
  const quickEvidenceFileInputRef = useRef<HTMLInputElement | null>(null);
  const [analyticsDashboard, setAnalyticsDashboard] = useState<RoleAnalyticsDashboardDto | null>(null);
  const { viewMode, setViewMode } = useTableCardView('card');

  const activeUnit: 'RHU' | 'FIRE' | 'PNP' = useMemo(() => {
    const rawUnit =
      session?.unit && session.unit !== 'None'
        ? session.unit
        : typeof window !== 'undefined'
        ? sessionStorage.getItem('resqtrack_unit')
        : null;
    const u = (rawUnit || '').trim().toUpperCase();
    if (u === 'FIRE' || u === 'BFP' || u.includes('FIRE') || u.includes('BFP')) return 'FIRE';
    if (
      u === 'PNP' ||
      u === 'SECURITY' ||
      u === 'POLICE' ||
      u.includes('PNP') ||
      u.includes('SECURITY') ||
      u.includes('POLICE')
    ) {
      return 'PNP';
    }
    return 'RHU';
  }, [session?.unit]);

  const isRhuMedic = activeUnit === 'RHU';

  const loadData = useCallback(async () => {
    if (!session) return;
    try {
      const [allReps, agencyReps, fixs, rost, roleAnalytics] = await Promise.all([
        getAllReports().catch(() => [] as ReportItem[]),
        getAgencyReports(activeUnit).catch(() => [] as ReportItem[]),
        getIncidentFixtures().catch(() => [] as IncidentFixture[]),
        getDutyRoster(activeUnit).catch(() => [] as DutyUnit[]),
        getRoleAnalyticsDashboard('30d').catch(() => null)
      ]);
      const safeAll = Array.isArray(allReps) ? allReps : [];
      const safeAgency = Array.isArray(agencyReps) ? agencyReps : [];
      setAllReports(safeAll.length > 0 ? allReps : safeAgency);
      setDispatches(safeAgency);
      setFixtures(Array.isArray(fixs) ? fixs : []);
      setRoster(Array.isArray(rost) ? rost : []);
      setAnalyticsDashboard(roleAnalytics);

      const myUnit = (Array.isArray(rost) ? rost : []).find(
        (u) => (u.agency || '').toUpperCase() === activeUnit
      );
      if (myUnit) {
        if (myUnit.status === 'OnDuty') setFieldStatus('AVAILABLE');
        else if (myUnit.status === 'Dispatched') setFieldStatus('EN ROUTE');
        else if (myUnit.status === 'Standby') setFieldStatus('RETURNING');
      }
    } catch (err) {
      console.error('Failed to load tactical responder telemetry:', err);
    }
  }, [session, activeUnit, isRhuMedic]);

  useValueRefreshAuto(loadData, {
    intervalMs: 6000,
    enabled: true
  });

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useReportEventBus(() => {
    void loadData();
  });

  const showStatusFeedback = useCallback((msg: string) => {
    setStatusToast(msg);
    window.setTimeout(() => setStatusToast(null), 3500);
  }, []);

  const allRadarPointers: TacticalRadarPointer[] = useMemo(
    () =>
      allReports
        .filter((d) => !isSolvedStatus(d.status, d.resolvedAt, d.closedAt))
        .map((d) => {
          const isMedic = isMedicAllowedCategory({
            category: d.category,
            title: d.title,
            description: d.note,
            severity: d.severity,
            pointerIconType: d.pointerIconType
          });
          const refCode = d.referenceCode || `INC-${d.id.slice(0, 6).toUpperCase()}`;
          const cleanImage =
            d.imageUrl && !String(d.imageUrl).toLowerCase().includes('unsplash.com')
              ? d.imageUrl
              : '';

          const effectiveLat = d.currentLatitude ?? d.latitude;
          const effectiveLng = d.currentLongitude ?? d.longitude;
          const resolvedAddr = resolveDisplayLocationLabel(
            d.locationLabel,
            effectiveLat,
            effectiveLng
          );
          const isNonIncident = isReportNonIncident(d);

          return {
            id: d.id,
            referenceCode: refCode,
            title: d.title,
            category: isNonIncident
              ? NON_INCIDENT_POINTER_META.shortLabel
              : String(d.category ?? '').trim() || 'Incident',
            pointerIconType: d.pointerIconType ?? null,
            visibilityScope: d.visibilityScope ?? null,
            involvedAgencies: d.involvedAgencies,
            isMedicAllowed: isMedic,
            severity: normalizeIncidentSeverity(d.severity),
            status: d.status || 'Submitted',
            latitude: effectiveLat,
            longitude: effectiveLng,
            physicalAddress: resolvedAddr,
            locationLabel: resolvedAddr,
            resolvedAt: d.resolvedAt ?? null,
            closedAt: d.closedAt ?? null,
            aiVerificationStatus: d.aiVerificationStatus ?? null,
            closureSummary: d.closureSummary ?? null,
            closureApprovalMode: d.closureApprovalMode ?? null,
            taggedColleagues: d.taggedColleagues,
            ipAddress: d.submittedIpAddress || 'Unavailable',
            reporterContactNumber: d.reporterContactNumber?.trim() || null,
            imageUrl: cleanImage,
            note: d.note || 'No notes.',
            createdAt: d.createdAt,
            agency: resolvePointerAgency(
              d.recommendedAgencyUnit || d.allocatedUnitCode,
              isMedic,
              d.category
            ),
            allocatedUnitId: d.allocatedUnitId ?? null,
            allocatedUnitCode: d.allocatedUnitCode ?? null,
            dispatchedUnits: d.dispatchedUnits
          };
        }),
    [allReports]
  );

  const isPointerInUnitScope = useCallback(
    (ptr: TacticalRadarPointer): boolean =>
      isIncidentVisibleToViewer(
        {
          id: ptr.id,
          visibilityScope: ptr.visibilityScope,
          involvedAgencies: ptr.involvedAgencies,
          recommendedAgency: ptr.agency,
          category: ptr.category,
          title: ptr.title,
          description: ptr.note,
          allocatedUnitCode: ptr.allocatedUnitCode,
          dispatchedUnits: ptr.dispatchedUnits
        },
        activeUnit
      ),
    [activeUnit]
  );

  const scopedRadarPointers = useMemo(
    () => allRadarPointers.filter(isPointerInUnitScope),
    [allRadarPointers, isPointerInUnitScope]
  );

  const visibleRadarPointers = useMemo(() => {
    if (radarSortMode === 'UNIT_SCOPE' && isRhuMedic) {
      return scopedRadarPointers.filter(
        (ptr) => ptr.isMedicAllowed || hasRhuPointerAssignment(ptr)
      );
    }
    return scopedRadarPointers;
  }, [scopedRadarPointers, radarSortMode, isRhuMedic]);

  const hasAppliedInitialParamsRef = useRef<boolean>(false);

  useEffect(() => {
    hasAppliedInitialParamsRef.current = false;
  }, [location.search]);

  useEffect(() => {
    if (hasAppliedInitialParamsRef.current) return;

    const params = new URLSearchParams(location.search);
    const expandMapParam = params.get('expandMap');
    const focusIncidentId = params.get('focusIncidentId') || params.get('incidentId');

    if (expandMapParam !== 'true' && !focusIncidentId) {
      hasAppliedInitialParamsRef.current = true;
      return;
    }

    if (focusIncidentId && visibleRadarPointers.length === 0) {
      if (expandMapParam === 'true') {
        setIsExpandMapOpen(true);
      }
      return;
    }

    if (expandMapParam === 'true') {
      setIsExpandMapOpen(true);
    }

    if (focusIncidentId && visibleRadarPointers.length > 0) {
      const target =
        visibleRadarPointers.find(
          (p) =>
            p.id === focusIncidentId ||
            p.referenceCode.toLowerCase() === focusIncidentId.toLowerCase()
        ) || visibleRadarPointers[0];

      if (target) {
        setMapCenterOverride({ lat: target.latitude, lng: target.longitude });
        setSelectedPointer(target);
      }
    }

    hasAppliedInitialParamsRef.current = true;
  }, [location.search, visibleRadarPointers]);

  const requestStatusChange = (targetStatus: FieldStatusType) => {
    setPendingStatusTarget(targetStatus);
  };

  const confirmStatusChange = async () => {
    if (!pendingStatusTarget) return;
    const nextStatus = pendingStatusTarget;
    setPendingStatusTarget(null);
    setIsUpdatingStatus(true);

    let mappedDuty: 'OnDuty' | 'Dispatched' | 'Standby' | 'OffDuty' = 'OnDuty';
    if (nextStatus === 'AVAILABLE') mappedDuty = 'OnDuty';
    else if (nextStatus === 'EN ROUTE' || nextStatus === 'ON SCENE') mappedDuty = 'Dispatched';
    else if (nextStatus === 'RETURNING') mappedDuty = 'Standby';

    const responderFullName = session?.fullName || `${activeUnit} Responder`;
    const myUnit = roster.find((u) => (u.agency || '').toUpperCase() === activeUnit);

    try {
      if (myUnit) {
        await updateUnitDutyStatus(myUnit.id, mappedDuty);
      } else {
        await updateDutyStatus(mappedDuty);
      }
      setFieldStatus(nextStatus);
      showStatusFeedback(`Unit status: ${nextStatus}`);

      const eventPayload = {
        type: 'RESPONDER_STATUS_CHANGE',
        id: myUnit?.id || session?.userId || activeUnit,
        title: `${responderFullName} unit status: ${nextStatus}`,
        unit: activeUnit,
        targetUnit: activeUnit,
        responderName: responderFullName,
        rank: session?.rankOrTitle || 'Responder',
        fieldStatus: nextStatus,
        dutyStatus: mappedDuty,
        timestamp: new Date().toISOString()
      };

      dispatchReportEvent(eventPayload);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('resqtrack:notification', { detail: eventPayload }));
      }
      await loadData();
    } catch {
      showStatusFeedback('Status update failed.');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleRequestDeployRedirect = (incidentId: string, referenceCode?: string) => {
    showStatusFeedback(`Opening deploy for ${referenceCode || incidentId}...`);
    window.setTimeout(() => {
      setSelectedPointer(null);
      setSelectedIncident(null);
      setIsExpandMapOpen(false);
      navigate(`/responder/request-deploy?incidentId=${encodeURIComponent(incidentId)}`);
    }, 220);
  };

  const handleQuickNavigate = (lat: number, lng: number, pointerId?: string) => {
    setMapCenterOverride({ lat, lng });
    if (pointerId) {
      const found = visibleRadarPointers.find((p) => p.id === pointerId);
      if (found) {
        setSelectedPointer(found);
      }
    }
    setIsExpandMapOpen(true);
  };

  const combinedQueueItems: ReportItem[] = useMemo(
    () =>
      dispatches
        .filter((d) =>
          isIncidentVisibleToViewer(
            {
              id: d.id,
              visibilityScope: d.visibilityScope,
              involvedAgencies: d.involvedAgencies,
              recommendedAgency: d.recommendedAgencyUnit,
              category: d.category,
              title: d.title,
              description: d.note,
              allocatedUnitCode: d.allocatedUnitCode,
              dispatchedUnits: d.dispatchedUnits
            },
            activeUnit
          )
        )
        .map((d) => ({
          ...d,
          imageUrl:
            d.imageUrl && !String(d.imageUrl).toLowerCase().includes('unsplash.com')
              ? d.imageUrl
              : null
        })),
    [dispatches, activeUnit]
  );

  const sortedAndFilteredQueue = useMemo(() => {
    const filtered = combinedQueueItems.filter((item) => {
      if (
        severityFilter !== 'ALL' &&
        String(item.severity ?? '').toUpperCase() !== String(severityFilter ?? '').toUpperCase()
      ) {
        return false;
      }
      if (debouncedSearch.trim()) {
        const q = debouncedSearch.toLowerCase();
        const refMatch = String(item.referenceCode ?? '').toLowerCase().includes(q);
        const titleMatch = String(item.title ?? '').toLowerCase().includes(q);
        const catMatch = String(item.category ?? '').toLowerCase().includes(q);
        const locMatch = String(item.locationLabel ?? '').toLowerCase().includes(q);
        const noteMatch = String(item.note ?? '').toLowerCase().includes(q);
        if (!refMatch && !titleMatch && !catMatch && !locMatch && !noteMatch) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      const weightA = SEVERITY_PRIORITY_WEIGHT[a.severity] || 1;
      const weightB = SEVERITY_PRIORITY_WEIGHT[b.severity] || 1;
      if (weightB !== weightA) return weightB - weightA;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [combinedQueueItems, severityFilter, debouncedSearch]);

  const {
    currentPage,
    pageSize,
    totalPages,
    totalItems,
    paginatedItems,
    startIndex,
    endIndex,
    canNextPage,
    canPrevPage,
    goToPage,
    nextPage,
    prevPage,
    setPageSize,
    pageSizeOptions
  } = usePagination(sortedAndFilteredQueue, {
    initialPage: 1,
    initialPageSize: 6,
    pageSizeOptions: [6, 10, 25, 50]
  });

  const agencyMeta = useMemo(() => {
    switch (activeUnit) {
      case 'FIRE':
        return {
          title: 'BFP FIRE SUPPRESSION & RESCUE',
          defaultSector: 'BFP Fire Station',
          badgeBg: 'bg-amber-100 text-amber-900 border-amber-700/30',
          scopeLabel: 'Fire Scope',
          icon: Flame
        };
      case 'PNP':
        return {
          title: 'PNP POLICE TACTICAL PATROL',
          defaultSector: 'PNP Municipal Police Station',
          badgeBg: 'bg-sky-100 text-sky-900 border-sky-700/30',
          scopeLabel: 'Police Scope',
          icon: Shield
        };
      case 'RHU':
      default:
        return {
          title: 'RHU EMERGENCY MEDICAL SERVICES',
          defaultSector: 'Rural Health Unit',
          badgeBg: 'bg-[#E9D9D0] text-[#670626] border-[#A83B4D]/40',
          scopeLabel: 'Medic Scope',
          icon: Ambulance
        };
    }
  }, [activeUnit]);

  const responderFullName = session?.fullName?.trim() || `${activeUnit} Responder`;
  const responderRank = session?.rankOrTitle?.trim() || 'Field Responder';
  const responderSector = session?.departmentOrBarangay?.trim() || agencyMeta.defaultSector;

  const totalDispatchesCount = combinedQueueItems.length;

  const activeDispatchesCount = useMemo(
    () =>
      combinedQueueItems.filter(
        (d) => d.status !== 'Resolved' && d.status !== 'Rejected' && d.status !== 'Closed'
      ).length,
    [combinedQueueItems]
  );

  const resolvedCount = useMemo(
    () =>
      combinedQueueItems.filter((d) => d.status === 'Resolved' || d.status === 'Closed').length,
    [combinedQueueItems]
  );

  const resolutionRatePercent = useMemo(() => {
    if (totalDispatchesCount === 0) return 0;
    return Math.round((resolvedCount / totalDispatchesCount) * 100);
  }, [resolvedCount, totalDispatchesCount]);

  const lifeThreatCount = useMemo(
    () =>
      combinedQueueItems.filter((d) => d.severity === 'Critical' || d.severity === 'High').length,
    [combinedQueueItems]
  );

  const onlineUnitsCount = useMemo(
    () => roster.filter((u) => u.status === 'OnDuty' || u.status === 'Dispatched').length,
    [roster]
  );

  const unitAnalytics = useMemo(() => {
    const bucketKeys = ['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'];
    const localBuckets: Record<string, number> = {
      '00:00': 0,
      '04:00': 0,
      '08:00': 0,
      '12:00': 0,
      '16:00': 0,
      '20:00': 0
    };
    const localMatrix: number[][] = Array.from({ length: 7 }, () => Array(6).fill(0));
    let low = 0;
    let med = 0;
    let high = 0;
    let crit = 0;

    dispatches.forEach((r) => {
      const sev = (r.severity || '').toLowerCase();
      if (sev === 'low') low += 1;
      else if (sev === 'medium' || sev === 'moderate') med += 1;
      else if (sev === 'high') high += 1;
      else if (sev === 'critical' || sev === 'severe') crit += 1;

      const parts = toManilaParts(r.createdAt);
      if (parts) {
        const blockIdx = Math.min(5, Math.max(0, Math.floor(parts.hour / 4)));
        localBuckets[bucketKeys[blockIdx]] += 1;
        localMatrix[parts.dayIndex][blockIdx] += 1;
      }
    });

    const volumeTrend =
      analyticsDashboard?.volumeTrend && analyticsDashboard.volumeTrend.length > 0
        ? analyticsDashboard.volumeTrend
        : bucketKeys.map((label) => ({ label, value: localBuckets[label] }));

    const severityBreakdown =
      analyticsDashboard?.severityBreakdown && analyticsDashboard.severityBreakdown.length > 0
        ? analyticsDashboard.severityBreakdown
        : [
            { label: 'Low', value: low, color: '#10b981' },
            { label: 'Medium', value: med, color: '#f59e0b' },
            { label: 'High', value: high, color: '#ea580c' },
            { label: 'Critical', value: crit, color: '#ef4444' }
          ];

    const heatmapMatrix =
      analyticsDashboard?.heatmapMatrix?.matrix &&
      analyticsDashboard.heatmapMatrix.matrix.length === 7
        ? analyticsDashboard.heatmapMatrix.matrix
        : localMatrix;

    return { volumeTrend, severityBreakdown, heatmapMatrix };
  }, [analyticsDashboard, dispatches]);

  const markers: MapMarker[] = useMemo(() => {
    const list: TacticalMapMarker[] = [
      {
        id: 'self-gps',
        lat: coords.latitude,
        lng: coords.longitude,
        title: `${responderFullName} · ${fieldStatus}`,
        type: 'gps',
        agency: activeUnit,
        severity: 'active'
      }
    ];

    roster
      .filter(
        (u) =>
          (u.agency || '').toUpperCase() === activeUnit &&
          typeof u.baseLatitude === 'number' &&
          typeof u.baseLongitude === 'number' &&
          (u.status === 'OnDuty' || u.status === 'Dispatched')
      )
      .forEach((u) => {
        list.push({
          id: `unit-${u.id}`,
          lat: u.baseLatitude,
          lng: u.baseLongitude,
          title: `${u.unitCode} · ${u.unitName}`,
          type: 'gps',
          agency: activeUnit,
          status: u.status
        });
      });

    visibleRadarPointers.forEach((ptr) => {
      list.push({
        id: ptr.id,
        lat: ptr.latitude,
        lng: ptr.longitude,
        title: ptr.title,
        type: 'incident',
        category: ptr.category,
        pointerIconType: ptr.pointerIconType ?? undefined,
        visibilityScope: ptr.visibilityScope,
        involvedAgencies: ptr.involvedAgencies,
        ipAddress:
          ptr.ipAddress && ptr.ipAddress !== 'Unavailable' ? ptr.ipAddress : undefined,
        reporterContactNumber: ptr.reporterContactNumber ?? null,
        agency: ptr.agency,
        status: ptr.status,
        evidenceUrl: ptr.imageUrl || undefined,
        reportedAt: ptr.createdAt,
        description: ptr.note || undefined,
        locationLabel: ptr.locationLabel,
        resolvedAt: ptr.resolvedAt,
        closedAt: ptr.closedAt,
        aiVerificationStatus: ptr.aiVerificationStatus,
        closureSummary: ptr.closureSummary,
        closureApprovalMode: ptr.closureApprovalMode,
        taggedColleagues: ptr.taggedColleagues,
        allocatedUnitId: ptr.allocatedUnitId ?? null,
        allocatedUnitCode: ptr.allocatedUnitCode ?? null,
        dispatchedUnits: ptr.dispatchedUnits,
        severity: ptr.severity
      });
    });

    fixtures.forEach((f) => {
      list.push({
        id: f.id,
        lat: f.latitude,
        lng: f.longitude,
        title: `Fixture · ${f.title}`,
        type: 'fixture',
        category: f.category,
        agency: f.assignedUnitType,
        locationLabel: resolveStreetAddressSync(f.latitude, f.longitude),
        description: f.description || undefined,
        severity: 'Low'
      });
    });

    return list;
  }, [
    coords.latitude,
    coords.longitude,
    responderFullName,
    fieldStatus,
    activeUnit,
    roster,
    visibleRadarPointers,
    fixtures
  ]);

  const statusStyles: Record<
    FieldStatusType,
    { badgeClass: string; dot: string; badgeText: string }
  > = {
    AVAILABLE: {
      badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-700/30',
      dot: 'bg-emerald-600',
      badgeText: 'Available'
    },
    'EN ROUTE': {
      badgeClass: 'bg-amber-100 text-amber-900 border-amber-700/30',
      dot: 'bg-amber-600 animate-ping',
      badgeText: 'En Route'
    },
    'ON SCENE': {
      badgeClass: 'bg-[#670626] text-[#F7F1EA] border-[#4A041A]',
      dot: 'bg-[#F7F1EA] animate-pulse',
      badgeText: 'On Scene'
    },
    RETURNING: {
      badgeClass: 'bg-sky-100 text-sky-900 border-sky-700/30',
      dot: 'bg-sky-600',
      badgeText: 'Returning'
    }
  };

  const currentStatusConfig = statusStyles[fieldStatus];
  const effectiveMapCenterLat = mapCenterOverride?.lat ?? coords.latitude;
  const effectiveMapCenterLng = mapCenterOverride?.lng ?? coords.longitude;

  const mapResponders: ResponderMapUnit[] = useMemo(() => {
    const units: ResponderMapUnit[] = roster
      .filter((u) => typeof u.baseLatitude === 'number' && typeof u.baseLongitude === 'number')
      .map((u) => ({
        id: u.id,
        unitCode: u.unitCode,
        name: `${u.unitCode} · ${u.unitName}`,
        lat: u.baseLatitude,
        lng: u.baseLongitude,
        status: u.status,
        agency: u.agency
      }));

    if (typeof coords.latitude === 'number' && typeof coords.longitude === 'number') {
      units.unshift({
        id: 'self-gps',
        unitCode: activeUnit,
        name: `${responderFullName} · ${fieldStatus}`,
        lat: coords.latitude,
        lng: coords.longitude,
        status: fieldStatus,
        agency: activeUnit
      });
    }

    return units;
  }, [roster, coords.latitude, coords.longitude, activeUnit, responderFullName, fieldStatus]);

  const handleCloseMapCallout = useCallback(() => {
    setSelectedPointer(null);
  }, []);

  const handleSelectMapIncident = useCallback(
    (inc: IncidentPinData) => {
      if (inc.isFixture) {
        setSelectedPointer(null);
        showStatusFeedback(`Fixture: ${inc.title || inc.id}`);
        return;
      }
      const ptr = visibleRadarPointers.find((p) => p.id === inc.id);
      if (ptr) {
        setSelectedPointer(ptr);
      } else {
        setSelectedPointer(null);
      }
    },
    [visibleRadarPointers, showStatusFeedback]
  );

  const handleOpenMapClosureEvidence = useCallback(
    (inc: IncidentPinData) => {
      if (inc.isFixture) {
        showStatusFeedback('Fixtures are read-only.');
        return;
      }
      const matched =
        allReports.find((r) => r.id === inc.id) ||
        dispatches.find((r) => r.id === inc.id) ||
        null;
      if (matched) {
        if (isReportNonIncident(matched)) {
          showStatusFeedback('Non-incident reports cannot be closed with field evidence.');
          return;
        }
        setClosureTargetIncident(matched);
      } else {
        showStatusFeedback(`Report ${inc.id} not found.`);
      }
    },
    [allReports, dispatches, showStatusFeedback]
  );

  const openQuickEvidenceModal = (item: ReportItem) => {
    setQuickEvidenceTarget(item);
    setQuickEvidenceDataUrl('');
    setQuickEvidenceCaption('');
    if (quickEvidenceFileInputRef.current) {
      quickEvidenceFileInputRef.current.value = '';
    }
  };

  const handleQuickEvidenceFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsCompressingQuickEvidence(true);
    try {
      const compressed = await compressDashboardEvidenceFile(file);
      setQuickEvidenceDataUrl(compressed);
    } catch {
      showStatusFeedback('Unable to process selected photo.');
    } finally {
      setIsCompressingQuickEvidence(false);
    }
  };

  const handleQuickEvidenceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickEvidenceTarget || !quickEvidenceDataUrl) {
      showStatusFeedback('Select an evidence photo first.');
      return;
    }
    setIsUploadingQuickEvidence(true);
    try {
      await uploadReportEvidence(
        quickEvidenceTarget.id,
        quickEvidenceDataUrl,
        quickEvidenceCaption.trim() || `${activeUnit} field evidence (${quickEvidenceTarget.referenceCode})`
      );
      dispatchReportEvent({
        type: 'EVIDENCE_UPLOADED',
        id: quickEvidenceTarget.id,
        reportId: quickEvidenceTarget.id,
        referenceCode: quickEvidenceTarget.referenceCode,
        targetUnit: activeUnit
      });
      showStatusFeedback(`Evidence uploaded for ${quickEvidenceTarget.referenceCode}.`);
      setQuickEvidenceTarget(null);
      setQuickEvidenceDataUrl('');
      setQuickEvidenceCaption('');
      void loadData();
    } catch {
      showStatusFeedback('Failed to upload evidence.');
    } finally {
      setIsUploadingQuickEvidence(false);
    }
  };

  const handleMapRequestDeploy = useCallback(
    (inc: IncidentPinData) => {
      if (inc.isFixture) {
        showStatusFeedback('Fixtures are read-only.');
        return;
      }
      const matched =
        allReports.find((r) => r.id === inc.id) ||
        dispatches.find((r) => r.id === inc.id);
      const refCode = matched?.referenceCode || inc.id;
      showStatusFeedback(`Opening deploy for ${refCode}...`);
      setSelectedPointer(null);
      setSelectedIncident(null);
      setIsExpandMapOpen(false);
      const query = new URLSearchParams({ incidentId: inc.id });
      if (inc.title) query.set('title', inc.title);
      if (inc.locationLabel || inc.place) {
        query.set('location', inc.locationLabel || inc.place);
      }
      if (typeof inc.lat === 'number' && typeof inc.lng === 'number') {
        query.set('coordinates', `${inc.lat.toFixed(4)}° N, ${inc.lng.toFixed(4)}° E`);
      }
      if (inc.severity) query.set('severity', inc.severity);
      navigate(`/responder/request-deploy?${query.toString()}`);
    },
    [allReports, dispatches, navigate, showStatusFeedback]
  );

  const handleToggleMapExpand = useCallback(() => {
    setIsExpandMapOpen((prev) => !prev);
  }, []);

  return (
    <div className="flex flex-col gap-6 text-[#F7F1EA] select-none pb-8 w-full">
      {statusToast && (
        <div className="fixed top-20 right-6 z-50 px-4 py-3 rounded-2xl bg-[#F7F1EA] border-2 border-[#670626] text-[#670626] font-mono text-sm font-bold shadow-[0_14px_34px_rgba(74,4,26,0.35)] flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 flex-shrink-0" />
          <span>{statusToast}</span>
        </div>
      )}

      {/* HEADER IDENTITY & FIELD READINESS CONSOLE */}
      <div className="clay-surface rounded-2xl p-5 sm:p-6 bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15">
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-5">
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 rounded-2xl bg-[#670626] border border-[#4A041A] flex items-center justify-center shadow-md flex-shrink-0 text-[#F7F1EA]">
              <agencyMeta.icon className="w-8 h-8" />
            </div>

            <div className="flex flex-col">
              <div className="flex flex-wrap items-center gap-2 mb-1.5">
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-mono font-black border uppercase tracking-wider ${agencyMeta.badgeBg}`}
                >
                  <agencyMeta.icon className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{agencyMeta.title}</span>
                </span>
              </div>

              <h1 className="text-2xl md:text-3xl font-black text-[#670626] tracking-tight font-sans">
                {responderFullName}
              </h1>

              <p className="text-sm font-mono text-[#5B2A35] mt-0.5">{responderSector}</p>

              <div className="flex flex-wrap items-center gap-2.5 mt-2.5">
                <span
                  className={`inline-flex items-center gap-2 px-3.5 py-1 rounded-full border text-xs font-mono font-bold ${currentStatusConfig.badgeClass}`}
                >
                  <span className={`w-2 h-2 rounded-full ${currentStatusConfig.dot}`} />
                  <span>{currentStatusConfig.badgeText}</span>
                </span>

                <span className="inline-flex items-center px-3 py-1 rounded-full bg-[#E9D9D0] border border-[#670626]/15 text-xs font-mono font-bold text-[#670626]">
                  {responderRank}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto justify-between lg:justify-end">
            <div className="clay-well px-4 py-2.5 bg-[#E9D9D0] rounded-xl border border-[#670626]/15 flex items-center gap-2 font-mono text-xs sm:text-sm">
              <Crosshair className="w-4 h-4 text-[#670626] flex-shrink-0" />
              <span className="text-[#670626] font-bold">
                GPS: {coords.latitude.toFixed(4)}, {coords.longitude.toFixed(4)}
              </span>
              {typeof coords.accuracy === 'number' && (
                <span className="text-emerald-800 font-bold">
                  (±{coords.accuracy.toFixed(1)}m)
                </span>
              )}
            </div>

            <ResponderButton
              variant="secondary"
              size="sm"
              onClick={refreshGps}
              disabled={isLocating}
              icon={<Radio className={`w-4 h-4 ${isLocating ? 'animate-spin' : ''}`} />}
            >
              {isLocating ? 'Locating...' : 'Ping GPS'}
            </ResponderButton>

            {activeUnit === 'PNP' && (
              <ResponderButton
                variant="primary"
                size="sm"
                onClick={() => setIsBlotterModalOpen(true)}
                icon={<Shield className="w-4 h-4" />}
              >
                Blotter
              </ResponderButton>
            )}
          </div>
        </div>

        {/* Tactile Field Readiness Selector */}
        <div className="mt-5 pt-4 border-t border-[#670626]/15">
          <div className="text-xs font-mono font-bold uppercase text-[#A83B4D] tracking-wider mb-2.5 flex items-center justify-between">
            <span>Unit Readiness Status</span>
            {isUpdatingStatus && (
              <span className="text-[#670626] animate-pulse font-mono">Updating...</span>
            )}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {(
              [
                {
                  key: 'AVAILABLE',
                  label: 'Available',
                  activeClass: 'bg-emerald-700 text-[#F7F1EA] border-emerald-800 shadow-md',
                  dotColor: 'bg-emerald-600'
                },
                {
                  key: 'EN ROUTE',
                  label: 'En Route',
                  activeClass: 'bg-amber-600 text-[#F7F1EA] border-amber-700 shadow-md',
                  dotColor: 'bg-amber-600'
                },
                {
                  key: 'ON SCENE',
                  label: 'On Scene',
                  activeClass: 'bg-[#670626] text-[#F7F1EA] border-[#4A041A] shadow-md',
                  dotColor: 'bg-[#670626]'
                },
                {
                  key: 'RETURNING',
                  label: 'Returning',
                  activeClass: 'bg-sky-700 text-[#F7F1EA] border-sky-800 shadow-md',
                  dotColor: 'bg-sky-600'
                }
              ] as Array<{
                key: FieldStatusType;
                label: string;
                activeClass: string;
                dotColor: string;
              }>
            ).map((btn) => {
              const isSelected = fieldStatus === btn.key;
              return (
                <button
                  key={btn.key}
                  type="button"
                  onClick={() => requestStatusChange(btn.key)}
                  className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl font-mono font-extrabold text-sm tracking-wide transition-all duration-150 border active:scale-95 cursor-pointer ${
                    isSelected
                      ? btn.activeClass
                      : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:bg-[#DFC9BE]'
                  }`}
                >
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${
                      isSelected ? 'bg-[#F7F1EA]' : btn.dotColor
                    }`}
                  />
                  <span>{btn.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* RESPONDER TELEMETRY KPI CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="clay-surface p-5 bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15 rounded-2xl hover:-translate-y-0.5 transition-all duration-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono font-bold uppercase text-[#A83B4D] tracking-wider">
              Active Dispatches
            </span>
            <Activity className="w-5 h-5 text-[#670626]" />
          </div>
          <div className="flex items-baseline gap-2.5 mt-2.5">
            <span className="text-3xl font-black font-mono text-[#670626] tabular-nums">
              {activeDispatchesCount}
            </span>
            <span className="text-sm font-mono text-[#A83B4D] font-bold">Active</span>
          </div>
        </div>

        <div className="clay-surface p-5 bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15 rounded-2xl hover:-translate-y-0.5 transition-all duration-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono font-bold uppercase text-[#A83B4D] tracking-wider">
              Resolved Missions
            </span>
            <CheckCircle2 className="w-5 h-5 text-emerald-700" />
          </div>
          <div className="flex items-baseline gap-2.5 mt-2.5">
            <span className="text-3xl font-black font-mono text-emerald-800 tabular-nums">
              {resolvedCount}
            </span>
            <span className="text-sm font-mono text-[#5B2A35] font-bold">
              of {totalDispatchesCount} ({resolutionRatePercent}%)
            </span>
          </div>
        </div>

        <div className="clay-surface p-5 bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15 rounded-2xl hover:-translate-y-0.5 transition-all duration-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono font-bold uppercase text-[#A83B4D] tracking-wider">
              Priority Alerts
            </span>
            <AlertTriangle className="w-5 h-5 text-[#670626]" />
          </div>
          <div className="flex items-baseline gap-2.5 mt-2.5">
            <span className="text-3xl font-black font-mono text-[#670626] tabular-nums">
              {lifeThreatCount}
            </span>
            <span className="text-sm font-mono text-[#A83B4D] font-bold">Priority</span>
          </div>
        </div>

        <div className="clay-surface p-5 bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15 rounded-2xl hover:-translate-y-0.5 transition-all duration-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono font-bold uppercase text-[#A83B4D] tracking-wider">
              {activeUnit} Units Online
            </span>
            <Users className="w-5 h-5 text-emerald-700" />
          </div>
          <div className="flex items-baseline gap-2.5 mt-2.5">
            <span className="text-3xl font-black font-mono text-emerald-800 tabular-nums">
              {onlineUnitsCount}
            </span>
            <span className="text-sm font-mono text-[#5B2A35] font-bold">Active Duty</span>
          </div>
        </div>
      </div>

      {/* UNIT OPERATIONAL ANALYTICS (PHT UTC+8) */}
      <div className="clay-surface p-5 bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15 rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-[#670626]/15">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#670626]" />
            <h2 className="text-base sm:text-lg font-black text-[#670626] tracking-tight">
              {activeUnit} Analytics
            </h2>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-[#E9D9D0] border border-[#670626]/15 text-xs font-mono font-bold text-[#670626]">
            PHT (UTC+8)
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
          <LinearCurveyChart
            data={unitAnalytics.volumeTrend}
            title="24h Activity"
            color="#670626"
          />
          <BarGraphChart
            data={unitAnalytics.severityBreakdown}
            title="Severity"
          />
          <HeatmapChart
            matrix={unitAnalytics.heatmapMatrix}
            title="Weekly Heatmap"
          />
        </div>
      </div>

      {/* SATELLITE COMMAND RADAR HUD */}
      <div className="clay-surface bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15 rounded-2xl overflow-hidden">
        <div className="p-4 bg-[#E9D9D0] border-b border-[#670626]/15 flex flex-wrap items-center justify-between gap-3">
          <span className="flex items-center gap-2 font-mono text-sm font-bold text-[#670626]">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 animate-ping" />
            <span>Satellite Radar</span>
          </span>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <button
              type="button"
              onClick={() => setRadarSortMode('ALL')}
              className={`px-3.5 py-2 rounded-xl border transition-all cursor-pointer flex items-center gap-1.5 font-bold ${
                radarSortMode === 'ALL'
                  ? 'bg-[#670626] text-[#F7F1EA] border-[#4A041A] shadow-sm'
                  : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:bg-white'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>{agencyMeta.scopeLabel} ({scopedRadarPointers.length})</span>
            </button>

            {isRhuMedic && (
              <button
                type="button"
                onClick={() =>
                  setRadarSortMode((prev) => (prev === 'UNIT_SCOPE' ? 'ALL' : 'UNIT_SCOPE'))
                }
                className={`px-3.5 py-2 rounded-xl border transition-all cursor-pointer flex items-center gap-1.5 font-bold ${
                  radarSortMode === 'UNIT_SCOPE'
                    ? 'bg-[#670626] text-[#F7F1EA] border-[#4A041A] shadow-sm'
                    : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:bg-white'
                }`}
              >
                <agencyMeta.icon className="w-3.5 h-3.5" />
                <span>
                  Medic Only ({scopedRadarPointers.filter((p) => p.isMedicAllowed || hasRhuPointerAssignment(p)).length})
                </span>
              </button>
            )}

            <ResponderButton
              variant="primary"
              size="xs"
              onClick={handleToggleMapExpand}
              icon={<Maximize2 className="w-3.5 h-3.5" />}
            >
              {isExpandMapOpen ? 'Minimize Map' : 'Expand Map'}
            </ResponderButton>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Interactive Map Canvas */}
          <div className="lg:col-span-8 h-[440px] w-full relative border-b lg:border-b-0 lg:border-r border-[#670626]/15">
            <div className="h-full w-full relative">
              <SatelliteCommandMap
                markers={markers}
                responders={mapResponders}
                centerLat={effectiveMapCenterLat}
                centerLng={effectiveMapCenterLng}
                roleFilter={activeUnit}
                isMinimap={!isExpandMapOpen}
                selectedIncidentId={selectedPointer?.id || null}
                onCloseCallout={handleCloseMapCallout}
                onSelectIncident={handleSelectMapIncident}
                onRequestDeploy={handleMapRequestDeploy}
                onOpenClosureEvidence={handleOpenMapClosureEvidence}
                isExpanded={isExpandMapOpen}
                onToggleExpand={handleToggleMapExpand}
                className="h-full w-full"
              />

              {!isExpandMapOpen && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleMapExpand();
                  }}
                  className="absolute top-3 right-3 z-[450] px-3.5 py-2 rounded-xl bg-[#670626] hover:bg-[#4A041A] text-[#F7F1EA] border border-[#F7F1EA]/30 font-mono text-xs font-bold flex items-center gap-1.5 shadow-lg transition-all cursor-pointer"
                  title="Expand Map"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  <span>Expand</span>
                </button>
              )}

              <div className="absolute bottom-4 left-4 z-[450] pointer-events-none px-3 py-1.5 rounded-lg bg-[#F7F1EA]/95 border border-[#670626]/25 font-mono text-xs font-bold text-[#670626] shadow-md">
                {formatGpsCoord(effectiveMapCenterLat, effectiveMapCenterLng)}
              </div>
            </div>
          </div>

          {/* Interactive Tactical Radar Pointer Selector Deck */}
          <div className="lg:col-span-4 h-[440px] bg-[#E9D9D0]/70 flex flex-col">
            <div className="px-4 py-3 border-b border-[#670626]/15 flex items-center justify-between bg-[#E9D9D0]">
              <span className="font-mono text-xs font-extrabold uppercase text-[#670626] tracking-wider">
                Map Pointers ({visibleRadarPointers.length})
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {visibleRadarPointers.length === 0 ? (
                <div className="p-6 text-center font-mono text-xs text-[#5B2A35]">
                  No active pointers.
                </div>
              ) : (
                visibleRadarPointers.map((ptr) => {
                  const isNonIncident =
                    (ptr.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
                    resolvePointerCategory({
                      category: ptr.category,
                      title: ptr.title,
                      description: ptr.note,
                      pointerIconType: ptr.pointerIconType
                    }).code === 'NON_INCIDENT';
                  return (
                    <button
                      key={ptr.id}
                      type="button"
                      onClick={() => {
                        setMapCenterOverride({ lat: ptr.latitude, lng: ptr.longitude });
                        setSelectedPointer(ptr);
                      }}
                      className="w-full text-left p-3 rounded-xl border transition-all cursor-pointer flex flex-col gap-1.5 bg-[#F7F1EA] border-[#670626]/35 hover:border-[#670626] shadow-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        {isNonIncident ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-extrabold bg-slate-100 text-slate-700 border border-slate-300">
                            <User className="w-3 h-3" />
                            <span>{NON_INCIDENT_POINTER_META.shortLabel}</span>
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md text-xs font-mono font-extrabold uppercase bg-[#670626] text-[#F7F1EA]">
                            {ptr.category}
                          </span>
                        )}
                        <span className="font-mono text-xs text-[#A83B4D] font-bold">
                          {ptr.referenceCode}
                        </span>
                      </div>

                      <p className="text-sm font-bold text-[#2B010E] line-clamp-1 mt-0.5">
                        {ptr.title}
                      </p>

                      <div className="flex items-center justify-between text-xs font-mono text-[#5B2A35] mt-0.5">
                        <span className="truncate max-w-[175px]">{ptr.physicalAddress}</span>
                        <span className="text-emerald-800 font-bold">
                          {activeUnit} SCOPE
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {/* PRIORITY INCIDENT DISPATCH QUEUE */}
      <div className="clay-surface p-5 sm:p-6 bg-[#F7F1EA] text-[#2B010E] border border-[#670626]/15 rounded-2xl">
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 mb-4 pb-3.5 border-b border-[#670626]/15">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg md:text-xl font-black font-sans text-[#670626] tracking-tight flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-[#A83B4D]" />
                <span>{activeUnit} Dispatch Queue</span>
              </h2>
              <span className="px-3 py-0.5 rounded-full bg-[#670626] text-[#F7F1EA] font-mono text-xs font-bold">
                {activeDispatchesCount} Active
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search code, category, address..."
              className="w-full sm:w-60"
            />

            <Dropdown
              label="Priority"
              value={severityFilter}
              onChange={(val) => setSeverityFilter(val)}
              options={[
                { value: 'ALL', label: 'All' },
                { value: 'CRITICAL', label: 'Critical' },
                { value: 'HIGH', label: 'High' },
                { value: 'MEDIUM', label: 'Medium' },
                { value: 'LOW', label: 'Low' }
              ]}
            />

            <TableCardToggle viewMode={viewMode} onChange={setViewMode} />
          </div>
        </div>

        {paginatedItems.length === 0 ? (
          <div className="clay-well p-8 text-center bg-[#E9D9D0] rounded-xl border border-[#670626]/15 font-mono text-sm text-[#5B2A35]">
            No dispatches.
          </div>
        ) : viewMode === 'card' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {paginatedItems.map((item) => {
              const itemIp = item.submittedIpAddress || 'Unavailable';
              const statusBadge = formatQueueStatusBadge(
                item.status,
                item.allocatedUnitCode,
                item.verifiedAt,
                item.resolvedAt,
                item.closedAt,
                item.aiAutoApproved,
                item.aiVerificationStatus
              );
              const normSt = (item.status || '').trim().toLowerCase();
              const isTerminalDone =
                normSt === 'resolved' ||
                normSt === 'closed' ||
                normSt === 'completed' ||
                normSt === 'rejected' ||
                normSt === 'declined' ||
                Boolean(item.resolvedAt || item.closedAt);
              const isAwaitingVerification =
                isSubmittedStatus(item.status) &&
                !item.verifiedAt &&
                !item.allocatedUnitCode &&
                !isTerminalDone;
              const isNonIncident = isReportNonIncident(item);
              const canSubmitClosure = !isTerminalDone && !isAwaitingVerification && !isNonIncident;
              const resolvedStreet = resolveDisplayLocationLabel(
                item.locationLabel,
                item.latitude,
                item.longitude
              );

              return (
                <div
                  key={item.id}
                  onClick={() => setSelectedIncident(item)}
                  className="clay-well p-4 rounded-2xl bg-[#E9D9D0]/75 border border-[#670626]/15 hover:border-[#670626]/45 hover:-translate-y-0.5 transition-all duration-200 flex flex-col justify-between cursor-pointer group"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2.5">
                      <span className="font-mono text-sm font-bold text-[#670626] group-hover:underline">
                        {item.referenceCode}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-2.5 py-0.5 rounded-lg text-xs font-bold font-mono ${statusBadge.pillClass}`}
                        >
                          {statusBadge.label}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-lg text-xs font-black uppercase font-mono ${resolveSeverityBadgeClasses(
                            item.severity
                          )}`}
                        >
                          {normalizeIncidentSeverity(item.severity)}
                        </span>
                      </div>
                    </div>

                    <span className="inline-block px-2.5 py-0.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/15 text-xs font-mono font-semibold text-[#670626] mb-2">
                      {item.category}
                    </span>

                    <h3 className="text-base font-bold text-[#2B010E] line-clamp-1">
                      {item.title}
                    </h3>
                    <p className="text-sm text-[#5B2A35] mt-1 line-clamp-2">
                      {item.note || 'No notes.'}
                    </p>
                    {(item.claudeSituationSummary || item.claudeVisibleHazards || item.pointerIconType) && (
                      <div className="mt-2 p-2.5 rounded-xl bg-[#F7F1EA] border border-[#670626]/20 text-xs font-mono text-[#670626] flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-black uppercase">AI Scene</span>
                          {renderPointerIconPill(
                            item.pointerIconType,
                            item.category,
                            item.title,
                            item.note
                          )}
                        </div>
                        {(item.claudeVisibleHazards || item.claudeSituationSummary) && (
                          <p className="text-[#5B2A35] font-sans text-xs line-clamp-2">
                            {item.claudeVisibleHazards || item.claudeSituationSummary}
                          </p>
                        )}
                      </div>
                    )}

                    {(item.closureApprovalMode || item.closureSummary) && (
                      <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-700/25 text-xs font-mono text-emerald-950 flex flex-col gap-1">
                        {item.closureApprovalMode && (
                          <span className="font-black uppercase text-emerald-800">
                            Closure Mode: {item.closureApprovalMode}
                          </span>
                        )}
                        {item.closureSummary && (
                          <p className="font-sans text-xs text-emerald-900 line-clamp-2">
                            {item.closureSummary}
                          </p>
                        )}
                      </div>
                    )}

                    {Array.isArray(item.taggedColleagues) && item.taggedColleagues.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {item.taggedColleagues.map((col) => (
                          <span
                            key={col.userId}
                            className="px-2 py-0.5 rounded-md bg-[#F7F1EA] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626]"
                          >
                            @{col.fullName} ({col.unit})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-3.5 pt-3 border-t border-[#670626]/15 flex flex-col gap-2.5 font-mono text-xs text-[#5B2A35]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate max-w-[190px] flex items-center gap-1.5" title={resolvedStreet}>
                        <MapPin className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                        <span>{resolvedStreet}</span>
                      </span>
                      <span className="text-xs text-[#670626] font-semibold">IP: {itemIp}</span>
                    </div>
                    {item.reporterContactNumber?.trim() && (
                      <div className="flex items-center gap-1.5 text-xs text-[#670626] font-bold">
                        <Phone className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                        <span>Contact No.: {item.reporterContactNumber.trim()}</span>
                      </div>
                    )}

                    <div
                      className="flex flex-wrap items-center justify-between gap-1.5 pt-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="text-[#A83B4D] font-bold">
                        {formatRelativeTime(item.createdAt)}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {canSubmitClosure && (
                          <>
                            <ResponderButton
                              variant="primary"
                              size="xs"
                              onClick={() => openQuickEvidenceModal(item)}
                              icon={<Camera className="w-3.5 h-3.5" />}
                            >
                              Add Evidence
                            </ResponderButton>
                            <ResponderButton
                              variant="action-green"
                              size="xs"
                              onClick={() => setClosureTargetIncident(item)}
                              icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                            >
                              Close / Evidence
                            </ResponderButton>
                          </>
                        )}
                        <ResponderButton
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            handleQuickNavigate(item.latitude, item.longitude, item.id)
                          }
                          icon={<ArrowUpRight className="w-3.5 h-3.5" />}
                        >
                          GPS
                        </ResponderButton>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#670626]/15 bg-[#FAF5EE]">
            <table className="w-full text-left text-sm font-mono">
              <thead className="bg-[#E9D9D0] text-[#670626] uppercase text-xs border-b border-[#670626]/15">
                <tr>
                  <th className="p-3.5">Ref Code</th>
                  <th className="p-3.5">Priority</th>
                  <th className="p-3.5">Category</th>
                  <th className="p-3.5">Headline</th>
                  <th className="p-3.5">Plus Code &amp; GPS</th>
                  <th className="p-3.5">Status</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#670626]/10">
                {paginatedItems.map((item) => {
                  const statusBadge = formatQueueStatusBadge(
                    item.status,
                    item.allocatedUnitCode,
                    item.verifiedAt,
                    item.resolvedAt,
                    item.closedAt,
                    item.aiAutoApproved,
                    item.aiVerificationStatus
                  );
                  const normSt = (item.status || '').trim().toLowerCase();
                  const isTerminalDone =
                    normSt === 'resolved' ||
                    normSt === 'closed' ||
                    normSt === 'completed' ||
                    normSt === 'rejected' ||
                    normSt === 'declined' ||
                    Boolean(item.resolvedAt || item.closedAt);
                  const isAwaitingVerification =
                    isSubmittedStatus(item.status) &&
                    !item.verifiedAt &&
                    !item.allocatedUnitCode &&
                    !isTerminalDone;
                  const isNonIncident = isReportNonIncident(item);
                  const canSubmitClosure = !isTerminalDone && !isAwaitingVerification && !isNonIncident;
                  const resolvedStreet = resolveDisplayLocationLabel(
                    item.locationLabel,
                    item.latitude,
                    item.longitude
                  );

                  return (
                    <tr
                      key={item.id}
                      onClick={() => setSelectedIncident(item)}
                      className="hover:bg-[#E9D9D0]/55 cursor-pointer transition-colors"
                    >
                      <td className="p-3.5 text-[#670626] font-bold whitespace-nowrap">
                        {item.referenceCode}
                      </td>
                      <td className="p-3.5 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold ${resolveSeverityBadgeClasses(
                            item.severity
                          )}`}
                        >
                          {normalizeIncidentSeverity(item.severity)}
                        </span>
                      </td>
                      <td className="p-3.5 text-[#5B2A35] whitespace-nowrap text-xs">
                        {item.category}
                      </td>
                      <td className="p-3.5 text-[#2B010E] font-sans font-bold">{item.title}</td>
                      <td className="p-3.5 text-[#5B2A35] truncate max-w-[220px] text-xs" title={resolvedStreet}>
                        {resolvedStreet}
                      </td>
                      <td className="p-3.5 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold ${statusBadge.pillClass}`}
                        >
                          {statusBadge.label}
                        </span>
                      </td>
                      <td
                        className="p-3.5 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          {canSubmitClosure && (
                            <>
                              <ResponderButton
                                variant="primary"
                                size="xs"
                                onClick={() => openQuickEvidenceModal(item)}
                                icon={<Camera className="w-3.5 h-3.5" />}
                              >
                                Add Evidence
                              </ResponderButton>
                              <ResponderButton
                                variant="action-green"
                                size="xs"
                                onClick={() => setClosureTargetIncident(item)}
                              >
                                Close / Evidence
                              </ResponderButton>
                            </>
                          )}
                          <ResponderButton
                            variant="outline"
                            size="xs"
                            onClick={() =>
                              handleQuickNavigate(item.latitude, item.longitude, item.id)
                            }
                            icon={<ArrowUpRight className="w-3.5 h-3.5" />}
                          >
                            GPS
                          </ResponderButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Global Pagination Bar */}
        <div className="mt-4 pt-3.5 border-t border-[#670626]/15 flex flex-wrap items-center justify-between gap-3 text-sm font-mono text-[#5B2A35]">
          <div className="flex items-center gap-2.5">
            <span>
              <strong className="text-[#670626]">{totalItems === 0 ? 0 : startIndex + 1}</strong>
              –<strong className="text-[#670626]">{endIndex}</strong> of{' '}
              <strong className="text-[#670626]">{totalItems}</strong>
            </span>
            <Dropdown
              variant="pagination"
              value={String(pageSize)}
              onChange={(val) => setPageSize(Number(val))}
              options={pageSizeOptions.map((sz) => ({
                value: String(sz),
                label: `${sz} / page`
              }))}
            />
          </div>

          <div className="flex items-center gap-1.5">
            <ResponderButton
              variant="secondary"
              size="xs"
              disabled={!canPrevPage}
              onClick={prevPage}
              icon={<ChevronLeft className="w-3.5 h-3.5" />}
            >
              Prev
            </ResponderButton>
            <span className="px-3 py-1.5 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-bold">
              Page {currentPage} / {totalPages}
            </span>
            <ResponderButton
              variant="secondary"
              size="xs"
              disabled={!canNextPage}
              onClick={nextPage}
              icon={<ChevronRight className="w-3.5 h-3.5" />}
              iconPosition="right"
            >
              Next
            </ResponderButton>
          </div>
        </div>
      </div>

      {/* STATUS CHANGE CONFIRMATION MODAL */}
      {pendingStatusTarget !== null && (
        <ResponderModalCard
          isOpen={pendingStatusTarget !== null}
          onClose={() => setPendingStatusTarget(null)}
          title="Confirm Status Change"
          subtitle={`Switch from ${fieldStatus} to ${pendingStatusTarget}`}
          size="md"
        >
          <div className="flex flex-col gap-4 text-[#2B010E]">
            <div className="p-4 rounded-xl bg-amber-100 border border-amber-700/30 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-800 flex-shrink-0" />
              <p className="text-sm font-mono text-amber-900 font-semibold">
                Broadcasts immediately to command dispatch.
              </p>
            </div>

            <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex items-center justify-between font-mono text-sm">
              <span className="text-[#5B2A35]">New Status</span>
              <span className="px-3 py-1 rounded-lg bg-[#670626] text-[#F7F1EA] font-black">
                {pendingStatusTarget}
              </span>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#670626]/15">
              <ResponderButton
                variant="outline"
                size="sm"
                onClick={() => setPendingStatusTarget(null)}
                icon={<XCircle className="w-4 h-4" />}
              >
                Cancel
              </ResponderButton>
              <ResponderButton
                variant="action-green"
                size="sm"
                onClick={() => void confirmStatusChange()}
                icon={<CheckCircle2 className="w-4 h-4" />}
              >
                Confirm
              </ResponderButton>
            </div>
          </div>
        </ResponderModalCard>
      )}

      {/* INCIDENT DISPATCH QUEUE DETAILS MODAL */}
      {selectedIncident && (() => {
        const selectedStatusBadge = formatQueueStatusBadge(
          selectedIncident.status,
          selectedIncident.allocatedUnitCode,
          selectedIncident.verifiedAt,
          selectedIncident.resolvedAt,
          selectedIncident.closedAt,
          selectedIncident.aiAutoApproved,
          selectedIncident.aiVerificationStatus
        );
        const normSelectedSt = (selectedIncident.status || '').trim().toLowerCase();
        const isSelectedTerminal =
          normSelectedSt === 'resolved' ||
          normSelectedSt === 'closed' ||
          normSelectedSt === 'completed' ||
          normSelectedSt === 'rejected' ||
          normSelectedSt === 'declined' ||
          Boolean(selectedIncident.resolvedAt || selectedIncident.closedAt);
        const isSelectedAwaitingVerification =
          isSubmittedStatus(selectedIncident.status) &&
          !selectedIncident.verifiedAt &&
          !selectedIncident.allocatedUnitCode &&
          !isSelectedTerminal;
        const isSelectedNonIncident = isReportNonIncident(selectedIncident);
        const canSubmitSelectedClosure =
          !isSelectedTerminal && !isSelectedAwaitingVerification && !isSelectedNonIncident;
        const selectedResolvedStreet = resolveDisplayLocationLabel(
          selectedIncident.locationLabel,
          selectedIncident.latitude,
          selectedIncident.longitude
        );

        return (
        <ResponderModalCard
          isOpen={selectedIncident !== null}
          onClose={() => setSelectedIncident(null)}
          title={`Incident ${selectedIncident.referenceCode}`}
          subtitle={`${selectedIncident.category} • ${formatIsoTimestamp(selectedIncident.createdAt)}`}
          maxWidth="max-w-2xl"
        >
          <div className="flex flex-col gap-4 text-[#2B010E]">
            <div className="clay-well px-4 py-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-wrap items-center justify-between gap-2 font-mono text-sm">
              <span className="text-[#670626] font-bold flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[#A83B4D]" />
                <span>Case Status</span>
              </span>
              <span className="text-[#670626] font-black">
                {normSelectedSt === 'rejected' || normSelectedSt === 'declined'
                  ? 'Rejected'
                  : isSelectedTerminal
                  ? 'Done · Removed from map'
                  : normSelectedSt === 'inprogress' ||
                    normSelectedSt === 'in_progress' ||
                    normSelectedSt === 'working progress'
                  ? 'Working Progress'
                  : selectedStatusBadge.label}
              </span>
            </div>

            <div className="flex items-center justify-between border-b border-[#670626]/15 pb-3 gap-3">
              <div>
                <span className="text-sm font-mono text-[#A83B4D] font-bold block">
                  {selectedIncident.referenceCode}
                </span>
                <h3 className="text-xl font-black text-[#670626] mt-0.5">
                  {selectedIncident.title}
                </h3>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <span
                  className={`px-3 py-1 rounded-lg text-xs font-mono font-black uppercase ${resolveSeverityBadgeClasses(
                    selectedIncident.severity
                  )}`}
                >
                  {normalizeIncidentSeverity(selectedIncident.severity)} SEVERITY
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-lg text-xs font-mono font-bold ${selectedStatusBadge.pillClass}`}
                >
                  {selectedStatusBadge.label}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm font-mono">
              <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/10">
                <span className="text-[#A83B4D] block text-xs font-bold">CATEGORY</span>
                <span className="text-[#2B010E] font-bold">{selectedIncident.category}</span>
              </div>
              <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/10">
                <span className="text-[#A83B4D] block text-xs font-bold">CURRENT STATUS</span>
                <span className="text-[#670626] font-bold">{selectedStatusBadge.label}</span>
              </div>
              <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/10 min-w-0">
                <span className="text-[#A83B4D] block text-xs font-bold">REPORTER IP</span>
                <span className="text-[#2B010E] font-bold break-all">
                  {selectedIncident.submittedIpAddress || 'Unavailable'}
                </span>
              </div>
              <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/10 sm:col-span-3 min-w-0">
                <span className="text-[#A83B4D] block text-xs font-bold">CONTACT NUMBER (OPTIONAL)</span>
                {selectedIncident.reporterContactNumber?.trim() ? (
                  <a
                    href={`tel:${selectedIncident.reporterContactNumber.trim().replace(/\s+/g, '')}`}
                    className="inline-flex items-center gap-1.5 text-[#670626] font-bold hover:underline mt-0.5"
                  >
                    <Phone className="w-3.5 h-3.5 text-[#A83B4D]" />
                    <span>{selectedIncident.reporterContactNumber.trim()}</span>
                  </a>
                ) : (
                  <span className="text-[#5B2A35] font-semibold">Not provided</span>
                )}
              </div>
              <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/10 sm:col-span-3">
                <span className="text-[#A83B4D] block text-xs font-bold">
                  GPS &amp; Plus Code
                </span>
                <span className="text-emerald-800 font-bold">
                  {formatGpsCoord(selectedIncident.latitude, selectedIncident.longitude)}
                </span>
                <p className="text-[#2B010E] text-sm mt-0.5 font-sans font-semibold">
                  {selectedResolvedStreet}
                </p>
              </div>
            </div>

            <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/10 text-sm">
              <span className="text-[#A83B4D] block font-mono text-xs font-bold mb-1">
                Field Notes
              </span>
              <p className="text-[#2B010E] leading-relaxed">
                {selectedIncident.note || 'No notes.'}
              </p>
            </div>

            {activeUnit === 'PNP' &&
              Array.isArray(selectedIncident.policeBlotters) &&
              selectedIncident.policeBlotters.length > 0 && (
                <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 space-y-2 text-xs font-mono text-[#2B010E]">
                  <div className="flex items-center gap-1.5 font-black uppercase text-[#670626]">
                    <Shield className="w-4 h-4 text-[#A83B4D]" />
                    <span>PNP Police Blotter Records ({selectedIncident.policeBlotters.length})</span>
                  </div>
                  <div className="space-y-2">
                    {selectedIncident.policeBlotters.map((blotter) => (
                      <div
                        key={blotter.id}
                        className="p-2.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/15 space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="font-black text-[#670626]">{blotter.blotterNumber}</span>
                          {blotter.isSuspectEscaping && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-700 text-white font-black uppercase text-[10px]">
                              Suspect Escaping
                            </span>
                          )}
                        </div>
                        <div className="font-sans font-bold text-[#3B1722]">
                          {blotter.incidentClassification}
                        </div>
                        <div className="text-[#5B2A35]">
                          Suspect: <strong>{blotter.suspectName || 'Unidentified'}</strong>
                        </div>
                        <p className="font-sans text-xs text-[#2B010E] leading-relaxed">
                          {blotter.narrativeStatement}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            {(selectedIncident.closureApprovalMode || selectedIncident.closureSummary) && (
              <div className="clay-well p-3.5 rounded-xl bg-emerald-50 border border-emerald-700/25 text-xs font-mono text-emerald-950 flex flex-col gap-1.5">
                {selectedIncident.closureApprovalMode && (
                  <span className="font-black uppercase text-emerald-800">
                    Closure Approval Mode: {selectedIncident.closureApprovalMode}
                  </span>
                )}
                {selectedIncident.closureSummary && (
                  <p className="font-sans text-sm text-emerald-900">
                    {selectedIncident.closureSummary}
                  </p>
                )}
              </div>
            )}

            {Array.isArray(selectedIncident.taggedColleagues) &&
              selectedIncident.taggedColleagues.length > 0 && (
                <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2">
                  <span className="text-[#A83B4D] font-mono text-xs font-bold uppercase">
                    Tagged Unit Colleagues
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedIncident.taggedColleagues.map((col) => (
                      <span
                        key={col.userId}
                        className="px-2.5 py-1 rounded-lg bg-[#F7F1EA] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626]"
                      >
                        @{col.fullName} · {col.unit} ({col.rankOrTitle})
                      </span>
                    ))}
                  </div>
                </div>
              )}

            {(selectedIncident.claudeSituationSummary ||
              selectedIncident.claudeVisibleHazards ||
              selectedIncident.pointerIconType) && (
              <div className="clay-well p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-xs font-mono text-[#670626] flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-black uppercase text-[#670626]">
                    AI Scene
                  </span>
                  {renderPointerIconPill(
                    selectedIncident.pointerIconType,
                    selectedIncident.category,
                    selectedIncident.title,
                    selectedIncident.note
                  )}
                </div>
                {selectedIncident.claudeSituationSummary && (
                  <p className="font-sans text-[#2B010E]">
                    <strong className="font-mono text-[#A83B4D] uppercase">Situation: </strong>
                    {selectedIncident.claudeSituationSummary}
                  </p>
                )}
                {selectedIncident.claudeVisibleHazards && (
                  <p className="font-sans text-[#2B010E]">
                    <strong className="font-mono text-[#A83B4D] uppercase">Hazards: </strong>
                    {selectedIncident.claudeVisibleHazards}
                  </p>
                )}
              </div>
            )}

            <div className="rounded-xl overflow-hidden border border-[#670626]/20 bg-[#4A041A]">
              {selectedIncident.imageUrl &&
              !selectedIncident.imageUrl.toLowerCase().includes('unsplash.com') ? (
                <AuthenticatedImage
                  src={selectedIncident.imageUrl}
                  cacheKey={selectedIncident.id}
                  alt="Incident Evidence"
                  className="w-full h-48 object-cover"
                />
              ) : (
                <div className="w-full h-32 bg-[#E9D9D0] flex flex-col items-center justify-center gap-1.5 text-[#5B2A35] font-mono text-xs">
                  <ImageIcon className="w-6 h-6 text-[#A83B4D]" />
                  <span>No photo attached.</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-[#670626]/15">
              <ResponderButton
                variant="outline"
                size="sm"
                onClick={() => setSelectedIncident(null)}
              >
                Close
              </ResponderButton>

              {canSubmitSelectedClosure && (
                <>
                  <ResponderButton
                    variant="primary"
                    size="sm"
                    onClick={() => openQuickEvidenceModal(selectedIncident)}
                    icon={<Camera className="w-4 h-4" />}
                  >
                    Add Evidence
                  </ResponderButton>
                  <ResponderButton
                    variant="action-green"
                    size="sm"
                    onClick={() => setClosureTargetIncident(selectedIncident)}
                    icon={<CheckCircle2 className="w-4 h-4" />}
                  >
                    Close / Evidence
                  </ResponderButton>
                </>
              )}

              {activeUnit === 'PNP' && (
                <ResponderButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsBlotterModalOpen(true)}
                  icon={<Shield className="w-4 h-4" />}
                >
                  File Blotter
                </ResponderButton>
              )}
              <ResponderButton
                variant="outline"
                size="sm"
                onClick={() => {
                  const inc = selectedIncident;
                  setSelectedIncident(null);
                  handleQuickNavigate(inc.latitude, inc.longitude, inc.id);
                }}
              >
                Focus Map
              </ResponderButton>
              <ResponderButton
                variant="primary"
                size="sm"
                onClick={() =>
                  handleRequestDeployRedirect(
                    selectedIncident.id,
                    selectedIncident.referenceCode
                  )
                }
                icon={<Send className="w-4 h-4" />}
              >
                Request Deploy
              </ResponderButton>
            </div>
          </div>
        </ResponderModalCard>
        );
      })()}

      {/* Quick Add Evidence Modal */}
      <ResponderModalCard
        isOpen={quickEvidenceTarget !== null}
        onClose={() => setQuickEvidenceTarget(null)}
        title={
          quickEvidenceTarget
            ? `Add Scene Evidence — ${quickEvidenceTarget.referenceCode}`
            : 'Add Scene Evidence'
        }
        subtitle={quickEvidenceTarget?.title}
        size="lg"
      >
        <form onSubmit={(e) => void handleQuickEvidenceSubmit(e)} className="space-y-4 text-sm text-[#2B010E]">
          <div className="space-y-2">
            <label className="block text-xs font-mono font-bold uppercase text-[#670626]">
              Field Photo *
            </label>
            <input
              ref={quickEvidenceFileInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => void handleQuickEvidenceFileChange(e)}
              className="w-full bg-[#E9D9D0] border border-[#670626]/20 rounded-xl px-3.5 py-2.5 text-xs font-mono text-[#2B010E] file:mr-3 file:py-1 file:px-3 file:rounded-lg file:border-0 file:bg-[#670626] file:text-[#F7F1EA] file:font-bold cursor-pointer"
            />
            {isCompressingQuickEvidence && (
              <p className="text-xs font-mono text-[#A83B4D] font-bold">Compressing photo...</p>
            )}
            {quickEvidenceDataUrl && (
              <div className="rounded-xl overflow-hidden border border-[#670626]/20 bg-[#4A041A] max-h-56 flex items-center justify-center">
                <img
                  src={quickEvidenceDataUrl}
                  alt="Evidence preview"
                  className="max-h-56 object-contain"
                />
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-mono font-bold uppercase text-[#670626] mb-1.5">
              Evidence Caption (Optional)
            </label>
            <input
              type="text"
              value={quickEvidenceCaption}
              onChange={(e) => setQuickEvidenceCaption(e.target.value)}
              placeholder="e.g., On-scene status, casualty aid, road cleared..."
              className="w-full bg-[#E9D9D0] border border-[#670626]/20 rounded-xl px-3.5 py-2.5 text-[#2B010E] placeholder-[#A83B4D]/75 focus:outline-none focus:border-[#670626]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#670626]/15">
            <ResponderButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setQuickEvidenceTarget(null)}
            >
              Cancel
            </ResponderButton>
            <ResponderButton
              type="submit"
              variant="primary"
              size="sm"
              isLoading={isUploadingQuickEvidence}
              disabled={!quickEvidenceDataUrl || isCompressingQuickEvidence}
              icon={<Upload className="w-4 h-4" />}
            >
              Upload Evidence
            </ResponderButton>
          </div>
        </form>
      </ResponderModalCard>

      {/* Specialized Agency Operation Modals */}
      <ResponderClosureEvidenceModal
        isOpen={closureTargetIncident !== null}
        onClose={() => setClosureTargetIncident(null)}
        incident={closureTargetIncident}
        responderUnit={activeUnit}
        onSubmitted={(result: ClosureEvidenceSubmissionResult) => {
          const targetReport = result.report || closureTargetIncident;
          showStatusFeedback(
            result.message ||
              `Updated ${targetReport?.referenceCode || 'incident'} (${result.reportStatus})`
          );
          dispatchReportEvent({
            type: 'CLOSURE_EVIDENCE_SUBMITTED',
            id: targetReport?.id,
            reportId: targetReport?.id,
            referenceCode: targetReport?.referenceCode,
            title: targetReport?.title,
            category: targetReport?.category,
            targetUnit: activeUnit,
            status: result.reportStatus
          });
          if (selectedIncident?.id && result.report?.id === selectedIncident.id) {
            setSelectedIncident(result.report);
          }
          setClosureTargetIncident(null);
          void loadData();
        }}
      />

      {isBlotterModalOpen && (
        <PoliceBlotterModal
          isOpen={isBlotterModalOpen}
          onClose={() => setIsBlotterModalOpen(false)}
          reportId={selectedIncident?.id}
          defaultLocation={selectedIncident?.locationLabel || 'Reported Location'}
          onSuccess={(blotter) => {
            showStatusFeedback(`Police blotter ${blotter.blotterNumber} sealed`);
            void loadData();
          }}
        />
      )}
    </div>
  );
};

export default ResponderDashboard;
