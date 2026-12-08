// [Layer: Endpoints]
// Responsibility: LDRRMO admin governance, user CRUD, verification, and allocation API stubs using arrow lambdas (=>).
// Katipuneros Architecture: Strictly typed request/response contracts with ZERO 'any' usage.

import { requestJson } from './apiClient';
export * from './userEndpoints';

export interface IncidentFixture {
  id: string;
  fixtureCode: string;
  title: string;
  category: string;
  severity: string;
  latitude: number;
  longitude: number;
  assignedUnitType: string;
  isActive: boolean;
  description: string;
}

export interface SystemSetting {
  id: string;
  key: string;
  value: string;
  category: string;
  description: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  userId?: string;
  userEmail?: string;
  actorUserId?: string;
  action: string;
  targetEntity?: string;
  payload?: string;
  details?: string;
  previousHash?: string;
  currentHash?: string;
  timestamp: string;
}

export type AuditLog = AuditLogEntry;

export const getIncidentFixtures = (): Promise<IncidentFixture[]> =>
  requestJson<IncidentFixture[]>('/api/incidents/fixtures', { method: 'GET' });

export const verifyReport = (
  reportId: string,
  status: string,
  adminNote?: string,
  severity?: string
): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/api/reports/${reportId}/verify`, {
    method: 'POST',
    body: JSON.stringify({ status, adminNote, severity })
  });

export const allocateReportUnit = (reportId: string, unitId: string): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/api/reports/${reportId}/allocate`, {
    method: 'POST',
    body: JSON.stringify({ unitId })
  });

export const getSystemSettings = (): Promise<SystemSetting[]> =>
  requestJson<SystemSetting[]>('/api/settings', { method: 'GET' });

export const updateSystemSetting = (key: string, value: string): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/api/settings/${key}`, {
    method: 'PUT',
    body: JSON.stringify({ value })
  });

export const getAuditLogs = (): Promise<AuditLogEntry[]> =>
  requestJson<AuditLogEntry[]>('/api/settings/audit', { method: 'GET' });

export interface StandbyAutoDispatchRequestPayload {
  incidentId?: number;
  targetReportId?: string;
  incidentLat: number;
  incidentLng: number;
  incidentType?: string;
  severity?: string;
  requiredAgencyType?: string;
  requestedAgencies?: string[];
  applyDispatch?: boolean;
}

export interface StandbyAutoDispatchedUnitDto {
  unitId: string;
  unitCode: string;
  unitName: string;
  agencyType: string;
  isPrimary: boolean;
  dispatchRequestId?: string | null;
  dispatchRequestCode?: string | null;
}

export interface StandbyCandidateScoreDto {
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

export interface StandbyAutoDispatchApiResponseDto {
  success: boolean;
  strategyName: string;
  providerUsed: string;
  incidentId: number;
  selectedUnit: StandbyCandidateScoreDto | null;
  rankedCandidates: StandbyCandidateScoreDto[];
  dispatchedUnits?: StandbyAutoDispatchedUnitDto[];
  tacticalAiReasoning: string;
  evaluatedAtUtc: string;
}

export interface StandbyAutoApproveGovIdApiResponseDto {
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

export const postStandbyAutoDispatch = (
  payload: StandbyAutoDispatchRequestPayload
): Promise<StandbyAutoDispatchApiResponseDto> =>
  requestJson<StandbyAutoDispatchApiResponseDto>('/api/standby-ai/auto-dispatch-responder', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export const postStandbyAutoApproveGovId = (
  userId: string,
  applyToDatabase: boolean = true
): Promise<StandbyAutoApproveGovIdApiResponseDto> =>
  requestJson<StandbyAutoApproveGovIdApiResponseDto>('/api/standby-ai/auto-approve-gov-id', {
    method: 'POST',
    body: JSON.stringify({ userId, applyToDatabase })
  });
