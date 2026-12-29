// [Layer: UserRoles/Features/Pages/CiviliansPanel]
// Responsibility: Displays real-time status progression of the authenticated resident's own filed reports
// via GET /api/reports/mine, sorted newest-to-oldest, with clean status tabs
// (All, Submitted, Verified, Dispatched, Working Progress, Done, Rejected), closure summaries,
// and the "My Incident & Community Trend Analytics" panel (BarGraphChart, HeatmapChart, 4-stage progression).
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis, and ZERO Active & Dispatched counters.

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  FileClock,
  MapPin,
  Ambulance,
  ZoomIn,
  Star,
  Sparkles,
  Car,
  Flame,
  HeartPulse,
  ShieldAlert,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Clock,
  Wrench,
  User,
  Pencil
} from 'lucide-react';
import { getMyReports, submitReportFeedback, ReportItem } from '@/Endpoints/reportsApi';
import {
  getRoleAnalyticsDashboard,
  parseUtcTimestamp,
  toManilaParts,
  RoleAnalyticsDashboardDto
} from '@/Endpoints/analyticsApi';
import { ImageLightboxModal } from '@/Shared/ImageLightboxModal';
import { EditReportModal } from '@/Shared/EditReportModal';
import { AuthenticatedImage } from '@/Shared';
import { SearchBar } from '@/Shared/SearchBar';
import { TableCardToggle, useTableCardView } from '@/Shared/TableCardToggle';
import { BarGraphChart, BarGraphItem, HeatmapChart } from '@/Shared';
import {
  normalizeIncidentSeverity,
  resolveAccuratePointerIconKey
} from '@/Shared/radarPointerCategories';
import { useValueRefreshAuto } from '@/Hooks/useValueRefreshAuto';
import { useSession } from '@/Hooks/useSession';
import { formatGpsCoord, formatRelativeTime } from '@/Libs/Assets/formatters';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import { useReportEventBus } from '@/Hooks/useReportEventBus';
import { useDistressBeacon } from '@/Hooks/useDistressBeacon';
import {
  getReportStatusProgression,
  NormalizedReportStatus,
  REPORT_STAGE_LABELS
} from '@/Utils/reportStatusProgression';
import { CivilianButton } from './Shared/CivilianButton';
import { CivilianModalCard } from './Shared/CivilianModalCard';

type ExtendedReportItem = ReportItem & {
  aiAutoApproved?: boolean;
  aiVerificationStatus?: string | null;
};

type StatusFilter = 'all' | NormalizedReportStatus;

const SEVERITY_PILL_MAP: Record<string, string> = {
  Critical: 'bg-[#670626] text-[#F7F1EA] border-[#670626]',
  High: 'bg-[#A83B4D] text-[#F7F1EA] border-[#A83B4D]',
  Medium: 'bg-[#E9D9D0] text-[#670626] border-[#A83B4D]/50',
  Low: 'bg-[#F7F1EA] text-[#670626] border-[#670626]/25'
};

const renderPointerIconBadge = (input: {
  category?: string | null;
  detectedCategory?: string | null;
  title?: string | null;
  description?: string | null;
  pointerIconType?: string | null;
  aiVerificationStatus?: string | null;
}): React.ReactNode => {
  const resolved = resolveAccuratePointerIconKey(input);
  switch (resolved) {
    case 'car-crash':
      return <Car className="w-3.5 h-3.5 text-[#670626]" />;
    case 'fire':
      return <Flame className="w-3.5 h-3.5 text-[#670626]" />;
    case 'medical':
      return <HeartPulse className="w-3.5 h-3.5 text-[#670626]" />;
    case 'crime':
      return <ShieldAlert className="w-3.5 h-3.5 text-[#670626]" />;
    case 'non-incident':
      return <User className="w-3.5 h-3.5 text-[#670626]" />;
  }
};

const enrichReportWithAiCache = (r: ExtendedReportItem): ExtendedReportItem => {
  try {
    const raw = localStorage.getItem('resqtrack_ai_vision_by_report');
    if (!raw) return r;
    const map = JSON.parse(raw) as Record<string, Partial<ExtendedReportItem>>;
    const cached = map[r.id] || (r.referenceCode ? map[r.referenceCode] : undefined);
    if (!cached) return r;
    return {
      ...r,
      roboflowModelId: r.roboflowModelId ?? cached.roboflowModelId,
      roboflowPrediction: r.roboflowPrediction ?? cached.roboflowPrediction,
      roboflowConfidence: r.roboflowConfidence ?? cached.roboflowConfidence,
      roboflowNeedsReview: r.roboflowNeedsReview ?? cached.roboflowNeedsReview,
      claudeModelUsed: r.claudeModelUsed ?? cached.claudeModelUsed,
      claudeIncidentCategory: r.claudeIncidentCategory ?? cached.claudeIncidentCategory,
      claudeSituationSummary: r.claudeSituationSummary ?? cached.claudeSituationSummary,
      claudeVisibleHazards: r.claudeVisibleHazards ?? cached.claudeVisibleHazards,
      claudeUncertaintyNotes: r.claudeUncertaintyNotes ?? cached.claudeUncertaintyNotes,
      pointerIconType: r.pointerIconType ?? cached.pointerIconType
    };
  } catch {
    return r;
  }
};

const getClosureApprovalBadge = (r: ExtendedReportItem): { label: string; badgeClass: string } => {
  const mode = (r.closureApprovalMode || '').toLowerCase();
  if (mode.includes('ai') || mode === 'auto' || mode === 'autoapproved') {
    return {
      label: 'AI Auto-Approved Closure',
      badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300'
    };
  }
  return {
    label: 'Admin Approved Done',
    badgeClass: 'bg-[#F7F1EA] text-[#670626] border-[#670626]/30'
  };
};

