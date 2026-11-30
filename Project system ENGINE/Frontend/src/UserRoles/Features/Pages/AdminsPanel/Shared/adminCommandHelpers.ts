// [Layer: UserRoles/Features/Pages/AdminsPanel/Shared]
// Responsibility: Shared Stitch Clay style tokens, Katipunan barangay list, status badge formatter,
// and getStandbyAutoDispatch helper wired to ClaudeAutoDispatchResponderStrategy (/api/standby-ai/auto-dispatch-responder)
// with deterministic Haversine nearest-unit ranking fallback.
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis.

import { requestJson } from '@/Endpoints/apiClient';
import { DutyUnit } from '@/Endpoints/responderOpsApi';
import {
  calculateHaversineDistanceKm,
  calculateDynamicEtaMinutes,
  KATIPUNAN_BASE_COORDS
} from '@/Libs/Map/mapAccuracy';

export const KATIPUNAN_BARANGAYS_LIST: readonly string[] = [
  'Barangay Uno (Poblacion)',
  'Barangay Dos (Poblacion)',
  'Barangay Daanglungsod',
  'Barangay San Antonio',
  'Barangay Tuburan',
  'Barangay Balok',
  'Barangay Basagan',
  'Barangay Biniray',
  'Barangay Bulawan',
  'Barangay Carupay',
  'Barangay Dabiak',
  'Barangay Dr. Jose Rizal',
  'Barangay Fimagas',
  'Barangay Loyuran',
  'Barangay Malasay',
  'Barangay Malugas',
  'Barangay Matam',
  'Barangay Mias',
  'Barangay Miatan',
  'Barangay Nanginan',
  'Barangay New Tambo',
  'Barangay Patagan',
  'Barangay San Vicente',
  'Barangay Sanao',
  'Barangay Santo Tomas',
  'Barangay Seres',
  'Barangay Seroan',
  'Barangay Sinuyak',
  'Barangay Sitog'
];

export const CLAY_SURFACE =
  'clay-surface rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 shadow-[0_16px_38px_rgba(74,4,26,0.24),inset_0_1px_0_rgba(255,255,255,0.85)]';

export const CLAY_WELL =
  'clay-well rounded-xl bg-[#E9D9D0] text-[#670626] border border-[#670626]/15 shadow-inner';

export const CLAY_INPUT =
  'w-full bg-[#E9D9D0]/75 border border-[#670626]/20 rounded-xl px-3.5 py-2.5 text-sm text-[#670626] placeholder-[#A83B4D]/75 focus:outline-none focus:border-[#670626] focus:bg-[#F7F1EA] transition-colors';

export const CLAY_SELECT =
  'w-full bg-[#E9D9D0]/75 border border-[#670626]/20 rounded-xl px-3.5 py-2.5 text-sm text-[#670626] font-semibold focus:outline-none focus:border-[#670626] focus:bg-[#F7F1EA] transition-colors';

export interface IncidentStatusDisplay {
  label: 'Submitted' | 'Verified' | 'Working Progress' | 'Dispatched' | 'Done' | 'Rejected';
  pillClass: string;
}

export const formatIncidentStatusBadge = (
  status?: string | null,
  allocatedUnitCode?: string | null,
  verifiedAt?: string | null,
  resolvedAt?: string | null,
  closedAt?: string | null
): IncidentStatusDisplay => {
  const raw = (status || 'Reported').trim().toUpperCase();

  if (raw === 'REJECTED' || raw === 'DECLINED') {
    return {
      label: 'Rejected',
      pillClass: 'bg-[#670626] text-[#F7F1EA] border border-[#670626]'
    };
  }
  if (
    raw === 'RESOLVED' ||
    raw === 'CLOSED' ||
    raw === 'COMPLETED' ||
    raw === 'DONE' ||
    Boolean(resolvedAt) ||
    Boolean(closedAt)
  ) {
    return {
      label: 'Done',
      pillClass: 'bg-emerald-100 text-emerald-900 border border-emerald-700/30'
    };
  }
  if (
    raw === 'INPROGRESS' ||
    raw === 'IN_PROGRESS' ||
    raw === 'WORKING_PROGRESS' ||
    raw === 'WORKING PROGRESS'
  ) {
    return {
      label: 'Working Progress',
      pillClass: 'bg-amber-100 text-amber-900 border border-amber-700/30'
    };
  }
  if (
    raw === 'ALLOCATED' ||
    raw === 'ENROUTE' ||
    raw === 'EN_ROUTE' ||
    raw === 'ONSCENE' ||
    raw === 'ON_SCENE' ||
    raw === 'DISPATCHED' ||
    raw === 'RESPONDED' ||
    Boolean(allocatedUnitCode)
  ) {
    return {
      label: 'Dispatched',
      pillClass: 'bg-[#A83B4D] text-[#F7F1EA] border border-[#A83B4D]'
    };
  }
  if (raw === 'VERIFIED' || Boolean(verifiedAt)) {
    return {
      label: 'Verified',
      pillClass: 'bg-[#670626]/15 text-[#670626] border border-[#670626]/35'
    };
  }
  return {
    label: 'Submitted',
    pillClass: 'bg-[#E9D9D0] text-[#670626] border border-[#A83B4D]/45'
  };
};

