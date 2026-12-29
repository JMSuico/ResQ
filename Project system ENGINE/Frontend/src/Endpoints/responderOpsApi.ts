// [Layer: Endpoints]
// Responsibility: Tactical responder operations, duty roster, police blotter, and PostgreSQL dispatch request APIs using arrow lambdas (=>).
// Katipuneros Architecture: Strictly typed request/response contracts with ZERO 'any' usage and ZERO localStorage fallback ledgers.

import { requestJson } from './apiClient';

export interface DutyUnit {
  id: string;
  unitCode: string;
  unitName: string;
  agency: string;
  commanderName: string;
  status: 'OnDuty' | 'Dispatched' | 'Standby' | 'OffDuty';
  baseLatitude: number;
  baseLongitude: number;
  contactHotline?: string;
  activePersonnelCount: number;
  shiftSchedule: string;
  updatedAt: string;
}

export interface CreateBlotterPayload {
  reportId?: string;
  incidentClassification: string;
  complainantName: string;
  complainantContact?: string;
  complainantAddress?: string;
  suspectName?: string;
  suspectDescription?: string;
  witnesses?: string;
  narrativeStatement: string;
  incidentLocation: string;
  incidentDateTime?: string;
  investigatingOfficerName?: string;
  investigatingOfficerBadge?: string;
  station?: string;
  isSuspectEscaping?: boolean;
}

export interface PoliceBlotterEntry {
  id: string;
  blotterNumber: string;
  reportId?: string | null;
  incidentClassification: string;
  complainantName: string;
  complainantContact?: string | null;
  complainantAddress?: string | null;
  suspectName?: string | null;
  suspectDescription?: string | null;
  witnesses?: string | null;
  narrativeStatement: string;
  incidentLocation: string;
  incidentDateTime: string;
  investigatingOfficerName: string;
  investigatingOfficerBadge: string;
  station: string;
  cryptographicSeal: string;
  createdAt: string;
  isSuspectEscaping?: boolean;
}

export interface HydrantFixture {
  id: string;
  fixtureCode: string;
  title: string;
  description: string;
  latitude: number;
  longitude: number;
  flowRateGpm: number;
  flowClass: string;
  isActive: boolean;
}

export const getDutyRoster = (agency?: string): Promise<DutyUnit[]> =>
  requestJson<DutyUnit[]>(`/api/responder-ops/roster${agency ? `?agency=${agency}` : ''}`, { method: 'GET' });

export const updateDutyStatus = (
  status: 'OnDuty' | 'Dispatched' | 'Standby' | 'OffDuty',
  unitId?: string,
  unitCode?: string
): Promise<{ message: string; data?: DutyUnit }> =>
  requestJson<{ message: string; data?: DutyUnit }>('/api/responder-ops/duty-status', {
    method: 'PUT',
    body: JSON.stringify({ status, unitId, unitCode })
  });

export const updateUnitDutyStatus = (
  unitId: string,
  status: 'OnDuty' | 'Dispatched' | 'Standby' | 'OffDuty'
): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/api/responder-ops/units/${unitId}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status })
  });

