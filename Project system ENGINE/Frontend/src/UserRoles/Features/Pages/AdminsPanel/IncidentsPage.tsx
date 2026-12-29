// [Layer: UserRoles/Features/Pages/AdminsPanel]
// IncidentsPage.tsx -- Dispatch Manager (FIX #17).
// Stitch Official Cherry (#670626) / Warm Ivory (#F7F1EA) / Soft Beige (#E9D9D0) / Muted Cherry (#A83B4D) Clay Design System.
// Instructor #4 & #7: Full status badges (Submitted, Pending, Verified, Dispatched, Resolved, Rejected) + Verify / Reject actions.
// Instructor #8: Wires getStandbyAutoDispatch (ClaudeAutoDispatchResponderStrategy / Haversine nearest-unit ranking)
// for Nearby Available Units sorted by distance (km) with 1-click Auto-Dispatch action.
// Strictly 100% arrow lambdas (=>), ZERO 'any', ZERO emojis.

import React, { useState, useEffect, FC, useMemo } from 'react';
import {
  CheckCircle2,
  Clock,
  UserCheck,
  ShieldAlert,
  Users,
  Shield,
  HeartPulse,
  Flame,
  Radio,
  MapPin,
  Activity,
  Camera,
  TrendingUp,
  Send,
  Check,
  X,
  Navigation,
  Zap,
  XCircle,
  User,
  ShieldCheck,
  Sliders,
  AlertTriangle,
  Phone,
  Pencil
} from 'lucide-react';
import { getAllReports, updateReportSeverity, sendNonIncidentWarning, ReportItem, DispatchedUnitSummary } from '@/Endpoints/reportsApi';
import { AuthenticatedImage } from '@/Shared';
import { DeployRespondersModal } from '@/Shared/DeployRespondersModal';
import { EditReportModal } from '@/Shared/EditReportModal';
import { IncidentPinData } from '@/Shared/SatelliteCommandMap';
import { parseUtcTimestamp } from '@/Endpoints/analyticsApi';
import {
  getDutyRoster,
  DutyUnit,
  getDispatchRequests,
  approveMedicRequestByAdmin,
  updateDispatchRequestStatus,
  DispatchRequestRecord
} from '@/Endpoints/responderOpsApi';
import { verifyReport, allocateReportUnit } from '@/Endpoints/adminGovernanceApi';
import {
  formatDateTimeWithSecondsAmPm,
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses,
  resolveIncidentInvolvedAgencies
} from '@/Shared/radarPointerCategories';
import {
  SearchBar,
  Dropdown,
  TableCardToggle,
  ViewMode,
  isIncidentAlreadyDispatched
} from '@/Shared';
import { isFieldResponderAgencyCode, isTerminalDispatchStatus } from '@/Shared/dispatchStateHelpers';
import { usePagination, useTableDraggable, useDebounce, useValueRefreshAuto } from '@/Hooks';
import {
  calculateHaversineDistanceKm,
  calculateDynamicEtaMinutes,
  KATIPUNAN_BASE_COORDS
} from '@/Libs/Map/mapAccuracy';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import { AdminButton } from './Shared/AdminButton';
import { AdminModalCard } from './Shared/AdminModalCard';
import {
  DeclineDispatchConfirmModal,
  DeclineDispatchConfirmPayload
} from '../RespondersPanel/Shared/DeclineDispatchConfirmModal';
import {
  CLAY_SURFACE,
  CLAY_WELL,
  formatIncidentStatusBadge,
  formatInvestigationStatusBadge,
  canVerifyOrReject,
  runStandbyAutoDispatch,
  type RankedAvailableUnit,
  type StandbyAutoDispatchOutput
} from './Shared/adminCommandHelpers';

export interface ExtendedReportItem extends ReportItem {
  timestamp?: string;
  location?: string;
}

export type ExtendedDutyUnit = DutyUnit;

const isResponderSubmitted = (r: { reporterRole?: string | null }): boolean =>
  (r.reporterRole || '').trim().toLowerCase() === 'responder';

const isNonIncidentReport = (r: {
  pointerIconType?: string | null;
  category?: string | null;
  aiVerificationStatus?: string | null;
}): boolean =>
  r.pointerIconType === 'non-incident' ||
  (r.category || '').replace(/[\s_-]+/g, '').toLowerCase() === 'nonincident' ||
  (r.aiVerificationStatus || '').toUpperCase() === 'AI_NON_INCIDENT_FLAGGED';

const isTerminalReport = (inc: ExtendedReportItem, statusLabel: string): boolean => {
  if (statusLabel === 'Done' || statusLabel === 'Rejected') return true;
  const st = (inc.status || '').trim().toLowerCase();
  return (
    st === 'done' ||
    st === 'closed' ||
    st === 'resolved' ||
    st === 'completed' ||
    st === 'rejected' ||
    st === 'declined' ||
    Boolean(inc.resolvedAt) ||
    Boolean(inc.closedAt)
  );
};

const AGENCY_PILL_CLASSES: Record<string, string> = {
  PNP: 'bg-blue-100 text-blue-900 border border-blue-700/30',
  RHU: 'bg-sky-100 text-sky-900 border border-sky-700/30',
  FIRE: 'bg-orange-100 text-orange-900 border border-orange-700/30',
  ALL: 'bg-[#E9D9D0] text-[#670626] border border-[#670626]/30'
};

const getAgencyVisibilityTokens = (inc: ExtendedReportItem): string[] => {
  if (isNonIncidentReport(inc)) return [];
  const agencies = resolveIncidentInvolvedAgencies({
    visibilityScope: inc.visibilityScope,
    involvedAgencies: inc.involvedAgencies,
    recommendedAgencyUnit: inc.recommendedAgencyUnit,
    category: inc.category,
    title: inc.title,
    description: inc.note,
    severity: inc.severity,
    allocatedUnitCode: inc.allocatedUnitCode
  });
  if (agencies.length === 0) return [];
  return agencies.length === 3 ? ['ALL'] : agencies;
};

const toIncidentPinData = (rep: ExtendedReportItem): IncidentPinData => {
  const lat = Number(rep.currentLatitude ?? rep.latitude ?? KATIPUNAN_BASE_COORDS.latitude);
  const lng = Number(rep.currentLongitude ?? rep.longitude ?? KATIPUNAN_BASE_COORDS.longitude);
  const resolvedPlace = resolveDisplayLocationLabel(
    rep.locationLabel || rep.location,
    lat,
    lng
  );
  const dispatchedUnits: DispatchedUnitSummary[] | undefined = rep.dispatchedUnits;

  return {
    id: rep.id,
    title: rep.title,
    type: 'incident',
    status: rep.status || 'Reported',
    place: resolvedPlace,
    locationLabel: resolvedPlace,
    lat,
    lng,
    category: rep.category,
    pointerIconType: rep.pointerIconType ?? undefined,
    severity: rep.severity,
    ipAddress: rep.submittedIpAddress || undefined,
    reporterContactNumber: rep.reporterContactNumber?.trim() || null,
    evidenceUrl: rep.hasImage ? (rep.imageUrl || `/api/reports/${rep.id}/image`) : undefined,
    verifiedAt: rep.verifiedAt,
    resolvedAt: rep.resolvedAt,
    closedAt: rep.closedAt,
    reportedAt: rep.createdAt,
    isBlurry: Boolean(rep.isBlurry),
    requiresManualVerification: rep.requiresManualVerification,
    recommendedAgency: rep.recommendedAgencyUnit ?? undefined,
    gpsAccuracyMeters: rep.gpsAccuracyMeters ?? undefined,
    description: rep.note || undefined,
    allocatedUnitId: rep.allocatedUnitId,
    allocatedUnitCode: rep.allocatedUnitCode,
    dispatchedUnits,
    visibilityScope: rep.visibilityScope,
    involvedAgencies: rep.involvedAgencies
  };
};