export interface TriageEligibilitySubject {
  status?: string | null;
  verifiedAt?: string | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  isVerified?: boolean | null;
  isClosed?: boolean | null;
  isRejected?: boolean | null;
  allocatedUnitCode?: string | null;
}

export const canVerifyOrReject = (report: TriageEligibilitySubject): boolean => {
  if (report.isVerified || report.isClosed || report.isRejected) {
    return false;
  }
  if (report.verifiedAt || report.resolvedAt || report.closedAt) {
    return false;
  }
  const raw = (report.status || 'Reported').trim().toUpperCase();
  if (
    raw === 'VERIFIED' ||
    raw === 'REJECTED' ||
    raw === 'DECLINED' ||
    raw === 'RESOLVED' ||
    raw === 'CLOSED' ||
    raw === 'COMPLETED' ||
    raw === 'DONE' ||
    raw === 'INPROGRESS' ||
    raw === 'IN_PROGRESS' ||
    raw === 'WORKING_PROGRESS' ||
    raw === 'WORKING PROGRESS'
  ) {
    return false;
  }
  return true;
};

export interface StandbyAutoDispatchRequest {
  incidentId?: number;
  targetReportId?: string;
  incidentLat: number;
  incidentLng: number;
  incidentType?: string;
  severity?: string;
  requiredAgencyType?: string;
  applyDispatch?: boolean;
}

export interface StandbyCandidateScore {
  responderUnitId: number;
  unitId?: string;
  unitCode: string;
  unitName: string;
  agencyType: string;
  distanceKm: number;
  historicalDispatchCount: number;
  neverChosenBefore: boolean;
  proximityScore: number;
  fairnessRotationScore: number;
  workloadScore: number;
  compositeScore: number;
  selectionReason: string;
}

export interface StandbyAutoDispatchApiResponse {
  success: boolean;
  strategyName: string;
  providerUsed: string;
  incidentId: number;
  selectedUnit: StandbyCandidateScore | null;
  rankedCandidates: StandbyCandidateScore[];
  tacticalAiReasoning: string;
  evaluatedAtUtc: string;
}

export interface RankedAvailableUnit {
  unit: DutyUnit;
  distanceKm: number;
  etaMinutes: number;
  compositeScore: number;
  neverChosenBefore: boolean;
  selectionReason: string;
}

export interface StandbyAutoDispatchOutput {
  providerUsed: string;
  tacticalAiReasoning: string;
  rankedUnits: RankedAvailableUnit[];
  selectedUnit: RankedAvailableUnit | null;
}

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const matchesAgencyRequirement = (unitAgencyRaw: string, requiredAgencyRaw?: string): boolean => {
  const agencyUpper = (requiredAgencyRaw || '').trim().toUpperCase();
  const unitAgency = (unitAgencyRaw || '').trim().toUpperCase();
  if (!agencyUpper || !unitAgency) {
    return false;
  }
  if (agencyUpper.includes('JOINT DISPATCH')) {
    return true;
  }
  if (agencyUpper.includes(unitAgency) || unitAgency.includes(agencyUpper)) {
    return true;
  }

  const isFireReq = agencyUpper.includes('FIRE') || agencyUpper.includes('BFP');
  const isFireUnit = unitAgency.includes('FIRE') || unitAgency.includes('BFP');
  if (isFireReq && isFireUnit) {
    return true;
  }

  const isMedReq =
    agencyUpper.includes('MEDIC') ||
    agencyUpper.includes('RHU') ||
    agencyUpper.includes('EMS') ||
    agencyUpper.includes('HEALTH');
  const isMedUnit =
    unitAgency.includes('MEDIC') ||
    unitAgency.includes('RHU') ||
    unitAgency.includes('EMS') ||
    unitAgency.includes('HEALTH');
  if (isMedReq && isMedUnit) {
    return true;
  }

  const isPoliceReq =
    agencyUpper.includes('POLICE') ||
    agencyUpper.includes('PNP') ||
    agencyUpper.includes('SECURITY') ||
    agencyUpper.includes('CRIME');
  const isPoliceUnit =
    unitAgency.includes('POLICE') ||
    unitAgency.includes('PNP') ||
    unitAgency.includes('SECURITY');
  if (isPoliceReq && isPoliceUnit) {
    return true;
  }

  const isLdrrmoReq = agencyUpper.includes('LDRRMO') || agencyUpper.includes('COMMAND');
  const isLdrrmoUnit = unitAgency.includes('LDRRMO') || unitAgency.includes('COMMAND');
  return isLdrrmoReq && isLdrrmoUnit;
};