export const filePoliceBlotter = (payload: CreateBlotterPayload): Promise<{ message: string; data: PoliceBlotterEntry }> =>
  requestJson<{ message: string; data: PoliceBlotterEntry }>('/api/responder-ops/blotter', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export const getPoliceBlotters = (reportId?: string): Promise<PoliceBlotterEntry[]> =>
  requestJson<PoliceBlotterEntry[]>(`/api/responder-ops/blotter${reportId ? `?reportId=${reportId}` : ''}`, { method: 'GET' });

export const getNearbyHydrants = (): Promise<HydrantFixture[]> =>
  requestJson<HydrantFixture[]>('/api/responder-ops/hydrants', { method: 'GET' });

export interface ColleagueResponderItem {
  id: string;
  fullName: string;
  displayName: string;
  email: string;
  unit: string;
  rankOrTitle: string;
  employeeOrResidentId: string;
}

export const getUnitColleagues = (query?: string, agency?: string): Promise<ColleagueResponderItem[]> => {
  const params = new URLSearchParams();
  if (query && query.trim()) params.set('q', query.trim());
  if (agency && agency.trim()) params.set('agency', agency.trim());
  const qs = params.toString();
  return requestJson<ColleagueResponderItem[]>(`/api/responder-ops/colleagues${qs ? `?${qs}` : ''}`, {
    method: 'GET'
  });
};

// ============================================================================
// REQUEST & DEPLOY + RESPONDER NOTIFICATION SYNC API (PostgreSQL Backed)
// ============================================================================

export type DispatchRequestDirection = 'MEDIC_REQUEST' | 'ADMIN_ORDER';

export type DispatchRequestStatus =
  | 'PENDING'
  | 'DEPLOY'
  | 'TO BE DEPLOYED'
  | 'DECLINED'
  | 'CANCELLED'
  | 'RESPONDED'
  | 'CLOSED';

export type DispatchStatus = DispatchRequestStatus;

export type ResponderNotificationCategory =
  | 'REQUEST_DISPATCH_DEPLOY'
  | 'ADMIN_REQUEST_DEPLOY'
  | 'INCIDENT_HAPPENS'
  | 'SUBMITTED_INCIDENT_LOGS'
  | 'VERIFIED_INCIDENT_LOGS'
  | 'CLOSE_CASE';

export interface DispatchRequestRecord {
  id: string;
  incidentId: string;
  incidentCode: string;
  incidentTitle: string;
  category: string;
  severity: string;
  location: string;
  coordinates: string;
  ipAddress: string;
  evidenceUrl?: string;
  responderId: string;
  allocatedUnitId?: string | null;
  responderName: string;
  targetUnit?: string;
  originUnit?: string;
  direction: DispatchRequestDirection;
  status: DispatchRequestStatus;
  requestedAt: string;
  updatedAt: string;
  notes?: string;
  declineReason?: string | null;
  declinedAtUtc?: string | null;
  isAutoDeclined?: boolean;
  requestedResponderCount?: number;
}

export interface CreateMedicDispatchRequestPayload {
  incidentId?: string;
  incidentCode?: string;
  incidentTitle: string;
  category?: string;
  severity?: string;
  location: string;
  coordinates?: string;
  latitude?: number;
  longitude?: number;
  ipAddress?: string;
  evidenceUrl?: string;
  responderId?: string;
  allocatedUnitId?: string | null;
  responderName?: string;
  targetUnit?: string;
  originUnit?: string;
  direction?: DispatchRequestDirection;
  status?: DispatchRequestStatus;
  notes?: string;
  requestedResponderCount?: number;
}

export type CreateDispatchPayload = CreateMedicDispatchRequestPayload;

export interface ResponderNotificationPayload {
  title: string;
  message: string;
  category: ResponderNotificationCategory;
  incidentId?: string;
}

export interface ResponderNotificationRecord extends ResponderNotificationPayload {
  id: string;
  type: ResponderNotificationCategory;
  timestamp: string;
  isRead: boolean;
}

export interface RawBackendDispatchRequest {
  id?: string;
  incidentId?: string;
  reportId?: string;
  incidentCode?: string;
  requestCode?: string;
  incidentTitle?: string;
  title?: string;
  category?: string;
  severity?: string;
  location?: string;
  locationLabel?: string;
  coordinates?: string;
  latitude?: number;
  longitude?: number;
  ipAddress?: string | null;
  evidenceUrl?: string;
  responderId?: string;
  allocatedUnitId?: string | null;
  targetUnit?: string;
  originUnit?: string;
  responderName?: string;
  requestedByName?: string;
  respondedByName?: string | null;
  direction?: string;
  status?: string;
  requestedAt?: string;
  createdAtUtc?: string;
  createdAt?: string;
  updatedAt?: string;
  updatedAtUtc?: string;
  notes?: string;
  description?: string;
  declineReason?: string | null;
  declinedAtUtc?: string | null;
  isAutoDeclined?: boolean;
  requestedResponderCount?: number;
}

export type RawDispatchRecord = RawBackendDispatchRequest;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isValidUuid = (value?: string | null): boolean =>
  Boolean(value && UUID_REGEX.test(value.trim()));

const resolveSessionUnit = (): string => {
  if (typeof window === 'undefined') return '';
  try {
    const tabRaw =
      window.sessionStorage.getItem('resqtrack_session') ||
      window.sessionStorage.getItem('resqtrack_user');
    if (tabRaw) {
      const parsed = JSON.parse(tabRaw) as { unit?: string };
      if (parsed.unit && parsed.unit !== 'None') {
        return parsed.unit.trim().toUpperCase();
      }
    }
    const tabUnit = (window.sessionStorage.getItem('resqtrack_unit') || '').trim();
    if (tabUnit && tabUnit.toLowerCase() !== 'none') {
      return tabUnit.toUpperCase();
    }
  } catch {
    return '';
  }
  return '';
};

const normalizeDispatchStatus = (raw?: string): DispatchRequestStatus => {
  const upper = (raw || 'PENDING').trim().toUpperCase();
  if (
    upper === 'PENDING' ||
    upper === 'DEPLOY' ||
    upper === 'TO BE DEPLOYED' ||
    upper === 'DECLINED' ||
    upper === 'CANCELLED' ||
    upper === 'RESPONDED' ||
    upper === 'CLOSED'
  ) {
    return upper;
  }
  if (upper === 'CANCELED') return 'CANCELLED';
  if (upper === 'TO_BE_DEPLOYED' || upper === 'APPROVED') return 'TO BE DEPLOYED';
  if (upper === 'DISPATCHED' || upper === 'ACCEPTED') return 'DEPLOY';
  return 'PENDING';
};

const normalizeDispatchDirection = (raw?: string): DispatchRequestDirection => {
  const upper = (raw || 'MEDIC_REQUEST').trim().toUpperCase();
  return upper === 'ADMIN_ORDER' || upper === 'INBOUND' ? 'ADMIN_ORDER' : 'MEDIC_REQUEST';
};

const parseCoordinatesPair = (
  coordinates?: string,
  latitude?: number,
  longitude?: number
): { lat: number; lng: number; formatted: string } => {
  if (typeof latitude === 'number' && typeof longitude === 'number' && !Number.isNaN(latitude) && !Number.isNaN(longitude)) {
    return {
      lat: latitude,
      lng: longitude,
      formatted: coordinates || `${latitude.toFixed(4)}° N, ${longitude.toFixed(4)}° E`
    };
  }
  if (coordinates) {
    const matches = coordinates.match(/-?\d+(\.\d+)?/g);
    if (matches && matches.length >= 2) {
      const parsedLat = Number(matches[0]);
      const parsedLng = Number(matches[1]);
      if (!Number.isNaN(parsedLat) && !Number.isNaN(parsedLng)) {
        return { lat: parsedLat, lng: parsedLng, formatted: coordinates };
      }
    }
  }
  return {
    lat: 8.5119,
    lng: 123.2814,
    formatted: coordinates || '8.5119° N, 123.2814° E'
  };
};

const mapDispatchRecord = (raw: RawBackendDispatchRequest): DispatchRequestRecord => {
  const coords = parseCoordinatesPair(raw.coordinates, raw.latitude, raw.longitude);
  const id = raw.id || raw.requestCode || raw.incidentCode || '';
  const createdAt = raw.requestedAt || raw.createdAtUtc || raw.createdAt || new Date().toISOString();
  const updatedAt = raw.updatedAt || raw.updatedAtUtc || createdAt;
  return {
    id,
    incidentId: raw.incidentId || raw.reportId || id,
    incidentCode: raw.incidentCode || raw.requestCode || id,
    incidentTitle: raw.incidentTitle || raw.title || 'Dispatch Request',
    category: raw.category || raw.originUnit || 'Emergency Dispatch',
    severity: raw.severity || 'High',
    location: raw.location || raw.locationLabel || 'Katipunan Municipal Sector',
    coordinates: coords.formatted,
    ipAddress: raw.ipAddress || '',
    evidenceUrl: raw.evidenceUrl,
    responderId: raw.responderId || raw.targetUnit || '',
    allocatedUnitId: raw.allocatedUnitId ?? (typeof raw.responderId === 'string' && raw.responderId.trim() ? raw.responderId : null),
    responderName: raw.responderName || raw.requestedByName || raw.respondedByName || raw.targetUnit || 'Responder Unit',
    targetUnit: raw.targetUnit,
    originUnit: raw.originUnit,
    direction: normalizeDispatchDirection(raw.direction),
    status: normalizeDispatchStatus(raw.status),
    requestedAt: createdAt,
    updatedAt,
    notes: raw.notes ?? raw.description,
    declineReason: raw.declineReason ?? null,
    declinedAtUtc: raw.declinedAtUtc ?? null,
    isAutoDeclined: Boolean(raw.isAutoDeclined),
    requestedResponderCount: Number(raw.requestedResponderCount) > 0 ? Number(raw.requestedResponderCount) : 1
  };
};

const unwrapDispatchPayload = (
  res: RawBackendDispatchRequest | { data?: RawBackendDispatchRequest; request?: RawBackendDispatchRequest }
): DispatchRequestRecord => {
  const wrapped = res as { data?: RawBackendDispatchRequest; request?: RawBackendDispatchRequest };
  const record = wrapped.data || wrapped.request || (res as RawBackendDispatchRequest);
  return mapDispatchRecord(record);
};

export const pushResponderNotification = (
  notification: ResponderNotificationPayload
): ResponderNotificationRecord => {
  const entry: ResponderNotificationRecord = {
    id: `NOTIF-${Date.now()}-${Math.random().toString(36).substring(2, 7).toUpperCase()}`,
    title: notification.title,
    message: notification.message,
    category: notification.category,
    type: notification.category,
    incidentId: notification.incidentId,
    timestamp: new Date().toISOString(),
    isRead: false
  };

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('resqtrack:notification', {
        detail: entry
      })
    );
  }

  return entry;
};