const computeSeverityFallbackFromReports = (list: ExtendedReportItem[]): BarGraphItem[] => {
  const low = list.filter((r) => (r.severity || '').toLowerCase() === 'low').length;
  const medium = list.filter((r) => (r.severity || '').toLowerCase() === 'medium').length;
  const high = list.filter((r) => (r.severity || '').toLowerCase() === 'high').length;
  const critical = list.filter((r) => {
    const sev = (r.severity || '').toLowerCase();
    return sev === 'critical' || sev === 'severe';
  }).length;

  return [
    { label: 'Low', value: low, color: '#10b981' },
    { label: 'Medium', value: medium, color: '#f59e0b' },
    { label: 'High', value: high, color: '#ea580c' },
    { label: 'Critical', value: critical, color: '#ef4444' }
  ];
};

const computeHeatmapFallbackFromReports = (list: ExtendedReportItem[]): number[][] => {
  const matrix: number[][] = Array.from({ length: 7 }, () => Array(6).fill(0));
  list.forEach((r) => {
    const parts = toManilaParts(r.createdAt || r.submittedAt);
    if (!parts) return;
    const hourBlock = Math.min(5, Math.max(0, Math.floor(parts.hour / 4)));
    matrix[parts.dayIndex][hourBlock] += 1;
  });
  return matrix;
};

const isTerminalReportStatus = (report: Pick<ReportItem, 'status' | 'closedAt' | 'resolvedAt'>): boolean => {
  const st = (report.status || '').trim().toLowerCase();
  return (
    st === 'closed' ||
    st === 'resolved' ||
    st === 'completed' ||
    st === 'rejected' ||
    st === 'declined' ||
    Boolean(report.closedAt || report.resolvedAt)
  );
};

const isPendingReportedStatus = (
  report: Pick<ReportItem, 'status' | 'closedAt' | 'resolvedAt'>
): boolean => (report.status || '').trim().toLowerCase() === 'reported' && !isTerminalReportStatus(report);

