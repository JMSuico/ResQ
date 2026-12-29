// [Layer: UserRoles/Features/Pages/AdminsPanel]
// StrategicMapPage.tsx -- Full Enlarged Tactical Strategic Map with 4-Pane Live Command Deck.
// Stitch Official Cherry (#670626) / Warm Ivory (#F7F1EA) / Soft Beige (#E9D9D0) / Muted Cherry (#A83B4D) Clay Design System.
// REMOVING #11: Zero '911 Central Hotline' / tel: displays.
// Preserves DASHBOARD back button, min-h-[580px] full-height SatelliteCommandMap, and Haversine nearest-unit ranking.
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis.

import React, { useState, useEffect, FC, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  RefreshCw,
  AlertTriangle,
  Users,
  Activity,
  Crosshair,
  Navigation,
  Clock,
  MapPin,
  Shield,
  Radio,
  Flame,
  HeartPulse,
  Minimize2,
  User,
  Phone,
  X
} from 'lucide-react';
import { getAllReports, ReportItem } from '@/Endpoints/reportsApi';
import { getDutyRoster, DutyUnit, getDispatchRequests, DispatchRequestRecord } from '@/Endpoints/responderOpsApi';
import { IncidentFixture } from '@/Endpoints/adminGovernanceApi';
import { getAnalyticsSummary, AnalyticsSummaryDto } from '@/Endpoints/analyticsApi';
import { SatelliteCommandMap, MapMarker, IncidentPinData } from '@/Shared/SatelliteCommandMap';
import { isFieldResponderAgencyCode } from '@/Shared/dispatchStateHelpers';
import { Dropdown } from '@/Shared';
import { useValueRefreshAuto } from '@/Hooks/useValueRefreshAuto';
import { useReportEventBus } from '@/Hooks/useReportEventBus';
import {
  calculateHaversineDistanceKm,
  calculateDynamicEtaMinutes,
  KATIPUNAN_BASE_COORDS
} from '@/Libs/Map/mapAccuracy';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import {
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses,
  resolveIncidentInvolvedAgencies
} from '@/Shared/radarPointerCategories';
import { AdminButton } from './Shared/AdminButton';
import { CLAY_SURFACE, CLAY_WELL } from './Shared/adminCommandHelpers';

export {
  calculateHaversineDistanceKm,
  calculateDynamicEtaMinutes
} from '@/Libs/Map/mapAccuracy';

export interface NearestUnitResult {
  unit: DutyUnit;
  distanceKm: number;
  etaMinutes: number;
}