export const computeStandbyUnitRanking = (
  lat: number,
  lng: number,
  roster: DutyUnit[],
  requiredAgencyType?: string
): RankedAvailableUnit[] => {
  const safeLat = typeof lat === 'number' && !isNaN(lat) && lat !== 0 ? lat : KATIPUNAN_BASE_COORDS.latitude;
  const safeLng = typeof lng === 'number' && !isNaN(lng) && lng !== 0 ? lng : KATIPUNAN_BASE_COORDS.longitude;

  const activePool = roster.filter(
    (u) =>
      u.status !== 'OffDuty' &&
      typeof u.baseLatitude === 'number' &&
      typeof u.baseLongitude === 'number'
  );
  const pool = activePool.length > 0 ? activePool : roster;

  const ranked = pool.map((unit) => {
    const distanceKm = calculateHaversineDistanceKm(safeLat, safeLng, unit.baseLatitude, unit.baseLongitude);
    const etaMinutes = calculateDynamicEtaMinutes(distanceKm);
    const agencyMatch = matchesAgencyRequirement(unit.agency || '', requiredAgencyType) ? 15 : 0;
    const statusBoost = unit.status === 'OnDuty' || unit.status === 'Standby' ? 20 : 5;
    const compositeScore = Number((Math.max(0, 100 - distanceKm * 6) + agencyMatch + statusBoost).toFixed(2));
    return {
      unit,
      distanceKm,
      etaMinutes,
      compositeScore,
      neverChosenBefore: unit.status === 'Standby',
      selectionReason: `${unit.unitCode} (${unit.agency}) · ${distanceKm} km away (~${etaMinutes}m ETA)`
    };
  });

  ranked.sort((a, b) => b.compositeScore - a.compositeScore || a.distanceKm - b.distanceKm);
  return ranked;
};