export const MyReportsHistory: React.FC = () => {
  const { session } = useSession();
  const [reports, setReports] = useState<ExtendedReportItem[]>([]);
  const [isLoadingReports, setIsLoadingReports] = useState<boolean>(true);
  const [isRefreshingReports, setIsRefreshingReports] = useState<boolean>(false);
  const [roleAnalytics, setRoleAnalytics] = useState<RoleAnalyticsDashboardDto | null>(null);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedFeedbackReport, setSelectedFeedbackReport] = useState<ExtendedReportItem | null>(null);
  const [editingReport, setEditingReport] = useState<ReportItem | null>(null);
  const [feedbackRating, setFeedbackRating] = useState<number>(5);
  const [feedbackComment, setFeedbackComment] = useState<string>('');
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState<boolean>(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackSuccessToast, setFeedbackSuccessToast] = useState<string | null>(null);

  const { viewMode, setViewMode } = useTableCardView('card');

  const activeDistressIncidentId = useMemo(() => {
    try {
      const stored = localStorage.getItem('resqtrack_active_distress_incident_id');
      if (stored) {
        const matched = reports.find((r) => r.id === stored);
        if (matched && !isTerminalReportStatus(matched)) {
          return stored;
        }
        if (!matched && isLoadingReports) {
          return stored;
        }
      }
    } catch {
      // Storage guard
    }
    const activeOne = reports.find((r) => !isTerminalReportStatus(r));
    return activeOne?.id || null;
  }, [reports, isLoadingReports]);

  useDistressBeacon({
    activeIncidentId: activeDistressIncidentId,
    intervalMs: 60000
  });

  const loadReports = useCallback(
    async (isManualRefresh: boolean = false) => {
      if (isManualRefresh) {
        setIsRefreshingReports(true);
      }
      try {
        const [data, analyticsData] = await Promise.all([
          getMyReports(),
          getRoleAnalyticsDashboard('30d').catch(() => null)
        ]);

        const safeList = Array.isArray(data) ? (data as ExtendedReportItem[]) : [];
        try {
          const storedDistressId = localStorage.getItem('resqtrack_active_distress_incident_id');
          if (storedDistressId) {
            const matchedDistress = safeList.find((r) => r && r.id === storedDistressId);
            if (!matchedDistress || isTerminalReportStatus(matchedDistress)) {
              localStorage.removeItem('resqtrack_active_distress_incident_id');
            }
          }
        } catch {
          // Storage guard
        }
        const ownReports = safeList
          .filter((r) => {
            if (!r || !r.id) return false;
            if (session?.userId && r.reporterId) {
              return r.reporterId === session.userId;
            }
            return true;
          })
          .map((r) => enrichReportWithAiCache(r));
        ownReports.sort((a, b) => {
          const rawA = a.createdAt || a.submittedAt;
          const rawB = b.createdAt || b.submittedAt;
          const timeA = parseUtcTimestamp(rawA)?.getTime() ?? new Date(rawA || 0).getTime();
          const timeB = parseUtcTimestamp(rawB)?.getTime() ?? new Date(rawB || 0).getTime();
          return timeB - timeA;
        });
        setReports(ownReports);
        setRoleAnalytics(analyticsData);
      } catch (err) {
        console.error('Failed to load citizen reports history:', err);
      } finally {
        setIsLoadingReports(false);
        setIsRefreshingReports(false);
      }
    },
    [session?.userId]
  );

  useValueRefreshAuto(() => loadReports(false), {
    intervalMs: 8000,
    enabled: true
  });

  useEffect(() => {
    void loadReports(false);
  }, [loadReports]);

  useEffect(() => {
    if (isLoadingReports) return;
    try {
      const stored = localStorage.getItem('resqtrack_active_distress_incident_id');
      if (!stored) return;
      const matched = reports.find((r) => r.id === stored);
      if (!matched || isTerminalReportStatus(matched)) {
        localStorage.removeItem('resqtrack_active_distress_incident_id');
      }
    } catch {
      // Storage guard
    }
  }, [reports, isLoadingReports]);

  useReportEventBus(() => {
    void loadReports(false);
  });

  const severityChartData: BarGraphItem[] = useMemo(() => {
    const apiItems = roleAnalytics?.severityBreakdown;
    const hasApiValues =
      Array.isArray(apiItems) &&
      apiItems.length > 0 &&
      apiItems.some((item) => item.value > 0);

    if (hasApiValues && apiItems) {
      const colorMap: Record<string, string> = {
        low: '#10b981',
        medium: '#f59e0b',
        high: '#ea580c',
        critical: '#ef4444'
      };
      return apiItems.map((item) => {
        const lower = (item.label || '').toLowerCase();
        const matchedKey = Object.keys(colorMap).find((k) => lower.includes(k));
        return {
          label: item.label,
          value: item.value,
          color: item.color || (matchedKey ? colorMap[matchedKey] : '#670626')
        };
      });
    }
    return computeSeverityFallbackFromReports(reports);
  }, [roleAnalytics, reports]);

  const heatmapMatrix: number[][] = useMemo(() => {
    const apiMatrix = roleAnalytics?.heatmapMatrix?.matrix;
    const isValidApiMatrix =
      Array.isArray(apiMatrix) &&
      apiMatrix.length === 7 &&
      apiMatrix.every((row) => Array.isArray(row) && row.length === 6) &&
      apiMatrix.some((row) => row.some((val) => val > 0));

    if (isValidApiMatrix && apiMatrix) {
      return apiMatrix;
    }
    return computeHeatmapFallbackFromReports(reports);
  }, [roleAnalytics, reports]);

  const stageSummaryCounts = useMemo(() => {
    let submitted = 0;
    let approved = 0;
    let dispatched = 0;
    let workingProgress = 0;
    let done = 0;

    reports.forEach((r) => {
      const { normalizedStatus } = getReportStatusProgression(r);
      if (normalizedStatus === 'Submitted') submitted += 1;
      else if (normalizedStatus === 'Verified') approved += 1;
      else if (normalizedStatus === 'Dispatched') dispatched += 1;
      else if (normalizedStatus === 'Working Progress') workingProgress += 1;
      else if (normalizedStatus === 'Done') done += 1;
    });

    return {
      submitted,
      approved,
      dispatched,
      workingProgress,
      activeProgress: dispatched + workingProgress,
      done
    };
  }, [reports]);

  const filteredReports = useMemo(() => {
    return reports.filter((r) => {
      const { normalizedStatus, pillLabel } = getReportStatusProgression(r);
      if (statusFilter !== 'all' && normalizedStatus !== statusFilter) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const resolvedStreet = resolveDisplayLocationLabel(r.locationLabel, r.latitude, r.longitude);
        const codeMatch = r.referenceCode?.toLowerCase().includes(q);
        const titleMatch = r.title?.toLowerCase().includes(q);
        const locMatch = resolvedStreet.toLowerCase().includes(q);
        const catMatch = r.category?.toLowerCase().includes(q);
        const statusMatch =
          normalizedStatus.toLowerCase().includes(q) || pillLabel.toLowerCase().includes(q);
        if (!codeMatch && !titleMatch && !locMatch && !catMatch && !statusMatch) return false;
      }

      return true;
    });
  }, [reports, statusFilter, searchQuery]);

  const statusTabs: StatusFilter[] = [
    'all',
    'Submitted',
    'Verified',
    'Dispatched',
    'Working Progress',
    'Done',
    'Rejected'
  ];

  const handleOpenFeedbackModal = (report: ExtendedReportItem) => {
    setFeedbackError(null);
    setFeedbackRating(
      typeof report.feedbackRating === 'number' &&
        report.feedbackRating >= 1 &&
        report.feedbackRating <= 5
        ? report.feedbackRating
        : 5
    );
    setFeedbackComment(report.feedbackComment || '');
    setSelectedFeedbackReport(report);
  };

  const handleSubmitFeedback = async () => {
    if (!selectedFeedbackReport || isSubmittingFeedback) return;
    setIsSubmittingFeedback(true);
    setFeedbackError(null);
    try {
      await submitReportFeedback(
        selectedFeedbackReport.id,
        feedbackRating,
        feedbackComment.trim()
      );
      const refCode = selectedFeedbackReport.referenceCode;
      setSelectedFeedbackReport(null);
      setFeedbackComment('');
      setFeedbackRating(5);
      setFeedbackSuccessToast(`Feedback saved for #${refCode}.`);
      setTimeout(() => setFeedbackSuccessToast(null), 5000);
      await loadReports();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save feedback.';
      setFeedbackError(msg);
    } finally {
      setIsSubmittingFeedback(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 w-full pb-12">
      {/* 1. Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#F7F1EA]/20 pb-4">
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#E9D9D0]">
            Incident Ledger
          </span>
          <h1 className="text-2xl md:text-3xl font-black text-[#F7F1EA] tracking-tight mt-0.5">
            My Reports
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <CivilianButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadReports(true)}
            disabled={isRefreshingReports}
            icon={<RefreshCw className={`w-4 h-4 ${isRefreshingReports ? 'animate-spin' : ''}`} />}
            className="min-h-[40px] text-sm"
          >
            {isRefreshingReports ? 'Refreshing...' : 'Refresh'}
          </CivilianButton>
          <Link to="/civilian/report">
            <CivilianButton variant="danger" size="sm" className="min-h-[40px] text-sm">
              + Report Incident
            </CivilianButton>
          </Link>
        </div>
      </div>

      {/* 2. Feedback Success Toast */}
      {feedbackSuccessToast && (
        <div className="clay-surface p-4 rounded-xl bg-[#F7F1EA] border border-[#670626]/25 text-[#670626] text-sm font-bold flex items-center gap-3 shadow-lg">
          <Check className="w-5 h-5 flex-shrink-0 text-[#670626]" />
          <span>{feedbackSuccessToast}</span>
        </div>
      )}

      {/* 3. My Incident & Community Trend Analytics Panel */}
      <section
        aria-label="My Incident and Community Trend Analytics"
        className="clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 shadow-[0_14px_34px_rgba(74,4,26,0.22)] flex flex-col gap-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#670626]/15 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 flex items-center justify-center">
              <BarChart3 className="w-5 h-5 text-[#670626]" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-[#670626] leading-tight">
                My Incident &amp; Community Trend Analytics
              </h2>
              <p className="text-xs font-mono text-[#A83B4D]">
                PHT Severity, 7D × 4H Density &amp; Progression
              </p>
            </div>
          </div>
          <span className="px-3 py-1 rounded-full bg-[#E9D9D0] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626] self-start sm:self-auto">
            {roleAnalytics?.scope ? `Scope: ${roleAnalytics.scope}` : 'Live PHT Ledger'}
          </span>
        </div>

        {/* 4-Stage Horizontal Progression Tracker */}
        <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#670626]">
              4-Stage Incident Progression
            </span>
            {isRefreshingReports && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono font-bold text-[#670626]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#A83B4D]" />
                <span>Syncing ledger...</span>
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Stage 1: Submitted (Amber / Gold Active Process) */}
            <div className="p-3.5 rounded-xl bg-[#F7F1EA] border border-amber-400/80 shadow-sm flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-bold uppercase text-amber-900 flex items-center gap-1.5">
                  <span
                    className={`w-2.5 h-2.5 rounded-full bg-[#D97706] ${
                      stageSummaryCounts.submitted > 0 ? 'animate-pulse' : ''
                    }`}
                  />
                  <span>1. {REPORT_STAGE_LABELS[0]}</span>
                </span>
                <Clock className="w-4 h-4 text-[#D97706] shrink-0" />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-2xl font-black font-mono text-amber-950">
                  {stageSummaryCounts.submitted}
                </span>
                <span className="text-[10px] font-mono font-semibold text-amber-800">
                  Awaiting triage
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-amber-100 overflow-hidden">
                <div
                  className={`h-full w-full rounded-full bg-gradient-to-r from-[#D97706] to-amber-400 ${
                    stageSummaryCounts.submitted > 0 ? 'animate-pulse' : 'opacity-50'
                  }`}
                />
              </div>
            </div>

            {/* Stage 2: Approved (AI / Manual) (Teal / Emerald Verified) */}
            <div className="p-3.5 rounded-xl bg-[#F7F1EA] border border-emerald-400/85 shadow-sm flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-bold uppercase text-emerald-900 flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#059669]" />
                  <span>2. {REPORT_STAGE_LABELS[1]}</span>
                </span>
                <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-2xl font-black font-mono text-emerald-950">
                  {stageSummaryCounts.approved}
                </span>
                <span className="text-[10px] font-mono font-semibold text-emerald-800">
                  Verified ready
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-emerald-100 overflow-hidden">
                <div className="h-full w-full rounded-full bg-gradient-to-r from-teal-500 to-[#059669]" />
              </div>
            </div>

            {/* Stage 3: Dispatched / Working Progress (Sky vs Indigo) */}
            <div className="p-3.5 rounded-xl bg-[#F7F1EA] border border-sky-400/85 shadow-sm flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-bold uppercase text-sky-950 flex items-center gap-1.5">
                  <span
                    className={`w-2.5 h-2.5 rounded-full bg-[#0284C7] ${
                      stageSummaryCounts.activeProgress > 0 ? 'animate-pulse' : ''
                    }`}
                  />
                  <span>3. {REPORT_STAGE_LABELS[2]}</span>
                </span>
                <Ambulance className="w-4 h-4 text-[#0284C7] shrink-0" />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-2xl font-black font-mono text-slate-900">
                  {stageSummaryCounts.activeProgress}
                </span>
                <div className="flex flex-wrap items-center justify-end gap-1 text-[10px] font-mono font-bold">
                  <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 border border-sky-300">
                    Dispatched: {stageSummaryCounts.dispatched}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 border border-indigo-300">
                    Working: {stageSummaryCounts.workingProgress}
                  </span>
                </div>
              </div>
              <div className="w-full h-1.5 rounded-full bg-sky-100 overflow-hidden">
                <div
                  className={`h-full w-full rounded-full bg-gradient-to-r from-[#0284C7] via-sky-500 to-[#4F46E5] ${
                    stageSummaryCounts.activeProgress > 0 ? 'animate-pulse' : 'opacity-60'
                  }`}
                />
              </div>
            </div>

            {/* Stage 4: Mark as Done (Completed Green / Cherry Verified) */}
            <div className="p-3.5 rounded-xl bg-gradient-to-br from-[#16A34A] via-emerald-700 to-[#670626] text-[#F7F1EA] border border-[#16A34A] shadow-sm flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-bold uppercase text-white flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-white" />
                  <span>4. {REPORT_STAGE_LABELS[3]}</span>
                </span>
                <CheckCircle2 className="w-4 h-4 text-white shrink-0" />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-2xl font-black font-mono text-white">
                  {stageSummaryCounts.done}
                </span>
                <span className="text-[10px] font-mono font-semibold text-white/90">
                  100% Completed
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-white/25 overflow-hidden">
                <div className="h-full w-full rounded-full bg-white" />
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <BarGraphChart
            data={severityChartData}
            title="Reports by Severity"
            height={200}
          />
          <HeatmapChart
            matrix={heatmapMatrix}
            title="7-Day × 4-Hour Incident Activity Heatmap (PHT)"
          />
        </div>
      </section>

      {/* 4. Status Filter Bar, Search Bar, and TableCardToggle */}
      <div className="clay-surface flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-4 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 shadow-[0_12px_30px_rgba(74,4,26,0.22)]">
        <div className="flex items-center gap-2 overflow-x-auto pb-1 lg:pb-0">
          {statusTabs.map((tab) => {
            const count =
              tab === 'all'
                ? reports.length
                : reports.filter((r) => getReportStatusProgression(r).normalizedStatus === tab).length;
            const isSelected = statusFilter === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all whitespace-nowrap cursor-pointer ${
                  isSelected
                    ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                    : 'bg-[#E9D9D0] text-[#670626] hover:bg-[#670626]/15 border border-[#670626]/15'
                }`}
              >
                {tab === 'all' ? `All (${count})` : `${tab} (${count})`}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
          <SearchBar
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search code, title, sector..."
            className="w-full sm:w-56 !bg-[#E9D9D0] !text-[#670626] !border-[#670626]/20"
          />
          <TableCardToggle viewMode={viewMode} onChange={setViewMode} />
        </div>
      </div>

      {/* 5. Loading Skeleton or Empty State */}
      {isLoadingReports && reports.length === 0 ? (
        <div
          role="status"
          aria-live="polite"
          className="clay-surface p-8 sm:p-10 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 shadow-[0_14px_32px_rgba(74,4,26,0.22)] flex flex-col gap-5"
        >
          <div className="flex flex-col items-center justify-center text-center gap-2.5">
            <div className="w-12 h-12 rounded-2xl bg-[#E9D9D0] border border-[#670626]/20 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-[#670626]" />
            </div>
            <h3 className="text-lg font-black text-[#670626]">
              Loading reports...
            </h3>
            <p className="text-xs font-mono text-[#A83B4D]">
              Syncing status &amp; telemetry
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3">
            {[0, 1, 2].map((skeletonIdx) => (
              <div
                key={skeletonIdx}
                className="p-4 rounded-xl bg-[#E9D9D0]/80 border border-[#670626]/10 animate-pulse flex flex-col gap-3"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="h-4 w-28 rounded bg-[#670626]/15" />
                  <div className="h-5 w-32 rounded-full bg-[#670626]/15" />
                </div>
                <div className="h-4 w-2/3 rounded bg-[#670626]/15" />
                <div className="h-2.5 w-full rounded-full bg-[#F7F1EA]" />
              </div>
            ))}
          </div>
        </div>
      ) : filteredReports.length === 0 ? (
        <div className="clay-surface p-12 text-center flex flex-col items-center justify-center gap-3 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 shadow-[0_14px_32px_rgba(74,4,26,0.22)]">
          <div className="w-14 h-14 rounded-2xl bg-[#E9D9D0] border border-[#670626]/20 flex items-center justify-center text-[#670626]">
            <FileClock className="w-6 h-6" />
          </div>
          <h3 className="text-lg font-black text-[#670626]">No Reports Found</h3>
          <p className="text-sm text-[#A83B4D] max-w-sm">
            {searchQuery ? `No matches for "${searchQuery}".` : 'No reports in this filter.'}
          </p>
          <Link to="/civilian/report" className="mt-2">
            <CivilianButton variant="danger" size="sm" className="text-sm">
              Submit Report Incident
            </CivilianButton>
          </Link>
        </div>
      ) : viewMode === 'card' ? (
        /* 6. CARD VIEW */
        <div className="flex flex-col gap-5">
          {filteredReports.map((r) => {
            const {
              normalizedStatus,
              pillLabel,
              currentStage,
              stageSubtext,
              badgeClass,
              dotClass,
              progressBarClass,
              progressWidthClass,
              progressPercent,
              isDispatched,
              isWorkingProgress
            } = getReportStatusProgression(r);
            const canonicalSeverity = normalizeIncidentSeverity(r.severity);
            const sevClass = SEVERITY_PILL_MAP[canonicalSeverity] || SEVERITY_PILL_MAP.Low;
            const resolvedStreet = resolveDisplayLocationLabel(r.locationLabel, r.latitude, r.longitude);
            const closureBadge = normalizedStatus === 'Done' ? getClosureApprovalBadge(r) : null;

            return (
              <div
                key={r.id}
                className="clay-surface p-5 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 hover:border-[#670626]/35 transition-all duration-200 shadow-[0_14px_34px_rgba(74,4,26,0.22)] flex flex-col gap-4"
              >
                {/* Header Row */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[#670626]/15 pb-3.5">
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-black text-[#670626] bg-[#E9D9D0] px-3 py-1 rounded-lg border border-[#670626]/20">
                        #{r.referenceCode}
                      </span>
                      <span
                        className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold uppercase border ${sevClass}`}
                      >
                        {canonicalSeverity}
                      </span>
                      <span className="text-xs font-mono text-[#A83B4D] font-semibold">
                        {r.claudeIncidentCategory === 'NonIncident' || r.pointerIconType === 'non-incident'
                          ? 'Non-Incident'
                          : r.category || 'VehicularAccident'}
                      </span>
                      {(r.editCount ?? 0) > 0 && (
                        <span
                          title={
                            r.lastEditedAtUtc
                              ? `Edited ${formatRelativeTime(r.lastEditedAtUtc)}`
                              : 'Edited'
                          }
                          className="px-2 py-0.5 rounded-md bg-[#E9D9D0] border border-[#670626]/20 text-[11px] font-mono font-bold text-[#670626]"
                        >
                          Edited
                        </span>
                      )}
                    </div>

                    <h2 className="text-lg font-black text-[#670626] mt-1">{r.title}</h2>
                    <span className="text-xs text-[#A83B4D] flex items-center gap-1.5 font-medium">
                      <MapPin className="w-4 h-4 text-[#670626] flex-shrink-0" />
                      <span>{resolvedStreet}</span>
                      <span className="text-[#670626]/40">/</span>
                      <span className="font-mono text-xs text-[#670626]">
                        {formatGpsCoord(r.latitude, r.longitude)}
                      </span>
                    </span>
                  </div>

                  {/* Status Pill & Approaching Unit */}
                  <div className="flex flex-col sm:items-end gap-1.5">
                    <span
                      className={`px-3.5 py-1 rounded-full text-xs font-mono font-bold uppercase border inline-flex items-center gap-1.5 ${badgeClass}`}
                    >
                      <span className={`w-2 h-2 rounded-full ${dotClass}`} />
                      <span>{pillLabel}</span>
                    </span>
                    <span className="text-xs font-mono text-[#A83B4D]">
                      Filed {formatRelativeTime(r.createdAt || r.submittedAt)}
                    </span>

                    {(normalizedStatus === 'Dispatched' || normalizedStatus === 'Working Progress') &&
                      r.allocatedUnitCode && (
                        <span
                          className={`mt-1 px-3 py-1 rounded-lg border font-mono text-xs font-bold flex items-center gap-1.5 ${
                            isWorkingProgress
                              ? 'bg-indigo-100 text-indigo-950 border-indigo-300'
                              : 'bg-sky-100 text-sky-950 border-sky-300'
                          }`}
                        >
                          {isWorkingProgress ? (
                            <Wrench className="w-4 h-4 text-[#4F46E5]" />
                          ) : (
                            <Ambulance className="w-4 h-4 text-[#0284C7]" />
                          )}
                          <span>{isWorkingProgress ? 'On Scene:' : 'En Route:'}</span>
                          <strong>{r.allocatedUnitCode}</strong>
                        </span>
                      )}

                    {isPendingReportedStatus(r) && (
                      <button
                        type="button"
                        onClick={() => setEditingReport(r)}
                        className="mt-1 px-3 py-1 rounded-lg bg-[#E9D9D0] hover:bg-[#670626] text-[#670626] hover:text-[#F7F1EA] border border-[#670626]/25 text-xs font-mono font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit Report</span>
                      </button>
                    )}

                    {normalizedStatus === 'Done' && (
                      <button
                        type="button"
                        onClick={() => handleOpenFeedbackModal(r)}
                        className="mt-1 text-xs font-mono text-[#670626] hover:text-[#4A041A] font-bold underline text-right inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Star className="w-3.5 h-3.5" />
                        <span>Rate Response</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Stepped Progression Bar */}
                {normalizedStatus === 'Rejected' ? (
                  <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/25 text-xs font-mono font-bold text-[#670626]">
                    Rejected during review.
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="font-bold text-[#670626] inline-flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${dotClass}`} />
                        <span>{stageSubtext}</span>
                      </span>
                      <span className={`px-2 py-0.5 rounded-md border font-black ${badgeClass}`}>
                        {progressPercent}%
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono font-bold">
                      <span
                        className={`inline-flex items-center gap-1.5 ${
                          currentStage === 0
                            ? 'text-amber-900'
                            : currentStage > 0
                            ? 'text-[#670626]'
                            : 'text-[#A83B4D]/60'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            currentStage === 0
                              ? 'bg-[#D97706] animate-pulse'
                              : currentStage > 0
                              ? 'bg-[#D97706]'
                              : 'bg-[#670626]/25'
                          }`}
                        />
                        <span>{REPORT_STAGE_LABELS[0]}</span>
                      </span>

                      <span
                        className={`inline-flex items-center gap-1.5 ${
                          currentStage === 1
                            ? 'text-emerald-900'
                            : currentStage > 1
                            ? 'text-[#670626]'
                            : 'text-[#A83B4D]/60'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            currentStage >= 1 ? 'bg-[#059669]' : 'bg-[#670626]/25'
                          }`}
                        />
                        <span>{REPORT_STAGE_LABELS[1]}</span>
                      </span>

                      <span
                        className={`inline-flex items-center gap-1.5 ${
                          isWorkingProgress
                            ? 'text-indigo-900'
                            : isDispatched
                            ? 'text-sky-900'
                            : currentStage >= 3
                            ? 'text-[#670626]'
                            : 'text-[#A83B4D]/60'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isWorkingProgress
                              ? 'bg-[#4F46E5] animate-pulse'
                              : isDispatched
                              ? 'bg-[#0284C7] animate-pulse'
                              : currentStage >= 3
                              ? 'bg-[#0284C7]'
                              : 'bg-[#670626]/25'
                          }`}
                        />
                        <span>{REPORT_STAGE_LABELS[2]}</span>
                      </span>

                      <span
                        className={`inline-flex items-center sm:justify-end gap-1.5 ${
                          currentStage >= 3 ? 'text-green-900' : 'text-[#A83B4D]/60'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            currentStage >= 3 ? 'bg-[#16A34A]' : 'bg-[#670626]/25'
                          }`}
                        />
                        <span>{REPORT_STAGE_LABELS[3]}</span>
                      </span>
                    </div>

                    <div className="relative w-full h-3 rounded-full bg-[#F7F1EA] border border-[#670626]/15 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-700 rounded-full ${progressWidthClass} ${progressBarClass}`}
                      />
                    </div>
                  </div>
                )}

                {/* Closure Summary & Approval Badge */}
                {normalizedStatus === 'Done' && closureBadge && (
                  <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-black text-[#670626] uppercase">
                        <CheckCircle2 className="w-4 h-4 text-[#670626]" />
                        <span>Closure Verification</span>
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border ${closureBadge.badgeClass}`}
                      >
                        {closureBadge.label}
                      </span>
                    </div>
                    {r.closureSummary && (
                      <p className="text-xs text-[#670626] leading-relaxed font-medium">
                        {r.closureSummary}
                      </p>
                    )}
                    {(r.closedAt || r.resolvedAt) && (
                      <span className="text-[11px] font-mono text-[#A83B4D]">
                        Completed {formatRelativeTime(r.closedAt || r.resolvedAt)}
                      </span>
                    )}
                  </div>
                )}

                {/* AI Vision Summary Strip */}
                {(r.claudeSituationSummary || r.claudeVisibleHazards || r.pointerIconType) && (
                  <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 flex flex-col gap-2 text-xs font-mono">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-black text-[#670626] uppercase">
                        <Sparkles className="w-3.5 h-3.5 text-[#670626]" />
                        <span>AI Vision</span>
                      </span>

                      <div className="flex flex-wrap items-center gap-2">
                        {(r.pointerIconType || r.claudeIncidentCategory) && (() => {
                          const pointerInput = {
                            category: r.category || r.claudeIncidentCategory,
                            detectedCategory: r.claudeIncidentCategory,
                            title: r.title,
                            description: r.claudeSituationSummary || r.note,
                            pointerIconType: r.pointerIconType,
                            aiVerificationStatus: r.aiVerificationStatus
                          };
                          const resolvedIconKey = resolveAccuratePointerIconKey(pointerInput);
                          return (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/25 text-[#670626] font-bold uppercase">
                              {renderPointerIconBadge(pointerInput)}
                              <span>{resolvedIconKey === 'non-incident' ? 'Non-Incident' : resolvedIconKey}</span>
                            </span>
                          );
                        })()}
                        <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#A83B4D]/40 text-[#A83B4D] font-bold">
                          {r.claudeModelUsed || 'AI Reviewing'}
                        </span>
                      </div>
                    </div>

                    {(r.claudeSituationSummary || r.claudeVisibleHazards) && (
                      <div className="font-sans text-xs text-[#670626] leading-relaxed">
                        {r.claudeSituationSummary && (
                          <p>
                            <strong className="font-mono text-[#A83B4D] uppercase">Situation: </strong>
                            {r.claudeSituationSummary}
                          </p>
                        )}
                        {r.claudeVisibleHazards && (
                          <p className="mt-0.5">
                            <strong className="font-mono text-[#A83B4D] uppercase">Hazards: </strong>
                            {r.claudeVisibleHazards}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Note and Photo Lightbox Trigger */}
                <div className="flex flex-col sm:flex-row items-start justify-between gap-4">
                  {r.note && (
                    <p className="text-sm text-[#670626] bg-[#E9D9D0] p-3.5 rounded-xl border border-[#670626]/15 flex-1 leading-relaxed">
                      <span className="text-[#A83B4D] font-mono text-xs uppercase font-bold block mb-1">
                        Notes:
                      </span>
                      {r.note}
                    </p>
                  )}

                  {r.imageUrl && (
                    <div className="flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => setLightboxImageUrl(r.imageUrl || null)}
                        className="group relative w-24 h-24 rounded-xl overflow-hidden border border-[#670626]/25 hover:border-[#670626] transition-all shadow-sm block cursor-pointer"
                      >
                        <AuthenticatedImage
                          src={r.imageUrl}
                          cacheKey={r.id}
                          alt="Incident scene capture"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                        />
                        <div className="absolute inset-0 bg-[#4A041A]/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1 text-[#F7F1EA] text-xs font-mono font-bold">
                          <ZoomIn className="w-3.5 h-3.5" />
                          <span>Zoom</span>
                        </div>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* 7. TABLE VIEW */
        <div className="clay-surface rounded-2xl border border-[#670626]/15 overflow-hidden bg-[#F7F1EA] text-[#670626] shadow-[0_14px_34px_rgba(74,4,26,0.22)]">
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-sm">
              <thead className="bg-[#E9D9D0] border-b border-[#670626]/15 text-[#670626] uppercase text-xs tracking-wider">
                <tr>
                  <th className="p-4">Ref</th>
                  <th className="p-4">Title &amp; Location</th>
                  <th className="p-4">Category</th>
                  <th className="p-4">Severity</th>
                  <th className="p-4">Status</th>
                  <th className="p-4">Unit</th>
                  <th className="p-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#670626]/10 bg-[#F7F1EA]">
                {filteredReports.map((r) => {
                  const { normalizedStatus, pillLabel, badgeClass, dotClass } =
                    getReportStatusProgression(r);
                  const canonicalSeverity = normalizeIncidentSeverity(r.severity);
                  const sevClass = SEVERITY_PILL_MAP[canonicalSeverity] || SEVERITY_PILL_MAP.Low;
                  const resolvedStreet = resolveDisplayLocationLabel(r.locationLabel, r.latitude, r.longitude);

                  return (
                    <tr key={r.id} className="hover:bg-[#E9D9D0]/55 transition-colors">
                      <td className="p-4 text-[#670626] font-black whitespace-nowrap">
                        #{r.referenceCode}
                      </td>
                      <td className="p-4 max-w-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-sans font-bold text-[#670626] truncate">
                            {r.title}
                          </span>
                          {(r.editCount ?? 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[10px] font-mono font-bold text-[#670626] shrink-0">
                              Edited
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-[#A83B4D] truncate block">
                          {resolvedStreet}
                        </span>
                      </td>
                      <td className="p-4 text-[#670626] whitespace-nowrap text-xs">
                        {r.claudeIncidentCategory === 'NonIncident' || r.pointerIconType === 'non-incident'
                          ? 'Non-Incident'
                          : r.category}
                      </td>
                      <td className="p-4 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold uppercase border ${sevClass}`}
                        >
                          {canonicalSeverity}
                        </span>
                      </td>
                      <td className="p-4 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-bold border inline-flex items-center gap-1.5 ${badgeClass}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                          <span>{pillLabel}</span>
                        </span>
                      </td>
                      <td className="p-4 text-[#670626] whitespace-nowrap">
                        {r.allocatedUnitCode ? (
                          <span className="font-bold text-[#670626]">{r.allocatedUnitCode}</span>
                        ) : (
                          <span className="text-[#A83B4D]">Unassigned</span>
                        )}
                      </td>
                      <td className="p-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2">
                          {isPendingReportedStatus(r) && (
                            <button
                              type="button"
                              onClick={() => setEditingReport(r)}
                              className="px-3 py-1.5 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] hover:bg-[#670626] hover:text-[#F7F1EA] text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Edit Report</span>
                            </button>
                          )}
                          {r.imageUrl && (
                            <button
                              type="button"
                              onClick={() => setLightboxImageUrl(r.imageUrl || null)}
                              className="px-3 py-1.5 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] hover:bg-[#670626] hover:text-[#F7F1EA] text-xs font-bold cursor-pointer transition-colors"
                            >
                              Photo
                            </button>
                          )}
                          {isPendingReportedStatus(r) && (
                      <button
                        type="button"
                        onClick={() => setEditingReport(r)}
                        className="mt-1 px-3 py-1 rounded-lg bg-[#E9D9D0] hover:bg-[#670626] text-[#670626] hover:text-[#F7F1EA] border border-[#670626]/25 text-xs font-mono font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit Report</span>
                      </button>
                    )}

                    {normalizedStatus === 'Done' && (
                            <button
                              type="button"
                              onClick={() => handleOpenFeedbackModal(r)}
                              className="px-3 py-1.5 rounded-lg bg-[#670626] text-[#F7F1EA] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Star className="w-3.5 h-3.5" />
                              <span>Rate</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Citizen Response Quality Rating Modal */}
      <CivilianModalCard
        isOpen={Boolean(selectedFeedbackReport)}
        onClose={() => setSelectedFeedbackReport(null)}
        title="Rate Response"
        size="sm"
      >
        {selectedFeedbackReport && (
          <div className="flex flex-col gap-4 text-[#670626]">
            <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 text-sm font-mono">
              <span className="text-[#A83B4D] block mb-0.5 text-xs font-bold">Mark as Done:</span>
              <span className="font-black text-[#670626] block">
                #{selectedFeedbackReport.referenceCode} - {selectedFeedbackReport.title}
              </span>
              <span className="text-[#A83B4D] text-xs block mt-1">
                Unit: {selectedFeedbackReport.allocatedUnitCode || 'Municipal Unit'}
              </span>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-sm font-bold text-[#670626]">Rating</span>
              <div className="flex items-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setFeedbackRating(star)}
                    className="p-1 transition-transform hover:scale-125 cursor-pointer"
                    aria-label={`Rate ${star} stars`}
                  >
                    <Star
                      className={`w-6 h-6 ${
                        star <= feedbackRating
                          ? 'fill-[#670626] text-[#670626]'
                          : 'text-[#A83B4D]/40'
                      }`}
                    />
                  </button>
                ))}
                <span className="ml-2 font-mono text-sm font-bold text-[#670626]">
                  {feedbackRating}/5
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="report-feedback-comments" className="text-sm font-bold text-[#670626]">
                Comments <span className="text-[#A83B4D] font-normal">(Optional)</span>
              </label>
              <textarea
                id="report-feedback-comments"
                name="report-feedback-comments"
                value={feedbackComment}
                onChange={(e) => setFeedbackComment(e.target.value)}
                rows={3}
                placeholder="Arrival time and responder notes..."
                className="px-3.5 py-2.5 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626] leading-relaxed"
              />
            </div>

            {feedbackError && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-[#670626] text-[#F7F1EA] text-xs font-mono font-bold flex items-center gap-2"
              >
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span>{feedbackError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <CivilianButton
                variant="primary"
                size="md"
                isLoading={isSubmittingFeedback}
                onClick={handleSubmitFeedback}
                className="flex-1 text-sm"
              >
                {isSubmittingFeedback ? 'Saving Feedback...' : 'Submit Feedback'}
              </CivilianButton>
              <CivilianButton
                variant="outline"
                size="md"
                onClick={() => setSelectedFeedbackReport(null)}
              >
                Cancel
              </CivilianButton>
            </div>
          </div>
        )}
      </CivilianModalCard>

      {/* Image Lightbox Modal */}
      <ImageLightboxModal
        isOpen={Boolean(lightboxImageUrl)}
        imageUrl={lightboxImageUrl}
        onClose={() => setLightboxImageUrl(null)}
        title="Incident Evidence"
      />

      {/* Edit Pending Report Modal */}
      <EditReportModal
        isOpen={Boolean(editingReport)}
        onClose={() => setEditingReport(null)}
        report={editingReport}
        onSaved={(updated: ReportItem) => {
          const enriched = enrichReportWithAiCache(updated as ExtendedReportItem);
          setReports((prev) =>
            prev.map((item) => (item.id === enriched.id ? { ...item, ...enriched } : item))
          );
          setEditingReport(null);
          setFeedbackSuccessToast(`Report #${updated.referenceCode} updated.`);
          window.setTimeout(() => setFeedbackSuccessToast(null), 5000);
        }}
      />
    </div>
  );
};

export default MyReportsHistory;
