// [Layer: UserRoles/Features/Pages/AdminsPanel]
// AdminDashboard.tsx -- LDRRMO Executive Command & Control Dashboard
// Stitch Official Cherry (#670626) / Warm Ivory (#F7F1EA) / Soft Beige (#E9D9D0) / Muted Cherry (#A83B4D) Clay Design System.
// Wires getStandbyAutoDispatch (ClaudeAutoDispatchResponderStrategy / Haversine nearest-unit ranking)
// for Nearby Available Units sorted by distance (km) with 1-click Auto-Dispatch on active incidents.
// Preserves all E2E contracts: ENLARGE, VIEW ALL, Incident Trend card, [data-x-labels], [data-y-ticks].
// Strictly 100% arrow lambdas (=>), ZERO 'any', ZERO emojis.

import React, { useState, useEffect, FC, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ShieldCheck,
  Users,
  Radio,
  Navigation,
  Crosshair,
  Maximize2,
  Eye,
  Zap,
  Send,
  CheckCircle2,
  MapPin,
  XCircle,
  X,
  User,
  Sliders
} from 'lucide-react';
import { getAllReports, sendNonIncidentWarning, ReportItem, DispatchedUnitSummary } from '@/Endpoints/reportsApi';
import { getIncidentFixtures, allocateReportUnit, IncidentFixture } from '@/Endpoints/adminGovernanceApi';
import { getDutyRoster, DutyUnit, getDispatchRequests, DispatchRequestRecord } from '@/Endpoints/responderOpsApi';
import {
  ASIA_MANILA_OFFSET_MS,
  getAnalyticsSummary,
  parseUtcTimestamp,
  toManilaDate,
  toManilaParts,
  buildAgencyWorkloadFromReports,
  AnalyticsSummaryDto
} from '@/Endpoints/analyticsApi';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import {
  SatelliteCommandMap,
  MapMarker,
  ResponderMapUnit,
  IncidentPinData
} from '@/Shared/SatelliteCommandMap';
import { DeployRespondersModal } from '@/Shared/DeployRespondersModal';
import {
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses,
  resolveIncidentInvolvedAgencies
} from '@/Shared/radarPointerCategories';
import { LinearCurveyChart, BarGraphChart, PieGraphChart } from '@/Shared/Charts';
import { Dropdown, isIncidentAlreadyDispatched } from '@/Shared';
import { isFieldResponderAgencyCode } from '@/Shared/dispatchStateHelpers';
import { useReportEventBus } from '@/Hooks/useReportEventBus';
import { useValueRefreshAuto } from '@/Hooks/useValueRefreshAuto';
import {
  calculateHaversineDistanceKm,
  calculateDynamicEtaMinutes,
  KATIPUNAN_BASE_COORDS
} from '@/Libs/Map/mapAccuracy';
import { AdminButton } from './Shared/AdminButton';
import { AdminModalCard } from './Shared/AdminModalCard';
import {
  CLAY_SURFACE,
  CLAY_WELL,
  formatIncidentStatusBadge,
  runStandbyAutoDispatch,
  type RankedAvailableUnit,
  type StandbyAutoDispatchOutput
} from './Shared/adminCommandHelpers';

export interface NearestUnitCalculation {
  unit: DutyUnit;
  distanceKm: number;
  etaMinutes: number;
}

export { calculateHaversineDistanceKm, calculateDynamicEtaMinutes } from '@/Libs/Map/mapAccuracy';

export const findNearestResponderUnit = (
  incidentLat: number,
  incidentLng: number,
  roster: DutyUnit[]
): NearestUnitCalculation | null => {
  const eligibleUnits = roster.filter(
    (u) =>
      isFieldResponderAgencyCode(u.agency) &&
      typeof u.baseLatitude === 'number' &&
      typeof u.baseLongitude === 'number' &&
      u.status !== 'OffDuty'
  );
  if (eligibleUnits.length === 0) return null;

  let bestUnit: DutyUnit = eligibleUnits[0];
  let bestDistance = calculateHaversineDistanceKm(
    incidentLat,
    incidentLng,
    bestUnit.baseLatitude,
    bestUnit.baseLongitude
  );

  for (let i = 1; i < eligibleUnits.length; i += 1) {
    const unit = eligibleUnits[i];
    const dist = calculateHaversineDistanceKm(
      incidentLat,
      incidentLng,
      unit.baseLatitude,
      unit.baseLongitude
    );
    if (dist < bestDistance) {
      bestDistance = dist;
      bestUnit = unit;
    }
  }

  return {
    unit: bestUnit,
    distanceKm: bestDistance,
    etaMinutes: calculateDynamicEtaMinutes(bestDistance)
  };
};

const filterReportsByTimeHorizon = (items: ReportItem[], horizon: string): ReportItem[] => {
  const nowUtc = Date.now();
  const nowPht = new Date(nowUtc + ASIA_MANILA_OFFSET_MS);

  return items.filter((r) => {
    const utc = parseUtcTimestamp(r.createdAt);
    if (!utc) return horizon !== '24h' && horizon !== '7d';
    const dPht = new Date(utc.getTime() + ASIA_MANILA_OFFSET_MS);

    if (horizon === '24h') {
      return nowUtc - utc.getTime() <= 24 * 60 * 60 * 1000;
    }
    if (horizon === '7d') {
      return nowUtc - utc.getTime() <= 7 * 24 * 60 * 60 * 1000;
    }
    if (horizon.startsWith('week_')) {
      const dayMap: Record<string, number> = {
        week_sun: 0,
        week_mon: 1,
        week_tue: 2,
        week_wed: 3,
        week_thu: 4,
        week_fri: 5,
        week_sat: 6
      };
      const targetDay = dayMap[horizon];
      if (targetDay !== undefined) {
        return nowUtc - utc.getTime() <= 7 * 24 * 60 * 60 * 1000 && dPht.getUTCDay() === targetDay;
      }
      return nowUtc - utc.getTime() <= 7 * 24 * 60 * 60 * 1000;
    }
    if (horizon === 'month_30') {
      return nowUtc - utc.getTime() <= 30 * 24 * 60 * 60 * 1000;
    }
    if (horizon.startsWith('month_')) {
      const monthMap: Record<string, number> = {
        month_jan: 0,
        month_feb: 1,
        month_mar: 2,
        month_apr: 3,
        month_may: 4,
        month_jun: 5,
        month_jul: 6,
        month_aug: 7,
        month_sep: 8,
        month_oct: 9,
        month_nov: 10,
        month_dec: 11
      };
      const targetMonth = monthMap[horizon];
      if (targetMonth !== undefined) {
        return dPht.getUTCFullYear() === nowPht.getUTCFullYear() && dPht.getUTCMonth() === targetMonth;
      }
      return true;
    }
    if (horizon.startsWith('year_')) {
      const yearNum = Number(horizon.replace('year_', ''));
      return Number.isFinite(yearNum) ? dPht.getUTCFullYear() === yearNum : true;
    }
    return true;
  });
};