export const getResponderNotifications = (): ResponderNotificationRecord[] => [];

export const getDispatchRequests = async (): Promise<DispatchRequestRecord[]> => {
  const raw = await requestJson<RawBackendDispatchRequest[] | { items?: RawBackendDispatchRequest[]; data?: RawBackendDispatchRequest[] }>(
    '/api/dispatch-requests',
    { method: 'GET' }
  );
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.items) ? raw.items : [];
  return list
    .map(mapDispatchRecord)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
};

export const createMedicDispatchRequest = async (
  payload: CreateMedicDispatchRequestPayload
): Promise<DispatchRequestRecord> => {
  const coords = parseCoordinatesPair(payload.coordinates, payload.latitude, payload.longitude);
  const direction: DispatchRequestDirection = payload.direction || 'MEDIC_REQUEST';
  const status: DispatchRequestStatus = payload.status || (direction === 'ADMIN_ORDER' ? 'TO BE DEPLOYED' : 'PENDING');
  const sessionUnit = resolveSessionUnit();
  const resolvedOriginUnit =
    payload.originUnit?.trim() ||
    (direction === 'ADMIN_ORDER' ? 'LDRRMO' : sessionUnit || 'RHU');
  const resolvedTargetUnit =
    payload.targetUnit?.trim() ||
    (direction === 'ADMIN_ORDER'
      ? payload.responderId?.trim() || sessionUnit || 'RHU'
      : 'LDRRMO');
  const validIncidentId = isValidUuid(payload.incidentId) ? payload.incidentId?.trim() : undefined;
  const resolvedAllocatedUnitId =
    payload.allocatedUnitId !== undefined
      ? payload.allocatedUnitId
        ? payload.allocatedUnitId.trim()
        : payload.allocatedUnitId
      : isValidUuid(payload.responderId)
        ? payload.responderId?.trim()
        : undefined;

  const res = await requestJson<
    RawBackendDispatchRequest | { data?: RawBackendDispatchRequest; request?: RawBackendDispatchRequest }
  >('/api/dispatch-requests', {
    method: 'POST',
    body: JSON.stringify({
      incidentId: validIncidentId,
      requestCode: payload.incidentCode,
      incidentCode: payload.incidentCode,
      title: payload.incidentTitle,
      incidentTitle: payload.incidentTitle,
      category: payload.category || 'Medical / Trauma',
      severity: payload.severity || 'Critical',
      location: payload.location,
      locationLabel: payload.location,
      coordinates: coords.formatted,
      latitude: coords.lat,
      longitude: coords.lng,
      ipAddress: payload.ipAddress,
      evidenceUrl: payload.evidenceUrl,
      responderId: payload.responderId,
      allocatedUnitId: resolvedAllocatedUnitId,
      targetUnit: resolvedTargetUnit,
      originUnit: resolvedOriginUnit,
      responderName: payload.responderName,
      requestedByName: payload.responderName,
      direction,
      status,
      description: payload.notes || '',
      notes: payload.notes || '',
      ...(typeof payload.requestedResponderCount === 'number' && payload.requestedResponderCount >= 1
        ? { requestedResponderCount: Math.min(50, Math.floor(payload.requestedResponderCount)) }
        : {})
    })
  });

  const created = unwrapDispatchPayload(res);

  pushResponderNotification({
    title: `Dispatch Request Submitted (${created.incidentCode})`,
    message: `${created.responderName} requested deployment for "${created.incidentTitle}" at ${created.location}. Status: ${created.status}.`,
    category: direction === 'ADMIN_ORDER' ? 'ADMIN_REQUEST_DEPLOY' : 'REQUEST_DISPATCH_DEPLOY',
    incidentId: created.incidentId
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('resqtrack:report', {
        detail: {
          type: direction === 'ADMIN_ORDER' ? 'ADMIN_REQUEST_DEPLOY' : 'REQUEST_DISPATCH_DEPLOY',
          request: created
        }
      })
    );
  }

  return created;
};

