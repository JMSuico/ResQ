// [Layer: UserRoles/Features/Pages/AdminsPanel]
// SubmittedReportsPage.tsx -- LDRRMO Admin Submitted Reports Command Center.
// Stitch Official Cherry (#670626) / Warm Ivory (#F7F1EA) / Soft Beige (#E9D9D0) / Muted Cherry (#A83B4D) Clay Design System.
// Instructor #4 & #7: Renders full status badges (Submitted, Pending, Verified, Dispatched, Resolved, Rejected)
// and clear Verify / Reject actions for Submitted / Pending uploads, plus 5-minute auto-close timer.
// REMOVING #11: Zero Dipolog/San Mateo references and zero external Unsplash URLs; Katipunan, ZN (7109) coordinates only.
// Strictly 100% arrow lambdas (=>), ZERO 'any', ZERO emojis.

import React, { useState, useEffect, FC, useMemo, useCallback } from 'react';
import {
  FileCheck,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Check,
  X,
  Phone,
  MapPin,
  RefreshCw,
  Activity,
  Camera,
  XCircle,
  Sparkles,
  Loader2,
  Users,
  ShieldCheck,
  User,
  ClipboardList,
  ChevronDown,
  AlertTriangle,
  Pencil
} from 'lucide-react';
import {
  getAllReports,
  getReportEvidences,
  verifyReport,
  autoApproveReportWithAi,
  approveReportClosure,
  updateReportInvestigationStatus,
  sendNonIncidentWarning,
  InvestigationStatus,
  ReportItem,
  TaggedColleagueItem,
  ResponderVisibilityScope
} from '@/Endpoints/reportsApi';
import { PoliceBlotterEntry } from '@/Endpoints/responderOpsApi';
import { AuthenticatedImage } from '@/Shared';
import { EditReportModal } from '@/Shared/EditReportModal';
import { parseUtcTimestamp } from '@/Endpoints/analyticsApi';
import {
  SearchBar,
  Dropdown,
  DropdownItem,
  TableCardToggle,
  ViewMode,
  ImageLightboxModal,
  LightboxMediaItem
} from '@/Shared';
import { usePagination, useDebounce, useValueRefreshAuto } from '@/Hooks';
import {
  formatDateTimeWithSecondsAmPm,
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses,
  resolveIncidentInvolvedAgencies
} from '@/Shared/radarPointerCategories';
import { KATIPUNAN_BASE_COORDS } from '@/Libs/Map/mapAccuracy';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import { AdminButton } from './Shared/AdminButton';
import { AdminModalCard } from './Shared/AdminModalCard';
import {
  CLAY_SURFACE,
  CLAY_WELL,
  formatIncidentStatusBadge,
  canVerifyOrReject,
  INVESTIGATION_STATUS_OPTIONS,
  formatInvestigationStatusBadge,
  type InvestigationStatusGroup
} from './Shared/adminCommandHelpers';

interface ReportEvidenceApiItem {
  id?: string;
  url?: string;
  mediaUrl?: string;
  caption?: string;
  timestamp?: string;
  createdAtUtc?: string;
  taggedColleagues?: TaggedColleagueItem[];
}

export interface SubmittedReportRecord {
  id: string;
  referenceCode: string;
  title: string;
  category: string;
  severity: string;
  status: string;
  locationLabel: string;
  latitude: number;
  longitude: number;
  ipAddress: string;
  reporterContactNumber?: string | null;
  reporterRole?: string;
  responderName: string;
  responderUnit: string;
  recommendedAgencyUnit?: string | null;
  visibilityScope?: ResponderVisibilityScope;
  involvedAgencies?: string[];
  submittedAt: string;
  isVerified: boolean;
  verifiedAt: string | null;
  verifiedBy?: string;
  isClosed: boolean;
  closedAt: string | null;
  isRejected?: boolean;
  allocatedUnitCode?: string | null;
  evidencePhotos: Array<{ url: string; timestamp?: string; caption?: string }>;
  notes?: string;
  roboflowModelId?: string | null;
  roboflowPrediction?: string | null;
  roboflowConfidence?: number | null;
  roboflowNeedsReview?: boolean;
  claudeModelUsed?: string | null;
  claudeSituationSummary?: string | null;
  claudeVisibleHazards?: string | null;
  pointerIconType?: string | null;
  aiAutoApproved?: boolean;
  aiVerificationStatus?: string | null;
  closureSummary?: string | null;
  closureApprovalMode?: string | null;
  investigationStatus?: InvestigationStatus;
  investigationStatusUpdatedAt?: string | null;
  taggedColleagues?: TaggedColleagueItem[];
  policeBlotters?: PoliceBlotterEntry[];
  lastEditedAtUtc?: string | null;
  editCount?: number;
  rawReport?: ReportItem;
}

const mapReportItemToSubmittedRecord = (rep: ReportItem): SubmittedReportRecord => {
  const s = (rep.status || 'Reported').toLowerCase();
  const isRejected = s === 'rejected' || s === 'declined';
  const isClosed =
    !isRejected &&
    (s === 'resolved' ||
      s === 'completed' ||
      s === 'closed' ||
      s === 'done' ||
      Boolean(rep.closedAt) ||
      Boolean(rep.resolvedAt));
  const isVerified =
    !isRejected &&
    !isClosed &&
    (Boolean(rep.verifiedAt) || s === 'verified' || Boolean(rep.isVerified));
  const safePhoto = rep.hasImage ? (rep.imageUrl || `/api/reports/${rep.id}/image`) : null;
  const refCode = rep.referenceCode || `RESQ-${rep.id.slice(0, 8).toUpperCase()}`;
  const rawLat = Number(rep.currentLatitude ?? rep.latitude);
  const rawLng = Number(rep.currentLongitude ?? rep.longitude);
  const safeLat = Number.isFinite(rawLat) ? rawLat : KATIPUNAN_BASE_COORDS.latitude;
  const safeLng = Number.isFinite(rawLng) ? rawLng : KATIPUNAN_BASE_COORDS.longitude;
  const resolvedLocation = resolveDisplayLocationLabel(rep.locationLabel, safeLat, safeLng);

  return {
    id: rep.id,
    referenceCode: refCode,
    title: rep.title || 'Field Incident Report',
    category: rep.category || 'VehicularAccident',
    severity: rep.severity || 'Medium',
    status: rep.status || 'Reported',
    locationLabel: resolvedLocation,
    latitude: safeLat,
    longitude: safeLng,
    ipAddress: rep.submittedIpAddress || 'Unavailable',
    reporterContactNumber: rep.reporterContactNumber?.trim() || null,
    reporterRole: rep.reporterRole || undefined,
    responderName: rep.reporterName || 'Unknown Reporter',
    responderUnit: rep.allocatedUnitCode || rep.recommendedAgencyUnit || 'UNASSIGNED',
    recommendedAgencyUnit: rep.recommendedAgencyUnit ?? null,
    visibilityScope: rep.visibilityScope,
    involvedAgencies: Array.isArray(rep.involvedAgencies) ? rep.involvedAgencies : undefined,
    submittedAt: rep.createdAt || new Date().toISOString(),
    isVerified,
    verifiedAt: rep.verifiedAt || null,
    verifiedBy: isVerified ? 'LDRRMO Admin Command' : undefined,
    isClosed,
    closedAt: rep.closedAt || rep.resolvedAt || null,
    isRejected,
    allocatedUnitCode: rep.allocatedUnitCode,
    evidencePhotos: safePhoto ? [{ url: safePhoto, timestamp: rep.createdAt, caption: 'Attached Evidence' }] : [],
    notes: rep.note || '',
    roboflowModelId: rep.roboflowModelId,
    roboflowPrediction: rep.roboflowPrediction,
    policeBlotters: Array.isArray(rep.policeBlotters) ? rep.policeBlotters : [],
    roboflowConfidence: rep.roboflowConfidence,
    roboflowNeedsReview: rep.roboflowNeedsReview,
    claudeModelUsed: rep.claudeModelUsed,
    claudeSituationSummary: rep.claudeSituationSummary,
    claudeVisibleHazards: rep.claudeVisibleHazards,
    pointerIconType: rep.pointerIconType,
    aiAutoApproved: Boolean(rep.aiAutoApproved),
    aiVerificationStatus: rep.aiVerificationStatus ?? null,
    closureSummary: rep.closureSummary ?? null,
    closureApprovalMode: rep.closureApprovalMode ?? null,
    investigationStatus: rep.investigationStatus ?? 'Unspecified',
    investigationStatusUpdatedAt: rep.investigationStatusUpdatedAt ?? null,
    taggedColleagues: Array.isArray(rep.taggedColleagues) ? rep.taggedColleagues : [],
    lastEditedAtUtc: rep.lastEditedAtUtc ?? null,
    editCount: rep.editCount ?? 0,
    rawReport: rep
  };
};