export const IncidentsPage: FC = () => {
  const [reports, setReports] = useState<ExtendedReportItem[]>([]);
  const [roster, setRoster] = useState<ExtendedDutyUnit[]>([]);
  const [searchRaw, setSearchRaw] = useState<string>('');
  const debouncedSearch = useDebounce(searchRaw, 250);

  // View mode & Filters
  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedSeverity, setSelectedSeverity] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortOrder, setSortOrder] = useState<string>('desc_date');

  // Nearby Available Units state (Instructor #8)
  const [focusedIncidentId, setFocusedIncidentId] = useState<string>('');
  const [autoDispatchOutput, setAutoDispatchOutput] = useState<StandbyAutoDispatchOutput | null>(null);
  const [isAutoDispatchingId, setIsAutoDispatchingId] = useState<string | null>(null);
  const [sendingWarningId, setSendingWarningId] = useState<string | null>(null);

  // Dispatch modal state
  const [activeDispatchIncident, setActiveDispatchIncident] = useState<ExtendedReportItem | null>(null);
  const [modifyDeployIncident, setModifyDeployIncident] = useState<IncidentPinData | null>(null);
  const [editingReport, setEditingReport] = useState<ReportItem | null>(null);
  const [selectedResponderId, setSelectedResponderId] = useState<string>('');
  const [responderSearch, setResponderSearch] = useState<string>('');
  const [isSubmittingDispatch, setIsSubmittingDispatch] = useState<boolean>(false);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Responder Dispatch Requests Queue state
  const [dispatchRequests, setDispatchRequests] = useState<DispatchRequestRecord[]>([]);
  const [isDispatchRequestsModalOpen, setIsDispatchRequestsModalOpen] = useState<boolean>(false);
  const [requestSearch, setRequestSearch] = useState<string>('');
  const debouncedRequestSearch = useDebounce(requestSearch, 250);
  const [requestSortOrder, setRequestSortOrder] = useState<string>('pending_first');
  const [requestStatusFilter, setRequestStatusFilter] = useState<'ALL' | 'PENDING' | 'DEPLOY'>('ALL');
  const [isProcessingRequestId, setIsProcessingRequestId] = useState<string | null>(null);
  const [declineTargetRequest, setDeclineTargetRequest] = useState<DispatchRequestRecord | null>(null);
  const [declineModalError, setDeclineModalError] = useState<string | null>(null);

  const showToast = (msg: string): void => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleReportEdited = (updated: ReportItem): void => {
    setReports((prev) =>
      prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r))
    );
    setEditingReport(null);
    showToast(`Report ${updated.referenceCode || updated.title} updated.`);
    window.dispatchEvent(
      new CustomEvent('resqtrack:report', {
        detail: {
          id: updated.id,
          reportId: updated.id,
          referenceCode: updated.referenceCode,
          title: updated.title,
          category: updated.category,
          status: updated.status
        }
      })
    );
    void loadData();
  };

  const loadData = async (): Promise<void> => {
    try {
      const [r, u, reqs] = await Promise.all([
        getAllReports().catch(() => [] as ExtendedReportItem[]),
        getDutyRoster().catch(() => [] as ExtendedDutyUnit[]),
        getDispatchRequests().catch(() => [] as DispatchRequestRecord[])
      ]);

      setReports(Array.isArray(r) ? (r as ExtendedReportItem[]) : []);
      setRoster(
        Array.isArray(u)
          ? (u as ExtendedDutyUnit[]).filter((unit) => isFieldResponderAgencyCode(unit.agency))
          : []
      );
      setDispatchRequests(Array.isArray(reqs) ? reqs : []);
    } catch (err) {
      console.error('[DispatchManager] Data sync error:', err);
    }
  };

  useEffect(() => {
    void loadData();

    const handleNotification = (e: Event) => {
      const custom = e as CustomEvent;
      if (custom.detail?.type === 'REQUEST_DISPATCH_DEPLOY' || custom.detail?.category === 'REQUEST_DISPATCH_DEPLOY') {
        void getDispatchRequests().then((res) => setDispatchRequests(res || []));
        showToast('New dispatch request.');
      }
    };
    const handleReport = () => {
      void loadData();
    };
    window.addEventListener('resqtrack:notification', handleNotification);
    window.addEventListener('resqtrack:report', handleReport);
    return () => {
      window.removeEventListener('resqtrack:notification', handleNotification);
      window.removeEventListener('resqtrack:report', handleReport);
    };
  }, []);

  useValueRefreshAuto(loadData, { intervalMs: 8000 });

  const { containerRef } = useTableDraggable<HTMLDivElement>();

  const activeIncidents = useMemo(
    () =>
      reports.filter((r) => {
        if (isNonIncidentReport(r)) return false;
        const st = (r.status || '').toLowerCase();
        return st !== 'resolved' && st !== 'closed' && st !== 'rejected';
      }),
    [reports]
  );

  const focusedIncident = useMemo(() => {
    if (focusedIncidentId) {
      const matched = activeIncidents.find((r) => r.id === focusedIncidentId);
      if (matched) return matched;
    }
    return activeIncidents[0] || reports.find((r) => !isNonIncidentReport(r)) || null;
  }, [focusedIncidentId, activeIncidents, reports]);

  // Wire getStandbyAutoDispatch for Nearby Available Units sorted by distance (km)
  useEffect(() => {
    if (!focusedIncident || roster.length === 0) {
      setAutoDispatchOutput(null);
      return;
    }
    let cancelled = false;

    const runRanking = async () => {
      const res = await runStandbyAutoDispatch(
        {
          incidentId: 0,
          targetReportId: focusedIncident.id,
          incidentLat: Number(focusedIncident.currentLatitude ?? focusedIncident.latitude ?? KATIPUNAN_BASE_COORDS.latitude),
          incidentLng: Number(focusedIncident.currentLongitude ?? focusedIncident.longitude ?? KATIPUNAN_BASE_COORDS.longitude),
          incidentType: focusedIncident.category,
          severity: focusedIncident.severity,
          requiredAgencyType: focusedIncident.recommendedAgencyUnit || undefined,
          requestedAgencies: focusedIncident.involvedAgencies,
          applyDispatch: false
        },
        roster
      );
      if (!cancelled) {
        setAutoDispatchOutput(res);
      }
    };

    void runRanking();
    return () => {
      cancelled = true;
    };
  }, [focusedIncident, roster]);

  const handleEscalateSeverity = async (incidentId: string): Promise<void> => {
    const escalationOrder: Record<string, string> = {
      Low: 'Medium',
      Medium: 'High',
      High: 'Critical',
      Critical: 'Critical'
    };

    const target = reports.find((r) => r.id === incidentId);
    if (!target) return;
    const nextSeverity = escalationOrder[normalizeIncidentSeverity(target.severity)] || 'High';

    try {
      try {
        await updateReportSeverity(incidentId, nextSeverity);
      } catch {
        await verifyReport(
          incidentId,
          target.status || 'Reported',
          `Severity escalated to ${nextSeverity} by LDRRMO Admin.`,
          nextSeverity
        );
      }
      setErrorBanner(null);
      setReports((prev) =>
        prev.map((r) => (r.id === incidentId ? { ...r, severity: nextSeverity } : r))
      );
      showToast(`Severity: ${nextSeverity} (${target.referenceCode || target.title})`);
      await loadData();
    } catch (backendErr: unknown) {
      const errMsg =
        backendErr instanceof Error ? backendErr.message : 'Failed to persist severity escalation.';
      console.warn('[DispatchManager] Failed to persist severity escalation:', backendErr);
      setErrorBanner(errMsg);
      showToast(errMsg);
    }
  };

  // Verify or Reject Incident Action -> POST /api/reports/{id}/verify (Instructor #4, #7)
  const handleVerifyIncident = async (
    incident: ExtendedReportItem,
    status: 'Verified' | 'Rejected' = 'Verified'
  ): Promise<void> => {
    const note =
      status === 'Rejected'
        ? `Rejected by LDRRMO Admin at ${new Date().toLocaleTimeString()}`
        : `Verified by LDRRMO Admin at ${new Date().toLocaleTimeString()}`;

    try {
      await verifyReport(incident.id, status, note);
      setErrorBanner(null);
      showToast(`${incident.referenceCode || incident.title}: ${status}`);
      window.dispatchEvent(
        new CustomEvent('resqtrack:report', {
          detail: {
            id: incident.id,
            reportId: incident.id,
            referenceCode: incident.referenceCode,
            title: incident.title,
            category: incident.category,
            targetUnit: incident.allocatedUnitCode || incident.recommendedAgencyUnit || undefined,
            status
          }
        })
      );
      await loadData();
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error
          ? err.message
          : `Failed to update incident "${incident.referenceCode || incident.title}" to ${status}.`;
      console.error('[DispatchManager] Verification error:', err);
      setErrorBanner(errMsg);
      showToast(errMsg);
    }
  };

  const handleSendNonIncidentWarning = async (incident: ExtendedReportItem): Promise<void> => {
    setSendingWarningId(incident.id);
    try {
      const res = await sendNonIncidentWarning({
        reportId: incident.id,
        reason: incident.claudeVisibleHazards || incident.claudeSituationSummary || undefined
      });
      setErrorBanner(null);
      window.dispatchEvent(
        new CustomEvent('resqtrack:report', {
          detail: {
            id: incident.id,
            reportId: incident.id,
            referenceCode: incident.referenceCode,
            title: incident.title
          }
        })
      );
      showToast(res?.message || `Non-incident warning sent for ${incident.referenceCode || incident.title}.`);
      await loadData();
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error
          ? err.message
          : `Failed to send non-incident warning for ${incident.referenceCode || incident.title}.`;
      console.error('[DispatchManager] Non-incident warning error:', err);
      setErrorBanner(errMsg);
      showToast(errMsg);
    } finally {
      setSendingWarningId(null);
    }
  };

  // 1-Click Standby Auto-Dispatch Action (Instructor #8)
  const handleOneClickAutoDispatch = async (
    incident: ExtendedReportItem,
    preferredUnitCode?: string
  ): Promise<boolean> => {
    if (isNonIncidentReport(incident)) {
      return false;
    }
    setIsAutoDispatchingId(incident.id);
    try {
      const dispatchBaseRequest = {
        incidentId: 0,
        targetReportId: incident.id,
        incidentLat: Number(incident.currentLatitude ?? incident.latitude ?? KATIPUNAN_BASE_COORDS.latitude),
        incidentLng: Number(incident.currentLongitude ?? incident.longitude ?? KATIPUNAN_BASE_COORDS.longitude),
        incidentType: incident.category,
        severity: incident.severity,
        requiredAgencyType: incident.recommendedAgencyUnit || undefined,
        requestedAgencies: incident.involvedAgencies
      };

      let chosen: RankedAvailableUnit | null = null;
      let dispatchedUnitsCount = 0;
      let dispatchedUnitsSummary = '';

      if (preferredUnitCode) {
        const plan = await runStandbyAutoDispatch(
          { ...dispatchBaseRequest, applyDispatch: false },
          roster
        );
        chosen =
          plan.rankedUnits.find((u) => u.unit.unitCode === preferredUnitCode) ||
          plan.selectedUnit;

        if (!chosen) {
          const noUnitMsg = 'No units in range.';
          setErrorBanner(noUnitMsg);
          showToast(noUnitMsg);
          return false;
        }

        await allocateReportUnit(incident.id, chosen.unit.id);
      } else {
        const plan = await runStandbyAutoDispatch(
          { ...dispatchBaseRequest, applyDispatch: true },
          roster
        );
        chosen = plan.selectedUnit;
        if (plan.dispatchedUnits && plan.dispatchedUnits.length > 0) {
          dispatchedUnitsCount = plan.dispatchedUnits.length;
          dispatchedUnitsSummary = plan.dispatchedUnits.map((du) => du.unitCode).join(', ');
        }

        if (!chosen) {
          const noUnitMsg =
            plan.tacticalAiReasoning || 'No units in range.';
          setErrorBanner(noUnitMsg);
          showToast(noUnitMsg);
          return false;
        }
      }

      setErrorBanner(null);
      setReports((prev) =>
        prev.map((r) =>
          r.id === incident.id
            ? {
                ...r,
                status: 'Allocated',
                allocatedUnitId: chosen.unit.id,
                allocatedUnitCode: chosen.unit.unitCode
              }
            : r
        )
      );
      window.dispatchEvent(
        new CustomEvent('resqtrack:report', {
          detail: {
            id: incident.id,
            reportId: incident.id,
            referenceCode: incident.referenceCode,
            title: incident.title,
            category: incident.category,
            targetUnit: chosen.unit.unitCode,
            status: 'Allocated'
          }
        })
      );
      showToast(
        dispatchedUnitsCount > 1 && dispatchedUnitsSummary
          ? `Dispatched ${dispatchedUnitsSummary}`
          : `Dispatched ${chosen.unit.unitCode} (${chosen.distanceKm} km, ~${chosen.etaMinutes}m)`
      );
      await loadData();
      return true;
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error
          ? err.message
          : `Failed to auto-dispatch unit to ${incident.referenceCode || incident.title}.`;
      console.error('[DispatchManager] Auto-dispatch error:', err);
      setErrorBanner(errMsg);
      showToast(errMsg);
      return false;
    } finally {
      setIsAutoDispatchingId(null);
    }
  };

  const handleConfirmDispatch = async (): Promise<void> => {
    if (!activeDispatchIncident || !selectedResponderId) return;

    const chosen = roster.find(
      (u) => u.id === selectedResponderId || u.unitCode === selectedResponderId
    );
    const unitTargetId = chosen?.id || selectedResponderId;

    setIsSubmittingDispatch(true);
    try {
      await allocateReportUnit(activeDispatchIncident.id, unitTargetId);
      setErrorBanner(null);
      showToast(`Allocated ${chosen?.unitCode || unitTargetId} to ${activeDispatchIncident.referenceCode || activeDispatchIncident.title}.`);
      window.dispatchEvent(
        new CustomEvent('resqtrack:report', {
          detail: {
            id: activeDispatchIncident.id,
            reportId: activeDispatchIncident.id,
            referenceCode: activeDispatchIncident.referenceCode,
            title: activeDispatchIncident.title,
            category: activeDispatchIncident.category,
            targetUnit: chosen?.unitCode || unitTargetId,
            status: 'Allocated'
          }
        })
      );
      setActiveDispatchIncident(null);
      setSelectedResponderId('');
      await loadData();
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to allocate unit to incident.';
      console.error('[DispatchManager] Allocation error:', err);
      setErrorBanner(errMsg);
      showToast(errMsg);
    } finally {
      setIsSubmittingDispatch(false);
    }
  };

  // Ranked units for Dispatch Modal sorted by Haversine distance (km)
  const modalRankedRoster = useMemo(() => {
    const query = responderSearch.trim().toLowerCase();
    const incLat = Number(activeDispatchIncident?.currentLatitude ?? activeDispatchIncident?.latitude ?? KATIPUNAN_BASE_COORDS.latitude);
    const incLng = Number(activeDispatchIncident?.currentLongitude ?? activeDispatchIncident?.longitude ?? KATIPUNAN_BASE_COORDS.longitude);

    return roster
      .filter((res) => {
        if (!isFieldResponderAgencyCode(res.agency) || res.status === 'OffDuty') {
          return false;
        }
        if (!query) return true;
        return (
          (res.unitName || '').toLowerCase().includes(query) ||
          (res.unitCode || '').toLowerCase().includes(query) ||
          (res.agency || '').toLowerCase().includes(query)
        );
      })
      .map((res) => {
        const dist = calculateHaversineDistanceKm(incLat, incLng, res.baseLatitude, res.baseLongitude);
        return {
          unit: res,
          distanceKm: dist,
          etaMinutes: calculateDynamicEtaMinutes(dist)
        };
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [roster, responderSearch, activeDispatchIncident]);

  const filteredReports = useMemo(() => {
    return reports
      .filter((inc) => {
        if (selectedCategory !== 'ALL' && (inc.category || '').toLowerCase() !== selectedCategory.toLowerCase()) {
          return false;
        }
        if (selectedSeverity !== 'ALL' && normalizeIncidentSeverity(inc.severity) !== selectedSeverity) {
          return false;
        }
        if (statusFilter !== 'ALL') {
          const badge = formatIncidentStatusBadge(inc.status, inc.allocatedUnitCode, inc.verifiedAt, inc.resolvedAt);
          if (badge.label.toLowerCase() !== statusFilter.toLowerCase()) {
            return false;
          }
        }
        if (!debouncedSearch) return true;
        const target = `${inc.id || ''} ${inc.referenceCode || ''} ${inc.title || ''} ${inc.note || ''} ${inc.locationLabel || ''} ${inc.location || ''} ${inc.reporterName || ''} ${inc.reporterContactNumber || ''}`.toLowerCase();
        return target.includes(debouncedSearch.toLowerCase());
      })
      .sort((a, b) => {
        const timeA = parseUtcTimestamp(a.createdAt || a.timestamp)?.getTime() ?? 0;
        const timeB = parseUtcTimestamp(b.createdAt || b.timestamp)?.getTime() ?? 0;
        if (sortOrder === 'asc_date') return timeA - timeB;
        if (sortOrder === 'asc_name') return (a.title || '').localeCompare(b.title || '');
        if (sortOrder === 'desc_name') return (b.title || '').localeCompare(a.title || '');
        return timeB - timeA;
      });
  }, [reports, selectedCategory, selectedSeverity, statusFilter, debouncedSearch, sortOrder]);

  const {
    currentPage,
    pageSize,
    totalPages,
    totalItems,
    paginatedItems,
    nextPage,
    prevPage,
    setPageSize,
    pageSizeOptions
  } = usePagination(filteredReports, { initialPageSize: 10 });

  const activeRespondersCount = useMemo(() => roster.filter((u) => u.status === 'OnDuty' || u.status === 'Standby').length, [roster]);
  const countToday = useMemo(() => {
    const now = new Date();
    const todayYear = now.getFullYear();
    const todayMonth = now.getMonth();
    const todayDate = now.getDate();
    return reports.filter((r) => {
      const parsed = parseUtcTimestamp(r.createdAt || r.timestamp);
      if (!parsed) return false;
      return (
        parsed.getFullYear() === todayYear &&
        parsed.getMonth() === todayMonth &&
        parsed.getDate() === todayDate
      );
    }).length;
  }, [reports]);
  const unassignedCount = useMemo(
    () =>
      reports.filter((r) => {
        const st = (r.status || '').toLowerCase();
        return st !== 'resolved' && st !== 'closed' && st !== 'rejected' && st !== 'responded' && !r.allocatedUnitId;
      }).length,
    [reports]
  );
  const criticalCount = useMemo(
    () => reports.filter((r) => normalizeIncidentSeverity(r.severity) === 'Critical').length,
    [reports]
  );

  const avgVelocity = useMemo(() => {
    if (reports.length === 0) return '0.0 Mins';
    const now = Date.now();
    const totalMinutes = reports.reduce((acc, r) => {
      const time = parseUtcTimestamp(r.createdAt || r.timestamp)?.getTime() ?? now;
      return acc + Math.max(0.5, (now - time) / 60000);
    }, 0);
    return `${(totalMinutes / reports.length).toFixed(1)} Mins`;
  }, [reports]);

  const overallAiAccuracy = useMemo(() => {
    if (reports.length === 0) return '0.0% Verified Geo';
    const validCount = reports.filter((r) => !r.isBlurry && r.isHardwareGeolocated).length;
    return `${((validCount / reports.length) * 100).toFixed(1)}% Clear Geo`;
  }, [reports]);

  const pendingDispatchRequestsCount = useMemo(
    () => dispatchRequests.filter((r) => r.status === 'PENDING').length,
    [dispatchRequests]
  );

  const handleApproveDispatchRequest = async (req: DispatchRequestRecord): Promise<void> => {
    try {
      setIsProcessingRequestId(req.id);
      const updated = await approveMedicRequestByAdmin(req.id);
      if (updated) {
        setErrorBanner(null);
        setDispatchRequests((prev) => prev.map((item) => (item.id === req.id ? updated : item)));
        showToast(`Approved: ${req.responderName} (${req.incidentCode})`);
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Error approving dispatch request.';
      console.error('[DispatchManager] Failed to approve request:', err);
      setErrorBanner(errMsg);
      showToast(errMsg);
    } finally {
      setIsProcessingRequestId(null);
    }
  };

  const openDeclineDispatchModal = (req: DispatchRequestRecord): void => {
    setDeclineModalError(null);
    setDeclineTargetRequest(req);
  };

  const handleConfirmDeclineDispatchRequest = async ({
    declineReason,
    isAutoDeclined
  }: DeclineDispatchConfirmPayload): Promise<void> => {
    if (!declineTargetRequest) return;
    try {
      setIsProcessingRequestId(declineTargetRequest.id);
      setDeclineModalError(null);
      const trimmedReason = declineReason.trim();
      const notes =
        trimmedReason || 'Declined by LDRRMO Command Admin — Request returned for review.';
      const updated = await updateDispatchRequestStatus(
        declineTargetRequest.id,
        'DECLINED',
        notes,
        {
          declineReason: trimmedReason,
          isAutoDeclined: Boolean(isAutoDeclined)
        }
      );
      if (updated) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('resqtrack:report', {
              detail: {
                type: 'ADMIN_DECLINED_REQUEST',
                decision: 'DECLINE',
                request: updated
              }
            })
          );
        }
        setErrorBanner(null);
        setDispatchRequests((prev) =>
          prev.map((item) => (item.id === declineTargetRequest.id ? updated : item))
        );
        showToast(`Declined: ${declineTargetRequest.responderName}`);
        setDeclineTargetRequest(null);
      } else {
        const fallbackMsg = 'Error declining dispatch request.';
        setDeclineModalError(fallbackMsg);
        setErrorBanner(fallbackMsg);
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Error declining dispatch request.';
      console.error('[DispatchManager] Failed to decline request:', err);
      setDeclineModalError(errMsg);
      setErrorBanner(errMsg);
      showToast(errMsg);
    } finally {
      setIsProcessingRequestId(null);
    }
  };

  const filteredDispatchRequests = useMemo(() => {
    let list = [...dispatchRequests];

    if (requestStatusFilter === 'PENDING') {
      list = list.filter((r) => r.status === 'PENDING');
    } else if (requestStatusFilter === 'DEPLOY') {
      list = list.filter((r) => r.status === 'DEPLOY' || r.status === 'TO BE DEPLOYED');
    }

    if (debouncedRequestSearch.trim()) {
      const q = debouncedRequestSearch.toLowerCase();
      list = list.filter(
        (r) =>
          String(r.responderName ?? '').toLowerCase().includes(q) ||
          String(r.responderId ?? '').toLowerCase().includes(q) ||
          String(r.incidentCode ?? '').toLowerCase().includes(q) ||
          String(r.incidentTitle ?? '').toLowerCase().includes(q) ||
          String(r.category ?? '').toLowerCase().includes(q) ||
          String(r.location ?? '').toLowerCase().includes(q)
      );
    }

    list.sort((a, b) => {
      if (requestSortOrder === 'az') return a.responderName.localeCompare(b.responderName);
      if (requestSortOrder === 'za') return b.responderName.localeCompare(a.responderName);
      if (requestSortOrder === 'newest') return new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime();
      if (requestSortOrder === 'oldest') return new Date(a.requestedAt).getTime() - new Date(b.requestedAt).getTime();
      if (a.status === 'PENDING' && b.status !== 'PENDING') return -1;
      if (b.status === 'PENDING' && a.status !== 'PENDING') return 1;
      return new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime();
    });

    return list;
  }, [dispatchRequests, requestStatusFilter, debouncedRequestSearch, requestSortOrder]);

  return (
    <div className="flex flex-col gap-6 w-full pb-10">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-20 right-6 z-50 p-3.5 rounded-2xl bg-[#F7F1EA] border-2 border-[#670626] text-[#670626] text-sm font-mono font-bold shadow-[0_14px_34px_rgba(74,4,26,0.35)] flex items-center gap-2">
          <Activity className="w-4 h-4 text-[#670626]" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Explicit API Error Banner */}
      {errorBanner && (
        <div
          role="alert"
          className="p-3.5 rounded-2xl bg-rose-50 border-2 border-rose-700 text-rose-900 text-sm font-mono font-bold flex items-center justify-between gap-3 shadow-sm"
        >
          <div className="flex items-center gap-2">
            <XCircle className="w-4 h-4 text-rose-700 flex-shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="p-1 rounded-lg hover:bg-rose-200/70 text-rose-900 cursor-pointer"
            aria-label="Dismiss error banner"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* FIX #17: Dispatch Manager Header (.clay-surface #F7F1EA) */}
      <div className={`${CLAY_SURFACE} p-5 flex flex-wrap items-center justify-between gap-4`}>
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#A83B4D]">
            LDRRMO Command / Dispatch Manager
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-[#670626] tracking-tight mt-0.5 flex items-center gap-2.5">
            <Radio className="w-6 h-6 text-[#A83B4D] animate-pulse" />
            Dispatch Manager
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <AdminButton
            variant={pendingDispatchRequestsCount > 0 ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setIsDispatchRequestsModalOpen(true)}
            className="text-xs sm:text-sm font-mono font-bold flex items-center gap-2"
            title="View dispatch requests"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Dispatch Requests</span>
            <span className="px-2 py-0.5 rounded-full bg-[#E9D9D0] text-[#670626] text-xs font-black">
              {pendingDispatchRequestsCount > 0 ? pendingDispatchRequestsCount : dispatchRequests.length}
            </span>
          </AdminButton>
        </div>
      </div>

      {/* 5 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-[#670626] flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Available Units</p>
            <Users className="w-4 h-4 text-[#670626]" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{activeRespondersCount} Units</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">On Duty / Standby</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-emerald-700 flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Incidents Ingested</p>
            <Activity className="w-4 h-4 text-emerald-700" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{countToday} Today</h3>
          <span className="text-xs text-emerald-800 font-mono font-bold mt-0.5">{reports.length} Total</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-amber-600 flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Unassigned Queue</p>
            <Clock className="w-4 h-4 text-amber-700" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{unassignedCount} Unallocated</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">Active Awaiting Dispatch</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-[#670626] flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Critical Priority</p>
            <ShieldAlert className="w-4 h-4 text-[#670626]" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{criticalCount} Critical</h3>
          <span className="text-xs text-[#A83B4D] font-mono font-bold mt-0.5">Immediate action</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-[#A83B4D] flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Avg Velocity</p>
            <TrendingUp className="w-4 h-4 text-[#A83B4D]" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{avgVelocity}</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">{overallAiAccuracy}</span>
        </div>
      </div>

      {/* Instructor #8: Nearby Available Units Panel (sorted by km with 1-click Auto-Dispatch) */}
      <div className={`${CLAY_SURFACE} p-5 flex flex-col gap-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#670626]/15 pb-3">
          <div>
            <h2 className="text-base font-black text-[#670626] uppercase tracking-wider flex items-center gap-2">
              <Navigation className="w-4 h-4 text-[#A83B4D]" />
              Nearby Available Units
            </h2>
            <p className="text-xs font-mono text-[#A83B4D] mt-0.5">
              {autoDispatchOutput?.providerUsed || 'AI Dispatch'} · Distance (km)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {focusedIncident && (
              <select
                id="incidents-focused-incident"
                name="focusedIncidentId"
                aria-label="Select Focused Incident"
                value={focusedIncident.id}
                onChange={(e) => setFocusedIncidentId(e.target.value)}
                className="bg-[#E9D9D0] border border-[#670626]/20 rounded-xl px-3 py-1.5 text-xs font-bold text-[#670626] focus:outline-none focus:border-[#670626] max-w-[260px]"
              >
                {(activeIncidents.length > 0 ? activeIncidents : reports.filter((r) => !isNonIncidentReport(r))).map((inc) => (
                  <option key={inc.id} value={inc.id}>
                    [{inc.severity}] {inc.referenceCode || inc.id} — {inc.title}
                  </option>
                ))}
              </select>
            )}
            {focusedIncident && (
              isNonIncidentReport(focusedIncident) ? (
                <AdminButton
                  variant="warning"
                  size="sm"
                  isLoading={sendingWarningId === focusedIncident.id}
                  onClick={() => void handleSendNonIncidentWarning(focusedIncident)}
                  icon={<AlertTriangle className="w-3.5 h-3.5" />}
                >
                  Send Warning
                </AdminButton>
              ) : isIncidentAlreadyDispatched(focusedIncident, dispatchRequests) ? (
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setModifyDeployIncident(toIncidentPinData(focusedIncident))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-[#A83B4D] hover:bg-[#670626] text-[#F7F1EA] cursor-pointer transition-colors"
                    title={`Modify deployment for ${focusedIncident.referenceCode || focusedIncident.title}`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Already Dispatched
                  </button>
                  <AdminButton
                    variant="outline"
                    size="sm"
                    onClick={() => setModifyDeployIncident(toIncidentPinData(focusedIncident))}
                    icon={<Sliders className="w-3.5 h-3.5" />}
                  >
                    Modify Deploy
                  </AdminButton>
                </div>
              ) : (
                <AdminButton
                  variant="primary"
                  size="sm"
                  isLoading={isAutoDispatchingId === focusedIncident.id}
                  onClick={() => void handleOneClickAutoDispatch(focusedIncident)}
                  icon={<Zap className="w-3.5 h-3.5" />}
                >
                  Auto-Dispatch Nearest
                </AdminButton>
              )
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {(autoDispatchOutput?.rankedUnits || []).slice(0, 4).map((item, idx) => (
            <div
              key={item.unit.id}
              className={`${CLAY_WELL} p-3.5 flex flex-col justify-between gap-2.5 ${
                idx === 0 ? 'ring-2 ring-[#670626]/40' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-xs font-mono font-black text-[#670626] block">
                    #{idx + 1} {item.unit.unitCode}
                  </span>
                  <span className="text-xs font-bold text-[#670626]/90 line-clamp-1">
                    {item.unit.unitName}
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-xs font-mono font-bold text-[#A83B4D]">
                  {item.unit.agency}
                </span>
              </div>

                <div className="flex items-center justify-between text-xs font-mono pt-2 border-t border-[#670626]/10">
                  <span className="font-black text-[#670626]">{item.distanceKm} km · ~{item.etaMinutes}m</span>
                  {focusedIncident && (
                    isNonIncidentReport(focusedIncident) ? (
                      <AdminButton
                        variant="warning"
                        size="xs"
                        isLoading={sendingWarningId === focusedIncident.id}
                        onClick={() => void handleSendNonIncidentWarning(focusedIncident)}
                        icon={<AlertTriangle className="w-3 h-3" />}
                      >
                        Send Warning
                      </AdminButton>
                    ) : isIncidentAlreadyDispatched(focusedIncident, dispatchRequests) ? (
                      <AdminButton
                        variant="outline"
                        size="xs"
                        onClick={() => setModifyDeployIncident(toIncidentPinData(focusedIncident))}
                        icon={<Sliders className="w-3 h-3" />}
                      >
                        Modify Deploy
                      </AdminButton>
                    ) : (
                      <AdminButton
                        variant={idx === 0 ? 'primary' : 'outline'}
                        size="xs"
                        isLoading={isAutoDispatchingId === focusedIncident.id}
                        onClick={() => void handleOneClickAutoDispatch(focusedIncident, item.unit.unitCode)}
                      >
                        Auto-Dispatch
                      </AdminButton>
                    )
                  )}
                </div>
              </div>
            ))}
          {(!autoDispatchOutput || autoDispatchOutput.rankedUnits.length === 0) && (
            <div className={`col-span-full ${CLAY_WELL} p-4 text-center text-xs font-mono text-[#A83B4D]`}>
              {roster.length === 0
                ? 'No units in range.'
                : 'No active incidents.'}
            </div>
          )}
        </div>
      </div>

      {/* Control Bar (.clay-surface + .clay-well) */}
      <div className={`${CLAY_SURFACE} p-4 flex flex-wrap items-center justify-between gap-4`}>
        <div className="w-full sm:w-72 md:w-80">
          <SearchBar
            value={searchRaw}
            onChange={setSearchRaw}
            placeholder="Search incidents, location, unit…"
          />
        </div>

        <div className="flex items-center gap-2">
          <TableCardToggle viewMode={viewMode} onChange={setViewMode} />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Dropdown
            value={statusFilter}
            onChange={(val) => setStatusFilter(val as string)}
            options={[
              { value: 'ALL', label: 'All Statuses' },
              { value: 'Submitted', label: 'Submitted' },
              { value: 'Verified', label: 'Verified' },
              { value: 'Working Progress', label: 'Working Progress' },
              { value: 'Dispatched', label: 'Dispatched' },
              { value: 'Done', label: 'Done' },
              { value: 'Rejected', label: 'Rejected' }
            ]}
            className="min-w-[140px]"
          />

          <Dropdown
            value={selectedCategory}
            onChange={(val) => setSelectedCategory(val as string)}
            options={[
              { value: 'ALL', label: 'All Categories' },
              { value: 'VehicularAccident', label: 'Vehicular Accident' },
              { value: 'MedicalEmergency', label: 'Medical Emergency' },
              { value: 'StructuralFire', label: 'Structural Fire' },
              { value: 'CrimeOrSecurity', label: 'Crime / Security' }
            ]}
            className="min-w-[140px]"
          />

          <Dropdown
            value={selectedSeverity}
            onChange={(val) => setSelectedSeverity(val as string)}
            options={[
              { value: 'ALL', label: 'All Severities' },
              { value: 'Critical', label: 'Critical Incidents' },
              { value: 'High', label: 'High Priority' },
              { value: 'Medium', label: 'Medium Tier' },
              { value: 'Low', label: 'Low Severity' }
            ]}
            className="min-w-[130px]"
          />

          <Dropdown
            value={sortOrder}
            onChange={(val) => setSortOrder(val as string)}
            options={[
              { value: 'desc_date', label: 'Newest First' },
              { value: 'asc_date', label: 'Oldest First' },
              { value: 'asc_name', label: 'Title (A-Z)' },
              { value: 'desc_name', label: 'Title (Z-A)' }
            ]}
            className="min-w-[130px]"
          />
        </div>
      </div>

      {/* Table or Card Grid View */}
      {viewMode === 'table' ? (
        <div className={`${CLAY_SURFACE} p-4 overflow-hidden`}>
          <div ref={containerRef} className={`${CLAY_WELL} overflow-x-auto w-full select-none cursor-grab`}>
            <table className="w-full text-left text-sm text-[#670626] min-w-[1120px]">
              <thead className="bg-[#670626]/10 font-mono text-xs uppercase tracking-wider text-[#670626] border-b border-[#670626]/15">
                <tr>
                  <th className="py-3.5 px-4">Media</th>
                  <th className="py-3.5 px-4">ID & Title</th>
                  <th className="py-3.5 px-4">Category & Triage</th>
                  <th className="py-3.5 px-4">Device & Location</th>
                  <th className="py-3.5 px-4">Severity</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#670626]/10">
                {paginatedItems.map((inc, i) => {
                  const mediaSrc = inc.imageUrl || (inc.hasImage ? `/api/reports/${inc.id}/image` : undefined);
                  const statusBadge = formatIncidentStatusBadge(
                    inc.status,
                    inc.allocatedUnitCode,
                    inc.verifiedAt,
                    inc.resolvedAt,
                    inc.closedAt
                  );
                  const investigationBadge = formatInvestigationStatusBadge(inc.investigationStatus);
                  const canTriageVerify = canVerifyOrReject(inc);
                  const isClosedOrRejected = statusBadge.label === 'Done' || statusBadge.label === 'Rejected';
                  const isTerminal = isTerminalReport(inc, statusBadge.label);
                  const isAlreadyDispatched = isIncidentAlreadyDispatched(inc, dispatchRequests);
                  const isNonIncident = isNonIncidentReport(inc);
                  const agencyTokens = getAgencyVisibilityTokens(inc);
                  const isResponder = isResponderSubmitted(inc);
                  const activeDispatchedUnits = (inc.dispatchedUnits || []).filter(
                    (u) => !isTerminalDispatchStatus(u.dispatchStatus)
                  );

                  return (
                    <tr key={inc.id || i} className="hover:bg-[#F7F1EA]/70 transition-colors">
                      <td className="py-3.5 px-4 w-20">
                        <div className="w-14 h-11 rounded-lg bg-[#F7F1EA] border border-[#670626]/20 overflow-hidden relative flex items-center justify-center">
                          {mediaSrc ? (
                            <AuthenticatedImage
                              src={mediaSrc}
                              cacheKey={inc.id}
                              alt="Incident capture"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="flex flex-col items-center justify-center text-[#A83B4D] font-mono text-xs">
                              <Camera className="w-4 h-4 mb-0.5" />
                              <span>LIVE</span>
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-xs text-[#A83B4D] font-bold">
                            {inc.referenceCode || inc.id || `INC-${2026}-${i + 101}`}
                          </span>
                          {isNonIncident && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-mono font-bold">
                              <User className="w-3 h-3" />
                              Non-Incident
                            </span>
                          )}
                          {agencyTokens.map((tok) => (
                            <span
                              key={tok}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                                AGENCY_PILL_CLASSES[tok] || AGENCY_PILL_CLASSES.ALL
                              }`}
                            >
                              {tok}
                            </span>
                          ))}
                          {(inc.editCount ?? 0) > 0 && (
                            <span
                              title={
                                inc.lastEditedAtUtc
                                  ? `Last edited ${formatDateTimeWithSecondsAmPm(inc.lastEditedAtUtc)}`
                                  : 'Report edited'
                              }
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/25 text-[#670626] text-[10px] font-mono font-bold"
                            >
                              <Pencil className="w-2.5 h-2.5 text-[#A83B4D]" />
                              Edited ({inc.editCount})
                            </span>
                          )}
                        </div>
                        <span className="font-bold text-[#670626] text-sm truncate max-w-[210px] block mt-0.5">
                          {inc.title || 'Emergency Telemetry'}
                        </span>
                        {(inc.claudeVisibleHazards || inc.claudeSituationSummary) && (
                          <div className="mt-1 px-2 py-1 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 text-[11px] font-mono text-[#670626] max-w-[230px]">
                            <span className="font-black block truncate">
                              AI Vision
                              {inc.pointerIconType && !isNonIncident ? ` · [${inc.pointerIconType}]` : ''}
                            </span>
                            <span className="text-[#A83B4D] block truncate">
                              {inc.claudeVisibleHazards || inc.claudeSituationSummary}
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1">
                          {isNonIncident ? (
                            <span className="inline-flex items-center gap-1 self-start px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 font-mono text-xs font-bold">
                              <User className="w-3 h-3" />
                              Non-Incident
                            </span>
                          ) : (
                            <span className="font-mono text-xs text-[#670626] font-bold">
                              {inc.category || 'MedicalEmergency'}
                            </span>
                          )}
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-mono px-2 py-0.5 rounded font-bold bg-[#F7F1EA] text-[#670626] border border-[#670626]/20">
                              {inc.isHardwareGeolocated ? 'Hardware GPS' : 'Sector GPS'}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-0.5">
                          <span className="font-mono text-xs text-[#A83B4D]">
                            IP: {inc.submittedIpAddress || 'Unavailable'}
                          </span>
                          {inc.reporterContactNumber?.trim() && (
                            <span className="font-mono text-xs text-[#670626] font-bold flex items-center gap-1">
                              <Phone className="w-3 h-3 text-[#A83B4D] flex-shrink-0" />
                              Contact: {inc.reporterContactNumber.trim()}
                            </span>
                          )}
                          <span className="text-xs text-[#670626] truncate max-w-[210px] flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                            {resolveDisplayLocationLabel(
                              inc.locationLabel || inc.location,
                              Number(inc.currentLatitude ?? inc.latitude),
                              Number(inc.currentLongitude ?? inc.longitude)
                            )}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`inline-block px-2.5 py-1 rounded-md font-mono text-xs font-bold uppercase ${resolveSeverityBadgeClasses(
                              inc.severity
                            )}`}
                          >
                            {normalizeIncidentSeverity(inc.severity)}
                          </span>
                          {!isTerminal && normalizeIncidentSeverity(inc.severity) !== 'Critical' && (
                            <button
                              type="button"
                              onClick={() => void handleEscalateSeverity(inc.id)}
                              className="text-[#A83B4D] hover:text-[#670626] p-1 rounded transition-colors cursor-pointer"
                              title="Escalate Severity Tier"
                            >
                              <ShieldAlert className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-col items-start gap-1.5">
                          <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-mono text-xs font-bold ${statusBadge.pillClass}`}>
                            {statusBadge.label === 'Verified' || statusBadge.label === 'Done' ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : (
                              <Clock className="w-3.5 h-3.5" />
                            )}
                            {statusBadge.label}
                          </span>
                          {investigationBadge.label !== 'Unspecified' && (
                            <span
                              title={`${investigationBadge.group}: ${investigationBadge.label}`}
                              className={`inline-flex items-center px-2 py-0.5 rounded-md font-mono text-[11px] font-bold ${investigationBadge.pillClass}`}
                            >
                              {investigationBadge.shortLabel}
                            </span>
                          )}
                          {activeDispatchedUnits.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1">
                              {activeDispatchedUnits.map((u) => (
                                <span
                                  key={u.unitId || u.unitCode}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[10px] font-mono font-bold text-[#670626]"
                                >
                                  {u.unitCode}
                                  {u.requestedResponderCount && u.requestedResponderCount > 0
                                    ? ` (${u.requestedResponderCount} resp.)`
                                    : null}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {canTriageVerify && isResponder && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/25">
                              <ShieldCheck className="w-3 h-3" />
                              Admin Manual Approval
                            </span>
                          )}
                          {canTriageVerify && (
                            <>
                              {!isNonIncident && (
                                <AdminButton
                                  variant="success"
                                  size="xs"
                                  onClick={() => void handleVerifyIncident(inc, 'Verified')}
                                  className="text-xs font-mono font-bold"
                                  icon={<UserCheck className="w-3.5 h-3.5" />}
                                >
                                  Verify
                                </AdminButton>
                              )}
                              <AdminButton
                                variant="danger"
                                size="xs"
                                onClick={() => void handleVerifyIncident(inc, 'Rejected')}
                                className="text-xs font-mono font-bold"
                                icon={<XCircle className="w-3.5 h-3.5" />}
                              >
                                Reject
                              </AdminButton>
                            </>
                          )}
                          {isNonIncident ? (
                            <AdminButton
                              variant="warning"
                              size="xs"
                              isLoading={sendingWarningId === inc.id}
                              onClick={() => void handleSendNonIncidentWarning(inc)}
                              className="text-xs font-mono font-bold"
                              icon={<AlertTriangle className="w-3.5 h-3.5" />}
                            >
                              Send Warning
                            </AdminButton>
                          ) : !isClosedOrRejected && (
                            isAlreadyDispatched ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setModifyDeployIncident(toIncidentPinData(inc))}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-bold bg-[#A83B4D] hover:bg-[#670626] text-[#F7F1EA] cursor-pointer transition-colors"
                                  title={`Modify deployment for ${inc.referenceCode || inc.title}`}
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Already Dispatched
                                </button>
                                <AdminButton
                                  variant="outline"
                                  size="xs"
                                  onClick={() => setModifyDeployIncident(toIncidentPinData(inc))}
                                  className="text-xs font-mono font-bold"
                                  icon={<Sliders className="w-3.5 h-3.5" />}
                                >
                                  Modify Deploy
                                </AdminButton>
                              </>
                            ) : (
                              <>
                                <AdminButton
                                  variant="outline"
                                  size="xs"
                                  isLoading={isAutoDispatchingId === inc.id}
                                  onClick={() => void handleOneClickAutoDispatch(inc)}
                                  className="text-xs font-mono font-bold"
                                  icon={<Zap className="w-3.5 h-3.5" />}
                                  title="1-Click Standby AI Auto-Dispatch"
                                >
                                  Auto
                                </AdminButton>
                                <AdminButton
                                  variant="primary"
                                  size="xs"
                                  onClick={() => {
                                    setActiveDispatchIncident(inc);
                                    setSelectedResponderId('');
                                  }}
                                  className="text-xs font-mono font-bold"
                                  icon={<Send className="w-3.5 h-3.5" />}
                                >
                                  Dispatch
                                </AdminButton>
                              </>
                            )
                          )}
                          {!isTerminal && (
                            <AdminButton
                              variant="outline"
                              size="xs"
                              onClick={() => setEditingReport(inc)}
                              className="text-xs font-mono font-bold"
                              icon={<Pencil className="w-3.5 h-3.5" />}
                            >
                              Edit
                            </AdminButton>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {paginatedItems.length === 0 && (
                  <tr>
                    <td colSpan={7} className="text-center py-8 text-sm text-[#A83B4D] font-mono">
                      No active incidents.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {paginatedItems.map((inc, i) => {
            const mediaSrc = inc.imageUrl || (inc.hasImage ? `/api/reports/${inc.id}/image` : undefined);
            const statusBadge = formatIncidentStatusBadge(
              inc.status,
              inc.allocatedUnitCode,
              inc.verifiedAt,
              inc.resolvedAt,
              inc.closedAt
            );
            const investigationBadge = formatInvestigationStatusBadge(inc.investigationStatus);
            const canTriageVerify = canVerifyOrReject(inc);
            const isClosedOrRejected = statusBadge.label === 'Done' || statusBadge.label === 'Rejected';
            const isTerminal = isTerminalReport(inc, statusBadge.label);
            const isAlreadyDispatched = isIncidentAlreadyDispatched(inc, dispatchRequests);
            const isNonIncident = isNonIncidentReport(inc);
            const agencyTokens = getAgencyVisibilityTokens(inc);
            const isResponder = isResponderSubmitted(inc);
            const activeDispatchedUnits = (inc.dispatchedUnits || []).filter(
              (u) => !isTerminalDispatchStatus(u.dispatchStatus)
            );

            return (
              <div
                key={inc.id || i}
                className={`tactical-card ${CLAY_SURFACE} p-5 flex flex-col justify-between gap-3.5 hover:border-[#670626]/40 transition-all`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-mono font-bold text-[#A83B4D]">
                        {inc.referenceCode || inc.id || `INC-${2026}-${i + 101}`}
                      </span>
                      {agencyTokens.map((tok) => (
                        <span
                          key={tok}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                            AGENCY_PILL_CLASSES[tok] || AGENCY_PILL_CLASSES.ALL
                          }`}
                        >
                          {tok}
                        </span>
                      ))}
                      {(inc.editCount ?? 0) > 0 && (
                        <span
                          title={
                            inc.lastEditedAtUtc
                              ? `Last edited ${formatDateTimeWithSecondsAmPm(inc.lastEditedAtUtc)}`
                              : 'Report edited'
                          }
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/25 text-[#670626] text-[10px] font-mono font-bold"
                        >
                          <Pencil className="w-2.5 h-2.5 text-[#A83B4D]" />
                          Edited ({inc.editCount})
                        </span>
                      )}
                    </div>
                    <h3 className="font-bold text-[#670626] text-base mt-0.5">{inc.title || 'Incident Event'}</h3>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-2.5 py-0.5 rounded-md font-mono text-xs font-bold uppercase ${resolveSeverityBadgeClasses(
                        inc.severity
                      )}`}
                    >
                      {normalizeIncidentSeverity(inc.severity)}
                    </span>
                    {!isTerminal && normalizeIncidentSeverity(inc.severity) !== 'Critical' && (
                      <button
                        type="button"
                        onClick={() => void handleEscalateSeverity(inc.id)}
                        className="text-[#A83B4D] hover:text-[#670626] cursor-pointer"
                        title="Escalate Severity"
                      >
                        <ShieldAlert className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className={`${CLAY_WELL} p-3 flex items-center gap-3`}>
                  <div className="w-16 h-12 rounded-lg bg-[#F7F1EA] border border-[#670626]/20 flex items-center justify-center font-mono text-xs text-[#A83B4D] overflow-hidden flex-shrink-0">
                    {mediaSrc ? (
                      <AuthenticatedImage src={mediaSrc} cacheKey={inc.id} alt="Capture" className="w-full h-full object-cover" />
                    ) : (
                      <div className="flex flex-col items-center justify-center text-xs">
                        <Camera className="w-4 h-4 mb-0.5" />
                        <span>LIVE</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col text-sm text-[#670626] space-y-0.5 min-w-0">
                    {isNonIncident ? (
                      <span className="inline-flex items-center gap-1 self-start px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 font-mono text-xs font-bold">
                        <User className="w-3 h-3" />
                        Non-Incident
                      </span>
                    ) : (
                      <span className="font-bold">{inc.category || 'MedicalEmergency'}</span>
                    )}
                    <span className="text-xs text-[#A83B4D] truncate flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                      {resolveDisplayLocationLabel(
                        inc.locationLabel || inc.location,
                        Number(inc.currentLatitude ?? inc.latitude),
                        Number(inc.currentLongitude ?? inc.longitude)
                      )}
                    </span>
                    <div className="flex items-center gap-2 text-xs font-mono text-[#670626]/80">
                      <span>IP: {inc.submittedIpAddress || 'Unavailable'}</span>
                    </div>
                    {inc.reporterContactNumber?.trim() && (
                      <div className="flex items-center gap-1 text-xs font-mono font-bold text-[#670626] truncate">
                        <Phone className="w-3 h-3 text-[#A83B4D] flex-shrink-0" />
                        <span>Contact: {inc.reporterContactNumber.trim()}</span>
                      </div>
                    )}
                  </div>
                </div>

                {(inc.claudeVisibleHazards || inc.claudeSituationSummary) && (
                  <div className={`${CLAY_WELL} p-2.5 text-xs font-mono text-[#670626] flex flex-col gap-1`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black">AI Vision</span>
                      {isNonIncident ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 font-bold">
                          <User className="w-3 h-3" />
                          Non-Incident
                        </span>
                      ) : (
                        inc.pointerIconType && (
                          <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold uppercase">
                            {inc.pointerIconType}
                          </span>
                        )
                      )}
                    </div>
                    <p className="text-[#A83B4D] font-sans text-xs line-clamp-2">
                      {inc.claudeVisibleHazards || inc.claudeSituationSummary}
                    </p>
                  </div>
                )}

                <div className="pt-3 border-t border-[#670626]/15 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={`text-xs font-mono font-bold px-2.5 py-0.5 rounded-md ${statusBadge.pillClass}`}>
                      {statusBadge.label}
                    </span>
                    {investigationBadge.label !== 'Unspecified' && (
                      <span
                        title={`${investigationBadge.group}: ${investigationBadge.label}`}
                        className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-md ${investigationBadge.pillClass}`}
                      >
                        {investigationBadge.shortLabel}
                      </span>
                    )}
                    {activeDispatchedUnits.map((u) => (
                      <span
                        key={u.unitId || u.unitCode}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#E9D9D0] border border-[#670626]/20 text-[11px] font-mono font-bold text-[#670626]"
                      >
                        {u.unitCode}
                        {u.requestedResponderCount && u.requestedResponderCount > 0
                          ? ` (${u.requestedResponderCount} resp.)`
                          : null}
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {canTriageVerify && isResponder && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/25">
                        <ShieldCheck className="w-3 h-3" />
                        Admin Manual Approval
                      </span>
                    )}
                    {canTriageVerify && (
                      <>
                        {!isNonIncident && (
                          <AdminButton
                            variant="success"
                            size="xs"
                            onClick={() => void handleVerifyIncident(inc, 'Verified')}
                          >
                            Verify
                          </AdminButton>
                        )}
                        <AdminButton
                          variant="danger"
                          size="xs"
                          onClick={() => void handleVerifyIncident(inc, 'Rejected')}
                        >
                          Reject
                        </AdminButton>
                      </>
                    )}
                    {isNonIncident ? (
                      <AdminButton
                        variant="warning"
                        size="xs"
                        isLoading={sendingWarningId === inc.id}
                        onClick={() => void handleSendNonIncidentWarning(inc)}
                        icon={<AlertTriangle className="w-3 h-3" />}
                      >
                        Send Warning
                      </AdminButton>
                    ) : !isClosedOrRejected && (
                      isAlreadyDispatched ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setModifyDeployIncident(toIncidentPinData(inc))}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-bold bg-[#A83B4D] hover:bg-[#670626] text-[#F7F1EA] cursor-pointer transition-colors"
                            title={`Modify deployment for ${inc.referenceCode || inc.title}`}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            Already Dispatched
                          </button>
                          <AdminButton
                            variant="outline"
                            size="xs"
                            onClick={() => setModifyDeployIncident(toIncidentPinData(inc))}
                            className="text-xs font-mono font-bold"
                            icon={<Sliders className="w-3 h-3" />}
                          >
                            Modify Deploy
                          </AdminButton>
                        </>
                      ) : (
                        <>
                          <AdminButton
                            variant="outline"
                            size="xs"
                            isLoading={isAutoDispatchingId === inc.id}
                            onClick={() => void handleOneClickAutoDispatch(inc)}
                            icon={<Zap className="w-3 h-3" />}
                          >
                            Auto
                          </AdminButton>
                          <AdminButton
                            variant="primary"
                            size="xs"
                            onClick={() => {
                              setActiveDispatchIncident(inc);
                              setSelectedResponderId('');
                            }}
                            icon={<Send className="w-3 h-3" />}
                          >
                            Dispatch
                          </AdminButton>
                        </>
                      )
                    )}
                    {!isTerminal && (
                      <AdminButton
                        variant="outline"
                        size="xs"
                        onClick={() => setEditingReport(inc)}
                        className="text-xs font-mono font-bold"
                        icon={<Pencil className="w-3 h-3" />}
                      >
                        Edit
                      </AdminButton>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination Footer */}
      <div className={`${CLAY_SURFACE} p-4 flex flex-wrap items-center justify-between gap-3 text-sm font-mono text-[#670626]`}>
        <div className="flex items-center gap-2">
          <span>Show</span>
          <select
            id="incidents-page-size"
            name="pageSize"
            aria-label="Incidents per page"
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
            className="bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-bold text-sm rounded-lg px-2.5 py-1"
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
          <span>per page (Total: {totalItems} incidents)</span>
        </div>

        <div className="flex items-center gap-2">
          <AdminButton
            variant="outline"
            size="sm"
            onClick={prevPage}
            disabled={currentPage <= 1}
            className="px-3 py-1.5 text-xs"
          >
            PREV
          </AdminButton>
          <span className="px-2 font-black text-[#670626]">
            Page {currentPage} of {totalPages}
          </span>
          <AdminButton
            variant="outline"
            size="sm"
            onClick={nextPage}
            disabled={currentPage >= totalPages}
            className="px-3 py-1.5 text-xs"
          >
            NEXT
          </AdminButton>
        </div>
      </div>

      {/* Responder Dispatch Modal Card (Warm Ivory #F7F1EA) */}
      {activeDispatchIncident && (
        <AdminModalCard
          isOpen={!!activeDispatchIncident}
          onClose={() => setActiveDispatchIncident(null)}
          title="Dispatch Responders"
          subtitle={`${activeDispatchIncident.title || 'Incident'} · Nearest first (km)`}
          className="max-w-2xl"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex-1 min-w-[200px]">
                <SearchBar
                  value={responderSearch}
                  onChange={setResponderSearch}
                  placeholder="Search responder unit, badge, or agency…"
                />
              </div>
              <AdminButton
                variant="primary"
                size="sm"
                isLoading={isAutoDispatchingId === activeDispatchIncident.id}
                onClick={() => {
                  void handleOneClickAutoDispatch(activeDispatchIncident).then((ok) => {
                    if (ok) {
                      setActiveDispatchIncident(null);
                    }
                  });
                }}
                icon={<Zap className="w-3.5 h-3.5" />}
              >
                Auto-Dispatch Nearest
              </AdminButton>
            </div>

            <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
              {modalRankedRoster.map(({ unit: res, distanceKm, etaMinutes }) => {
                const unitIdentifier = res.id || res.unitCode || '';
                const isSelected = selectedResponderId === unitIdentifier;

                return (
                  <div
                    key={unitIdentifier}
                    onClick={() => setSelectedResponderId(unitIdentifier)}
                    className={`p-3.5 rounded-xl border cursor-pointer transition-all flex items-center justify-between ${
                      isSelected
                        ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] shadow-md'
                        : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:bg-[#E9D9D0]/80'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-9 h-9 rounded-full border flex items-center justify-center font-bold text-xs ${
                          isSelected
                            ? 'bg-[#F7F1EA] text-[#670626] border-[#F7F1EA]'
                            : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20'
                        }`}
                      >
                        {res.agency === 'RHU' ? (
                          <HeartPulse className="w-4 h-4" />
                        ) : res.agency === 'FIRE' || res.agency === 'BFP' ? (
                          <Flame className="w-4 h-4" />
                        ) : (
                          <Shield className="w-4 h-4" />
                        )}
                      </div>
                      <div>
                        <h4 className="font-bold text-sm">{res.unitName || 'Emergency Unit'}</h4>
                        <span className={`text-xs font-mono ${isSelected ? 'text-[#E9D9D0]' : 'text-[#A83B4D]'}`}>
                          {res.agency} · Code: {res.unitCode || 'UNIT'} · {distanceKm} km (~{etaMinutes}m ETA)
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-xs font-mono font-bold px-2.5 py-0.5 rounded ${
                          isSelected
                            ? 'bg-[#F7F1EA] text-[#670626]'
                            : 'bg-[#F7F1EA] text-[#670626] border border-[#670626]/15'
                        }`}
                      >
                        {res.status || 'Standby'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#670626]/15">
              <AdminButton variant="outline" size="sm" onClick={() => setActiveDispatchIncident(null)}>
                CANCEL
              </AdminButton>
              <AdminButton
                variant="primary"
                size="sm"
                onClick={() => void handleConfirmDispatch()}
                disabled={!selectedResponderId || isSubmittingDispatch}
                className="flex items-center gap-1.5 font-mono font-bold"
              >
                <Send className="w-3.5 h-3.5" />
                {isSubmittingDispatch ? 'ALLOCATING...' : 'CONFIRM DISPATCH'}
              </AdminButton>
            </div>
          </div>
        </AdminModalCard>
      )}

      {/* Responder Dispatch Requests Queue Modal */}
      {isDispatchRequestsModalOpen && (
        <AdminModalCard
          isOpen={isDispatchRequestsModalOpen}
          onClose={() => setIsDispatchRequestsModalOpen(false)}
          title={`Dispatch Requests (${pendingDispatchRequestsCount})`}
          className="max-w-4xl max-h-[90vh] overflow-y-auto"
        >
          <div className="space-y-4 text-sm text-[#670626]">
            <div className={`${CLAY_WELL} flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5`}>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRequestStatusFilter('ALL')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold transition-all cursor-pointer ${
                    requestStatusFilter === 'ALL'
                      ? 'bg-[#670626] text-[#F7F1EA]'
                      : 'bg-[#F7F1EA] text-[#670626] border border-[#670626]/20'
                  }`}
                >
                  ALL ({dispatchRequests.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRequestStatusFilter('PENDING')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold transition-all cursor-pointer ${
                    requestStatusFilter === 'PENDING'
                      ? 'bg-[#A83B4D] text-[#F7F1EA]'
                      : 'bg-[#F7F1EA] text-[#670626] border border-[#670626]/20'
                  }`}
                >
                  PENDING ({pendingDispatchRequestsCount})
                </button>
                <button
                  type="button"
                  onClick={() => setRequestStatusFilter('DEPLOY')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold transition-all cursor-pointer ${
                    requestStatusFilter === 'DEPLOY'
                      ? 'bg-emerald-700 text-[#F7F1EA]'
                      : 'bg-[#F7F1EA] text-[#670626] border border-[#670626]/20'
                  }`}
                >
                  DEPLOYED ({dispatchRequests.filter((r) => r.status === 'DEPLOY' || r.status === 'TO BE DEPLOYED').length})
                </button>
              </div>

              <div className="flex items-center gap-2">
                <SearchBar
                  value={requestSearch}
                  onChange={setRequestSearch}
                  placeholder="Search responder, unit, incident..."
                  className="w-full sm:w-60"
                />
                <Dropdown
                  value={requestSortOrder}
                  onChange={(v) => setRequestSortOrder(v as string)}
                  options={[
                    { value: 'pending_first', label: 'Pending Requests First' },
                    { value: 'az', label: 'Alphabetical: A to Z' },
                    { value: 'za', label: 'Alphabetical: Z to A' },
                    { value: 'newest', label: 'Timestamp: Newest First' },
                    { value: 'oldest', label: 'Timestamp: Oldest First' }
                  ]}
                  className="min-w-[170px]"
                />
              </div>
            </div>

            {filteredDispatchRequests.length === 0 ? (
              <div className={`${CLAY_WELL} p-8 text-center text-[#A83B4D] font-mono text-sm`}>
                No matching dispatch requests.
              </div>
            ) : (
              <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
                {filteredDispatchRequests.map((req) => {
                  const isProcessing = isProcessingRequestId === req.id;
                  const isPending = req.status === 'PENDING';

                  return (
                    <div
                      key={req.id}
                      className={`${CLAY_WELL} p-4 space-y-3`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="w-9 h-9 rounded-full bg-[#F7F1EA] border border-[#670626]/20 flex items-center justify-center font-bold text-xs text-[#670626]">
                            <Send className="w-4 h-4" />
                          </span>
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="font-bold text-[#670626] text-sm">{req.responderName}</h4>
                              <span className="px-2 py-0.5 rounded text-xs font-mono font-bold bg-[#F7F1EA] text-[#670626] border border-[#670626]/20">
                                {req.responderId}
                              </span>
                            </div>
                            <p className="text-xs font-mono text-[#A83B4D] mt-0.5">
                              Requested: <span className="font-bold text-[#670626]">{formatDateTimeWithSecondsAmPm(req.requestedAt)}</span>
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="px-2.5 py-0.5 rounded text-xs font-mono font-bold bg-[#670626] text-[#F7F1EA]">
                            {req.status}
                          </span>
                          <span className="text-xs font-mono text-[#A83B4D] uppercase">
                            {req.direction === 'MEDIC_REQUEST' ? 'Medic Request' : 'Admin Order'}
                          </span>
                        </div>
                      </div>

                      <div className="p-3.5 rounded-xl bg-[#F7F1EA] border border-[#670626]/15 text-xs font-mono grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <span className="text-[#A83B4D] block">Target Incident:</span>
                          <span className="font-bold text-[#670626] font-sans text-sm">{req.incidentTitle}</span>
                          <span className="text-[#A83B4D] ml-1.5 font-mono">({req.incidentCode})</span>
                        </div>
                        <div>
                          <span className="text-[#A83B4D] block">Category & Severity:</span>
                          <span className="text-[#670626] font-sans text-sm font-semibold">{req.category}</span> ·{' '}
                          <span className="text-[#670626] font-bold">{normalizeIncidentSeverity(req.severity)}</span>
                        </div>
                        <div>
                          <span className="text-[#A83B4D] block">Location:</span>
                          <span className="text-[#670626]">{req.location}</span>
                        </div>
                        <div>
                          <span className="text-[#A83B4D] block">Terminal IP & GPS:</span>
                          <span className="text-[#670626]">{req.ipAddress} · {req.coordinates}</span>
                        </div>
                      </div>

                      {req.notes && (
                        <p className="text-xs text-[#670626]/85 italic">
                          <strong className="not-italic">Notes:</strong> {req.notes}
                        </p>
                      )}

                      {req.status === 'DECLINED' && req.declineReason && (
                        <div className="p-3 rounded-xl bg-[#670626]/10 border border-[#670626]/25 text-xs space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-bold uppercase tracking-wider text-[#670626]">
                              Decline Reason
                            </span>
                            {req.isAutoDeclined && (
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-amber-100 text-amber-900 border border-amber-700/30">
                                Auto-declined
                              </span>
                            )}
                          </div>
                          <p className="text-[#2B010E] font-medium">{req.declineReason}</p>
                          {req.declinedAtUtc && (
                            <p className="text-[11px] font-mono text-[#A83B4D]">
                              Declined: {formatDateTimeWithSecondsAmPm(req.declinedAtUtc)}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="flex items-center justify-between pt-2.5 border-t border-[#670626]/15">
                        <span className="text-xs font-mono text-[#A83B4D]">
                          {isPending ? 'Approving sets status to DEPLOY' : 'Actioned'}
                        </span>

                        <div className="flex items-center gap-2">
                          {isPending && (
                            <>
                              <AdminButton
                                variant="success"
                                size="sm"
                                disabled={isProcessing}
                                onClick={() => void handleApproveDispatchRequest(req)}
                                icon={<Check className="w-3.5 h-3.5" />}
                              >
                                {isProcessing ? 'PROCESSING...' : 'APPROVE & DISPATCH'}
                              </AdminButton>
                              <AdminButton
                                variant="outline"
                                size="sm"
                                disabled={isProcessing}
                                onClick={() => openDeclineDispatchModal(req)}
                                icon={<X className="w-3.5 h-3.5" />}
                              >
                                DECLINE
                              </AdminButton>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end pt-3 border-t border-[#670626]/15">
              <AdminButton
                variant="outline"
                size="sm"
                onClick={() => setIsDispatchRequestsModalOpen(false)}
                className="text-xs font-mono"
              >
                CLOSE
              </AdminButton>
            </div>
          </div>
        </AdminModalCard>
      )}

      <DeployRespondersModal
        isOpen={Boolean(modifyDeployIncident)}
        onClose={() => setModifyDeployIncident(null)}
        incident={modifyDeployIncident}
        rosterProp={roster}
        mode="modify"
        onDeploySuccess={(unit, inc) => {
          setModifyDeployIncident(null);
          showToast(`Dispatched ${unit.unitCode} to ${inc.id}.`);
          void loadData();
        }}
        onModifySuccess={(updatedInc) => {
          setModifyDeployIncident(updatedInc);
          void loadData();
        }}
      />

      <DeclineDispatchConfirmModal
        isOpen={Boolean(declineTargetRequest)}
        orderTitle={declineTargetRequest?.incidentTitle || ''}
        orderCode={declineTargetRequest?.incidentCode}
        targetUnit={declineTargetRequest?.targetUnit || declineTargetRequest?.responderId}
        callerUnit="LDRRMO"
        category={declineTargetRequest?.category}
        submitting={Boolean(declineTargetRequest && isProcessingRequestId === declineTargetRequest.id)}
        errorMessage={declineModalError}
        onCancel={() => {
          setDeclineTargetRequest(null);
          setDeclineModalError(null);
        }}
        onConfirm={handleConfirmDeclineDispatchRequest}
      />

      <EditReportModal
        isOpen={Boolean(editingReport)}
        report={editingReport}
        onClose={() => setEditingReport(null)}
        onSaved={handleReportEdited}
      />
    </div>
  );
};

export default IncidentsPage;