export interface DispatchDeclineOptions {
  declineReason?: string;
  isAutoDeclined?: boolean;
}

export const updateDispatchRequestStatus = async (
  id: string,
  status: DispatchRequestStatus,
  notes?: string,
  declineOptions?: DispatchDeclineOptions
): Promise<DispatchRequestRecord | null> => {
  const trimmedDeclineReason = declineOptions?.declineReason?.trim();
  const isAutoDeclined = Boolean(declineOptions?.isAutoDeclined);
  const res = await requestJson<
    RawBackendDispatchRequest | { data?: RawBackendDispatchRequest; request?: RawBackendDispatchRequest }
  >(`/api/dispatch-requests/${encodeURIComponent(id)}/status`, {
    method: 'PUT',
    body: JSON.stringify({
      status,
      notes,
      declineReason: trimmedDeclineReason || undefined,
      isAutoDeclined
    })
  });

  const updatedRecord = unwrapDispatchPayload(res);

  const categoryMap: Record<DispatchRequestStatus, ResponderNotificationCategory> = {
    PENDING: 'REQUEST_DISPATCH_DEPLOY',
    'TO BE DEPLOYED': 'ADMIN_REQUEST_DEPLOY',
    DEPLOY: 'REQUEST_DISPATCH_DEPLOY',
    DECLINED: 'ADMIN_REQUEST_DEPLOY',
    CANCELLED: 'ADMIN_REQUEST_DEPLOY',
    RESPONDED: 'SUBMITTED_INCIDENT_LOGS',
    CLOSED: 'CLOSE_CASE'
  };

  pushResponderNotification({
    title: `Incident Status Updated: ${updatedRecord.status} (${updatedRecord.incidentCode})`,
    message:
      (updatedRecord.status === 'DECLINED' || updatedRecord.status === 'CANCELLED') && updatedRecord.declineReason
        ? `"${updatedRecord.incidentTitle}" ${updatedRecord.status.toLowerCase()}: ${updatedRecord.declineReason}`
        : `"${updatedRecord.incidentTitle}" transitioned to ${updatedRecord.status}.`,
    category: categoryMap[updatedRecord.status],
    incidentId: updatedRecord.incidentId
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('resqtrack:report', {
        detail: {
          type: 'DISPATCH_STATUS_UPDATED',
          request: updatedRecord
        }
      })
    );
  }

  return updatedRecord;
};

