// [Layer: Shared]
// Responsibility: Single source of truth for incident dispatch status normalization, active responder unit aggregation,
// agency summary badges, and already-dispatched checks across maps, modals, and Admin/Responder views.
// Universal arrow lambdas (=>). ZERO 'any', ZERO emojis.

import type { DispatchedUnitSummary } from '@/Endpoints/reportsApi';
import type { DispatchRequestRecord } from '@/Endpoints/responderOpsApi';

export interface DispatchCheckCandidate {
  readonly id: string;
  readonly referenceCode?: string | null;
  readonly status?: string | null;
  readonly allocatedUnitId?: string | null;
  readonly allocatedUnitCode?: string | null;
  readonly recommendedAgency?: string | null;
  readonly dispatchedUnits?: DispatchedUnitSummary[];
  readonly resolvedAt?: string | null;
  readonly closedAt?: string | null;
}

const TERMINAL_DISPATCH_STATUSES = new Set([
  'CANCELLED',
  'CANCELED',
  'DECLINED',
  'CLOSED'
]);

const ACTIVE_DISPATCH_RECORD_STATUSES = new Set([
  'TO BE DEPLOYED',
  'DEPLOY',
  'RESPONDED'
]);

const ACTIVE_INCIDENT_DISPATCH_STATUSES = new Set([
  'allocated',
  'dispatched',
  'enroute',
  'en_route',
  'onscene',
  'on_scene',
  'responded'
]);

const CLOSED_OR_REJECTED_INCIDENT_STATUSES = new Set([
  'resolved',
  'closed',
  'completed',
  'done',
  'rejected',
  'declined'
]);

export const normalizeIncidentId = (id?: string | null): string =>
  (id || '').trim().replace(/^(my-report-|community-report-)/i, '');

export const isTerminalDispatchStatus = (status?: string | null): boolean =>
  TERMINAL_DISPATCH_STATUSES.has((status || '').trim().toUpperCase());

export const isActiveDispatchRecord = (req: DispatchRequestRecord): boolean => {
  const upper = (req.status || '').trim().toUpperCase();
  if (isTerminalDispatchStatus(upper)) return false;
  if (upper === 'PENDING' && req.direction !== 'ADMIN_ORDER') return false;
  return true;
};

export const normalizeDispatchedAgency = (
  agency?: string | null,
  fallbackCode?: string | null
): string => {
  const upper = (agency || '').trim().toUpperCase();
  if (upper === 'BFP') return 'FIRE';
  if (upper) return upper;
  const codeUpper = (fallbackCode || '').trim().toUpperCase();
  if (codeUpper.startsWith('RHU') || codeUpper.startsWith('MED')) return 'RHU';
  if (codeUpper.startsWith('PNP') || codeUpper.startsWith('POL')) return 'PNP';
  if (codeUpper.startsWith('FIRE') || codeUpper.startsWith('BFP')) return 'FIRE';
  if (codeUpper.startsWith('LDRRMO') || codeUpper.startsWith('RES')) return 'LDRRMO';
  return 'UNIT';
};

export const computeActiveDispatchedUnits = (
  candidate: DispatchCheckCandidate,
  dispatchRequests: DispatchRequestRecord[]
): DispatchedUnitSummary[] => {
  const cleanId = normalizeIncidentId(candidate.id);
  const cleanRef = normalizeIncidentId(candidate.referenceCode);
  const byKey = new Map<string, DispatchedUnitSummary>();

  (candidate.dispatchedUnits || []).forEach((unit) => {
    if (isTerminalDispatchStatus(unit.dispatchStatus)) return;
    const key = (unit.unitId || unit.unitCode || '').trim().toUpperCase();
    if (!key) return;
    byKey.set(key, {
      ...unit,
      agency: normalizeDispatchedAgency(unit.agency, unit.unitCode)
    });
  });

  dispatchRequests.forEach((req) => {
    const reqIncId = normalizeIncidentId(req.incidentId);
    const reqCodeId = normalizeIncidentId(req.incidentCode);
    const matchesIncident =
      (Boolean(cleanId) && (reqIncId === cleanId || reqCodeId === cleanId)) ||
      (Boolean(cleanRef) && reqCodeId === cleanRef);
    if (!matchesIncident) return;

    const statusUpper = (req.status || '').trim().toUpperCase();
    if (isTerminalDispatchStatus(statusUpper)) return;
    const activeRecord =
      ACTIVE_DISPATCH_RECORD_STATUSES.has(statusUpper) ||
      statusUpper !== 'PENDING' ||
      req.direction === 'ADMIN_ORDER';
    if (!activeRecord) return;

    const unitId = (req.allocatedUnitId || req.responderId || req.targetUnit || req.id || '').trim();
    const unitCode = (req.targetUnit || req.responderName || unitId || 'UNIT').trim();
    const keyById = unitId.toUpperCase();
    const keyByCode = unitCode.toUpperCase();
    if (!keyById || byKey.has(keyById) || byKey.has(keyByCode)) return;

    byKey.set(keyById, {
      unitId,
      unitCode,
      unitName: req.responderName || unitCode,
      agency: normalizeDispatchedAgency(undefined, unitCode),
      unitStatus: 'Dispatched',
      dispatchRequestId: req.id,
      dispatchRequestCode: req.incidentCode,
      dispatchStatus: req.status,
      isPrimary: byKey.size === 0,
      dispatchedAtUtc: req.requestedAt
    });
  });

  if (byKey.size === 0 && (candidate.allocatedUnitId || candidate.allocatedUnitCode)) {
    const fallbackId = (candidate.allocatedUnitId || candidate.allocatedUnitCode || 'UNIT').trim();
    const fallbackCode = (candidate.allocatedUnitCode || fallbackId).trim();
    byKey.set(fallbackId.toUpperCase(), {
      unitId: fallbackId,
      unitCode: fallbackCode,
      unitName: fallbackCode,
      agency: normalizeDispatchedAgency(candidate.recommendedAgency, fallbackCode),
      unitStatus: 'Dispatched',
      dispatchStatus: 'DEPLOY',
      isPrimary: true
    });
  }

  return Array.from(byKey.values());
};

export const isIncidentAlreadyDispatched = (
  candidate: DispatchCheckCandidate,
  dispatchRequests: DispatchRequestRecord[],
  precomputedUnits?: DispatchedUnitSummary[]
): boolean => {
  const statusNorm = (candidate.status || '').trim().toLowerCase();
  if (
    CLOSED_OR_REJECTED_INCIDENT_STATUSES.has(statusNorm) ||
    Boolean(candidate.resolvedAt) ||
    Boolean(candidate.closedAt)
  ) {
    return false;
  }
  const activeUnits =
    precomputedUnits ?? computeActiveDispatchedUnits(candidate, dispatchRequests);
  if (activeUnits.length > 0) return true;
  if (candidate.allocatedUnitId || candidate.allocatedUnitCode) return true;
  return ACTIVE_INCIDENT_DISPATCH_STATUSES.has(statusNorm);
};

export const summarizeDispatchedAgencies = (
  units: DispatchedUnitSummary[]
): Array<{ agency: string; count: number }> => {
  const counts = new Map<string, number>();
  units.forEach((u) => {
    const ag = normalizeDispatchedAgency(u.agency, u.unitCode);
    counts.set(ag, (counts.get(ag) || 0) + 1);
  });
  return Array.from(counts.entries()).map(([agency, count]) => ({ agency, count }));
};
