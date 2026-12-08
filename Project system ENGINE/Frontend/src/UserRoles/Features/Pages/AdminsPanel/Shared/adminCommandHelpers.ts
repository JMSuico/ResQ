// [Layer: UserRoles/Features/Pages/AdminsPanel/Shared]
// Responsibility: Shared Stitch Clay style tokens, Katipunan barangay list, status badge formatter,
// and getStandbyAutoDispatch helper wired to ClaudeAutoDispatchResponderStrategy (/api/standby-ai/auto-dispatch-responder)
// with deterministic Haversine nearest-unit ranking fallback.
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis.

import {
  postStandbyAutoDispatch,
  postStandbyAutoApproveGovId,
  StandbyAutoDispatchRequestPayload,
  StandbyAutoDispatchedUnitDto,
  StandbyCandidateScoreDto,
  StandbyAutoDispatchApiResponseDto,
  StandbyAutoApproveGovIdApiResponseDto
} from '@/Endpoints/adminGovernanceApi';
import { InvestigationStatus } from '@/Endpoints/reportsApi';
import { DutyUnit } from '@/Endpoints/responderOpsApi';
import { isFieldResponderAgencyCode } from '@/Shared/dispatchStateHelpers';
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

export type InvestigationStatusGroup =
  | 'Not Finished'
  | 'Under Investigation'
  | 'Done'
  | 'Unassigned';

export interface InvestigationStatusOption {
  value: Exclude<InvestigationStatus, 'Unspecified'>;
  label: string;
  shortLabel: string;
  group: Exclude<InvestigationStatusGroup, 'Unassigned'>;
  pillClass: string;
}

export const INVESTIGATION_STATUS_OPTIONS: readonly InvestigationStatusOption[] = [
  {
    value: 'OngoingInvestigation',
    label: 'Ongoing Investigation',
    shortLabel: 'Ongoing',
    group: 'Not Finished',
    pillClass: 'bg-amber-100 text-amber-900 border border-amber-700/30'
  },
  {
    value: 'OpenInvestigation',
    label: 'Open Investigation',
    shortLabel: 'Open',
    group: 'Not Finished',
    pillClass: 'bg-amber-100 text-amber-900 border border-amber-700/30'
  },
  {
    value: 'PreliminaryInvestigation',
    label: 'Preliminary Investigation',
    shortLabel: 'Preliminary',
    group: 'Not Finished',
    pillClass: 'bg-amber-50 text-amber-900 border border-amber-600/35'
  },
  {
    value: 'InactiveColdCase',
    label: 'Inactive / Cold Case',
    shortLabel: 'Cold Case',
    group: 'Not Finished',
    pillClass: 'bg-[#E9D9D0] text-[#670626] border border-[#670626]/30'
  },
  {
    value: 'ActiveCase',
    label: 'Active Case (Under Investigation)',
    shortLabel: 'Active Case',
    group: 'Under Investigation',
    pillClass: 'bg-sky-100 text-sky-900 border border-sky-700/30'
  },
  {
    value: 'PendingCase',
    label: 'Pending Case',
    shortLabel: 'Pending Case',
    group: 'Under Investigation',
    pillClass: 'bg-sky-50 text-sky-900 border border-sky-600/35'
  },
  {
    value: 'ClosedCase',
    label: 'Closed Case',
    shortLabel: 'Closed',
    group: 'Done',
    pillClass: 'bg-emerald-100 text-emerald-900 border border-emerald-700/30'
  },
  {
    value: 'ResolvedCase',
    label: 'Resolved Case',
    shortLabel: 'Resolved',
    group: 'Done',
    pillClass: 'bg-emerald-100 text-emerald-900 border border-emerald-700/30'
  },
  {
    value: 'SolvedCleared',
    label: 'Solved / Cleared',
    shortLabel: 'Solved',
    group: 'Done',
    pillClass: 'bg-emerald-100 text-emerald-900 border border-emerald-700/30'
  },
  {
    value: 'DismissedArchived',
    label: 'Dismissed / Archived',
    shortLabel: 'Dismissed',
    group: 'Done',
    pillClass: 'bg-[#670626] text-[#F7F1EA] border border-[#670626]'
  }
];