export const runStandbyAutoDispatch = async (
  req: StandbyAutoDispatchRequest,
  roster: DutyUnit[]
): Promise<StandbyAutoDispatchOutput> => {
  const isApplyDispatch = Boolean(req.applyDispatch);
  const localRanked = computeStandbyUnitRanking(
    req.incidentLat,
    req.incidentLng,
    roster,
    req.requiredAgencyType
  );

  try {
    const apiRes = await requestJson<StandbyAutoDispatchApiResponse>(
      '/api/standby-ai/auto-dispatch-responder',
      {
        method: 'POST',
        body: JSON.stringify({
          incidentId: req.incidentId ?? 0,
          targetReportId: req.targetReportId || undefined,
          incidentLat: req.incidentLat,
          incidentLng: req.incidentLng,
          incidentType: req.incidentType,
          severity: req.severity,
          requiredAgencyType: req.requiredAgencyType,
          applyDispatch: isApplyDispatch
        })
      }
    );

    if (apiRes && Array.isArray(apiRes.rankedCandidates) && apiRes.rankedCandidates.length > 0) {
      const merged = apiRes.rankedCandidates
        .map((cand): RankedAvailableUnit | null => {
          const candUnitId = (cand.unitId || '').trim().toLowerCase();
          const candUnitCode = (cand.unitCode || '').trim().toLowerCase();
          const matchedRoster = roster.find(
            (u) =>
              (candUnitId && (u.id || '').trim().toLowerCase() === candUnitId) ||
              (candUnitCode && (u.unitCode || '').trim().toLowerCase() === candUnitCode)
          );

          const validUnitId =
            matchedRoster?.id ||
            (cand.unitId && GUID_REGEX.test(cand.unitId.trim()) ? cand.unitId.trim() : '');
          if (!matchedRoster && !validUnitId) {
            return null;
          }

          const resolvedUnit: DutyUnit = matchedRoster || {
            id: validUnitId,
            unitCode: cand.unitCode,
            unitName: cand.unitName,
            agency: cand.agencyType,
            commanderName: 'Duty Commander',
            status: 'OnDuty',
            baseLatitude: req.incidentLat,
            baseLongitude: req.incidentLng,
            contactHotline: '',
            activePersonnelCount: 4,
            shiftSchedule: '24h Standard',
            updatedAt: apiRes.evaluatedAtUtc || new Date().toISOString()
          };
          const dist = Number(cand.distanceKm.toFixed(2));
          return {
            unit: resolvedUnit,
            distanceKm: dist,
            etaMinutes: calculateDynamicEtaMinutes(dist),
            compositeScore: cand.compositeScore,
            neverChosenBefore: cand.neverChosenBefore,
            selectionReason: cand.selectionReason
          };
        })
        .filter((item): item is RankedAvailableUnit => item !== null);

      if (merged.length > 0) {
        merged.sort(
          (a, b) =>
            b.compositeScore - a.compositeScore ||
            Number(b.neverChosenBefore) - Number(a.neverChosenBefore) ||
            a.distanceKm - b.distanceKm
        );

        const apiSelId = (apiRes.selectedUnit?.unitId || '').trim().toLowerCase();
        const apiSelCode = (apiRes.selectedUnit?.unitCode || '').trim().toLowerCase();
        const matchedSelected =
          apiSelId || apiSelCode
            ? merged.find(
                (m) =>
                  (apiSelId && m.unit.id.trim().toLowerCase() === apiSelId) ||
                  (apiSelCode && m.unit.unitCode.trim().toLowerCase() === apiSelCode)
              )
            : undefined;

        if (isApplyDispatch && (!apiRes.success || !(matchedSelected || merged[0]))) {
          throw new Error(
            apiRes.tacticalAiReasoning || 'Auto-dispatch failed: no eligible responder unit selected.'
          );
        }

        return {
          providerUsed: apiRes.providerUsed || 'ClaudeAutoDispatchResponderStrategy',
          tacticalAiReasoning: apiRes.tacticalAiReasoning || 'Ranked by AI composite dispatch score.',
          rankedUnits: merged,
          selectedUnit: matchedSelected || merged[0] || null
        };
      }
    }

    if (isApplyDispatch) {
      throw new Error(
        apiRes?.tacticalAiReasoning || 'Auto-dispatch failed: no eligible responder units were available.'
      );
    }
  } catch (err: unknown) {
    if (isApplyDispatch) {
      throw err instanceof Error ? err : new Error('Standby AI auto-dispatch request failed.');
    }
    // Graceful Haversine preview fallback when offline or wire server does not mount standby-ai
  }

  return {
    providerUsed: 'HaversineProximityRanker',
    tacticalAiReasoning: 'Ranked active units by composite proximity, agency match, and readiness.',
    rankedUnits: localRanked,
    selectedUnit: localRanked[0] || null
  };
};

export interface StandbyAutoApproveGovIdApiResponse {
  approved: boolean;
  decisionStatus: string;
  strategyName?: string;
  providerUsed: string;
  confidenceScore?: number;
  confidence?: number;
  reasoning?: string;
  reason?: string;
  userId?: string;
  evaluatedAtUtc?: string;
}

export interface StandbyAutoApproveGovIdResult {
  approved: boolean;
  decisionStatus: string;
  reason: string;
  providerUsed: string;
  confidence: number;
}

export const runStandbyAutoApproveGovId = async (
  userId: string
): Promise<StandbyAutoApproveGovIdResult> => {
  const apiRes = await requestJson<StandbyAutoApproveGovIdApiResponse>(
    '/api/standby-ai/auto-approve-gov-id',
    {
      method: 'POST',
      body: JSON.stringify({
        userId,
        applyToDatabase: true
      })
    }
  );

  return {
    approved: Boolean(apiRes?.approved),
    decisionStatus: apiRes?.decisionStatus || (apiRes?.approved ? 'Approved' : 'ManualReviewRequired'),
    reason: apiRes?.reasoning || apiRes?.reason || 'No verification reasoning provided.',
    providerUsed: apiRes?.providerUsed || 'ClaudeStandbyAutoApproveGovId',
    confidence: Number(apiRes?.confidenceScore ?? apiRes?.confidence ?? 0)
  };
};

export const getStandbyAutoDispatch = runStandbyAutoDispatch;