export const findNearestResponderUnit = (
  incidentLat: number,
  incidentLng: number,
  roster: DutyUnit[]
): NearestUnitResult | null => {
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

type SelectedMapTarget =
  | { kind: 'incident'; report: ReportItem }
  | { kind: 'fixture'; fixture: IncidentFixture };

const mapCategoryToDefaultAgency = (category?: string | null): string => {
  const normalized = (category || '').replace(/[\s_-]+/g, '').toUpperCase();
  if (normalized === 'MEDICALEMERGENCY') return 'RHU';
  if (normalized === 'STRUCTURALFIRE') return 'FIRE';
  if (normalized === 'CRIMEORSECURITY' || normalized === 'VEHICULARACCIDENT') return 'PNP';
  return '';
};

const matchesReportAgencyFilter = (
  report: ReportItem,
  filterAgency: string,
  roster: DutyUnit[]
): boolean => {
  if (filterAgency === 'ALL') return true;
  const filterUpper = filterAgency.trim().toUpperCase();

  if (report.allocatedUnitCode) {
    const allocatedUpper = report.allocatedUnitCode.trim().toUpperCase();
    const allocatedUnit = roster.find(
      (u) => (u.unitCode || '').trim().toUpperCase() === allocatedUpper
    );
    const unitAgencyUpper = (allocatedUnit?.agency || '').trim().toUpperCase();
    if (filterUpper === 'FIRE') {
      return (
        unitAgencyUpper === 'FIRE' ||
        unitAgencyUpper === 'BFP' ||
        allocatedUpper.includes('FIRE') ||
        allocatedUpper.includes('BFP')
      );
    }
    return unitAgencyUpper === filterUpper || allocatedUpper.includes(filterUpper);
  }

  const mappedDefault = mapCategoryToDefaultAgency(report.category);
  const recommendedUpper = (report.recommendedAgencyUnit || '').trim().toUpperCase();
  const categoryNormalized = (report.category || '').replace(/[\s_-]+/g, '').toUpperCase();

  if (filterUpper === 'FIRE') {
    return (
      mappedDefault === 'FIRE' ||
      recommendedUpper.includes('FIRE') ||
      recommendedUpper.includes('BFP')
    );
  }
  if (filterUpper === 'RHU') {
    return (
      mappedDefault === 'RHU' ||
      recommendedUpper.includes('RHU') ||
      recommendedUpper.includes('MEDIC')
    );
  }
  if (filterUpper === 'PNP') {
    return (
      mappedDefault === 'PNP' ||
      recommendedUpper.includes('PNP') ||
      recommendedUpper.includes('POLICE')
    );
  }
  if (filterUpper === 'SECURITY') {
    return (
      recommendedUpper.includes('SECURITY') ||
      categoryNormalized === 'CRIMEORSECURITY'
    );
  }
  return recommendedUpper.includes(filterUpper);
};

const resolveMapRoleFilter = (filterAgency: string): string => {
  const upper = filterAgency.trim().toUpperCase();
  if (upper === 'RHU') return 'RHU';
  if (upper === 'FIRE' || upper === 'BFP') return 'FIRE';
  if (upper === 'PNP' || upper === 'SECURITY') return 'PNP';
  return 'LDRRMO';
};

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

export const StrategicMapPage: FC = () => {
  const navigate = useNavigate();
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [roster, setRoster] = useState<DutyUnit[]>([]);
  const [dispatchRequests, setDispatchRequests] = useState<DispatchRequestRecord[]>([]);
  const [analyticsSummary, setAnalyticsSummary] = useState<AnalyticsSummaryDto | null>(null);
  const [filterAgency, setFilterAgency] = useState<string>('ALL');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<SelectedMapTarget | null>(null);
  const selectedIncident = selectedTarget?.kind === 'incident' ? selectedTarget.report : null;
  const selectedFixture = selectedTarget?.kind === 'fixture' ? selectedTarget.fixture : null;
  const [activeCenter, setActiveCenter] = useState<{ lat: number; lng: number }>({
    lat: KATIPUNAN_BASE_COORDS.latitude,
    lng: KATIPUNAN_BASE_COORDS.longitude
  });

  const loadData = useCallback(async () => {
    try {
      const [reportsRes, rosterRes, summaryRes, dispatchRes] = await Promise.allSettled([
        getAllReports(),
        getDutyRoster(),
        getAnalyticsSummary(),
        getDispatchRequests()
      ]);

      const failures: string[] = [];
      if (reportsRes.status === 'fulfilled') {
        setReports(Array.isArray(reportsRes.value) ? reportsRes.value : []);
      } else {
        failures.push('reports');
      }

      if (rosterRes.status === 'fulfilled') {
        setRoster(
          Array.isArray(rosterRes.value)
            ? rosterRes.value.filter((unit) => isFieldResponderAgencyCode(unit.agency))
            : []
        );
      } else {
        failures.push('duty roster');
      }

      if (summaryRes.status === 'fulfilled') {
        setAnalyticsSummary(summaryRes.value || null);
      }

      if (dispatchRes.status === 'fulfilled') {
        setDispatchRequests(Array.isArray(dispatchRes.value) ? dispatchRes.value : []);
      } else {
        failures.push('dispatch telemetry');
      }

      if (failures.length > 0) {
        setSyncError(`Failed to sync ${failures.join(', ')}. Showing last known map telemetry.`);
      } else {
        setSyncError(null);
      }
    } catch (err) {
      console.error('[StrategicMapPage] Telemetry sync error:', err);
      setSyncError(err instanceof Error ? err.message : 'Failed to load map telemetry.');
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const { isRefreshing, refreshNow } = useValueRefreshAuto(loadData, { intervalMs: 7000 });

  useReportEventBus(() => {
    void loadData();
  });

  const filteredReports = useMemo(
    () => reports.filter((r) => matchesReportAgencyFilter(r, filterAgency, roster)),
    [reports, filterAgency, roster]
  );

  // Plot ONLY real submitted incident reports on the strategic map (zero hardcoded static fixture or base-coordinate unit pins)
  const markers: MapMarker[] = useMemo(() => [
    ...filteredReports
      .map((rep) => ({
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
      }))
  ], [filteredReports]);

  const criticalQueue = useMemo(
    () => reports.filter((r) => (r.severity || '').toLowerCase() === 'critical'),
    [reports]
  );

  const highQueue = useMemo(
    () => reports.filter((r) => (r.severity || '').toLowerCase() === 'high'),
    [reports]
  );

  const mediumQueue = useMemo(
    () => reports.filter((r) => (r.severity || '').toLowerCase() === 'medium'),
    [reports]
  );

  const lowQueue = useMemo(
    () => reports.filter((r) => (r.severity || '').toLowerCase() === 'low'),
    [reports]
  );

  const unallocatedQueue = useMemo(
    () =>
      reports.filter((r) => {
        const st = (r.status || '').toLowerCase();
        return !r.allocatedUnitId && st !== 'resolved' && st !== 'closed' && st !== 'rejected';
      }),
    [reports]
  );

  const activeResponders = useMemo(
    () => roster.filter((u) => u.status === 'OnDuty' || u.status === 'Dispatched'),
    [roster]
  );

  const resolvedCount = useMemo(
    () =>
      reports.filter((r) => {
        const st = (r.status || '').toLowerCase();
        return st === 'resolved' || st === 'closed' || Boolean(r.resolvedAt || r.closedAt);
      }).length,
    [reports]
  );

  const dynamicResolutionRate = reports.length > 0
    ? `${((resolvedCount / reports.length) * 100).toFixed(1)}%`
    : '0.0%';

  const mappedResponders = useMemo(() => [], []);

  const handleSelectIncident = useCallback((r: ReportItem) => {
    setSelectedTarget({ kind: 'incident', report: r });
    const nextLat = Number(r.currentLatitude ?? r.latitude);
    const nextLng = Number(r.currentLongitude ?? r.longitude);
    if (Number.isFinite(nextLat) && Number.isFinite(nextLng)) {
      setActiveCenter({ lat: nextLat, lng: nextLng });
    }
  }, []);

  const handleCloseCallout = useCallback(() => {
    setSelectedTarget(null);
  }, []);

  const handleMapSelectIncident = useCallback(
    (inc: IncidentPinData) => {
      if (inc.isFixture || inc.type === 'fixture') {
        setSelectedTarget({
          kind: 'fixture',
          fixture: {
            id: inc.id,
            fixtureCode: inc.id,
            title: inc.title || inc.place || 'Tactical Fixture',
            category: inc.category || 'Fixture',
            severity: inc.severity || 'Low',
            latitude: inc.lat,
            longitude: inc.lng,
            assignedUnitType: inc.recommendedAgency || 'LDRRMO',
            isActive: true,
            description: inc.description || ''
          }
        });
        setActiveCenter({ lat: inc.lat, lng: inc.lng });
        return;
      }

      const matched = reports.find((r) => r.id === inc.id);
      if (matched) {
        handleSelectIncident(matched);
      } else if (typeof inc.lat === 'number' && typeof inc.lng === 'number') {
        setActiveCenter({ lat: inc.lat, lng: inc.lng });
      }
    },
    [reports, handleSelectIncident]
  );

  const handleExpandMap = useCallback(() => {
    navigate('/admin/dashboard');
  }, [navigate]);

  const rankedUnitsForSelectedIncident = useMemo(() => {
    if (!selectedIncident) return [];
    const targetLat = Number(selectedIncident.currentLatitude ?? selectedIncident.latitude);
    const targetLng = Number(selectedIncident.currentLongitude ?? selectedIncident.longitude);
    return roster
      .filter(
        (u) =>
          isFieldResponderAgencyCode(u.agency) &&
          typeof u.baseLatitude === 'number' &&
          typeof u.baseLongitude === 'number'
      )
      .map((unit) => {
        const distanceKm = calculateHaversineDistanceKm(
          targetLat,
          targetLng,
          unit.baseLatitude,
          unit.baseLongitude
        );
        return {
          unit,
          distanceKm,
          etaMinutes: calculateDynamicEtaMinutes(distanceKm)
        };
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [selectedIncident, roster]);

  return (
    <div className="flex flex-col gap-4 w-full h-[calc(100vh-130px)] min-h-[580px] flex-1">
      {/* Top Header Bar (.clay-surface #F7F1EA) */}
      <div className={`relative z-[500] pointer-events-auto ${CLAY_SURFACE} flex flex-wrap items-center justify-between gap-3 p-3.5`}>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/admin/dashboard')}
            className="px-3 py-1.5 rounded-xl border border-[#670626]/25 bg-[#E9D9D0] hover:bg-[#670626] text-[#670626] hover:text-[#F7F1EA] transition-all flex items-center gap-1.5 text-xs sm:text-sm font-mono font-bold cursor-pointer relative z-[510] pointer-events-auto"
            title="Return to Executive Dashboard"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>DASHBOARD</span>
          </button>
          <div className="h-5 w-[1px] bg-[#670626]/20" />
          <h1 className="text-lg sm:text-xl font-black tracking-wide text-[#670626] uppercase flex items-center gap-2">
            <Radio className="w-4 h-4 text-[#A83B4D] animate-pulse" />
            Strategic Map
          </h1>
          <span className="hidden md:inline text-xs font-mono text-[#A83B4D]">
            {analyticsSummary ? `${analyticsSummary.totalIncidents} total` : `${reports.length} live`}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <Dropdown
            value={filterAgency}
            onChange={(val) => setFilterAgency(val as string)}
            options={[
              { value: 'ALL', label: 'All Jurisdictions' },
              { value: 'RHU', label: 'RHU Medical' },
              { value: 'FIRE', label: 'BFP Fire & Hazmat' },
              { value: 'PNP', label: 'PNP Police Security' },
              { value: 'Security', label: 'Security Units' }
            ]}
            className="min-w-[170px]"
          />
          <AdminButton
            variant="outline"
            size="sm"
            onClick={refreshNow}
            disabled={isRefreshing}
            className="text-xs sm:text-sm font-mono flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-[#670626]' : ''}`} />
            <span>{isRefreshing ? 'SYNCING…' : 'REFRESH'}</span>
          </AdminButton>
        </div>
      </div>

      {syncError && (
        <div
          role="alert"
          className="p-3 rounded-2xl bg-rose-50 border-2 border-rose-700 text-rose-900 text-xs sm:text-sm font-mono font-bold flex items-center justify-between gap-3 shadow-sm"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-700 flex-shrink-0" />
            <span>{syncError}</span>
          </div>
          <button
            type="button"
            onClick={() => setSyncError(null)}
            className="p-1 rounded-lg hover:bg-rose-200/70 text-rose-900 cursor-pointer"
            aria-label="Dismiss map error banner"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Grid: Enlarged Map + 4-Pane Live Command Deck */}
      <div className="grid grid-cols-1 lg:grid-cols-3 xl:grid-cols-4 gap-4 flex-1 min-h-0 w-full">
        <div className={`lg:col-span-2 xl:col-span-3 ${CLAY_SURFACE} overflow-hidden relative flex flex-col flex-1 h-full min-h-[580px]`}>
          <div className="absolute top-3 left-3 z-[460] pointer-events-auto flex items-center gap-2 bg-[#F7F1EA]/95 px-3.5 py-2 rounded-xl border border-[#670626]/25 text-xs font-mono text-[#670626] shadow-md">
            <Crosshair className="w-4 h-4 text-[#670626]" />
            <span className="font-black">{markers.length}</span> Active
            <span className="text-[#A83B4D]">|</span>
            <span className="text-[#A83B4D] font-bold">{unallocatedQueue.length}</span> Unallocated
          </div>

          {selectedIncident && (
            <div className={`absolute top-3 right-3 z-[470] pointer-events-auto w-80 max-w-[90%] ${CLAY_SURFACE} p-4 text-sm`}>
              <div className="flex items-center justify-between mb-2">
                <span className="font-mono text-xs text-[#A83B4D] font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#670626]" />
                  Incident Details
                </span>
                <button
                  type="button"
                  onClick={handleCloseCallout}
                  className="p-1 rounded-lg hover:bg-[#E9D9D0] text-[#670626] cursor-pointer"
                  title="Close Inspector"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              </div>
              <h3 className="font-bold text-[#670626] text-base truncate">{selectedIncident.title}</h3>
              <div className="flex items-center gap-1.5 flex-wrap mt-1">
                {isNonIncidentReport(selectedIncident) && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-mono font-bold">
                    <User className="w-3 h-3" />
                    Non-Incident
                  </span>
                )}
                {getAgencyVisibilityTokens(selectedIncident).map((tok) => (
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
              <p className="text-xs text-[#A83B4D] flex items-center gap-1.5 mt-1">
                <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                {resolveDisplayLocationLabel(
                  selectedIncident.locationLabel,
                  Number(selectedIncident.currentLatitude ?? selectedIncident.latitude),
                  Number(selectedIncident.currentLongitude ?? selectedIncident.longitude)
                )}
              </p>
              {selectedIncident.reporterContactNumber?.trim() && (
                <p className="text-xs font-mono text-[#670626] font-bold flex items-center gap-1.5 mt-1">
                  <Phone className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                  Contact: {selectedIncident.reporterContactNumber.trim()}
                </p>
              )}
              <div className="mt-2.5 pt-2.5 border-t border-[#670626]/15 flex items-center justify-between font-mono text-xs">
                <span className="text-[#A83B4D]">Severity:</span>
                <span className={`px-2 py-0.5 rounded font-bold uppercase ${resolveSeverityBadgeClasses(selectedIncident.severity)}`}>
                  {normalizeIncidentSeverity(selectedIncident.severity)}
                </span>
              </div>
              {selectedIncident.requiresManualVerification && (
                <div className="mt-2 p-2 rounded-lg bg-[#E9D9D0] border border-[#670626]/25 text-xs text-[#670626] font-mono">
                  Blurry — review needed
                </div>
              )}
              <div className="mt-2.5 pt-2.5 border-t border-[#670626]/15">
                <p className="text-xs font-mono font-bold text-[#670626] uppercase mb-1.5">
                  Nearest Units:
                </p>
                <div className="space-y-1.5 max-h-28 overflow-y-auto pr-1">
                  {rankedUnitsForSelectedIncident.slice(0, 3).map((rUnit) => (
                    <div
                      key={rUnit.unit.id}
                      className={`${CLAY_WELL} p-2 flex items-center justify-between text-xs font-mono`}
                    >
                      <span className="text-[#670626] font-bold">{rUnit.unit.unitCode} ({rUnit.unit.agency})</span>
                      <div className="flex items-center gap-1.5">
                        <span className="text-emerald-800 font-bold">{rUnit.distanceKm} km</span>
                        <span className="text-[#A83B4D]">~{rUnit.etaMinutes}m ETA</span>
                      </div>
                    </div>
                  ))}
                  {rankedUnitsForSelectedIncident.length === 0 && (
                    <p className="text-[#A83B4D] text-xs">No units in range.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {selectedFixture && (
            <div className={`absolute top-3 right-3 z-[470] pointer-events-auto w-80 max-w-[90%] ${CLAY_SURFACE} p-4 text-sm`}>
              <div className="flex items-center justify-between mb-2">
                <span className="font-mono text-xs text-[#A83B4D] font-bold flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-[#670626]" />
                  Tactical Fixture
                </span>
                <button
                  type="button"
                  onClick={handleCloseCallout}
                  className="p-1 rounded-lg hover:bg-[#E9D9D0] text-[#670626] cursor-pointer"
                  title="Close Inspector"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              </div>
              <h3 className="font-bold text-[#670626] text-base truncate">{selectedFixture.title}</h3>
              <p className="text-xs text-[#A83B4D] flex items-center gap-1.5 mt-1">
                <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                {resolveDisplayLocationLabel(undefined, Number(selectedFixture.latitude), Number(selectedFixture.longitude))}
              </p>
              <div className="mt-2.5 pt-2.5 border-t border-[#670626]/15 space-y-1.5 font-mono text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[#A83B4D]">Category:</span>
                  <span className="font-bold text-[#670626]">{selectedFixture.category}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#A83B4D]">Jurisdiction:</span>
                  <span className="px-2 py-0.5 rounded font-bold uppercase bg-[#E9D9D0] text-[#670626] border border-[#670626]/20">
                    {selectedFixture.assignedUnitType}
                  </span>
                </div>
                {selectedFixture.description && (
                  <p className="text-xs font-sans text-[#670626]/85 pt-1">
                    {selectedFixture.description}
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="flex-1 w-full h-full min-h-[580px] relative z-0 flex flex-col">
            <SatelliteCommandMap
              markers={markers}
              responders={mappedResponders}
              dispatchRequests={dispatchRequests}
              selectedIncidentId={selectedIncident?.id ?? selectedFixture?.id}
              roleFilter={resolveMapRoleFilter(filterAgency)}
              isAdminViewer={true}
              onCloseCallout={handleCloseCallout}
              onSelectIncident={handleMapSelectIncident}
              centerLat={activeCenter.lat}
              centerLng={activeCenter.lng}
              onExpandMap={handleExpandMap}
              className="w-full h-full min-h-[580px] flex-1"
            />
          </div>
        </div>

        {/* 4-Pane Command Deck */}
        <div className="lg:col-span-1 xl:col-span-1 flex flex-col gap-3 overflow-y-auto pr-1">
          {/* Pane 1: Live Incidents */}
          <div className={`tactical-card ${CLAY_SURFACE} p-4 flex flex-col gap-2.5 border-l-4 border-l-[#670626]`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-bold tracking-wider text-[#670626] uppercase flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-[#A83B4D]" />
                Live Incidents
              </span>
              <span className="text-xs px-2 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-mono font-bold">
                {filteredReports.length} Total
              </span>
            </div>
            <div className="space-y-2 max-h-52 overflow-y-auto pr-1 text-sm">
              {filteredReports.map((r) => {
                const nearest = findNearestResponderUnit(
                  Number(r.currentLatitude ?? r.latitude),
                  Number(r.currentLongitude ?? r.longitude),
                  roster
                );
                const isSelected = selectedIncident?.id === r.id;
                const isNonIncident = isNonIncidentReport(r);
                const agencyTokens = getAgencyVisibilityTokens(r);
                return (
                  <div
                    key={r.id}
                    onClick={() => handleSelectIncident(r)}
                    className={`p-2.5 rounded-xl cursor-pointer transition-all flex flex-col gap-1 border ${
                      isSelected
                        ? 'bg-[#670626] text-[#F7F1EA] border-[#670626]'
                        : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/15 hover:bg-[#E9D9D0]/80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm truncate max-w-[140px]">
                        {r.title || 'Incident Report'}
                      </span>
                      <span
                        className={`text-xs font-mono px-1.5 py-0.5 rounded uppercase font-bold ${
                          isSelected ? 'bg-[#F7F1EA] text-[#670626]' : 'bg-[#670626] text-[#F7F1EA]'
                        }`}
                      >
                        {normalizeIncidentSeverity(r.severity)}
                      </span>
                    </div>
                    {(isNonIncident || agencyTokens.length > 0) && (
                      <div className="flex items-center gap-1 flex-wrap">
                        {isNonIncident && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 text-[10px] font-mono font-bold">
                            <User className="w-2.5 h-2.5" />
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
                      </div>
                    )}

                    <div className={`text-xs truncate ${isSelected ? 'text-[#E9D9D0]' : 'text-[#A83B4D]'}`}>
                      {resolveDisplayLocationLabel(
                        r.locationLabel,
                        Number(r.currentLatitude ?? r.latitude),
                        Number(r.currentLongitude ?? r.longitude)
                      )}
                    </div>

                    <div className={`flex items-center justify-between text-xs font-mono pt-1.5 border-t ${isSelected ? 'border-[#F7F1EA]/20' : 'border-[#670626]/10'}`}>
                      <span className="font-bold">
                        {r.allocatedUnitCode ? `Assigned: ${r.allocatedUnitCode}` : 'UNALLOCATED'}
                      </span>
                      {nearest ? (
                        <span className="flex items-center gap-1 font-bold">
                          <Navigation className="w-3 h-3" />
                          {nearest.distanceKm} km · ~{nearest.etaMinutes}m
                        </span>
                      ) : (
                        <span>Standby</span>
                      )}
                    </div>
                  </div>
                );
              })}
              {filteredReports.length === 0 && <p className="text-xs text-[#A83B4D] py-2">No active incidents.</p>}
            </div>
          </div>

          {/* Pane 2: Dispatch Queue (Zero hotline displays) */}
          <div className={`tactical-card ${CLAY_SURFACE} p-4 flex flex-col gap-2.5 border-l-4 border-l-[#A83B4D]`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-bold tracking-wider text-[#670626] uppercase flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-[#A83B4D]" />
                Dispatch Queue
              </span>
              <span className="text-xs px-2 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-mono font-bold">
                {criticalQueue.length} Priority
              </span>
            </div>
            <div className="space-y-1.5 text-xs">
              <div className={`${CLAY_WELL} flex items-center justify-between p-2.5`}>
                <span className="flex items-center gap-1.5 font-semibold">
                  <Radio className="w-3.5 h-3.5 text-emerald-700" />
                  Units Ready
                </span>
                <span className="font-mono text-emerald-800 font-black">
                  {activeResponders.length} READY
                </span>
              </div>
              <div className={`${CLAY_WELL} flex items-center justify-between p-2.5`}>
                <span className="flex items-center gap-1.5 font-semibold">
                  <Activity className="w-3.5 h-3.5 text-[#670626]" />
                  Incidents
                </span>
                <span className="font-mono text-[#670626] font-black">
                  {reports.length} TOTAL
                </span>
              </div>
              <div className={`${CLAY_WELL} flex items-center justify-between p-2.5`}>
                <span className="flex items-center gap-1.5 font-semibold">
                  <Clock className="w-3.5 h-3.5 text-[#A83B4D]" />
                  Unallocated
                </span>
                <span className="font-mono font-black text-[#670626]">
                  {unallocatedQueue.length > 0 ? `${unallocatedQueue.length} PENDING` : 'NONE'}
                </span>
              </div>
            </div>
          </div>

          {/* Pane 3: Active Responder Units (Color-Indicated Fleet Heatmap) */}
          <div className={`tactical-card ${CLAY_SURFACE} p-4 flex flex-col gap-2.5 border-l-4 border-l-sky-700`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-bold tracking-wider text-[#670626] uppercase flex items-center gap-1.5">
                <Users className="w-4 h-4 text-[#A83B4D]" />
                Active Units Heatmap
              </span>
              <span className="text-xs px-2 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-mono font-bold">
                {activeResponders.length} Deployed
              </span>
            </div>
            <div className="space-y-1.5 text-sm">
              {[
                {
                  label: 'RHU Medical',
                  count: roster.filter((u) => (u.agency || '').toUpperCase() === 'RHU').length,
                  icon: <HeartPulse className="w-3.5 h-3.5 text-sky-800" />,
                  bg: 'bg-sky-50 border-sky-200',
                  bar: 'bg-sky-600',
                  text: 'text-sky-900'
                },
                {
                  label: 'BFP Fire Rescue',
                  count: roster.filter((u) => {
                    const ag = (u.agency || '').toUpperCase();
                    return ag === 'FIRE' || ag === 'BFP';
                  }).length,
                  icon: <Flame className="w-3.5 h-3.5 text-orange-800" />,
                  bg: 'bg-orange-50 border-orange-200',
                  bar: 'bg-orange-600',
                  text: 'text-orange-900'
                },
                {
                  label: 'PNP Police Force',
                  count: roster.filter((u) => (u.agency || '').toUpperCase() === 'PNP').length,
                  icon: <Shield className="w-3.5 h-3.5 text-indigo-800" />,
                  bg: 'bg-indigo-50 border-indigo-200',
                  bar: 'bg-indigo-600',
                  text: 'text-indigo-900'
                }
              ].map((row) => {
                const maxUnits = Math.max(1, roster.length);
                const pct = Math.round((row.count / maxUnits) * 100);
                return (
                  <div key={row.label} className={`rounded-xl border p-2 ${row.bg}`}>
                    <div className="flex items-center justify-between">
                      <span className={`flex items-center gap-1.5 font-semibold text-xs ${row.text}`}>
                        {row.icon}
                        {row.label}
                      </span>
                      <span className={`font-mono font-bold text-xs ${row.text}`}>
                        {row.count} Units ({pct}%)
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-white/70 mt-1 overflow-hidden">
                      <div className={`h-full rounded-full ${row.bar}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Pane 4: Color-Indicated Severity Breakdown Heatmap */}
          <div className={`tactical-card ${CLAY_SURFACE} p-4 flex flex-col gap-2.5 border-l-4 border-l-[#670626]`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-bold tracking-wider text-[#670626] uppercase flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-[#A83B4D]" />
                Severity Heatmap
              </span>
              <span className="text-xs px-2 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-mono font-bold">
                {dynamicResolutionRate} Done
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-sm">
              {[
                {
                  label: 'Critical',
                  count: criticalQueue.length,
                  baseBg: criticalQueue.length > 0 ? 'bg-[#670626] text-[#F7F1EA] border-[#4A031A]' : 'bg-rose-50 text-rose-900 border-rose-200',
                  subText: criticalQueue.length > 0 ? 'text-[#F3D8DE]' : 'text-rose-700'
                },
                {
                  label: 'High',
                  count: highQueue.length,
                  baseBg: highQueue.length >= 3 ? 'bg-orange-600 text-white border-orange-700' : highQueue.length > 0 ? 'bg-orange-100 text-orange-950 border-orange-300' : 'bg-orange-50 text-orange-900 border-orange-200',
                  subText: highQueue.length >= 3 ? 'text-orange-100' : 'text-orange-700'
                },
                {
                  label: 'Medium',
                  count: mediumQueue.length,
                  baseBg: mediumQueue.length >= 3 ? 'bg-amber-500 text-amber-950 border-amber-600' : mediumQueue.length > 0 ? 'bg-amber-100 text-amber-950 border-amber-300' : 'bg-amber-50 text-amber-900 border-amber-200',
                  subText: 'text-amber-800'
                },
                {
                  label: 'Low',
                  count: lowQueue.length,
                  baseBg: lowQueue.length >= 3 ? 'bg-emerald-600 text-white border-emerald-700' : lowQueue.length > 0 ? 'bg-emerald-100 text-emerald-950 border-emerald-300' : 'bg-emerald-50 text-emerald-900 border-emerald-200',
                  subText: lowQueue.length >= 3 ? 'text-emerald-100' : 'text-emerald-700'
                }
              ].map((cell) => {
                const total = Math.max(1, reports.length);
                const share = Math.round((cell.count / total) * 100);
                return (
                  <div key={cell.label} className={`rounded-xl border p-2.5 flex flex-col justify-between transition-colors ${cell.baseBg}`}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono font-bold uppercase">{cell.label}</span>
                      <span className={`text-[10px] font-mono font-bold ${cell.subText}`}>{share}%</span>
                    </div>
                    <span className="text-xl font-black mt-0.5">{cell.count}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default StrategicMapPage;