const toEditableReportItem = (r: SubmittedReportRecord): ReportItem => {
  if (r.rawReport) {
    return {
      ...r.rawReport,
      title: r.title,
      note: r.notes ?? r.rawReport.note ?? '',
      category: r.category,
      severity: r.severity,
      status: r.status,
      locationLabel: r.locationLabel,
      reporterContactNumber: r.reporterContactNumber ?? r.rawReport.reporterContactNumber ?? null,
      investigationStatus: r.investigationStatus ?? r.rawReport.investigationStatus,
      investigationStatusUpdatedAt:
        r.investigationStatusUpdatedAt ?? r.rawReport.investigationStatusUpdatedAt,
      lastEditedAtUtc: r.lastEditedAtUtc ?? r.rawReport.lastEditedAtUtc ?? null,
      editCount: r.editCount ?? r.rawReport.editCount ?? 0
    };
  }
  return {
    id: r.id,
    referenceCode: r.referenceCode,
    reporterId: '',
    reporterName: r.responderName,
    reporterRole: r.reporterRole ?? 'Citizen',
    title: r.title,
    note: r.notes ?? '',
    category: r.category,
    severity: r.severity,
    status: r.status,
    latitude: r.latitude,
    longitude: r.longitude,
    locationLabel: r.locationLabel,
    hasImage: r.evidencePhotos.length > 0,
    imageUrl: r.evidencePhotos[0]?.url ?? null,
    allocatedUnitCode: r.allocatedUnitCode ?? null,
    createdAt: r.submittedAt,
    verifiedAt: r.verifiedAt,
    isHardwareGeolocated: true,
    isBlurry: false,
    requiresManualVerification: false,
    recommendedAgencyUnit: r.recommendedAgencyUnit ?? null,
    visibilityScope: r.visibilityScope,
    involvedAgencies: r.involvedAgencies,
    isVerified: r.isVerified,
    submittedIpAddress: r.ipAddress,
    reporterContactNumber: r.reporterContactNumber ?? null,
    closedAt: r.closedAt,
    closureSummary: r.closureSummary ?? null,
    closureApprovalMode: r.closureApprovalMode ?? null,
    investigationStatus: r.investigationStatus,
    investigationStatusUpdatedAt: r.investigationStatusUpdatedAt ?? null,
    taggedColleagues: r.taggedColleagues,
    policeBlotters: r.policeBlotters,
    lastEditedAtUtc: r.lastEditedAtUtc ?? null,
    editCount: r.editCount ?? 0
  };
};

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

const isAwaitingManualClosureApproval = (mode?: string | null): boolean => {
  const upper = (mode || '').trim().toUpperCase();
  return upper === 'AWAITING_MANUAL_APPROVE' || upper === 'AWAITING_ADMIN_MANUAL_APPROVAL';
};

const AGENCY_PILL_CLASSES: Record<string, string> = {
  PNP: 'bg-blue-100 text-blue-900 border border-blue-700/30',
  RHU: 'bg-sky-100 text-sky-900 border border-sky-700/30',
  FIRE: 'bg-orange-100 text-orange-900 border border-orange-700/30',
  ALL: 'bg-[#E9D9D0] text-[#670626] border border-[#670626]/30'
};

const getAgencyVisibilityTokens = (r: SubmittedReportRecord): string[] => {
  if (isNonIncidentReport(r)) return [];
  const agencies = resolveIncidentInvolvedAgencies({
    visibilityScope: r.visibilityScope,
    involvedAgencies: r.involvedAgencies,
    recommendedAgencyUnit: r.recommendedAgencyUnit,
    category: r.category,
    title: r.title,
    description: r.notes,
    severity: r.severity,
    allocatedUnitCode: r.allocatedUnitCode
  });
  if (agencies.length === 0) return [];
  return agencies.length === 3 ? ['ALL'] : agencies;
};