export interface InvestigationStatusDisplay {
  label: string;
  shortLabel: string;
  group: InvestigationStatusGroup;
  pillClass: string;
}

const INVESTIGATION_STATUS_MAP: Record<string, InvestigationStatusOption> =
  INVESTIGATION_STATUS_OPTIONS.reduce<Record<string, InvestigationStatusOption>>((acc, option) => {
    acc[option.value.toLowerCase()] = option;
    return acc;
  }, {});

export const formatInvestigationStatusBadge = (
  status?: InvestigationStatus | string | null
): InvestigationStatusDisplay => {
  const normalized = (status || '').trim().replace(/[\s_/-]+/g, '').toLowerCase();
  if (!normalized || normalized === 'unspecified') {
    return {
      label: 'Unspecified',
      shortLabel: 'Unspecified',
      group: 'Unassigned',
      pillClass: 'bg-[#F7F1EA] text-[#670626]/75 border border-[#670626]/25'
    };
  }

  const matched = INVESTIGATION_STATUS_MAP[normalized];
  if (matched) {
    return {
      label: matched.label,
      shortLabel: matched.shortLabel,
      group: matched.group,
      pillClass: matched.pillClass
    };
  }

  return {
    label: 'Unspecified',
    shortLabel: 'Unspecified',
    group: 'Unassigned',
    pillClass: 'bg-[#F7F1EA] text-[#670626]/75 border border-[#670626]/25'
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

export type StandbyAutoDispatchRequest = StandbyAutoDispatchRequestPayload;

export type StandbyCandidateScore = StandbyCandidateScoreDto;

export type StandbyAutoDispatchApiResponse = StandbyAutoDispatchApiResponseDto;

export interface RankedAvailableUnit {
  unit: DutyUnit;
  distanceKm: number;
  etaMinutes: number;
  compositeScore: number;
  neverChosenBefore: boolean;
  selectionReason: string;
}

export type StandbyAutoDispatchedUnit = StandbyAutoDispatchedUnitDto;

export interface StandbyAutoDispatchOutput {
  providerUsed: string;
  tacticalAiReasoning: string;
  rankedUnits: RankedAvailableUnit[];
  selectedUnit: RankedAvailableUnit | null;
  dispatchedUnits?: StandbyAutoDispatchedUnitDto[];
}

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const matchesAgencyRequirement = (unitAgencyRaw: string, requiredAgencyRaw?: string): boolean => {
  if (!isFieldResponderAgencyCode(unitAgencyRaw)) {
    return false;
  }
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
  return isPoliceReq && isPoliceUnit;
};

export const computeStandbyUnitRanking = (
  lat: number,
  lng: number,
  roster: DutyUnit[],
  requiredAgencyType?: string
): RankedAvailableUnit[] => {
  const safeLat = typeof lat === 'number' && !isNaN(lat) && lat !== 0 ? lat : KATIPUNAN_BASE_COORDS.latitude;
  const safeLng = typeof lng === 'number' && !isNaN(lng) && lng !== 0 ? lng : KATIPUNAN_BASE_COORDS.longitude;

  const fieldRoster = roster.filter((u) => isFieldResponderAgencyCode(u.agency));
  const activePool = fieldRoster.filter(
    (u) =>
      u.status !== 'OffDuty' &&
      typeof u.baseLatitude === 'number' &&
      typeof u.baseLongitude === 'number'
  );
  const pool = activePool.length > 0 ? activePool : fieldRoster;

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
  const fieldRoster = roster.filter((u) => isFieldResponderAgencyCode(u.agency));
  const localRanked = computeStandbyUnitRanking(
    req.incidentLat,
    req.incidentLng,
    fieldRoster,
    req.requiredAgencyType
  );

  try {
    const requestedAgencies =
      Array.isArray(req.requestedAgencies) && req.requestedAgencies.length > 0
        ? req.requestedAgencies
        : undefined;
    const apiRes = await postStandbyAutoDispatch({
      incidentId: req.incidentId ?? 0,
      targetReportId: req.targetReportId || undefined,
      incidentLat: req.incidentLat,
      incidentLng: req.incidentLng,
      incidentType: req.incidentType,
      severity: req.severity,
      requiredAgencyType: req.requiredAgencyType,
      requestedAgencies,
      applyDispatch: isApplyDispatch
    });

    const apiDispatchedUnits = Array.isArray(apiRes?.dispatchedUnits)
      ? apiRes.dispatchedUnits.filter((du) => isFieldResponderAgencyCode(du.agencyType))
      : undefined;

    if (apiRes && Array.isArray(apiRes.rankedCandidates) && apiRes.rankedCandidates.length > 0) {
      const merged = apiRes.rankedCandidates
        .map((cand): RankedAvailableUnit | null => {
          const candUnitId = (cand.unitId || '').trim().toLowerCase();
          const candUnitCode = (cand.unitCode || '').trim().toLowerCase();
          const matchedRoster = fieldRoster.find(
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
          if (!isFieldResponderAgencyCode(resolvedUnit.agency)) {
            return null;
          }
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
          selectedUnit: matchedSelected || merged[0] || null,
          dispatchedUnits: apiDispatchedUnits
        };
      }
    }

    if (isApplyDispatch && apiRes?.success && apiDispatchedUnits && apiDispatchedUnits.length > 0) {
      const synthesizedRanked: RankedAvailableUnit[] = apiDispatchedUnits.map((du) => {
        const matched = fieldRoster.find(
          (u) =>
            u.id.trim().toLowerCase() === du.unitId.trim().toLowerCase() ||
            u.unitCode.trim().toLowerCase() === du.unitCode.trim().toLowerCase()
        );
        const resolvedUnit: DutyUnit = matched || {
          id: du.unitId,
          unitCode: du.unitCode,
          unitName: du.unitName,
          agency: du.agencyType,
          commanderName: 'Duty Commander',
          status: 'Dispatched',
          baseLatitude: req.incidentLat,
          baseLongitude: req.incidentLng,
          contactHotline: '',
          activePersonnelCount: 4,
          shiftSchedule: '24h Standard',
          updatedAt: apiRes.evaluatedAtUtc || new Date().toISOString()
        };
        const dist = calculateHaversineDistanceKm(
          req.incidentLat,
          req.incidentLng,
          resolvedUnit.baseLatitude,
          resolvedUnit.baseLongitude
        );
        return {
          unit: resolvedUnit,
          distanceKm: dist,
          etaMinutes: calculateDynamicEtaMinutes(dist),
          compositeScore: 100,
          neverChosenBefore: false,
          selectionReason: `${resolvedUnit.unitCode} (${resolvedUnit.agency})`
        };
      });
      return {
        providerUsed: apiRes.providerUsed || 'ClaudeAutoDispatchResponderStrategy',
        tacticalAiReasoning: apiRes.tacticalAiReasoning || 'Dispatched eligible agency units.',
        rankedUnits: synthesizedRanked,
        selectedUnit: synthesizedRanked[0] || null,
        dispatchedUnits: apiDispatchedUnits
      };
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

export type StandbyAutoApproveGovIdApiResponse = StandbyAutoApproveGovIdApiResponseDto;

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
  const apiRes = await postStandbyAutoApproveGovId(userId, true);

  return {
    approved: Boolean(apiRes?.approved),
    decisionStatus: apiRes?.decisionStatus || (apiRes?.approved ? 'Approved' : 'ManualReviewRequired'),
    reason: apiRes?.reasoning || apiRes?.reason || 'No verification reasoning provided.',
    providerUsed: apiRes?.providerUsed || 'ClaudeStandbyAutoApproveGovId',
    confidence: Number(apiRes?.confidenceScore ?? apiRes?.confidence ?? 0)
  };
};

export const getStandbyAutoDispatch = runStandbyAutoDispatch;