const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const WEEKDAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const buildTrendSeriesForHorizon = (
  reports: ReportItem[],
  horizon: string
): { points: { label: string; value: number }[]; subtitle: string } => {
  const filtered = filterReportsByTimeHorizon(reports, horizon);
  const nowPht = new Date(Date.now() + ASIA_MANILA_OFFSET_MS);

  if (horizon === '7d') {
    const daySlots: { key: string; label: string; count: number }[] = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const slotDate = new Date(Date.UTC(nowPht.getUTCFullYear(), nowPht.getUTCMonth(), nowPht.getUTCDate() - offset));
      const key = `${slotDate.getUTCFullYear()}-${slotDate.getUTCMonth()}-${slotDate.getUTCDate()}`;
      daySlots.push({ key, label: WEEKDAY_NAMES_SHORT[slotDate.getUTCDay()], count: 0 });
    }
    filtered.forEach((r) => {
      const dPht = toManilaDate(r.createdAt);
      if (!dPht) return;
      const key = `${dPht.getUTCFullYear()}-${dPht.getUTCMonth()}-${dPht.getUTCDate()}`;
      const match = daySlots.find((s) => s.key === key);
      if (match) match.count += 1;
    });
    return {
      points: daySlots.map((s) => ({ label: s.label, value: s.count })),
      subtitle: 'Last 7 days (PHT)'
    };
  }

  if (horizon === 'month_30') {
    const windowDays = 30;
    const bucketCount = 6;
    const spanDays = 5;
    const startMs = Date.UTC(nowPht.getUTCFullYear(), nowPht.getUTCMonth(), nowPht.getUTCDate() - (windowDays - 1));
    const labels: string[] = [];
    const counts = new Array<number>(bucketCount).fill(0);

    for (let i = 0; i < bucketCount; i += 1) {
      const bucketDate = new Date(startMs + i * spanDays * 24 * 60 * 60 * 1000);
      labels.push(`${MONTH_NAMES_SHORT[bucketDate.getUTCMonth()]} ${bucketDate.getUTCDate()}`);
    }

    filtered.forEach((r) => {
      const dPht = toManilaDate(r.createdAt);
      if (!dPht) return;
      const diffDays = Math.floor((dPht.getTime() - startMs) / (24 * 60 * 60 * 1000));
      if (diffDays >= 0 && diffDays < windowDays) {
        const idx = Math.min(bucketCount - 1, Math.floor(diffDays / spanDays));
        counts[idx] += 1;
      }
    });

    return {
      points: labels.map((label, idx) => ({ label, value: counts[idx] })),
      subtitle: 'Last 30 days (PHT)'
    };
  }

  if (horizon.startsWith('month_')) {
    const weekBuckets: Record<string, number> = { Wk1: 0, Wk2: 0, Wk3: 0, Wk4: 0, Wk5: 0 };
    filtered.forEach((r) => {
      const dPht = toManilaDate(r.createdAt);
      if (!dPht) return;
      const day = dPht.getUTCDate();
      if (day <= 7) weekBuckets.Wk1 += 1;
      else if (day <= 14) weekBuckets.Wk2 += 1;
      else if (day <= 21) weekBuckets.Wk3 += 1;
      else if (day <= 28) weekBuckets.Wk4 += 1;
      else weekBuckets.Wk5 += 1;
    });
    const monthToken = horizon.replace('month_', '').toUpperCase();
    return {
      points: Object.entries(weekBuckets).map(([label, value]) => ({ label, value })),
      subtitle: `${monthToken} weekly breakdown (PHT)`
    };
  }

  if (horizon.startsWith('year_')) {
    const counts = new Array<number>(12).fill(0);
    filtered.forEach((r) => {
      const dPht = toManilaDate(r.createdAt);
      if (!dPht) return;
      counts[dPht.getUTCMonth()] += 1;
    });
    const yearLabel = horizon.replace('year_', '');
    return {
      points: MONTH_NAMES_SHORT.map((label, idx) => ({ label, value: counts[idx] })),
      subtitle: `${yearLabel} monthly volume (PHT)`
    };
  }

  const hourBuckets: Record<string, number> = {
    '00:00': 0,
    '04:00': 0,
    '08:00': 0,
    '12:00': 0,
    '16:00': 0,
    '20:00': 0
  };
  filtered.forEach((r) => {
    const parts = toManilaParts(r.createdAt);
    if (!parts) return;
    const hour = parts.hour;
    if (hour < 4) hourBuckets['00:00'] += 1;
    else if (hour < 8) hourBuckets['04:00'] += 1;
    else if (hour < 12) hourBuckets['08:00'] += 1;
    else if (hour < 16) hourBuckets['12:00'] += 1;
    else if (hour < 20) hourBuckets['16:00'] += 1;
    else hourBuckets['20:00'] += 1;
  });

  const subtitle = horizon.startsWith('week_')
    ? `${horizon.replace('week_', '').toUpperCase()} hourly (PHT)`
    : '24-hour volume (PHT)';

  return {
    points: Object.entries(hourBuckets).map(([label, value]) => ({ label, value })),
    subtitle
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

const AGENCY_PILL_CLASSES: Record<string, string> = {
  PNP: 'bg-blue-100 text-blue-900 border border-blue-700/30',
  RHU: 'bg-sky-100 text-sky-900 border border-sky-700/30',
  FIRE: 'bg-orange-100 text-orange-900 border border-orange-700/30',
  ALL: 'bg-[#E9D9D0] text-[#670626] border border-[#670626]/30'
};

const getAgencyVisibilityTokens = (rep: ReportItem): string[] => {
  if (isNonIncidentReport(rep)) return [];
  const agencies = resolveIncidentInvolvedAgencies({
    visibilityScope: rep.visibilityScope,
    involvedAgencies: rep.involvedAgencies,
    recommendedAgencyUnit: rep.recommendedAgencyUnit,
    category: rep.category,
    title: rep.title,
    description: rep.note,
    severity: rep.severity,
    allocatedUnitCode: rep.allocatedUnitCode
  });
  if (agencies.length === 0) return [];
  return agencies.length === 3 ? ['ALL'] : agencies;
};

const toIncidentPinData = (rep: ReportItem): IncidentPinData => {
  const lat = Number(rep.currentLatitude ?? rep.latitude ?? KATIPUNAN_BASE_COORDS.latitude);
  const lng = Number(rep.currentLongitude ?? rep.longitude ?? KATIPUNAN_BASE_COORDS.longitude);
  const resolvedPlace = resolveDisplayLocationLabel(rep.locationLabel, lat, lng);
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

export const AdminDashboard: FC = () => {
  const navigate = useNavigate();
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [fixtures, setFixtures] = useState<IncidentFixture[]>([]);
  const [roster, setRoster] = useState<DutyUnit[]>([]);
  const [dispatchRequests, setDispatchRequests] = useState<DispatchRequestRecord[]>([]);
  const [analyticsSummary, setAnalyticsSummary] = useState<AnalyticsSummaryDto | null>(null);
  const [isViewAllModalOpen, setIsViewAllModalOpen] = useState<boolean>(false);

  // Nearby Auto-Dispatch (Instructor #8)
  const [focusedIncidentId, setFocusedIncidentId] = useState<string>('');
  const [autoDispatchOutput, setAutoDispatchOutput] = useState<StandbyAutoDispatchOutput | null>(null);
  const [isAutoDispatchingId, setIsAutoDispatchingId] = useState<string | null>(null);
  const [sendingWarningId, setSendingWarningId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [deployModalIncident, setDeployModalIncident] = useState<IncidentPinData | null>(null);
  const [deployModalMode, setDeployModalMode] = useState<'deploy' | 'modify'>('deploy');

  // Time horizon dropdown filters for charts
  const [curveTimeHorizon, setCurveTimeHorizon] = useState<string>('24h');
  const [severityTimeHorizon, setSeverityTimeHorizon] = useState<string>('24h');
  const [agencyTimeHorizon, setAgencyTimeHorizon] = useState<string>('24h');

  const timeHorizonOptions = [
    { value: '24h', label: '24 Hours (Live)' },
    { value: '7d', label: 'Last 7 Days' },
    { value: 'week_mon', label: 'Week: Monday' },
    { value: 'week_tue', label: 'Week: Tuesday' },
    { value: 'week_wed', label: 'Week: Wednesday' },
    { value: 'week_thu', label: 'Week: Thursday' },
    { value: 'week_fri', label: 'Week: Friday' },
    { value: 'week_sat', label: 'Week: Saturday' },
    { value: 'week_sun', label: 'Week: Sunday' },
    { value: 'month_30', label: 'Month: 30/31 Days' },
    { value: 'month_jan', label: 'Month: January' },
    { value: 'month_feb', label: 'Month: February' },
    { value: 'month_mar', label: 'Month: March' },
    { value: 'month_apr', label: 'Month: April' },
    { value: 'month_may', label: 'Month: May' },
    { value: 'month_jun', label: 'Month: June' },
    { value: 'month_jul', label: 'Month: July' },
    { value: 'month_aug', label: 'Month: August' },
    { value: 'month_sep', label: 'Month: September' },
    { value: 'month_oct', label: 'Month: October' },
    { value: 'month_nov', label: 'Month: November' },
    { value: 'month_dec', label: 'Month: December' },
    { value: `year_${new Date().getFullYear() - 1}`, label: `Year: ${new Date().getFullYear() - 1}` },
    { value: `year_${new Date().getFullYear()}`, label: `Year: ${new Date().getFullYear()}` }
  ];

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  }, []);

  const loadData = useCallback(async () => {
    try {
      const [r, f, u, s, dr] = await Promise.all([
        getAllReports().catch(() => [] as ReportItem[]),
        getIncidentFixtures().catch(() => [] as IncidentFixture[]),
        getDutyRoster().catch(() => [] as DutyUnit[]),
        getAnalyticsSummary().catch(() => null as AnalyticsSummaryDto | null),
        getDispatchRequests().catch(() => [] as DispatchRequestRecord[])
      ]);
      setReports(Array.isArray(r) ? r : []);
      setFixtures(Array.isArray(f) ? f : []);
      setRoster(Array.isArray(u) ? u.filter((unit) => isFieldResponderAgencyCode(unit.agency)) : []);
      setAnalyticsSummary(s || null);
      setDispatchRequests(Array.isArray(dr) ? dr : []);
    } catch (err) {
      console.error('[AdminDashboard] Failed to load telemetry:', err);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useReportEventBus(() => {
    void loadData();
  });

  useValueRefreshAuto(loadData, { intervalMs: 8000 });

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
      const match = activeIncidents.find((r) => r.id === focusedIncidentId);
      if (match) return match;
    }
    return activeIncidents[0] || reports.find((r) => !isNonIncidentReport(r)) || null;
  }, [focusedIncidentId, activeIncidents, reports]);

  // Wire getStandbyAutoDispatch (ClaudeAutoDispatchResponderStrategy / Haversine nearest-unit ranking)
  useEffect(() => {
    if (!focusedIncident || roster.length === 0) {
      setAutoDispatchOutput(null);
      return;
    }
    let cancelled = false;

    const rankUnits = async () => {
      const result = await runStandbyAutoDispatch(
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
        setAutoDispatchOutput(result);
      }
    };

    void rankUnits();
    return () => {
      cancelled = true;
    };
  }, [focusedIncident, roster]);

  const handleSendNonIncidentWarning = async (inc: ReportItem): Promise<void> => {
    setSendingWarningId(inc.id);
    try {
      const res = await sendNonIncidentWarning({
        reportId: inc.id,
        reason: inc.claudeVisibleHazards || inc.claudeSituationSummary || undefined
      });
      setErrorBanner(null);
      window.dispatchEvent(
        new CustomEvent('resqtrack:report', {
          detail: { id: inc.id, reportId: inc.id, referenceCode: inc.referenceCode, title: inc.title }
        })
      );
      showToast(res?.message || `Non-incident warning sent for ${inc.referenceCode || inc.title}.`);
      await loadData();
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error
          ? err.message
          : `Failed to send non-incident warning for ${inc.referenceCode || inc.title}.`;
      console.error('[AdminDashboard] Non-incident warning error:', err);
      setErrorBanner(errMsg);
      showToast(errMsg);
    } finally {
      setSendingWarningId(null);
    }
  };

  const handleOneClickAutoDispatch = async (inc: ReportItem, preferredUnitCode?: string): Promise<void> => {
    if (isNonIncidentReport(inc)) {
      return;
    }
    setIsAutoDispatchingId(inc.id);
    try {
      const dispatchBaseRequest = {
        incidentId: 0,
        targetReportId: inc.id,
        incidentLat: Number(inc.currentLatitude ?? inc.latitude ?? KATIPUNAN_BASE_COORDS.latitude),
        incidentLng: Number(inc.currentLongitude ?? inc.longitude ?? KATIPUNAN_BASE_COORDS.longitude),
        incidentType: inc.category,
        severity: inc.severity,
        requiredAgencyType: inc.recommendedAgencyUnit || undefined,
        requestedAgencies: inc.involvedAgencies
      };

      let chosenRanked: RankedAvailableUnit | null = null;
      let dispatchedUnitsCount = 0;
      let dispatchedUnitsSummary = '';

      if (preferredUnitCode) {
        const dispatchPlan = await runStandbyAutoDispatch(
          { ...dispatchBaseRequest, applyDispatch: false },
          roster
        );
        chosenRanked =
          dispatchPlan.rankedUnits.find((u) => u.unit.unitCode === preferredUnitCode) ||
          dispatchPlan.selectedUnit;

        if (!chosenRanked) {
          const noUnitMsg = 'No units in range.';
          setErrorBanner(noUnitMsg);
          showToast(noUnitMsg);
          return;
        }

        await allocateReportUnit(inc.id, chosenRanked.unit.id);
      } else {
        const dispatchPlan = await runStandbyAutoDispatch(
          { ...dispatchBaseRequest, applyDispatch: true },
          roster
        );
        chosenRanked = dispatchPlan.selectedUnit;
        if (dispatchPlan.dispatchedUnits && dispatchPlan.dispatchedUnits.length > 0) {
          dispatchedUnitsCount = dispatchPlan.dispatchedUnits.length;
          dispatchedUnitsSummary = dispatchPlan.dispatchedUnits.map((du) => du.unitCode).join(', ');
        }

        if (!chosenRanked) {
          const noUnitMsg =
            dispatchPlan.tacticalAiReasoning || 'No units in range.';
          setErrorBanner(noUnitMsg);
          showToast(noUnitMsg);
          return;
        }
      }

      setErrorBanner(null);
      setReports((prev) =>
        prev.map((r) =>
          r.id === inc.id
            ? {
                ...r,
                status: 'Allocated',
                allocatedUnitId: chosenRanked.unit.id,
                allocatedUnitCode: chosenRanked.unit.unitCode
              }
            : r
        )
      );
      window.dispatchEvent(
        new CustomEvent('resqtrack:report', {
          detail: {
            id: inc.id,
            reportId: inc.id,
            referenceCode: inc.referenceCode,
            title: inc.title,
            category: inc.category,
            targetUnit: chosenRanked.unit.unitCode,
            status: 'Allocated'
          }
        })
      );
      showToast(
        dispatchedUnitsCount > 1 && dispatchedUnitsSummary
          ? `Dispatched ${dispatchedUnitsSummary}`
          : `Dispatched ${chosenRanked.unit.unitCode} (${chosenRanked.distanceKm} km, ~${chosenRanked.etaMinutes}m)`
      );
      await loadData();
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error
          ? err.message
          : `Failed to auto-dispatch unit to ${inc.referenceCode || inc.title}.`;
      console.error('[AdminDashboard] Auto-dispatch error:', err);
      setErrorBanner(errMsg);
      showToast(errMsg);
    } finally {
      setIsAutoDispatchingId(null);
    }
  };

  const markers: MapMarker[] = useMemo(() => [
    ...fixtures.map((fix) => ({
      id: fix.id,
      lat: fix.latitude,
      lng: fix.longitude,
      title: fix.title,
      type: 'fixture' as const,
      category: fix.category,
      agency: fix.assignedUnitType,
      locationLabel: resolveDisplayLocationLabel(undefined, fix.latitude, fix.longitude)
    })),
    ...reports.map((rep) => ({
      id: rep.id,
      lat: Number(rep.currentLatitude ?? rep.latitude),
      lng: Number(rep.currentLongitude ?? rep.longitude),
      title: rep.title,
      status: rep.status || 'Reported',
      type: 'incident' as const,
      category: rep.category,
      severity: rep.severity,
      ipAddress: rep.submittedIpAddress || undefined,
      reporterContactNumber: rep.reporterContactNumber?.trim() || null,
      reportedAt: rep.createdAt,
      evidenceUrl: rep.hasImage ? (rep.imageUrl || `/api/reports/${rep.id}/image`) : undefined,
      verifiedAt: rep.verifiedAt,
      resolvedAt: rep.resolvedAt,
      closedAt: rep.closedAt,
      aiVerificationStatus: rep.aiVerificationStatus,
      closureSummary: rep.closureSummary,
      closureApprovalMode: rep.closureApprovalMode,
      taggedColleagues: rep.taggedColleagues,
      pointerIconType: rep.pointerIconType ?? undefined,
      visibilityScope: rep.visibilityScope,
      involvedAgencies: rep.involvedAgencies,
      isBlurry: Boolean(rep.isBlurry),
      requiresManualVerification: rep.requiresManualVerification,
      gpsAccuracyMeters: rep.gpsAccuracyMeters ?? undefined,
      locationLabel: resolveDisplayLocationLabel(
        rep.locationLabel,
        Number(rep.currentLatitude ?? rep.latitude),
        Number(rep.currentLongitude ?? rep.longitude)
      ),
      description: rep.note || undefined,
      allocatedUnitId: rep.allocatedUnitId,
      allocatedUnitCode: rep.allocatedUnitCode,
      dispatchedUnits: rep.dispatchedUnits
    })),
    ...roster
      .filter(
        (u) =>
          isFieldResponderAgencyCode(u.agency) &&
          typeof u.baseLatitude === 'number' &&
          typeof u.baseLongitude === 'number'
      )
      .map((u) => ({
        id: u.id,
        lat: u.baseLatitude,
        lng: u.baseLongitude,
        title: `${u.unitCode} - ${u.unitName} (${u.status})`,
        type: 'gps' as const,
        agency: u.agency,
        status: u.status,
        locationLabel: resolveDisplayLocationLabel(undefined, u.baseLatitude, u.baseLongitude)
      }))
  ], [fixtures, reports, roster]);

  const mapResponders: ResponderMapUnit[] = useMemo(
    () =>
      roster
        .filter(
          (u) =>
            isFieldResponderAgencyCode(u.agency) &&
            typeof u.baseLatitude === 'number' &&
            typeof u.baseLongitude === 'number'
        )
        .map((u) => ({
          id: u.id,
          unitCode: u.unitCode,
          name: `${u.unitCode} - ${u.unitName}`,
          lat: u.baseLatitude,
          lng: u.baseLongitude,
          status: u.status,
          agency: u.agency
        })),
    [roster]
  );

  const { points: chartCurveData, subtitle: curveHorizonSubtitle } = useMemo(
    () => buildTrendSeriesForHorizon(reports, curveTimeHorizon),
    [reports, curveTimeHorizon]
  );

  const severityData = useMemo(() => {
    const filtered = filterReportsByTimeHorizon(reports, severityTimeHorizon);
    const low = filtered.filter((r) => normalizeIncidentSeverity(r.severity) === 'Low').length;
    const med = filtered.filter((r) => normalizeIncidentSeverity(r.severity) === 'Medium').length;
    const high = filtered.filter((r) => normalizeIncidentSeverity(r.severity) === 'High').length;
    const crit = filtered.filter((r) => normalizeIncidentSeverity(r.severity) === 'Critical').length;

    return [
      { label: 'Low', value: low, color: '#10b981' },
      { label: 'Medium', value: med, color: '#f59e0b' },
      { label: 'High', value: high, color: '#ea580c' },
      { label: 'Critical', value: crit, color: '#670626' }
    ];
  }, [reports, severityTimeHorizon]);

  const agencyData = useMemo(() => {
    const filtered = filterReportsByTimeHorizon(reports, agencyTimeHorizon);
    return buildAgencyWorkloadFromReports(filtered).map((item) => ({
      label: item.label,
      value: item.value,
      color: item.color
    }));
  }, [reports, agencyTimeHorizon]);

  const totalReportsCount = analyticsSummary?.totalIncidents ?? reports.length;
  const unallocatedQueueCount = reports.filter((r) => {
    const st = (r.status || '').toLowerCase();
    return !r.allocatedUnitId && st !== 'resolved' && st !== 'closed' && st !== 'rejected';
  }).length;
  const onDutyCount = roster.filter((u) => u.status === 'OnDuty' || u.status === 'Dispatched').length;
  const dispatchedCount = roster.filter((u) => u.status === 'Dispatched').length;
  const criticalCount = reports.filter((r) => {
    const s = (r.severity || '').toLowerCase();
    const st = (r.status || '').toLowerCase();
    return (s === 'critical' || s === 'severe') && st !== 'resolved' && st !== 'closed' && st !== 'rejected';
  }).length;
  const resolvedCount = reports.filter((r) => {
    const st = (r.status || '').toLowerCase();
    return st === 'resolved' || st === 'closed' || Boolean(r.resolvedAt || r.closedAt);
  }).length;
  const dynamicResolutionRate = reports.length > 0
    ? `${((resolvedCount / reports.length) * 100).toFixed(1)}%`
    : '0.0%';

  const dynamicAvgEtaMinutes = useMemo<string | null>(() => {
    const unres = reports.filter((r) => (r.status || '').toLowerCase() !== 'resolved');
    if (unres.length === 0) return null;
    const etas = unres
      .map((r) => findNearestResponderUnit(r.latitude, r.longitude, roster))
      .filter((nearest): nearest is NearestUnitCalculation => nearest !== null)
      .map((nearest) => nearest.etaMinutes);
    if (etas.length === 0) return null;
    const sum = etas.reduce((a, b) => a + b, 0);
    return `${(sum / etas.length).toFixed(1)}m`;
  }, [reports, roster]);

  const topTenIncidents = reports.slice(0, 10);

  return (
    <div className="flex flex-col gap-6 w-full pb-10">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-20 right-6 z-50 p-3.5 rounded-2xl bg-[#F7F1EA] border-2 border-[#670626] text-[#670626] text-sm font-mono font-bold shadow-[0_14px_34px_rgba(74,4,26,0.35)] flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-[#670626] flex-shrink-0" />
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

      {/* Executive Command Bar (.clay-surface #F7F1EA) */}
      <div className={`${CLAY_SURFACE} p-5 flex flex-wrap items-center justify-between gap-4`}>
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#A83B4D]">
            LDRRMO · Katipunan (7109)
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-[#670626] tracking-tight mt-0.5 flex items-center gap-2.5">
            <Radio className="w-6 h-6 text-[#A83B4D] animate-pulse" />
            Executive Command Dashboard
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 text-xs font-mono font-bold text-[#670626]">
            <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
            <span>{markers.length} Active Beacons</span>
          </div>
          <AdminButton
            variant="outline"
            size="sm"
            onClick={() => navigate('/admin/incidents')}
            icon={<Send className="w-3.5 h-3.5" />}
          >
            Dispatch Manager
          </AdminButton>
          <AdminButton
            variant="primary"
            size="sm"
            onClick={() => navigate('/admin/strategic-map')}
            icon={<Maximize2 className="w-3.5 h-3.5" />}
          >
            ENLARGE MAP
          </AdminButton>
        </div>
      </div>

      {/* Top 4-Col KPI Telemetry Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className={`tactical-card ${CLAY_SURFACE} p-5 flex items-center justify-between border-l-4 border-l-[#670626]`}>
          <div>
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold tracking-wider">Total Reports</p>
            <h3 className="text-3xl font-black text-[#670626] mt-1">{totalReportsCount}</h3>
            <span className="text-xs text-[#670626]/80 font-mono mt-0.5 block">
              {unallocatedQueueCount} awaiting dispatch
            </span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] flex items-center justify-center">
            <AlertTriangle className="w-5 h-5 text-[#670626]" />
          </div>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-5 flex items-center justify-between border-l-4 border-l-[#A83B4D]`}>
          <div>
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold tracking-wider">Active Units</p>
            <h3 className="text-3xl font-black text-[#670626] mt-1">
              {onDutyCount} / {roster.length}
            </h3>
            <span className="text-xs text-[#670626]/80 font-mono mt-0.5 block">
              {dispatchedCount} dispatched
            </span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] flex items-center justify-center">
            <Users className="w-5 h-5 text-[#670626]" />
          </div>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-5 flex items-center justify-between border-l-4 border-l-[#670626]`}>
          <div>
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold tracking-wider">Critical Queue</p>
            <h3 className="text-3xl font-black text-[#670626] mt-1">{criticalCount}</h3>
            <span className="text-xs text-[#A83B4D] font-mono font-bold mt-0.5 block">Immediate priority</span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-[#670626] text-[#F7F1EA] flex items-center justify-center shadow-md">
            <Zap className="w-5 h-5 text-[#F7F1EA]" />
          </div>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-5 flex items-center justify-between border-l-4 border-l-emerald-700`}>
          <div>
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold tracking-wider">Resolution Rate</p>
            <h3 className="text-3xl font-black text-[#670626] mt-1">{dynamicResolutionRate}</h3>
            <span className="text-xs text-[#670626]/80 font-mono mt-0.5 block">
              {dynamicAvgEtaMinutes ? `Avg ETA ~${dynamicAvgEtaMinutes}` : 'Avg ETA N/A'}
            </span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-emerald-700" />
          </div>
        </div>
      </div>

      {/* 7/5 Asymmetric GIS & Nearby Available Units / Auto-Dispatch Stage */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left 7 Cols: Live GIS Map */}
        <div className={`lg:col-span-7 tactical-card ${CLAY_SURFACE} p-5 flex flex-col justify-between relative overflow-hidden`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#670626] animate-pulse" />
              <div>
                <h3 className="text-base font-black uppercase tracking-wider text-[#670626]">
                  Live GIS Command Map
                </h3>
              </div>
            </div>
            <AdminButton
              variant="primary"
              size="sm"
              onClick={() => navigate('/admin/strategic-map')}
              className="text-xs font-mono font-bold flex items-center gap-1.5"
              title="Open Full Enlarged Strategic Map"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span>ENLARGE</span>
            </AdminButton>
          </div>

          <div className="flex-1 w-full min-h-[320px] rounded-xl overflow-hidden border border-[#670626]/20 relative">
            <SatelliteCommandMap
              markers={markers}
              responders={mapResponders}
              dispatchRequests={dispatchRequests}
              centerLat={KATIPUNAN_BASE_COORDS.latitude}
              centerLng={KATIPUNAN_BASE_COORDS.longitude}
              roleFilter="LDRRMO"
              isAdminViewer={true}
              isMinimap={true}
              onRequestDeploy={(inc) => {
                setDeployModalMode('deploy');
                setDeployModalIncident(inc);
              }}
              onModifyDeploy={(inc) => {
                setDeployModalMode('modify');
                setDeployModalIncident(inc);
              }}
              onExpandMap={() => navigate('/admin/strategic-map')}
              className="w-full h-full min-h-[320px]"
            />
          </div>

          <div className="mt-3 flex items-center justify-between text-xs font-mono text-[#A83B4D]">
            <span className="flex items-center gap-1.5 font-semibold">
              <Crosshair className="w-3.5 h-3.5 text-[#670626]" />
              Base ({KATIPUNAN_BASE_COORDS.latitude}°N, {KATIPUNAN_BASE_COORDS.longitude}°E)
            </span>
            <span className="text-[#670626] font-bold">{markers.length} active</span>
          </div>
        </div>

        {/* Right 5 Cols: Nearby Available Units & 1-Click Auto-Dispatch (Instructor #8) */}
        <div className={`lg:col-span-5 tactical-card ${CLAY_SURFACE} p-5 flex flex-col justify-between gap-4`}>
          <div className="flex items-start justify-between gap-2 border-b border-[#670626]/15 pb-3">
            <div>
              <h3 className="text-base font-black text-[#670626] uppercase tracking-wider flex items-center gap-2">
                <Navigation className="w-4 h-4 text-[#A83B4D]" />
                Nearby Available Units
              </h3>
              <p className="text-xs font-mono text-[#A83B4D] mt-0.5">
                {autoDispatchOutput?.providerUsed || 'AI Dispatch'} · Distance (km)
              </p>
            </div>
            {focusedIncident && (
              isNonIncidentReport(focusedIncident) ? (
                <AdminButton
                  variant="warning"
                  size="xs"
                  isLoading={sendingWarningId === focusedIncident.id}
                  onClick={() => void handleSendNonIncidentWarning(focusedIncident)}
                  icon={<AlertTriangle className="w-3.5 h-3.5" />}
                >
                  Send Warning
                </AdminButton>
              ) : isIncidentAlreadyDispatched(focusedIncident, dispatchRequests) ? (
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setDeployModalMode('modify');
                      setDeployModalIncident(toIncidentPinData(focusedIncident));
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-bold bg-[#A83B4D] hover:bg-[#670626] text-[#F7F1EA] cursor-pointer transition-colors"
                    title={`Modify deployment for ${focusedIncident.referenceCode || focusedIncident.title}`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Already Dispatched
                  </button>
                  <AdminButton
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setDeployModalMode('modify');
                      setDeployModalIncident(toIncidentPinData(focusedIncident));
                    }}
                    icon={<Sliders className="w-3.5 h-3.5" />}
                  >
                    Modify Deploy
                  </AdminButton>
                </div>
              ) : (
                <AdminButton
                  variant="primary"
                  size="xs"
                  isLoading={isAutoDispatchingId === focusedIncident.id}
                  onClick={() => void handleOneClickAutoDispatch(focusedIncident)}
                  icon={<Zap className="w-3.5 h-3.5" />}
                >
                  Auto-Dispatch
                </AdminButton>
              )
            )}
          </div>

          {/* Active Incident Selector */}
          {focusedIncident && (
            <div className={`${CLAY_WELL} p-3 space-y-2`}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-mono font-bold uppercase text-[#A83B4D]">
                  Target Active Incident
                </span>
                <span className="text-xs font-mono font-bold text-[#670626]">
                  {focusedIncident.referenceCode || focusedIncident.id}
                </span>
              </div>
              <select
                value={focusedIncident.id}
                onChange={(e) => setFocusedIncidentId(e.target.value)}
                className="w-full bg-[#F7F1EA] border border-[#670626]/20 rounded-lg px-2.5 py-1.5 text-xs font-bold text-[#670626] focus:outline-none focus:border-[#670626]"
              >
                {(activeIncidents.length > 0 ? activeIncidents : reports.filter((r) => !isNonIncidentReport(r))).map((inc) => (
                  <option key={inc.id} value={inc.id}>
                    [{inc.severity}] {inc.title}
                  </option>
                ))}
              </select>
              <p className="text-xs text-[#670626]/80 flex items-center gap-1 truncate">
                <MapPin className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                {resolveDisplayLocationLabel(
                  focusedIncident.locationLabel,
                  Number(focusedIncident.currentLatitude ?? focusedIncident.latitude),
                  Number(focusedIncident.currentLongitude ?? focusedIncident.longitude)
                )}
              </p>
            </div>
          )}

          {/* Ranked Nearby Available Units sorted by km */}
          <div className="flex-1 overflow-y-auto space-y-2 max-h-[250px] pr-1">
            {(autoDispatchOutput?.rankedUnits || []).slice(0, 5).map((item, idx) => (
              <div
                key={item.unit.id}
                className={`${CLAY_WELL} p-3 flex items-center justify-between gap-2 ${
                  idx === 0 ? 'ring-2 ring-[#670626]/35' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-mono font-black text-[#670626]">
                      #{idx + 1} {item.unit.unitCode}
                    </span>
                    <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[#F7F1EA] text-[#A83B4D] border border-[#670626]/15 font-bold">
                      {item.unit.agency}
                    </span>
                    <span className="text-xs font-mono text-emerald-800 font-bold">
                      {item.unit.status}
                    </span>
                  </div>
                  <p className="text-xs text-[#670626]/85 truncate mt-0.5">
                    {item.unit.unitName}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <div className="text-right font-mono">
                    <div className="text-xs font-black text-[#670626]">{item.distanceKm} km</div>
                    <div className="text-xs text-[#A83B4D]">~{item.etaMinutes}m ETA</div>
                  </div>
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
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            setDeployModalMode('modify');
                            setDeployModalIncident(toIncidentPinData(focusedIncident));
                          }}
                          className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-[#A83B4D] hover:bg-[#670626] text-[#F7F1EA] cursor-pointer transition-colors"
                          title={`Modify deployment for ${focusedIncident.referenceCode || focusedIncident.title}`}
                        >
                          Already Dispatched
                        </button>
                        <AdminButton
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setDeployModalMode('modify');
                            setDeployModalIncident(toIncidentPinData(focusedIncident));
                          }}
                          icon={<Sliders className="w-3 h-3" />}
                          title={`Modify deployment for ${focusedIncident.referenceCode || focusedIncident.title}`}
                        >
                          Modify Deploy
                        </AdminButton>
                      </div>
                    ) : (
                      <AdminButton
                        variant={idx === 0 ? 'primary' : 'outline'}
                        size="xs"
                        isLoading={isAutoDispatchingId === focusedIncident.id}
                        onClick={() => void handleOneClickAutoDispatch(focusedIncident, item.unit.unitCode)}
                        title={`Auto-Dispatch ${item.unit.unitCode}`}
                      >
                        Dispatch
                      </AdminButton>
                    )
                  )}
                </div>
              </div>
            ))}
            {(!autoDispatchOutput || autoDispatchOutput.rankedUnits.length === 0) && (
              <div className={`${CLAY_WELL} p-4 text-center text-xs font-mono text-[#A83B4D]`}>
                {roster.length === 0
                  ? 'No units in range.'
                  : 'No active incidents.'}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Incident Trend (Full-Width Card preserving E2E selectors) */}
      <div className={`tactical-card ${CLAY_SURFACE} p-5 flex flex-col justify-between`}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-lg font-black text-[#670626] tracking-wide">
              Incident Trend
            </h3>
            <p className="text-xs text-[#A83B4D] font-mono mt-0.5">
              {curveHorizonSubtitle}
            </p>
          </div>
          <Dropdown
            value={curveTimeHorizon}
            onChange={(val) => setCurveTimeHorizon(val as string)}
            options={timeHorizonOptions}
            className="min-w-[190px]"
          />
        </div>
        <div className="flex-1 min-h-[260px]">
          <LinearCurveyChart data={chartCurveData} color="#A83B4D" title="" />
        </div>
      </div>

      {/* Charts Below Linear Curvey Display */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className={`tactical-card ${CLAY_SURFACE} p-5 flex flex-col justify-between`}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <div>
              <h3 className="text-base font-black text-[#670626]">Severity Distribution</h3>
            </div>
            <Dropdown
              value={severityTimeHorizon}
              onChange={(val) => setSeverityTimeHorizon(val as string)}
              options={timeHorizonOptions}
              className="min-w-[170px]"
            />
          </div>
          <BarGraphChart data={severityData} title="" />
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-5 flex flex-col justify-between`}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <div>
              <h3 className="text-base font-black text-[#670626]">Agency Workload</h3>
            </div>
            <Dropdown
              value={agencyTimeHorizon}
              onChange={(val) => setAgencyTimeHorizon(val as string)}
              options={timeHorizonOptions}
              className="min-w-[170px]"
            />
          </div>
          <PieGraphChart data={agencyData} title="" />
        </div>
      </div>

      {/* Top 10 Incidents Table (.clay-well #E9D9D0) */}
      <div className={`${CLAY_SURFACE} p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-lg font-black text-[#670626] tracking-wide flex items-center gap-2">
              <Activity className="w-5 h-5 text-[#A83B4D]" />
              Top 10 Incidents
            </h3>
          </div>
          <AdminButton
            variant="outline"
            size="sm"
            onClick={() => setIsViewAllModalOpen(true)}
            className="text-xs font-mono font-bold flex items-center gap-1.5"
          >
            <Eye className="w-4 h-4" />
            VIEW ALL ({reports.length})
          </AdminButton>
        </div>

        <div className={`${CLAY_WELL} overflow-x-auto`}>
          <table className="w-full text-left text-sm text-[#670626]">
            <thead className="bg-[#670626]/10 font-mono text-xs uppercase tracking-wider text-[#670626] border-b border-[#670626]/15">
              <tr>
                <th className="py-3 px-3.5">#</th>
                <th className="py-3 px-3.5">Reference / Title</th>
                <th className="py-3 px-3.5">Category</th>
                <th className="py-3 px-3.5">Severity</th>
                <th className="py-3 px-3.5">Nearest Unit · Dynamic ETA</th>
                <th className="py-3 px-3.5">Status</th>
                <th className="py-3 px-3.5">Location</th>
                <th className="py-3 px-3.5 text-right">Auto-Dispatch</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#670626]/10">
              {topTenIncidents.map((inc, idx) => {
                const nearest = findNearestResponderUnit(inc.latitude, inc.longitude, roster);
                const statusBadge = formatIncidentStatusBadge(
                  inc.status,
                  inc.allocatedUnitCode,
                  inc.verifiedAt,
                  inc.resolvedAt
                );
                const isNonIncident = isNonIncidentReport(inc);
                const agencyTokens = getAgencyVisibilityTokens(inc);
                const needsManualApproval =
                  isResponderSubmitted(inc) &&
                  !inc.verifiedAt &&
                  statusBadge.label === 'Submitted';

                return (
                  <tr key={inc.id || idx} className="hover:bg-[#F7F1EA]/70 transition-colors">
                    <td className="py-3 px-3.5 font-mono font-bold text-[#A83B4D]">{idx + 1}</td>
                    <td className="py-3 px-3.5 font-semibold text-[#670626] max-w-[230px]">
                      <div className="truncate text-sm font-bold">{inc.title || 'Emergency Call'}</div>
                      <div className="flex items-center gap-1 flex-wrap mt-0.5">
                        <span className="text-xs font-mono text-[#A83B4D]">{inc.referenceCode || inc.id}</span>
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
                        {needsManualApproval && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[#E9D9D0] text-[#670626] border border-[#670626]/25">
                            Admin Manual Approval
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3.5 font-mono text-xs text-[#670626]">
                      {isNonIncident ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 font-bold">
                          <User className="w-3 h-3" />
                          Non-Incident
                        </span>
                      ) : (
                        inc.category || 'General'
                      )}
                    </td>
                    <td className="py-3 px-3.5">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded-md font-mono text-xs font-bold uppercase ${resolveSeverityBadgeClasses(
                          inc.severity
                        )}`}
                      >
                        {normalizeIncidentSeverity(inc.severity)}
                      </span>
                    </td>
                    <td className="py-3 px-3.5">
                      {nearest ? (
                        <div className="flex items-center gap-1.5 text-xs font-mono">
                          <Navigation className="w-3.5 h-3.5 text-[#A83B4D] shrink-0" />
                          <span className="font-bold text-[#670626]">{nearest.unit.unitCode}</span>
                          <span className="text-[#A83B4D]">·</span>
                          <span className="text-emerald-800 font-bold">{nearest.distanceKm} km</span>
                          <span className="text-[#A83B4D]">·</span>
                          <span className="text-[#670626] font-bold">~{nearest.etaMinutes}m</span>
                        </div>
                      ) : (
                        <span className="text-xs font-mono text-[#A83B4D]">Standby Allocation</span>
                      )}
                    </td>
                    <td className="py-3 px-3.5 font-mono text-xs">
                      <span className={`inline-block px-2.5 py-0.5 rounded-md font-bold ${statusBadge.pillClass}`}>
                        {statusBadge.label}
                      </span>
                    </td>
                    <td className="py-3 px-3.5 text-xs text-[#670626]/90 truncate max-w-[170px]">
                      {resolveDisplayLocationLabel(
                        inc.locationLabel,
                        Number(inc.currentLatitude ?? inc.latitude),
                        Number(inc.currentLongitude ?? inc.longitude)
                      )}
                    </td>
                    <td className="py-3 px-3.5 text-right">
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
                      ) : statusBadge.label === 'Done' || statusBadge.label === 'Rejected' ? (
                        <span className="text-xs font-mono text-[#A83B4D]">{statusBadge.label}</span>
                      ) : isIncidentAlreadyDispatched(inc, dispatchRequests) ? (
                        <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              setDeployModalMode('modify');
                              setDeployModalIncident(toIncidentPinData(inc));
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-bold bg-[#A83B4D] hover:bg-[#670626] text-[#F7F1EA] cursor-pointer transition-colors"
                            title={`Modify deployment for ${inc.referenceCode || inc.title}`}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            Already Dispatched
                          </button>
                          <AdminButton
                            variant="outline"
                            size="xs"
                            onClick={() => {
                              setDeployModalMode('modify');
                              setDeployModalIncident(toIncidentPinData(inc));
                            }}
                            icon={<Sliders className="w-3 h-3" />}
                          >
                            Modify Deploy
                          </AdminButton>
                        </div>
                      ) : (
                        <AdminButton
                          variant="primary"
                          size="xs"
                          isLoading={isAutoDispatchingId === inc.id}
                          onClick={() => void handleOneClickAutoDispatch(inc)}
                        >
                          Auto-Dispatch
                        </AdminButton>
                      )}
                    </td>
                  </tr>
                );
              })}
              {topTenIncidents.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center py-6 text-sm text-[#A83B4D] font-mono">
                    No active incidents.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Warm Ivory #F7F1EA Modal for VIEW ALL */}
      {isViewAllModalOpen && (
        <AdminModalCard
          isOpen={isViewAllModalOpen}
          onClose={() => setIsViewAllModalOpen(false)}
          title={`All Incidents (${reports.length})`}
          className="max-w-4xl max-h-[85vh] flex flex-col"
        >
          <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
            {reports.map((inc, i) => {
              const nearest = findNearestResponderUnit(inc.latitude, inc.longitude, roster);
              const statusBadge = formatIncidentStatusBadge(
                inc.status,
                inc.allocatedUnitCode,
                inc.verifiedAt,
                inc.resolvedAt
              );
              const isNonIncident = isNonIncidentReport(inc);
              const agencyTokens = getAgencyVisibilityTokens(inc);
              return (
                <div
                  key={inc.id || i}
                  className={`${CLAY_WELL} p-3.5 flex flex-wrap items-center justify-between gap-2.5`}
                >
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-[#A83B4D]">#{i + 1}</span>
                      <h4 className="font-bold text-[#670626] text-sm">{inc.title || 'Incident Record'}</h4>
                      <span className="text-xs font-mono text-[#A83B4D]">({inc.referenceCode || inc.id})</span>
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
                    </div>
                    <p className="text-xs text-[#670626]/80 mt-1">
                      {resolveDisplayLocationLabel(
                        inc.locationLabel,
                        Number(inc.currentLatitude ?? inc.latitude),
                        Number(inc.currentLongitude ?? inc.longitude)
                      )}
                    </p>
                    {nearest && (
                      <div className="flex items-center gap-2 mt-1.5 text-xs font-mono text-[#670626]">
                        <Navigation className="w-3.5 h-3.5 text-[#A83B4D]" />
                        <span>Nearest Unit: <strong>{nearest.unit.unitCode} ({nearest.unit.agency})</strong></span>
                        <span>|</span>
                        <span className="text-emerald-800 font-bold">{nearest.distanceKm} km</span>
                        <span>|</span>
                        <span className="font-bold">~{nearest.etaMinutes} min ETA</span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {isNonIncident ? (
                      <span className="inline-flex items-center gap-1 text-xs font-mono font-bold px-2.5 py-0.5 rounded-md bg-slate-100 border border-slate-300 text-slate-700">
                        <User className="w-3 h-3" />
                        Non-Incident
                      </span>
                    ) : (
                      <span className="text-xs font-mono px-2.5 py-0.5 rounded-md bg-[#F7F1EA] border border-[#670626]/20 text-[#670626]">
                        {inc.category || 'Trauma'}
                      </span>
                    )}
                    <span
                      className={`text-xs font-mono font-bold px-2.5 py-0.5 rounded-md ${resolveSeverityBadgeClasses(
                        inc.severity
                      )}`}
                    >
                      {normalizeIncidentSeverity(inc.severity)}
                    </span>
                    <span className={`text-xs font-mono font-bold px-2.5 py-0.5 rounded-md ${statusBadge.pillClass}`}>
                      {inc.allocatedUnitCode ? `Dispatched (${inc.allocatedUnitCode})` : statusBadge.label}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </AdminModalCard>
      )}

      <DeployRespondersModal
        isOpen={Boolean(deployModalIncident)}
        onClose={() => setDeployModalIncident(null)}
        incident={deployModalIncident}
        rosterProp={roster}
        mode={deployModalMode}
        onDeploySuccess={(unit, inc) => {
          setDeployModalIncident(null);
          showToast(`Dispatched ${unit.unitCode} to ${inc.id}.`);
          void loadData();
        }}
        onModifySuccess={(updatedInc) => {
          setDeployModalIncident(updatedInc);
          void loadData();
        }}
      />
    </div>
  );
};

export default AdminDashboard;