export const SubmittedReportsPage: FC = () => {
  const [reports, setReports] = useState<SubmittedReportRecord[]>([]);
  const [dossierEvidencesByReportId, setDossierEvidencesByReportId] = useState<
    Record<string, Array<{ url: string; timestamp?: string; caption?: string }>>
  >({});
  const [dossierColleaguesByReportId, setDossierColleaguesByReportId] = useState<
    Record<string, TaggedColleagueItem[]>
  >({});
  const [isLoadingDossier, setIsLoadingDossier] = useState<boolean>(false);
  const [searchRaw, setSearchRaw] = useState<string>('');
  const debouncedSearch = useDebounce(searchRaw, 250);
  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [investigationFilter, setInvestigationFilter] = useState<string>('ALL');
  const [sortOrder, setSortOrder] = useState<string>('newest');
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState<boolean>(false);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);
  const [lightboxImages, setLightboxImages] = useState<LightboxMediaItem[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState<number>(0);
  const [isLightboxOpen, setIsLightboxOpen] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [aiProcessingId, setAiProcessingId] = useState<string | null>(null);
  const [closureProcessingId, setClosureProcessingId] = useState<string | null>(null);
  const [investigationUpdatingId, setInvestigationUpdatingId] = useState<string | null>(null);
  const [sendingWarningId, setSendingWarningId] = useState<string | null>(null);
  const [editingReport, setEditingReport] = useState<ReportItem | null>(null);

  const loadSubmittedReports = useCallback(async (): Promise<void> => {
    try {
      const backendReports = await getAllReports();

      const safeReports: ReportItem[] = Array.isArray(backendReports)
        ? backendReports.filter((rep): rep is ReportItem => Boolean(rep && rep.id))
        : [];

      const mapped: SubmittedReportRecord[] = safeReports.map(mapReportItemToSubmittedRecord);

      setReports(mapped);
    } catch (err) {
      console.error('[SubmittedReportsPage] Error loading reports:', err);
    }
  }, []);

  const handleReportEdited = useCallback(
    (updated: ReportItem): void => {
      setReports((prev) =>
        prev.map((r) => {
          if (r.id !== updated.id) return r;
          const mapped = mapReportItemToSubmittedRecord(updated);
          return {
            ...r,
            ...mapped,
            evidencePhotos:
              mapped.evidencePhotos.length > 0 ? mapped.evidencePhotos : r.evidencePhotos,
            taggedColleagues:
              mapped.taggedColleagues && mapped.taggedColleagues.length > 0
                ? mapped.taggedColleagues
                : r.taggedColleagues,
            policeBlotters:
              mapped.policeBlotters && mapped.policeBlotters.length > 0
                ? mapped.policeBlotters
                : r.policeBlotters
          };
        })
      );
      setEditingReport(null);
      setToastMessage(`Report ${updated.referenceCode || updated.title} updated.`);
      setTimeout(() => setToastMessage(null), 4000);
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
      void loadSubmittedReports();
    },
    [loadSubmittedReports]
  );

  const openReportDossier = useCallback(async (reportId: string): Promise<void> => {
    setSelectedReportId(reportId);
    setIsDetailModalOpen(true);
    setIsLoadingDossier(true);

    try {
      const evidences = await getReportEvidences(reportId).catch(() => [] as ReportEvidenceApiItem[]);

      if (Array.isArray(evidences)) {
        const mappedEvidences = evidences
          .map((ev, idx) => ({
            url:
              ev.url ||
              ev.mediaUrl ||
              (ev.id ? `/api/reports/${encodeURIComponent(reportId)}/evidences/${encodeURIComponent(ev.id)}` : ''),
            timestamp: ev.timestamp || ev.createdAtUtc,
            caption: ev.caption || `Attached Evidence #${idx + 1}`
          }))
          .filter((ev) => Boolean(ev.url));

        setDossierEvidencesByReportId((prev) => ({
          ...prev,
          [reportId]: mappedEvidences
        }));

        const colleagueMap = new Map<string, TaggedColleagueItem>();
        evidences.forEach((ev) => {
          if (Array.isArray(ev.taggedColleagues)) {
            ev.taggedColleagues.forEach((col) => {
              if (col && col.userId && !colleagueMap.has(col.userId)) {
                colleagueMap.set(col.userId, col);
              }
            });
          }
        });
        if (colleagueMap.size > 0) {
          setDossierColleaguesByReportId((prev) => ({
            ...prev,
            [reportId]: Array.from(colleagueMap.values())
          }));
        }
      }
    } finally {
      setIsLoadingDossier(false);
    }
  }, []);

  useEffect(() => {
    void loadSubmittedReports();
  }, [loadSubmittedReports]);

  useEffect(() => {
    const handleReportEvent = (): void => {
      void loadSubmittedReports();
    };
    window.addEventListener('resqtrack:report', handleReportEvent);
    return () => {
      window.removeEventListener('resqtrack:report', handleReportEvent);
    };
  }, [loadSubmittedReports]);

  useValueRefreshAuto(loadSubmittedReports, { intervalMs: 8000 });

  const totalSubmitted = reports.length;
  const aiAutoApprovedCount = reports.filter(
    (r) =>
      r.aiAutoApproved ||
      (r.aiVerificationStatus || '').toUpperCase() === 'AI_AUTO_APPROVED' ||
      (r.aiVerificationStatus || '').toUpperCase() === 'AUTO_APPROVED'
  ).length;
  const awaitingClosureCount = reports.filter(
    (r) =>
      !r.isClosed &&
      !r.isRejected &&
      (isAwaitingManualClosureApproval(r.closureApprovalMode) ||
        (r.status || '').toLowerCase() === 'inprogress')
  ).length;
  const manualReviewCount = reports.filter((r) => {
    if (r.isClosed || r.isRejected) return false;
    const aiUpper = (r.aiVerificationStatus || '').toUpperCase();
    const s = (r.status || '').toLowerCase();
    return (
      isAwaitingManualClosureApproval(r.closureApprovalMode) ||
      s === 'inprogress' ||
      s === 'reported' ||
      aiUpper === 'PENDING_MANUAL_REVIEW' ||
      aiUpper === 'AWAITING_MANUAL_REVIEW' ||
      aiUpper === 'AWAITING_ADMIN_MANUAL_APPROVAL' ||
      aiUpper === 'AWAITING_MANUAL_APPROVE' ||
      aiUpper === 'AI_NON_INCIDENT_FLAGGED'
    );
  }).length;
  const closedCount = reports.filter((r) => r.isClosed && !r.isRejected).length;

  const handleVerifyOrRejectReport = useCallback(
    async (reportId: string, nextStatus: 'Verified' | 'Rejected') => {
      const actionTimestamp = new Date().toISOString();
      const targetReport = reports.find((r) => r.id === reportId);

      try {
        await verifyReport(
          reportId,
          nextStatus,
          nextStatus === 'Rejected'
            ? 'Rejected by LDRRMO Administration.'
            : 'Verified by LDRRMO Administration.'
        );
        setErrorBanner(null);

        setReports((prev) =>
          prev.map((r) => {
            if (r.id !== reportId) return r;
            return {
              ...r,
              isVerified: nextStatus === 'Verified',
              isRejected: nextStatus === 'Rejected',
              status: nextStatus,
              verifiedAt: nextStatus === 'Verified' ? actionTimestamp : null,
              verifiedBy: 'LDRRMO Admin Command'
            };
          })
        );

        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: reportId,
              reportId,
              referenceCode: targetReport?.referenceCode,
              title: targetReport?.title,
              category: targetReport?.category,
              targetUnit: targetReport?.allocatedUnitCode || targetReport?.responderUnit,
              status: nextStatus,
              verifiedAt: nextStatus === 'Verified' ? actionTimestamp : null
            }
          })
        );
        setToastMessage(
          nextStatus === 'Verified'
            ? 'Report verified.'
            : 'Report rejected.'
        );
        setTimeout(() => setToastMessage(null), 4000);
        await loadSubmittedReports();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to update report verification.';
        setErrorBanner(msg);
        setToastMessage(msg);
        setTimeout(() => setToastMessage(null), 4000);
      }
    },
    [loadSubmittedReports, reports]
  );

  const handleManualClose = useCallback(
    async (reportId: string) => {
      const closedTimestamp = new Date().toISOString();
      const targetReport = reports.find((r) => r.id === reportId);

      try {
        await verifyReport(reportId, 'Closed', 'Incident closed by LDRRMO Administration.');
        setErrorBanner(null);

        setReports((prev) =>
          prev.map((r) => {
            if (r.id !== reportId) return r;
            return {
              ...r,
              isClosed: true,
              status: 'Closed',
              closedAt: closedTimestamp
            };
          })
        );

        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: reportId,
              reportId,
              referenceCode: targetReport?.referenceCode,
              title: targetReport?.title,
              category: targetReport?.category,
              targetUnit: targetReport?.allocatedUnitCode || targetReport?.responderUnit,
              status: 'Closed',
              isClosed: true,
              closedAt: closedTimestamp
            }
          })
        );
        setToastMessage('Incident closed.');
        setTimeout(() => setToastMessage(null), 4000);
        await loadSubmittedReports();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to close incident.';
        setErrorBanner(msg);
        setToastMessage(msg);
        setTimeout(() => setToastMessage(null), 4000);
      }
    },
    [loadSubmittedReports, reports]
  );

  const handleApproveClosure = useCallback(
    async (reportId: string, useAi: boolean): Promise<void> => {
      setClosureProcessingId(reportId);
      const closedTimestamp = new Date().toISOString();
      const targetReport = reports.find((r) => r.id === reportId);
      try {
        const res = await approveReportClosure(
          reportId,
          useAi ? { useAi: true } : { useAi: false, targetStatus: 'Resolved' }
        );
        setErrorBanner(null);
        const nextStatus = res.reportStatus || res.report?.status || (res.autoApproved || !useAi ? 'Resolved' : 'InProgress');
        const nextLower = nextStatus.toLowerCase();
        const resolvedNow = nextLower === 'resolved' || nextLower === 'closed' || nextLower === 'completed';

        setReports((prev) =>
          prev.map((r) => {
            if (r.id !== reportId) return r;
            return {
              ...r,
              status: nextStatus,
              isClosed: resolvedNow,
              closedAt: resolvedNow ? (res.report?.closedAt || res.report?.resolvedAt || closedTimestamp) : r.closedAt,
              closureSummary: res.report?.closureSummary ?? res.aiReasoning ?? r.closureSummary,
              closureApprovalMode: res.report?.closureApprovalMode ?? res.approvalMode ?? r.closureApprovalMode,
              aiVerificationStatus: res.report?.aiVerificationStatus ?? r.aiVerificationStatus
            };
          })
        );

        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: reportId,
              reportId,
              referenceCode: res.report?.referenceCode || targetReport?.referenceCode,
              title: res.report?.title || targetReport?.title,
              category: res.report?.category || targetReport?.category,
              targetUnit: res.report?.allocatedUnitCode || targetReport?.allocatedUnitCode || targetReport?.responderUnit,
              status: nextStatus,
              isClosed: resolvedNow,
              closedAt: resolvedNow ? closedTimestamp : null
            }
          })
        );
        setToastMessage(
          res.message ||
            (useAi
              ? 'Closure verified.'
              : 'Closure approved.')
        );
        await loadSubmittedReports();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to process closure approval.';
        setErrorBanner(msg);
        setToastMessage(msg);
      } finally {
        setClosureProcessingId(null);
        setTimeout(() => setToastMessage(null), 4000);
      }
    },
    [loadSubmittedReports, reports]
  );

  const handleAiAutoApprove = useCallback(
    async (reportId: string): Promise<void> => {
      const targetReport = reports.find((r) => r.id === reportId);
      if (targetReport && isResponderSubmitted(targetReport)) {
        setToastMessage('Responder reports require manual admin approval.');
        setTimeout(() => setToastMessage(null), 4000);
        return;
      }
      setAiProcessingId(reportId);
      const actionTimestamp = new Date().toISOString();
      try {
        const res = await autoApproveReportWithAi(reportId);
        setErrorBanner(null);
        const approved = Boolean(res.autoApproved || (res.status || '').toLowerCase() === 'verified');
        const nextStatus = approved ? 'Verified' : (res.status || 'Reported');
        const nextAiStatus =
          res.aiVerificationStatus || (approved ? 'AI_AUTO_APPROVED' : 'PENDING_MANUAL_REVIEW');

        setReports((prev) =>
          prev.map((r) => {
            if (r.id !== reportId) return r;
            return {
              ...r,
              isVerified: approved ? true : r.isVerified,
              status: nextStatus,
              verifiedAt: approved ? (res.report?.verifiedAt || actionTimestamp) : r.verifiedAt,
              verifiedBy: approved ? 'AI Auto-Approve (Claude AI Vision)' : r.verifiedBy,
              aiAutoApproved: approved,
              aiVerificationStatus: nextAiStatus,
              roboflowPrediction: res.report?.roboflowPrediction ?? r.roboflowPrediction,
              roboflowConfidence: res.report?.roboflowConfidence ?? r.roboflowConfidence,
              claudeSituationSummary: res.report?.claudeSituationSummary ?? r.claudeSituationSummary,
              claudeVisibleHazards: res.report?.claudeVisibleHazards ?? r.claudeVisibleHazards
            };
          })
        );

        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: reportId,
              reportId,
              referenceCode: res.report?.referenceCode || targetReport?.referenceCode,
              title: res.report?.title || targetReport?.title,
              category: res.report?.category || targetReport?.category,
              targetUnit: res.report?.allocatedUnitCode || targetReport?.allocatedUnitCode || targetReport?.responderUnit,
              status: nextStatus,
              aiAutoApproved: approved,
              aiVerificationStatus: nextAiStatus
            }
          })
        );
        setToastMessage(
          res.message ||
            (approved
              ? 'AI approved.'
              : 'Flagged for review.')
        );
        await loadSubmittedReports();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'AI Auto-Approve request failed.';
        setErrorBanner(msg);
        setToastMessage(msg);
      } finally {
        setAiProcessingId(null);
        setTimeout(() => setToastMessage(null), 4000);
      }
    },
    [loadSubmittedReports, reports]
  );

  const handleSendNonIncidentWarning = useCallback(
    async (reportId: string): Promise<void> => {
      const targetReport = reports.find((r) => r.id === reportId);
      setSendingWarningId(reportId);
      try {
        const res = await sendNonIncidentWarning({
          reportId,
          reason:
            targetReport?.claudeVisibleHazards ||
            targetReport?.claudeSituationSummary ||
            undefined
        });
        setErrorBanner(null);
        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: reportId,
              reportId,
              referenceCode: targetReport?.referenceCode,
              title: targetReport?.title,
              category: targetReport?.category
            }
          })
        );
        setToastMessage(
          res?.message ||
            `Non-incident warning sent for ${targetReport?.referenceCode || reportId}.`
        );
        await loadSubmittedReports();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to send non-incident warning.';
        setErrorBanner(msg);
        setToastMessage(msg);
      } finally {
        setSendingWarningId(null);
        setTimeout(() => setToastMessage(null), 4000);
      }
    },
    [loadSubmittedReports, reports]
  );

  const handleUpdateInvestigationStatus = useCallback(
    async (reportId: string, nextStatus: InvestigationStatus): Promise<void> => {
      const targetReport = reports.find((r) => r.id === reportId);
      const previousStatus = targetReport?.investigationStatus ?? 'Unspecified';
      const previousUpdatedAt = targetReport?.investigationStatusUpdatedAt ?? null;
      if (previousStatus === nextStatus) return;

      const updatedTimestamp = new Date().toISOString();
      setInvestigationUpdatingId(reportId);
      setErrorBanner(null);

      setReports((prev) =>
        prev.map((r) =>
          r.id === reportId
            ? {
                ...r,
                investigationStatus: nextStatus,
                investigationStatusUpdatedAt: updatedTimestamp
              }
            : r
        )
      );

      try {
        const res = await updateReportInvestigationStatus(reportId, nextStatus);
        const persistedStatus = res.report?.investigationStatus ?? nextStatus;
        const persistedUpdatedAt = res.report?.investigationStatusUpdatedAt ?? updatedTimestamp;

        setReports((prev) =>
          prev.map((r) =>
            r.id === reportId
              ? {
                  ...r,
                  investigationStatus: persistedStatus,
                  investigationStatusUpdatedAt: persistedUpdatedAt
                }
              : r
          )
        );

        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: reportId,
              reportId,
              referenceCode: res.report?.referenceCode || targetReport?.referenceCode,
              title: res.report?.title || targetReport?.title,
              category: res.report?.category || targetReport?.category,
              targetUnit:
                res.report?.allocatedUnitCode ||
                targetReport?.allocatedUnitCode ||
                targetReport?.responderUnit,
              status: res.report?.status || targetReport?.status,
              investigationStatus: persistedStatus,
              investigationStatusUpdatedAt: persistedUpdatedAt
            }
          })
        );

        const invBadge = formatInvestigationStatusBadge(persistedStatus);
        setToastMessage(`Investigation status: ${invBadge.label}`);
        await loadSubmittedReports();
      } catch (err: unknown) {
        setReports((prev) =>
          prev.map((r) =>
            r.id === reportId
              ? {
                  ...r,
                  investigationStatus: previousStatus,
                  investigationStatusUpdatedAt: previousUpdatedAt
                }
              : r
          )
        );
        const msg =
          err instanceof Error ? err.message : 'Failed to update investigation status.';
        setErrorBanner(msg);
        setToastMessage(msg);
      } finally {
        setInvestigationUpdatingId(null);
        setTimeout(() => setToastMessage(null), 4000);
      }
    },
    [loadSubmittedReports, reports]
  );

  const investigationDropdownItems: DropdownItem<InvestigationStatus>[] = useMemo(
    () =>
      INVESTIGATION_STATUS_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label,
        group: opt.group
      })),
    []
  );

  const investigationFilterItems: DropdownItem<string>[] = useMemo(
    () => [
      { value: 'ALL', label: 'All Investigation States' },
      { value: 'GROUP:Not Finished', label: 'Not Finished', group: 'By Category' },
      { value: 'GROUP:Under Investigation', label: 'Under Investigation', group: 'By Category' },
      { value: 'GROUP:Done', label: 'Done', group: 'By Category' },
      { value: 'GROUP:Unassigned', label: 'Unassigned', group: 'By Category' },
      ...INVESTIGATION_STATUS_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label,
        group: opt.group
      }))
    ],
    []
  );

  const renderInvestigationDropdown = (
    report: SubmittedReportRecord,
    options?: {
      portal?: boolean;
      align?: 'left' | 'right';
      direction?: 'down' | 'up' | 'auto';
      fullLabel?: boolean;
    }
  ) => {
    const invBadge = formatInvestigationStatusBadge(report.investigationStatus);
    const isUpdating = investigationUpdatingId === report.id;
    const usePortal = options?.portal ?? true;
    const align = options?.align ?? 'left';
    const direction = options?.direction ?? 'auto';
    const displayLabel =
      invBadge.group === 'Unassigned'
        ? 'Investigation'
        : options?.fullLabel
        ? invBadge.label
        : invBadge.shortLabel;

    return (
      <div onClick={(e) => e.stopPropagation()} className="inline-block">
        <Dropdown<InvestigationStatus>
          items={investigationDropdownItems}
          value={report.investigationStatus ?? 'Unspecified'}
          onChange={(nextStatus) => void handleUpdateInvestigationStatus(report.id, nextStatus)}
          portal={usePortal}
          align={align}
          direction={direction}
          menuWidth="w-72"
          disabled={isUpdating}
          trigger={(isOpen) => (
            <button
              type="button"
              disabled={isUpdating}
              title={
                invBadge.group === 'Unassigned'
                  ? 'Set Investigation Status'
                  : `${invBadge.group}: ${invBadge.label}`
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold transition-all cursor-pointer select-none hover:ring-2 hover:ring-[#A83B4D]/30 ${invBadge.pillClass} ${
                isUpdating ? 'opacity-70 cursor-wait' : ''
              }`}
            >
              {isUpdating ? (
                <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
              ) : (
                <ClipboardList className="w-3 h-3 flex-shrink-0" />
              )}
              <span className="truncate max-w-[190px]">{displayLabel}</span>
              <ChevronDown
                className={`w-3 h-3 flex-shrink-0 transition-transform duration-150 ${
                  isOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          )}
        />
      </div>
    );
  };

  const renderAiStatusPill = (r: SubmittedReportRecord) => {
    if (aiProcessingId === r.id || closureProcessingId === r.id) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#670626] text-[#F7F1EA] animate-pulse">
          <Loader2 className="w-3 h-3 animate-spin" />
          AI Processing...
        </span>
      );
    }
    const aiStatus = (r.aiVerificationStatus || '').trim().toUpperCase();
    if (aiStatus === 'ADMIN_MANUAL_APPROVED_CLOSURE') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-emerald-100 text-emerald-900 border border-emerald-700/30">
          <ShieldCheck className="w-3 h-3" />
          Admin Approved Closure
        </span>
      );
    }
    if (r.aiAutoApproved || aiStatus === 'AI_AUTO_APPROVED' || aiStatus === 'AUTO_APPROVED') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-emerald-100 text-emerald-900 border border-emerald-700/30">
          <Sparkles className="w-3 h-3" />
          AI Auto-Approved
        </span>
      );
    }
    if (aiStatus === 'AI_NON_INCIDENT_FLAGGED') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-rose-100 text-rose-900 border border-rose-700/30">
          AI Non-Incident Flagged
        </span>
      );
    }
    if (aiStatus === 'PENDING_MANUAL_REVIEW' || aiStatus === 'MANUAL_REVIEW') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-amber-100 text-amber-900 border border-amber-700/30">
          Pending Review
        </span>
      );
    }
    if (
      aiStatus === 'AWAITING_MANUAL_REVIEW' ||
      aiStatus === 'AWAITING_ADMIN_MANUAL_APPROVAL' ||
      aiStatus === 'AWAITING_MANUAL_APPROVE'
    ) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/25">
          {aiStatus === 'AWAITING_ADMIN_MANUAL_APPROVAL' ? 'Awaiting Admin Approval' : 'Pending Review'}
        </span>
      );
    }
    if (r.claudeSituationSummary || r.claudeVisibleHazards) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/20">
          <Sparkles className="w-3 h-3" />
          AI Screened
        </span>
      );
    }
    return null;
  };

  const filteredReports = useMemo(() => {
    let result = [...reports];

    if (statusFilter !== 'ALL') {
      result = result.filter((r) => {
        const b = formatIncidentStatusBadge(r.status, r.allocatedUnitCode, r.verifiedAt, r.closedAt);
        return b.label.toLowerCase() === statusFilter.toLowerCase();
      });
    }

    if (investigationFilter !== 'ALL') {
      result = result.filter((r) => {
        if (investigationFilter.startsWith('GROUP:')) {
          const targetGroup = investigationFilter.slice('GROUP:'.length) as InvestigationStatusGroup;
          return formatInvestigationStatusBadge(r.investigationStatus).group === targetGroup;
        }
        return (r.investigationStatus || 'Unspecified') === investigationFilter;
      });
    }

    if (debouncedSearch.trim()) {
      const query = debouncedSearch.toLowerCase();
      result = result.filter(
        (r) =>
          String(r.title ?? '').toLowerCase().includes(query) ||
          String(r.referenceCode ?? '').toLowerCase().includes(query) ||
          String(r.responderName ?? '').toLowerCase().includes(query) ||
          String(r.responderUnit ?? '').toLowerCase().includes(query) ||
          String(r.locationLabel ?? '').toLowerCase().includes(query) ||
          String(r.reporterContactNumber ?? '').toLowerCase().includes(query) ||
          String(r.category ?? '').toLowerCase().includes(query)
      );
    }

    result.sort((a, b) => {
      const timeA = parseUtcTimestamp(a.submittedAt)?.getTime() ?? new Date(a.submittedAt).getTime();
      const timeB = parseUtcTimestamp(b.submittedAt)?.getTime() ?? new Date(b.submittedAt).getTime();
      if (sortOrder === 'newest') {
        return timeB - timeA;
      }
      if (sortOrder === 'oldest') {
        return timeA - timeB;
      }
      if (sortOrder === 'responder_az') {
        return a.responderName.localeCompare(b.responderName);
      }
      if (sortOrder === 'responder_za') {
        return b.responderName.localeCompare(a.responderName);
      }
      if (sortOrder === 'severity') {
        const weight = (s: string) => (s === 'Critical' ? 4 : s === 'High' ? 3 : s === 'Medium' ? 2 : 1);
        return weight(b.severity) - weight(a.severity);
      }
      return 0;
    });

    return result;
  }, [reports, statusFilter, investigationFilter, debouncedSearch, sortOrder]);

  const {
    paginatedItems,
    currentPage,
    totalPages,
    nextPage,
    prevPage
  } = usePagination(filteredReports, { initialPageSize: 10 });

  const selectedReport = useMemo(() => {
    const base = reports.find((r) => r.id === selectedReportId) || null;
    if (!base) return null;

    const dossierEvidences = dossierEvidencesByReportId[base.id] || [];
    const mergedEvidences = [...base.evidencePhotos];
    dossierEvidences.forEach((ev) => {
      if (!mergedEvidences.some((existing) => existing.url === ev.url)) {
        mergedEvidences.push(ev);
      }
    });

    const baseColleagues = base.taggedColleagues || [];
    const dossierColleagues = dossierColleaguesByReportId[base.id] || [];
    const colleagueMap = new Map<string, TaggedColleagueItem>();
    [...baseColleagues, ...dossierColleagues].forEach((c) => {
      if (c && c.userId && !colleagueMap.has(c.userId)) {
        colleagueMap.set(c.userId, c);
      }
    });

    return {
      ...base,
      evidencePhotos: mergedEvidences,
      taggedColleagues: Array.from(colleagueMap.values())
    };
  }, [reports, selectedReportId, dossierEvidencesByReportId, dossierColleaguesByReportId]);

  const selectedInvestigationBadge = useMemo(
    () => (selectedReport ? formatInvestigationStatusBadge(selectedReport.investigationStatus) : null),
    [selectedReport]
  );

  const openLightbox = (images: Array<{ url: string; timestamp?: string; caption?: string }>, idx: number) => {
    setLightboxImages(images.map((img) => ({ url: img.url, timestamp: img.timestamp, caption: img.caption })));
    setLightboxIndex(idx);
    setLightboxImageUrl(images[idx]?.url || null);
    setIsLightboxOpen(true);
  };

  return (
    <div className="flex flex-col gap-6 w-full pb-10">
      {/* Page Header (.clay-surface #F7F1EA) */}
      <div className={`${CLAY_SURFACE} p-5 flex flex-wrap items-center justify-between gap-4`}>
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#A83B4D]">
            LDRRMO Command / Submitted Reports
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-[#670626] tracking-tight mt-0.5 flex items-center gap-2.5">
            <FileCheck className="w-6 h-6 text-[#A83B4D]" />
            Submitted Reports
          </h1>
        </div>

        <div className="flex items-center gap-2.5">
          <AdminButton
            variant="outline"
            size="sm"
            onClick={() => void loadSubmittedReports()}
            icon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            SYNC
          </AdminButton>
          <TableCardToggle viewMode={viewMode} onChange={setViewMode} />
        </div>
      </div>

      {toastMessage && (
        <div className={`${CLAY_SURFACE} p-3.5 text-sm font-mono font-bold flex items-center justify-between border-2 border-[#670626]`}>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#670626]" />
            <span>{toastMessage}</span>
          </div>
          <button type="button" onClick={() => setToastMessage(null)} className="text-[#670626] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="p-3.5 rounded-2xl bg-rose-50 border-2 border-rose-700 text-rose-900 text-sm font-mono font-bold flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <XCircle className="w-4 h-4 text-rose-700 flex-shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-rose-900 cursor-pointer"
            aria-label="Dismiss error banner"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4 Telemetry KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-[#670626] flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Total Reports</p>
            <FileText className="w-4 h-4 text-[#670626]" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{totalSubmitted}</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">All reports</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-[#A83B4D] flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">AI Auto-Approved</p>
            <Sparkles className="w-4 h-4 text-[#670626]" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{aiAutoApprovedCount}</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">Vision verified</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-amber-600 flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Manual &amp; Closure Review</p>
            <Clock className="w-4 h-4 text-amber-700" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{manualReviewCount}</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">
            {awaitingClosureCount} awaiting closure
          </span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-emerald-700 flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Done / Closed</p>
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{closedCount}</h3>
          <span className="text-xs text-emerald-800 font-mono font-bold mt-0.5">Resolved</span>
        </div>
      </div>

      {/* Filter Tabs + SearchBar + Sorter */}
      <div className={`${CLAY_SURFACE} p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3`}>
        <div className="flex flex-wrap items-center gap-1.5">
          {(['ALL', 'Submitted', 'Verified', 'Working Progress', 'Dispatched', 'Done', 'Rejected'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all cursor-pointer ${
                statusFilter === tab
                  ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                  : 'bg-[#E9D9D0] text-[#670626] hover:bg-[#E9D9D0]/80 border border-[#670626]/15'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <SearchBar
            value={searchRaw}
            onChange={setSearchRaw}
            placeholder="Search reports, responder, code..."
            className="w-full sm:w-64"
          />
          <Dropdown<string>
            items={investigationFilterItems}
            value={investigationFilter}
            onChange={(v) => setInvestigationFilter(v)}
            label="Investigation"
            portal={true}
            searchable={true}
            searchPlaceholder="Filter investigation state..."
            menuWidth="w-72"
            className="min-w-[210px]"
          />
          <Dropdown
            value={sortOrder}
            onChange={(v) => setSortOrder(v as string)}
            options={[
              { value: 'newest', label: 'Newest Submitted' },
              { value: 'oldest', label: 'Oldest Submitted' },
              { value: 'severity', label: 'Severity (Critical First)' },
              { value: 'responder_az', label: 'Responder (A to Z)' },
              { value: 'responder_za', label: 'Responder (Z to A)' }
            ]}
            className="min-w-[170px]"
          />
        </div>
      </div>

      {/* Main Content */}
      {paginatedItems.length === 0 ? (
        <div className={`${CLAY_SURFACE} p-12 text-center`}>
          <FileCheck className="w-10 h-10 text-[#A83B4D] mx-auto mb-3" />
          <h3 className="text-base font-bold text-[#670626]">No submitted reports.</h3>
        </div>
      ) : viewMode === 'table' ? (
        <div className={`${CLAY_SURFACE} p-4`}>
          <div className={`${CLAY_WELL} overflow-x-auto`}>
            <table className="w-full text-left text-sm text-[#670626]">
              <thead className="bg-[#670626]/10 text-xs uppercase font-mono text-[#670626] tracking-wider border-b border-[#670626]/15">
                <tr>
                  <th className="py-3.5 px-4">Ref Code & Incident</th>
                  <th className="py-3.5 px-4">Responding Unit / Reporter</th>
                  <th className="py-3.5 px-4">Evidence</th>
                  <th className="py-3.5 px-4">Status &amp; AI Triage</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#670626]/10 font-mono">
                {paginatedItems.map((r) => {
                  const statusBadge = formatIncidentStatusBadge(
                    r.status,
                    r.allocatedUnitCode,
                    r.verifiedAt,
                    r.closedAt
                  );
                  const isVerifyEligible = canVerifyOrReject(r);
                  const hasClosureEvidencePending =
                    !r.isClosed &&
                    !r.isRejected &&
                    (isAwaitingManualClosureApproval(r.closureApprovalMode) ||
                      statusBadge.label === 'Working Progress' ||
                      (r.status || '').toLowerCase() === 'inprogress');
                  const colleagues = r.taggedColleagues || [];
                  const isResponder = isResponderSubmitted(r);
                  const isNonIncident = isNonIncidentReport(r);
                  const agencyTokens = getAgencyVisibilityTokens(r);

                  return (
                    <tr
                      key={r.id}
                      onClick={() => void openReportDossier(r.id)}
                      className="hover:bg-[#F7F1EA]/70 transition-colors cursor-pointer"
                    >
                      <td className="py-4 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-[#A83B4D] text-xs">{r.referenceCode}</span>
                          <span
                            className={`px-2 py-0.5 rounded text-xs uppercase font-bold ${resolveSeverityBadgeClasses(
                              r.severity
                            )}`}
                          >
                            {normalizeIncidentSeverity(r.severity)}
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
                          {(r.editCount ?? 0) > 0 && (
                            <span
                              title={
                                r.lastEditedAtUtc
                                  ? `Last edited ${formatDateTimeWithSecondsAmPm(r.lastEditedAtUtc)}`
                                  : 'Report edited'
                              }
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/25 text-[#670626] text-[10px] font-mono font-bold"
                            >
                              <Pencil className="w-2.5 h-2.5 text-[#A83B4D]" />
                              Edited ({r.editCount})
                            </span>
                          )}
                        </div>
                        <p className="text-[#670626] text-sm font-bold font-sans mt-1">{r.title}</p>
                        <p className="text-xs text-[#A83B4D] flex items-center gap-1 mt-0.5 truncate max-w-xs">
                          <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                          {r.locationLabel}
                        </p>
                        {colleagues.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1 max-w-xs">
                            {colleagues.map((col) => (
                              <span
                                key={col.userId}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F7F1EA] border border-[#670626]/20 text-[10px] font-mono font-bold text-[#670626]"
                              >
                                <Users className="w-2.5 h-2.5 text-[#A83B4D]" />
                                {col.fullName} ({col.unit})
                              </span>
                            ))}
                          </div>
                        )}
                        {(r.claudeVisibleHazards || r.claudeSituationSummary) && (
                          <div className="mt-1.5 px-2.5 py-1 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 text-[11px] font-mono text-[#670626] max-w-xs">
                            <span className="font-black block truncate">
                              AI Vision
                              {r.pointerIconType && !isNonIncident ? ` · [${r.pointerIconType}]` : ''}
                            </span>
                            <span className="text-[#A83B4D] block truncate">
                              {r.claudeVisibleHazards || r.claudeSituationSummary}
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 font-sans">
                        <p className="text-[#670626] text-sm font-bold">{r.responderName}</p>
                        <p className="text-xs font-mono text-[#A83B4D] font-bold mt-0.5">{r.responderUnit}</p>
                        {r.reporterContactNumber && (
                          <p className="text-xs font-mono text-[#670626] font-bold mt-0.5 flex items-center gap-1">
                            <Phone className="w-3 h-3 text-[#A83B4D] flex-shrink-0" />
                            <span>Contact: {r.reporterContactNumber}</span>
                          </p>
                        )}
                        <p className="text-xs font-mono text-[#670626]/75 mt-0.5">
                          {formatDateTimeWithSecondsAmPm(r.submittedAt)}
                        </p>
                      </td>

                      <td className="py-4 px-4">
                        {r.evidencePhotos.length > 0 ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openLightbox(r.evidencePhotos, 0);
                            }}
                            className="relative rounded-lg overflow-hidden border border-[#670626]/25 hover:border-[#670626] transition-all cursor-pointer"
                          >
                            <AuthenticatedImage
                              src={r.evidencePhotos[0].url}
                              alt="Evidence"
                              className="w-11 h-11 object-cover"
                            />
                          </button>
                        ) : (
                          <span className="text-[#A83B4D] text-xs">None</span>
                        )}
                      </td>

                      <td className="py-4 px-4">
                        <div className="space-y-1.5">
                          <span className={`inline-block px-2.5 py-1 rounded font-bold text-xs ${statusBadge.pillClass}`}>
                            {statusBadge.label}
                          </span>
                          <div>{renderInvestigationDropdown(r, { portal: true, align: 'left' })}</div>
                          <div>{renderAiStatusPill(r)}</div>
                          {r.closureApprovalMode && !r.isClosed && !r.isRejected && (
                            <div className="text-[11px] text-[#A83B4D] font-bold">
                              {isAwaitingManualClosureApproval(r.closureApprovalMode)
                                ? 'Awaiting closure'
                                : r.closureApprovalMode}
                            </div>
                          )}
                          {r.isClosed && r.closedAt && (
                            <div className="text-[11px] text-emerald-800 font-bold">
                              Done {formatDateTimeWithSecondsAmPm(r.closedAt)}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="py-4 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
                          {isNonIncident && (
                            <AdminButton
                              variant="warning"
                              size="xs"
                              isLoading={sendingWarningId === r.id}
                              onClick={() => void handleSendNonIncidentWarning(r.id)}
                              icon={<AlertTriangle className="w-3.5 h-3.5" />}
                            >
                              Send Warning
                            </AdminButton>
                          )}
                          {!isNonIncident && isVerifyEligible && isResponder ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/25">
                              <ShieldCheck className="w-3 h-3" />
                              Admin Manual Approval
                            </span>
                          ) : (
                            !isNonIncident &&
                            isVerifyEligible &&
                            r.evidencePhotos.length > 0 && (
                              <AdminButton
                                variant="primary"
                                size="xs"
                                disabled={aiProcessingId === r.id}
                                onClick={() => void handleAiAutoApprove(r.id)}
                                icon={
                                  aiProcessingId === r.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3.5 h-3.5" />
                                  )
                                }
                              >
                                {aiProcessingId === r.id ? 'Processing…' : 'AI Auto-Approve'}
                              </AdminButton>
                            )
                          )}
                          {isVerifyEligible && (
                            <>
                              {!isNonIncident && (
                                <AdminButton
                                  variant="success"
                                  size="xs"
                                  onClick={() => void handleVerifyOrRejectReport(r.id, 'Verified')}
                                  icon={<Check className="w-3.5 h-3.5" />}
                                >
                                  Verify
                                </AdminButton>
                              )}
                              <AdminButton
                                variant="danger"
                                size="xs"
                                onClick={() => void handleVerifyOrRejectReport(r.id, 'Rejected')}
                                icon={<XCircle className="w-3.5 h-3.5" />}
                              >
                                Reject
                              </AdminButton>
                            </>
                          )}
                          {!isNonIncident && hasClosureEvidencePending && (
                            <AdminButton
                              variant="success"
                              size="xs"
                              disabled={closureProcessingId === r.id}
                              onClick={() => void handleApproveClosure(r.id, false)}
                              icon={<ShieldCheck className="w-3.5 h-3.5" />}
                            >
                              Approve Done
                            </AdminButton>
                          )}
                          {!isNonIncident && !r.isClosed && !r.isRejected && (
                            <AdminButton
                              variant="outline"
                              size="xs"
                              onClick={() => void handleManualClose(r.id)}
                            >
                              Close
                            </AdminButton>
                          )}
                          {!r.isClosed && !r.isRejected && (
                            <AdminButton
                              variant="outline"
                              size="xs"
                              onClick={() => setEditingReport(toEditableReportItem(r))}
                              icon={<Pencil className="w-3.5 h-3.5" />}
                            >
                              Edit Report
                            </AdminButton>
                          )}
                          <AdminButton
                            variant="ghost"
                            size="xs"
                            onClick={() => void openReportDossier(r.id)}
                          >
                            <Eye className="w-4 h-4" />
                          </AdminButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {paginatedItems.map((r) => {
            const statusBadge = formatIncidentStatusBadge(
              r.status,
              r.allocatedUnitCode,
              r.verifiedAt,
              r.closedAt
            );
            const isVerifyEligible = canVerifyOrReject(r);
            const hasClosureEvidencePending =
              !r.isClosed &&
              !r.isRejected &&
              (isAwaitingManualClosureApproval(r.closureApprovalMode) ||
                statusBadge.label === 'Working Progress' ||
                (r.status || '').toLowerCase() === 'inprogress');
            const colleagues = r.taggedColleagues || [];
            const isResponder = isResponderSubmitted(r);
            const isNonIncident = isNonIncidentReport(r);
            const agencyTokens = getAgencyVisibilityTokens(r);

            return (
              <div
                key={r.id}
                onClick={() => void openReportDossier(r.id)}
                className={`tactical-card ${CLAY_SURFACE} p-5 flex flex-col justify-between gap-3.5 cursor-pointer hover:border-[#670626]/40 transition-all`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                    <span className="font-bold text-[#A83B4D] text-xs font-mono">{r.referenceCode}</span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {renderAiStatusPill(r)}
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
                      {(r.editCount ?? 0) > 0 && (
                        <span
                          title={
                            r.lastEditedAtUtc
                              ? `Last edited ${formatDateTimeWithSecondsAmPm(r.lastEditedAtUtc)}`
                              : 'Report edited'
                          }
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/25 text-[#670626] text-[10px] font-mono font-bold"
                        >
                          <Pencil className="w-2.5 h-2.5 text-[#A83B4D]" />
                          Edited ({r.editCount})
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded text-xs uppercase font-bold font-mono ${resolveSeverityBadgeClasses(
                          r.severity
                        )}`}
                      >
                        {normalizeIncidentSeverity(r.severity)}
                      </span>
                    </div>
                  </div>

                  <h3 className="text-base font-bold text-[#670626]">{r.title}</h3>

                  <p className="text-xs text-[#A83B4D] flex items-center gap-1.5 mt-1 truncate">
                    <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                    {r.locationLabel}
                  </p>

                  <div className={`${CLAY_WELL} mt-3 p-3 text-xs font-mono space-y-1.5`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#A83B4D] flex-shrink-0">Responder:</span>
                      <span className="font-bold text-[#670626] min-w-0 truncate text-right">{r.responderName}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#A83B4D] flex-shrink-0">Unit:</span>
                      <span className="font-bold text-[#670626] min-w-0 truncate text-right">{r.responderUnit}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#A83B4D] flex-shrink-0">Contact No.:</span>
                      <span className="font-bold text-[#670626] min-w-0 truncate text-right">
                        {r.reporterContactNumber || 'Not provided'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#A83B4D] flex-shrink-0">Submitted:</span>
                      <span className="text-[#670626] min-w-0 truncate text-right">{formatDateTimeWithSecondsAmPm(r.submittedAt)}</span>
                    </div>
                  </div>

                  {colleagues.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {colleagues.map((col) => (
                        <span
                          key={col.userId}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#E9D9D0] border border-[#670626]/20 text-[11px] font-mono font-bold text-[#670626]"
                        >
                          <Users className="w-3 h-3 text-[#A83B4D]" />
                          {col.fullName} ({col.unit})
                        </span>
                      ))}
                    </div>
                  )}

                  {(r.claudeVisibleHazards || r.claudeSituationSummary) && (
                    <div className={`${CLAY_WELL} mt-2.5 p-2.5 text-xs font-mono text-[#670626] flex flex-col gap-1`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-black">AI Vision</span>
                        {r.pointerIconType && !isNonIncident && (
                          <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold uppercase">
                            {r.pointerIconType}
                          </span>
                        )}
                      </div>
                      <p className="text-[#A83B4D] font-sans text-xs line-clamp-2">
                        {r.claudeVisibleHazards || r.claudeSituationSummary}
                      </p>
                    </div>
                  )}

                  {r.closureSummary && (
                    <div className="mt-2.5 p-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-xs font-sans text-[#670626]">
                      <span className="font-mono font-bold uppercase text-[10px] text-[#A83B4D] block">
                        Closure Summary
                      </span>
                      {r.closureSummary}
                    </div>
                  )}
                </div>

                <div
                  className="flex items-center justify-between pt-3 border-t border-[#670626]/15 gap-2 flex-wrap"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={`text-xs font-mono font-bold px-2.5 py-0.5 rounded-md ${statusBadge.pillClass}`}>
                      {statusBadge.label}
                    </span>
                    {renderInvestigationDropdown(r, { portal: true, align: 'left' })}
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                      {isNonIncident && (
                        <AdminButton
                          variant="warning"
                          size="xs"
                          isLoading={sendingWarningId === r.id}
                          onClick={() => void handleSendNonIncidentWarning(r.id)}
                          icon={<AlertTriangle className="w-3 h-3" />}
                        >
                          Send Warning
                        </AdminButton>
                      )}
                      {!isNonIncident && isVerifyEligible && isResponder ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/25">
                          <ShieldCheck className="w-3 h-3" />
                          Admin Manual Approval
                        </span>
                      ) : (
                        !isNonIncident &&
                        isVerifyEligible &&
                        r.evidencePhotos.length > 0 && (
                          <AdminButton
                            variant="primary"
                            size="xs"
                            disabled={aiProcessingId === r.id}
                            onClick={() => void handleAiAutoApprove(r.id)}
                            icon={
                              aiProcessingId === r.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Sparkles className="w-3 h-3" />
                              )
                            }
                          >
                            {aiProcessingId === r.id ? 'Processing…' : 'AI Auto-Approve'}
                          </AdminButton>
                        )
                      )}
                      {isVerifyEligible && (
                        <>
                          {!isNonIncident && (
                            <AdminButton
                              variant="success"
                              size="xs"
                              onClick={() => void handleVerifyOrRejectReport(r.id, 'Verified')}
                            >
                              Verify
                            </AdminButton>
                          )}
                          <AdminButton
                            variant="danger"
                            size="xs"
                            onClick={() => void handleVerifyOrRejectReport(r.id, 'Rejected')}
                          >
                            Reject
                          </AdminButton>
                        </>
                      )}
                      {!isNonIncident && hasClosureEvidencePending && (
                        <AdminButton
                          variant="success"
                          size="xs"
                          disabled={closureProcessingId === r.id}
                          onClick={() => void handleApproveClosure(r.id, false)}
                          icon={<ShieldCheck className="w-3 h-3" />}
                        >
                          Approve Done
                        </AdminButton>
                      )}
                      {!isNonIncident && !r.isClosed && !r.isRejected && (
                        <AdminButton
                          variant="outline"
                          size="xs"
                          onClick={() => void handleManualClose(r.id)}
                        >
                          Close
                        </AdminButton>
                      )}
                      {!r.isClosed && !r.isRejected && (
                        <AdminButton
                          variant="outline"
                          size="xs"
                          onClick={() => setEditingReport(toEditableReportItem(r))}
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

      {/* Pagination Bar */}
      {totalPages > 1 && (
        <div className={`${CLAY_SURFACE} flex items-center justify-between gap-4 p-4 text-sm font-mono`}>
          <span className="text-[#A83B4D]">
            Page {currentPage} of {totalPages} ({filteredReports.length} total)
          </span>
          <div className="flex items-center gap-2">
            <AdminButton
              variant="outline"
              size="sm"
              disabled={currentPage <= 1}
              onClick={prevPage}
              className="text-xs"
            >
              PREV
            </AdminButton>
            <AdminButton
              variant="outline"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={nextPage}
              className="text-xs"
            >
              NEXT
            </AdminButton>
          </div>
        </div>
      )}

      {/* Warm Ivory Dossier Modal */}
      {isDetailModalOpen && selectedReport && (
        <AdminModalCard
          isOpen={isDetailModalOpen}
          onClose={() => setIsDetailModalOpen(false)}
          title={`Report ${selectedReport.referenceCode}`}
          subtitle={`${selectedReport.title} — ${selectedReport.responderName} (${selectedReport.responderUnit})`}
          className="max-w-4xl max-h-[90vh] overflow-y-auto"
        >
          <div className="space-y-6 text-sm text-[#670626]">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              <div className={`${CLAY_WELL} p-3.5 min-w-0`}>
                <span className="text-xs font-mono text-[#A83B4D] uppercase">Severity</span>
                <p className="text-base font-black text-[#670626] mt-1">
                  {normalizeIncidentSeverity(selectedReport.severity)}
                </p>
              </div>
              <div className={`${CLAY_WELL} p-3.5 min-w-0`}>
                <span className="text-xs font-mono text-[#A83B4D] uppercase">Status</span>
                <p className="text-base font-black text-[#670626] mt-1 break-words">
                  {formatIncidentStatusBadge(selectedReport.status, selectedReport.allocatedUnitCode, selectedReport.verifiedAt, selectedReport.closedAt).label}
                </p>
                {(selectedReport.editCount ?? 0) > 0 && (
                  <span className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/25 text-[#670626] text-[10px] font-mono font-bold">
                    <Pencil className="w-2.5 h-2.5 text-[#A83B4D]" />
                    Edited ({selectedReport.editCount})
                  </span>
                )}
              </div>
              <div className={`${CLAY_WELL} p-3.5 min-w-0`}>
                <span className="text-xs font-mono text-[#A83B4D] uppercase">Investigation</span>
                <div className="mt-1.5">
                  {selectedInvestigationBadge && (
                    <span
                      className={`inline-block max-w-full whitespace-normal break-words px-2.5 py-0.5 rounded-md text-xs font-mono font-bold ${selectedInvestigationBadge.pillClass}`}
                    >
                      {selectedInvestigationBadge.label}
                    </span>
                  )}
                </div>
              </div>
              <div className={`${CLAY_WELL} p-3.5 min-w-0`}>
                <span className="text-xs font-mono text-[#A83B4D] uppercase">Terminal IP</span>
                <p className="text-base font-mono font-bold text-[#670626] mt-1 break-all">{selectedReport.ipAddress}</p>
              </div>
              <div className={`${CLAY_WELL} p-3.5 min-w-0`}>
                <span className="text-xs font-mono text-[#A83B4D] uppercase">Submitted At</span>
                <p className="text-xs font-mono text-[#670626] mt-1 break-words">
                  {formatDateTimeWithSecondsAmPm(selectedReport.submittedAt)}
                </p>
              </div>
              <div className={`${CLAY_WELL} p-3.5 min-w-0`}>
                <span className="text-xs font-mono text-[#A83B4D] uppercase">Contact Number</span>
                <p className="text-base font-mono font-bold text-[#670626] mt-1 break-all">
                  {selectedReport.reporterContactNumber || 'Not provided'}
                </p>
              </div>
            </div>

            <div className={`${CLAY_WELL} p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 font-mono`}>
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-[#670626] flex-shrink-0" />
                <span className="text-[#670626] text-sm font-bold">{selectedReport.locationLabel}</span>
              </div>
              <span className="text-[#A83B4D] text-xs">
                {selectedReport.latitude.toFixed(6)}° N, {selectedReport.longitude.toFixed(6)}° E
              </span>
            </div>

            {Array.isArray(selectedReport.policeBlotters) && selectedReport.policeBlotters.length > 0 && (
              <div className="space-y-2.5">
                <h4 className="text-sm font-bold text-[#670626] uppercase tracking-wider flex items-center gap-1.5 font-mono">
                  <ShieldCheck className="w-4 h-4 text-[#A83B4D]" />
                  PNP Police Blotter Records ({selectedReport.policeBlotters.length})
                </h4>
                <div className="space-y-2">
                  {selectedReport.policeBlotters.map((blotter) => (
                    <div
                      key={blotter.id}
                      className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 space-y-1.5 text-xs font-mono text-[#2B010E]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-black text-[#670626]">{blotter.blotterNumber}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {blotter.isSuspectEscaping && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-700 text-white font-black uppercase tracking-wider text-[10px]">
                              Suspect Escaping Alert
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded-full bg-[#670626]/10 text-[#670626] font-bold">
                            {blotter.station}
                          </span>
                        </div>
                      </div>
                      <div className="font-sans font-bold text-sm text-[#3B1722]">
                        {blotter.incidentClassification}
                      </div>
                      <div className="text-[#5B2A35]">
                        Complainant: <strong>{blotter.complainantName}</strong> | Suspect:{' '}
                        <strong>{blotter.suspectName || 'Unidentified'}</strong>
                      </div>
                      <p className="font-sans text-xs text-[#2B010E] leading-relaxed">
                        {blotter.narrativeStatement}
                      </p>
                      <div className="text-[11px] text-[#7A4E59] flex flex-wrap justify-between gap-1 pt-0.5">
                        <span>
                          Officer: {blotter.investigatingOfficerName} ({blotter.investigatingOfficerBadge})
                        </span>
                        <span>Seal: {blotter.cryptographicSeal.slice(0, 16)}...</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h4 className="text-sm font-bold text-[#670626] uppercase tracking-wider flex items-center gap-1.5 font-mono mb-2.5">
                <Camera className="w-4 h-4 text-[#A83B4D]" />
                Evidence Photos ({selectedReport.evidencePhotos.length})
              </h4>

              {isLoadingDossier && selectedReport.evidencePhotos.length === 0 ? (
                <div className={`${CLAY_WELL} p-6 text-center text-[#A83B4D] font-mono text-sm flex items-center justify-center gap-2`}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading media…</span>
                </div>
              ) : selectedReport.evidencePhotos.length === 0 ? (
                <div className={`${CLAY_WELL} p-6 text-center text-[#A83B4D] font-mono text-sm`}>
                  No photos attached.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {selectedReport.evidencePhotos.map((photo, idx) => (
                    <div
                      key={idx}
                      onClick={() => openLightbox(selectedReport.evidencePhotos, idx)}
                      className="rounded-xl overflow-hidden border border-[#670626]/20 hover:border-[#670626] cursor-pointer bg-[#E9D9D0]"
                    >
                      <AuthenticatedImage
                        src={photo.url}
                        alt={`Evidence ${idx + 1}`}
                        className="w-full h-28 object-cover"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {aiProcessingId === selectedReport.id && (
              <div className="p-3.5 rounded-xl bg-[#670626] text-[#F7F1EA] font-mono text-xs font-bold flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
                <span>Processing AI vision…</span>
              </div>
            )}

            {(selectedReport.claudeSituationSummary ||
              selectedReport.claudeVisibleHazards ||
              selectedReport.aiAutoApproved ||
              selectedReport.aiVerificationStatus ||
              isNonIncidentReport(selectedReport) ||
              getAgencyVisibilityTokens(selectedReport).length > 0) && (
              <div className={`${CLAY_WELL} p-4 space-y-2`}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-mono font-black uppercase tracking-wider text-[#670626] flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-[#A83B4D]" />
                    AI Vision
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {isNonIncidentReport(selectedReport) && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-mono font-bold">
                        <User className="w-3 h-3" />
                        Non-Incident
                      </span>
                    )}
                    {getAgencyVisibilityTokens(selectedReport).map((tok) => (
                      <span
                        key={tok}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                          AGENCY_PILL_CLASSES[tok] || AGENCY_PILL_CLASSES.ALL
                        }`}
                      >
                        {tok}
                      </span>
                    ))}
                    {renderAiStatusPill(selectedReport)}
                  </div>
                </div>
                {(selectedReport.claudeVisibleHazards || selectedReport.claudeSituationSummary) && (
                  <p className="text-xs text-[#670626]">
                    {selectedReport.claudeVisibleHazards || selectedReport.claudeSituationSummary}
                  </p>
                )}
              </div>
            )}

            {(selectedReport.taggedColleagues && selectedReport.taggedColleagues.length > 0) && (
              <div className={`${CLAY_WELL} p-3.5 space-y-2`}>
                <span className="text-xs font-mono font-bold uppercase text-[#A83B4D] flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-[#670626]" />
                  Tagged Field Colleagues ({selectedReport.taggedColleagues.length})
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {selectedReport.taggedColleagues.map((col) => (
                    <span
                      key={col.userId}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F7F1EA] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626]"
                    >
                      {col.fullName} · {col.unit} ({col.rankOrTitle})
                    </span>
                  ))}
                </div>
              </div>
            )}

            {selectedReport.closureSummary && (
              <div className={`${CLAY_WELL} p-3.5 space-y-1`}>
                <span className="text-xs font-mono font-bold uppercase text-[#A83B4D]">
                  Closure Summary{' '}
                  {selectedReport.closureApprovalMode
                    ? `(${
                        isAwaitingManualClosureApproval(selectedReport.closureApprovalMode)
                          ? 'Awaiting Admin Approval'
                          : selectedReport.closureApprovalMode
                      })`
                    : ''}
                </span>
                <p className="text-xs text-[#670626]">{selectedReport.closureSummary}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#670626]/15">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-mono font-bold uppercase text-[#A83B4D]">
                  Investigation:
                </span>
                {renderInvestigationDropdown(selectedReport, {
                  portal: false,
                  align: 'left',
                  direction: 'up',
                  fullLabel: true
                })}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
              {isNonIncidentReport(selectedReport) && (
                <AdminButton
                  variant="warning"
                  size="sm"
                  isLoading={sendingWarningId === selectedReport.id}
                  onClick={() => void handleSendNonIncidentWarning(selectedReport.id)}
                  icon={<AlertTriangle className="w-3.5 h-3.5" />}
                >
                  Send Warning
                </AdminButton>
              )}
              {!isNonIncidentReport(selectedReport) &&
              canVerifyOrReject(selectedReport) &&
              isResponderSubmitted(selectedReport) ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/25">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Admin Manual Approval
                </span>
              ) : (
                !isNonIncidentReport(selectedReport) &&
                canVerifyOrReject(selectedReport) &&
                selectedReport.evidencePhotos.length > 0 && (
                  <AdminButton
                    variant="primary"
                    size="sm"
                    disabled={aiProcessingId === selectedReport.id}
                    onClick={() => void handleAiAutoApprove(selectedReport.id)}
                    icon={
                      aiProcessingId === selectedReport.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )
                    }
                  >
                    {aiProcessingId === selectedReport.id ? 'Processing…' : 'AI Auto-Approve'}
                  </AdminButton>
                )
              )}
              {canVerifyOrReject(selectedReport) && (
                <>
                  {!isNonIncidentReport(selectedReport) && (
                    <AdminButton
                      variant="success"
                      size="sm"
                      onClick={() => {
                        void handleVerifyOrRejectReport(selectedReport.id, 'Verified');
                        setIsDetailModalOpen(false);
                      }}
                      icon={<Check className="w-3.5 h-3.5" />}
                    >
                      Verify
                    </AdminButton>
                  )}
                  <AdminButton
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      void handleVerifyOrRejectReport(selectedReport.id, 'Rejected');
                      setIsDetailModalOpen(false);
                    }}
                    icon={<XCircle className="w-3.5 h-3.5" />}
                  >
                    Reject
                  </AdminButton>
                </>
              )}
              {!isNonIncidentReport(selectedReport) &&
                !selectedReport.isClosed &&
                !selectedReport.isRejected &&
                (isAwaitingManualClosureApproval(selectedReport.closureApprovalMode) ||
                  (selectedReport.status || '').toLowerCase() === 'inprogress') && (
                  <AdminButton
                    variant="success"
                    size="sm"
                    disabled={closureProcessingId === selectedReport.id}
                    onClick={() => {
                      void handleApproveClosure(selectedReport.id, false);
                      setIsDetailModalOpen(false);
                    }}
                    icon={<ShieldCheck className="w-3.5 h-3.5" />}
                  >
                    Approve Done
                  </AdminButton>
                )}
              {!isNonIncidentReport(selectedReport) &&
                !selectedReport.isClosed &&
                !selectedReport.isRejected && (
                  <AdminButton
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void handleManualClose(selectedReport.id);
                      setIsDetailModalOpen(false);
                    }}
                  >
                    Close
                  </AdminButton>
                )}
              {!selectedReport.isClosed && !selectedReport.isRejected && (
                <AdminButton
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingReport(toEditableReportItem(selectedReport))}
                  icon={<Pencil className="w-3.5 h-3.5" />}
                >
                  Edit Report
                </AdminButton>
              )}
              <AdminButton variant="outline" size="sm" onClick={() => setIsDetailModalOpen(false)}>
                Dismiss
              </AdminButton>
              </div>
            </div>
          </div>
        </AdminModalCard>
      )}

      {isLightboxOpen && (
        <ImageLightboxModal
          isOpen={isLightboxOpen}
          onClose={() => setIsLightboxOpen(false)}
          imageUrl={lightboxImageUrl}
          images={lightboxImages}
          initialIndex={lightboxIndex}
          title="Evidence Photos"
        />
      )}

      <EditReportModal
        isOpen={Boolean(editingReport)}
        report={editingReport}
        onClose={() => setEditingReport(null)}
        onSaved={handleReportEdited}
      />
    </div>
  );
};

export default SubmittedReportsPage;