export const approveMedicRequestByAdmin = async (
  id: string
): Promise<DispatchRequestRecord | null> => {
  const updatedRecord = await updateDispatchRequestStatus(
    id,
    'DEPLOY',
    'Approved by LDRRMO Command Admin — Unit cleared for active DEPLOY.'
  );

  if (updatedRecord && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('resqtrack:report', {
        detail: {
          type: 'ADMIN_APPROVED_DEPLOY',
          request: updatedRecord
        }
      })
    );
  }

  return updatedRecord;
};

export const respondToAdminDeployOrder = async (
  id: string,
  decision: 'ACCEPT' | 'DECLINE',
  declineReason?: string,
  isAutoDeclined?: boolean
): Promise<DispatchRequestRecord | null> => {
  const nextStatus: DispatchRequestStatus = decision === 'ACCEPT' ? 'DEPLOY' : 'DECLINED';
  const trimmedDeclineReason = declineReason?.trim();
  const notes =
    decision === 'ACCEPT'
      ? 'Responder ACCEPTED Admin deployment order — Unit actively DEPLOYED to scene.'
      : trimmedDeclineReason || 'Responder DECLINED Admin deployment order — Flagged for unit reassignment.';

  const updatedRecord = await updateDispatchRequestStatus(
    id,
    nextStatus,
    notes,
    decision === 'DECLINE'
      ? {
          declineReason: trimmedDeclineReason,
          isAutoDeclined: Boolean(isAutoDeclined)
        }
      : undefined
  );

  if (updatedRecord && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('resqtrack:report', {
        detail: {
          type: decision === 'ACCEPT' ? 'MEDIC_ACCEPTED_DEPLOY' : 'MEDIC_DECLINED_DEPLOY',
          decision,
          request: updatedRecord
        }
      })
    );
  }

  return updatedRecord;
};
