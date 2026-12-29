// [Layer: LayoutBars]
// Responsibility: Top navigation command header with live search, unit-scoped Responder Notification Bell dropdown/modal,
// contextual system routing, floating profile trigger, and authenticated logout session termination.
// Official Cherry (#670626 / #400014) & Warm Ivory (#F7F1EA / #E9D9D0) Stitch design -- Universal Lucide icon standard (ZERO any).

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  Bell,
  Settings,
  HelpCircle,
  LogOut,
  Send,
  Radio,
  AlertTriangle,
  FileText,
  ShieldCheck,
  CheckCircle2,
  Check,
  CheckCheck,
  X,
  Clock,
  Volume2,
  VolumeX,
  ArrowUpRight,
  MessageSquare,
  MapPin,
  Keyboard
} from 'lucide-react';
import { UserSessionChip, UserSessionChipProps } from './UserSessionChip';
import { useDrawerSidebar } from '@/Shared/ToggleDrawerSidebarMenu';
import { logoutUser } from '@/Endpoints/authApi';
import { getAuthToken } from '@/Endpoints/apiClient';
import { fetchMessageChannels } from '@/Endpoints/messagesApi';
import { ResponderMessagesDrawer } from '@/UserRoles/Features/Pages/RespondersPanel/Shared/ResponderMessagesDrawer';
import {
  getAlerts,
  getAllReports,
  getMyReports,
  markAlertRead,
  markAllAlertsRead,
  AlertItem,
  ReportItem
} from '@/Endpoints/reportsApi';
import { getDispatchRequests, DispatchRequestRecord } from '@/Endpoints/responderOpsApi';
import { parseUtcTimestamp } from '@/Endpoints/analyticsApi';
import { createPortal } from 'react-dom';
import { useFluidResposiveness } from '@/Hooks/useFluidResposiveness';

export interface HeaderProps {
  user?: UserSessionChipProps['user'] & { userId?: string };
}

export type ResponderNotificationCategory =
  | 'REQUEST DISPATCH DEPLOY'
  | 'ADMIN REQUEST YOU TO DEPLOY'
  | 'INCIDENT HAPPENS ON'
  | 'SUBMITTED INCIDENT LOGS'
  | 'VERIFIED SUBMITTED INCIDENT LOGS'
  | 'CLOSE CASE'
  | 'NON-INCIDENT WARNING';

export interface ResponderNotificationItem {
  id: string;
  reportId?: string;
  sourceKind?: 'alert' | 'report' | 'dispatch' | 'live';
  referenceCode: string;
  category: ResponderNotificationCategory;
  statusLabel?: string;
  incidentCategory?: string;
  targetAudience?: string;
  targetUnit?: string;
  originUnit?: string;
  reporterId?: string;
  title: string;
  message: string;
  timestamp: string;
  isRead: boolean;
  severity?: 'Critical' | 'High' | 'Medium' | 'Low' | string;
  targetRoute: string;
  locationLabel?: string;
}

interface RawNotificationPayload {
  id?: string;
  reportId?: string;
  sourceKind?: 'alert' | 'report' | 'dispatch' | 'live';
  referenceCode?: string;
  reporterId?: string | null;
  type?: string;
  notificationType?: string;
  category?: string;
  status?: string;
  statusLabel?: string;
  aiAutoApproved?: boolean;
  aiVerificationStatus?: string | null;
  isNonIncidentWarning?: boolean;
  pointerIconType?: string | null;
  closureSummary?: string | null;
  closureApprovalMode?: string | null;
  closedAt?: string | null;
  resolvedAt?: string | null;
  incidentCategory?: string;
  targetAudience?: string | null;
  targetUnit?: string;
  originUnit?: string;
  unit?: string;
  agency?: string;
  recommendedAgencyUnit?: string;
  title?: string;
  message?: string;
  description?: string;
  note?: string;
  timestamp?: string;
  createdAt?: string;
  isRead?: boolean;
  read?: boolean;
  severity?: string;
  targetRoute?: string;
  route?: string;
  link?: string;
  location?: string;
  locationLabel?: string;
  sector?: string;
}

const COLLAPSED_SIDEBAR_WIDTH = '72px';
const EXPANDED_SIDEBAR_VAR = 'var(--brand-w, 260px)';
const ALERT_POLL_INTERVAL_MS = 10000;
const MESSAGE_UNREAD_POLL_INTERVAL_MS = 15000;
const MAX_DISPLAY_UNREAD_COUNT = 99;
const LOCAL_STORAGE_READ_KEY = 'resqtrack.alerts.read';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_NON_INCIDENT_WARNING_MESSAGE =
  'Warning: Selfie, groupie, or joke images are not allowed for emergency dispatch.';

const getScopedReadStorageKey = (scope: { userId: string; role: string; unit: string }): string =>
  `${LOCAL_STORAGE_READ_KEY}.${scope.role || 'unknown'}.${scope.unit || 'none'}.${scope.userId || 'anon'}`;

const buildReadMilestoneKey = (id: string, statusLabel?: string): string =>
  statusLabel && statusLabel.trim() ? `${id}:${statusLabel.trim()}` : id;

const normalizeUnitCode = (unit?: string): string => {
  const upper = (unit || '').toUpperCase().trim();
  if (upper.includes('LDRRMO') || upper.includes('COMMAND') || upper.includes('ADMIN')) return 'LDRRMO';
  if (upper.includes('MEDIC') || upper.includes('RHU') || upper.includes('EMS') || upper.includes('AMB')) return 'RHU';
  if (upper.includes('FIRE') || upper.includes('BFP') || upper.includes('ENG')) return 'FIRE';
  if (upper.includes('SECURITY') || upper.includes('POLICE') || upper.includes('PNP') || upper.includes('PATROL')) return 'PNP';
  return upper;
};

const extractCanonicalTargetUnits = (rawUnit?: string): string[] => {
  const upper = (rawUnit || '').toUpperCase().trim();
  if (!upper || upper === 'NONE' || upper.includes('NON-INCIDENT') || upper.includes('NONINCIDENT')) {
    return [];
  }
  if (upper === 'ALL' || upper.includes('JOINT DISPATCH')) {
    return ['RHU', 'FIRE', 'PNP'];
  }
  const matched: string[] = [];
  if (upper.includes('LDRRMO')) matched.push('LDRRMO');
  if (upper.includes('RHU') || upper.includes('MEDIC') || upper.includes('EMS') || upper.includes('AMB')) matched.push('RHU');
  if (upper.includes('FIRE') || upper.includes('BFP') || upper.includes('ENG')) matched.push('FIRE');
  if (upper.includes('PNP') || upper.includes('POLICE') || upper.includes('SECURITY') || upper.includes('PATROL')) matched.push('PNP');
  return matched;
};

const normalizeSessionRole = (rawRole?: string): 'admin' | 'responder' | 'civilian' => {
  const lower = (rawRole || '').toLowerCase().trim();
  if (lower.includes('admin') || lower.includes('ldrrmo') || lower === '1') {
    return 'admin';
  }
  if (lower.includes('responder')) {
    return 'responder';
  }
  return 'civilian';
};

interface StoredSessionScopeFields {
  userId?: string;
  id?: string;
  role?: string;
  unit?: string;
}

const parseStoredSessionScope = (raw: string | null): StoredSessionScopeFields | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredSessionScopeFields;
  } catch {
    return null;
  }
};

const resolveActiveSessionScope = (
  propUser?: HeaderProps['user']
): { userId: string; role: 'admin' | 'responder' | 'civilian'; unit: string } => {
  let userId = propUser?.userId && propUser.userId !== '-' ? String(propUser.userId).trim() : '';
  let role = propUser?.role || '';
  let unit = propUser?.unit && propUser.unit !== 'None' ? propUser.unit : '';

  if (typeof window !== 'undefined') {
    try {
      const mergeCandidate = (candidate: StoredSessionScopeFields | null): void => {
        if (!candidate) return;
        const resolvedCandidateId = candidate.userId || candidate.id;
        if (!userId && resolvedCandidateId) userId = String(resolvedCandidateId).trim();
        if (!role && candidate.role) role = candidate.role;
        if ((!unit || unit === 'None') && candidate.unit && candidate.unit !== 'None') {
          unit = candidate.unit;
        }
      };

      // 1. Tab-isolated sessionStorage first
      const tabSession = parseStoredSessionScope(
        window.sessionStorage.getItem('resqtrack_session') ||
          window.sessionStorage.getItem('resqtrack_user')
      );
      mergeCandidate(tabSession);

      // 2. Tab unit-scoped localStorage
      const rawTabUnit = (window.sessionStorage.getItem('resqtrack_unit') || '').toLowerCase().trim();
      const effectiveUnitKey =
        rawTabUnit && rawTabUnit !== 'none'
          ? rawTabUnit
          : unit && unit.toLowerCase() !== 'none'
          ? unit.toLowerCase().trim()
          : '';
      if (!unit && effectiveUnitKey) {
        unit = effectiveUnitKey.toUpperCase();
      }
      if (effectiveUnitKey) {
        const unitSession = parseStoredSessionScope(
          window.localStorage.getItem(`resqtrack_session_${effectiveUnitKey}`) ||
            window.localStorage.getItem(`resqtrack_user_${effectiveUnitKey}`)
        );
        mergeCandidate(unitSession);
      }

      // 3. Port-scoped localStorage hydration for fresh tabs
      const port = window.location.port || '1997';
      if (port === '1996') {
        const adminSession = parseStoredSessionScope(
          window.localStorage.getItem('resqtrack_session_1996') ||
            window.localStorage.getItem('resqtrack_user_1996')
        );
        mergeCandidate(adminSession);
      } else {
        const portSession = parseStoredSessionScope(
          window.localStorage.getItem(`resqtrack_session_${port}`) ||
            window.localStorage.getItem(`resqtrack_user_${port}`)
        );
        if (portSession && !(portSession.role || '').toLowerCase().includes('admin')) {
          mergeCandidate(portSession);
        }
        if ((!userId || !role) && normalizeSessionRole(role) === 'admin') {
          const adminSession = parseStoredSessionScope(
            window.localStorage.getItem('resqtrack_session_1996') ||
              window.localStorage.getItem('resqtrack_user_1996')
          );
          mergeCandidate(adminSession);
        }
      }
    } catch {
      // Ignore storage read failure
    }
  }

  return {
    userId: String(userId).trim(),
    role: normalizeSessionRole(role),
    unit: normalizeUnitCode(unit)
  };
};

const getScopeDisplayMeta = (scope: { role: 'admin' | 'responder' | 'civilian'; unit: string }) => {
  if (scope.role === 'admin') {
    return {
      badge: 'ADMIN',
      subtitle: 'Admin command alerts, pending verifications & dispatch oversight'
    };
  }
  if (scope.role === 'civilian') {
    return {
      badge: 'CIVILIAN',
      subtitle: 'Your report status updates & official Katipunan advisories'
    };
  }
  switch (scope.unit) {
    case 'LDRRMO':
      return {
        badge: 'LDRRMO',
        subtitle: 'LDRRMO Operations & multi-agency tactical coordination'
      };
    case 'FIRE':
      return {
        badge: 'FIRE (BFP)',
        subtitle: 'Exclusive BFP Fire & Rescue incidents & deploy orders'
      };
    case 'PNP':
      return {
        badge: 'PNP',
        subtitle: 'Exclusive PNP Police patrol, traffic & security alerts'
      };
    case 'RHU':
    default:
      return {
        badge: 'MEDIC (RHU)',
        subtitle: 'Exclusive RHU Medic trauma, medical & EMS dispatches'
      };
  }
};

const isNotificationExclusiveToSession = (
  item: ResponderNotificationItem,
  scope: { userId: string; role: 'admin' | 'responder' | 'civilian'; unit: string }
): boolean => {
  const audienceUpper = (item.targetAudience || '').toUpperCase().trim();
  const isBroadcast = (item.referenceCode || '').toUpperCase().startsWith('BRD-');

  // Official municipal broadcasts (BRD-*) notify ALL active roles & units
  if (isBroadcast) {
    return true;
  }

  if (scope.role === 'admin') {
    if (audienceUpper === 'CIVILIAN') {
      return false;
    }
    return true;
  }

  if (scope.role === 'civilian') {
    if (item.category === 'REQUEST DISPATCH DEPLOY' || item.category === 'ADMIN REQUEST YOU TO DEPLOY') {
      return false;
    }
    if (audienceUpper.startsWith('RESPONDER_') || audienceUpper === 'ADMIN') {
      return false;
    }
    if (audienceUpper === 'CIVILIAN') {
      return true;
    }
    return Boolean(scope.userId && item.reporterId && item.reporterId.toLowerCase() === scope.userId.toLowerCase());
  }

  // Strictly segregated Responder unit channels: LDRRMO vs RHU (Medic) vs FIRE (BFP) vs PNP
  const activeUnit = normalizeUnitCode(scope.unit);
  if (!activeUnit || activeUnit === 'NONE') {
    return false;
  }

  if (activeUnit === 'LDRRMO') {
    return audienceUpper !== 'CIVILIAN' && item.category !== 'NON-INCIDENT WARNING';
  }

  if (audienceUpper === 'CIVILIAN' || item.category === 'NON-INCIDENT WARNING') {
    return false;
  }

  if (audienceUpper.startsWith('RESPONDER_') && audienceUpper !== `RESPONDER_${activeUnit}`) {
    return false;
  }

  const explicitUnits = extractCanonicalTargetUnits(
    [item.targetUnit, item.originUnit].filter(Boolean).join(' ')
  );
  if (explicitUnits.length > 0) {
    return explicitUnits.includes(activeUnit);
  }

  const text = `${item.incidentCategory || ''} ${item.title || ''} ${item.message || ''} ${item.referenceCode || ''}`.toUpperCase();

  if (activeUnit === 'FIRE') {
    return (
      text.includes('STRUCTURALFIRE') ||
      text.includes('FIRE') ||
      text.includes('HAZMAT') ||
      text.includes('FLAME') ||
      text.includes('SMOKE') ||
      text.includes('ARSON') ||
      text.includes('ELECTRICAL') ||
      text.includes('SPARK') ||
      text.includes('ARCING') ||
      text.includes('GAS') ||
      text.includes('2-ALARM') ||
      text.includes('BFP')
    );
  }

  if (activeUnit === 'RHU') {
    return (
      text.includes('MEDICALEMERGENCY') ||
      text.includes('MEDICAL') ||
      text.includes('MEDIC') ||
      text.includes('RHU') ||
      text.includes('TRAUMA') ||
      text.includes('HEALTH') ||
      text.includes('AMBULANCE') ||
      text.includes('EMS') ||
      text.includes('CASUALTY') ||
      text.includes('PATIENT') ||
      text.includes('CPR') ||
      text.includes('CARDIAC') ||
      text.includes('RESPIRATORY') ||
      text.includes('DYSPNEA') ||
      text.includes('LACERATION') ||
      text.includes('FRACTURE') ||
      text.includes('INJURY') ||
      text.includes('HEMORRHAGE') ||
      text.includes('FIRST AID')
    );
  }

  if (activeUnit === 'PNP') {
    return (
      text.includes('CRIMEORSECURITY') ||
      text.includes('CRIME') ||
      text.includes('SECURITY') ||
      text.includes('PNP') ||
      text.includes('POLICE') ||
      text.includes('PATROL') ||
      text.includes('VEHICULARACCIDENT') ||
      text.includes('VEHICULAR') ||
      text.includes('TRAFFIC') ||
      text.includes('COLLISION') ||
      text.includes('GRIDLOCK') ||
      text.includes('BOTTLENECK') ||
      text.includes('DISTURBANCE') ||
      text.includes('BLOTTER') ||
      text.includes('ASSAULT') ||
      text.includes('THEFT') ||
      text.includes('ROBBERY') ||
      text.includes('PERIMETER')
    );
  }

  return false;
};

const normalizeNotificationCategory = (
  rawType?: string,
  title?: string,
  message?: string
): ResponderNotificationCategory => {
  const exactUpper = (rawType || '').trim().toUpperCase();
  if (
    exactUpper === 'REQUEST DISPATCH DEPLOY' ||
    exactUpper === 'ADMIN REQUEST YOU TO DEPLOY' ||
    exactUpper === 'INCIDENT HAPPENS ON' ||
    exactUpper === 'SUBMITTED INCIDENT LOGS' ||
    exactUpper === 'VERIFIED SUBMITTED INCIDENT LOGS' ||
    exactUpper === 'CLOSE CASE' ||
    exactUpper === 'NON-INCIDENT WARNING'
  ) {
    return exactUpper as ResponderNotificationCategory;
  }

  const combined = `${rawType || ''} ${title || ''} ${message || ''}`.toUpperCase();
  if (
    combined.includes('NON-INCIDENT WARNING') ||
    combined.includes('NON_INCIDENT_WARNING')
  ) {
    return 'NON-INCIDENT WARNING';
  }
  if (
    combined.includes('ADMIN REQUEST') ||
    combined.includes('ADMIN_REQUEST') ||
    combined.includes('ADMIN_ORDER') ||
    combined.includes('ORDER YOU TO DEPLOY') ||
    combined.includes('ORDERS IMMEDIATE') ||
    combined.includes('ADMIN DEPLOY')
  ) {
    return 'ADMIN REQUEST YOU TO DEPLOY';
  }
  if (
    combined.includes('REQUEST DISPATCH') ||
    combined.includes('REQUEST_DISPATCH') ||
    combined.includes('REQUEST DEPLOY') ||
    combined.includes('DISPATCH DEPLOY')
  ) {
    return 'REQUEST DISPATCH DEPLOY';
  }
  if (
    combined.includes('VERIFIED SUBMITTED') ||
    combined.includes('VERIFIED_SUBMITTED') ||
    combined.includes('AI AUTO-APPROVED') ||
    combined.includes('MANUAL APPROVED') ||
    combined.includes('VERIFIED INCIDENT LOG')
  ) {
    return 'VERIFIED SUBMITTED INCIDENT LOGS';
  }
  if (
    combined.includes('SUBMITTED INCIDENT') ||
    combined.includes('SUBMITTED_INCIDENT') ||
    combined.includes('WORKING PROGRESS') ||
    combined.includes('INPROGRESS') ||
    combined.includes('SUBMITTED LOG')
  ) {
    return 'SUBMITTED INCIDENT LOGS';
  }
  if (
    combined.includes('CLOSE CASE') ||
    combined.includes('CLOSE_CASE') ||
    combined.includes('MARK AS DONE') ||
    combined.includes('CASE CLOSED') ||
    combined.includes('DECLARED CLOSED') ||
    combined.includes('SOLVED')
  ) {
    return 'CLOSE CASE';
  }
  return 'INCIDENT HAPPENS ON';
};

const resolveIncidentStatusLabel = (
  category: ResponderNotificationCategory,
  rawStatus?: string | null,
  aiAutoApproved?: boolean,
  aiVerificationStatus?: string | null,
  explicitLabel?: string
): string => {
  if (explicitLabel && explicitLabel.trim()) {
    return explicitLabel.trim();
  }
  const s = (rawStatus || '').trim().toLowerCase();
  const aiUpper = (aiVerificationStatus || '').trim().toUpperCase();

  if (category === 'NON-INCIDENT WARNING' || s === 'rejected' || aiUpper === 'REJECTED_NON_INCIDENT') {
    return 'Non-Incident Warning';
  }

  if (
    s === 'resolved' ||
    s === 'closed' ||
    s === 'completed' ||
    s === 'responded' ||
    category === 'CLOSE CASE'
  ) {
    return 'Mark as Done';
  }
  if (
    s === 'allocated' ||
    s === 'enroute' ||
    s === 'onscene' ||
    s === 'dispatched'
  ) {
    return 'Dispatched';
  }
  if (
    s === 'inprogress' ||
    s === 'in_progress' ||
    s === 'working progress' ||
    category === 'SUBMITTED INCIDENT LOGS'
  ) {
    return 'Working Progress';
  }
  if (
    s === 'verified' ||
    aiAutoApproved ||
    aiUpper === 'AI_AUTO_APPROVED' ||
    aiUpper === 'AUTO_APPROVED' ||
    category === 'VERIFIED SUBMITTED INCIDENT LOGS'
  ) {
    return aiAutoApproved || aiUpper === 'AI_AUTO_APPROVED' || aiUpper === 'AUTO_APPROVED'
      ? 'AI Auto-Approved'
      : 'Manual Approved';
  }
  if (category === 'REQUEST DISPATCH DEPLOY') {
    return 'Request Dispatch Deploy';
  }
  if (category === 'ADMIN REQUEST YOU TO DEPLOY') {
    return 'Admin Deploy Order';
  }
  return 'Incident Alert';
};

const resolveTargetRoute = (
  category: ResponderNotificationCategory,
  explicitRoute?: string,
  activeRole?: string,
  _activeUnit?: string
): string => {
  if (explicitRoute && explicitRoute.startsWith('/')) {
    if (
      explicitRoute === '/responder/reports' ||
      explicitRoute === '/responder/incident-logs' ||
      explicitRoute === '/responder/my-reports'
    ) {
      return '/responder/my-reports';
    }
    return explicitRoute;
  }
  if (activeRole === 'admin' || activeRole === 'ldrrmo_admin') {
    return '/admin/incidents';
  }
  if (activeRole === 'civilian') {
    return '/civilian/my-reports';
  }
  switch (category) {
    case 'REQUEST DISPATCH DEPLOY':
    case 'ADMIN REQUEST YOU TO DEPLOY':
      return '/responder/request-deploy';
    case 'INCIDENT HAPPENS ON':
      return '/responder/incidents';
    case 'SUBMITTED INCIDENT LOGS':
    case 'VERIFIED SUBMITTED INCIDENT LOGS':
    case 'CLOSE CASE':
      return '/responder/my-reports';
    case 'NON-INCIDENT WARNING':
      return '/civilian/my-reports';
    default:
      return '/responder/dashboard';
  }
};

const normalizeRawNotification = (
  raw: RawNotificationPayload,
  fallbackIndex: number,
  readIds: string[],
  activeRole: string,
  activeUnit: string
): ResponderNotificationItem => {
  const isNonIncidentWarning =
    raw.isNonIncidentWarning === true ||
    (raw.referenceCode || '').toUpperCase().startsWith('WRN-') ||
    (raw.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
    (raw.status || '').trim().toLowerCase() === 'rejected' ||
    (raw.aiVerificationStatus || '').trim().toUpperCase() === 'REJECTED_NON_INCIDENT';

  const category: ResponderNotificationCategory = isNonIncidentWarning
    ? 'NON-INCIDENT WARNING'
    : normalizeNotificationCategory(
        raw.notificationType || raw.type || raw.category,
        raw.title,
        raw.message || raw.description || raw.note
      );
  const id =
    raw.id ||
    raw.reportId ||
    raw.referenceCode ||
    `notif-${String(category ?? '').toLowerCase().replace(/\s+/g, '-')}-${fallbackIndex}`;
  const referenceCode = raw.referenceCode || raw.reportId || raw.id || `ALT-${100 + fallbackIndex}`;
  const title = isNonIncidentWarning
    ? 'Non-Incident Warning'
    : raw.title || `${category} Alert`;
  const message = isNonIncidentWarning
    ? (raw.message && raw.message.trim()) ||
      (raw.closureSummary && raw.closureSummary.trim()) ||
      DEFAULT_NON_INCIDENT_WARNING_MESSAGE
    : raw.message ||
      raw.description ||
      raw.note ||
      (raw.location || raw.locationLabel || raw.sector
        ? `Sector telemetry update at ${raw.location || raw.locationLabel || raw.sector}`
        : 'Official LDRRMO safety notice & dispatch channel notification.');
  const timestamp = raw.timestamp || raw.createdAt || new Date().toISOString();
  const targetRoute = resolveTargetRoute(
    category,
    raw.targetRoute || raw.route || raw.link,
    activeRole,
    activeUnit
  );

  const statusLabel = resolveIncidentStatusLabel(
    category,
    raw.status,
    raw.aiAutoApproved,
    raw.aiVerificationStatus,
    raw.statusLabel
  );

  const milestoneKey = buildReadMilestoneKey(id, statusLabel);
  const hasMilestoneRead = readIds.includes(milestoneKey);
  const hasPriorMilestoneForId =
    readIds.includes(id) || readIds.some((entry) => entry.startsWith(`${id}:`));
  const isBackendRead = Boolean(raw.isRead || raw.read);
  const isRead =
    hasMilestoneRead ||
    (isBackendRead && (!hasPriorMilestoneForId || raw.sourceKind === 'dispatch'));

  return {
    id,
    reportId: raw.reportId,
    sourceKind: raw.sourceKind,
    referenceCode,
    category,
    statusLabel,
    incidentCategory: raw.incidentCategory || raw.category,
    targetAudience: raw.targetAudience || undefined,
    targetUnit: raw.targetUnit || raw.recommendedAgencyUnit || raw.unit || raw.agency,
    originUnit: raw.originUnit,
    reporterId: raw.reporterId || undefined,
    title,
    message,
    timestamp,
    isRead,
    severity: raw.severity || 'High',
    targetRoute,
    locationLabel: raw.locationLabel || raw.location || raw.sector
  };
};

const mapAlertToNotification = (
  alert: AlertItem,
  idx: number,
  readIds: string[],
  activeRole: string,
  activeUnit: string
): ResponderNotificationItem => {
  const alertWithPointer = alert as AlertItem & { pointerIconType?: string | null };
  const statusLower = (alert.status || '').trim().toLowerCase();
  const aiStatusUpper = (alert.aiVerificationStatus || '').trim().toUpperCase();
  const isNonIncidentWarning =
    alert.isNonIncidentWarning === true ||
    (alert.referenceCode || '').toUpperCase().startsWith('WRN-') ||
    (alertWithPointer.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
    statusLower === 'rejected' ||
    aiStatusUpper === 'REJECTED_NON_INCIDENT';

  const notifType: ResponderNotificationCategory = isNonIncidentWarning
    ? 'NON-INCIDENT WARNING'
    : statusLower === 'resolved' || statusLower === 'closed' || statusLower === 'responded'
    ? 'CLOSE CASE'
    : statusLower === 'inprogress' ||
      statusLower === 'allocated' ||
      statusLower === 'enroute' ||
      statusLower === 'onscene' ||
      statusLower === 'dispatched'
    ? 'SUBMITTED INCIDENT LOGS'
    : statusLower === 'verified'
    ? 'VERIFIED SUBMITTED INCIDENT LOGS'
    : 'INCIDENT HAPPENS ON';

  return normalizeRawNotification(
    {
      id: alert.reportId,
      reportId: alert.reportId,
      sourceKind: 'alert',
      referenceCode: alert.referenceCode,
      reporterId: alert.reporterId,
      targetAudience: alert.targetAudience,
      targetUnit: alert.targetUnit || undefined,
      title: isNonIncidentWarning ? 'Non-Incident Warning' : alert.title,
      message: isNonIncidentWarning
        ? (alert.message && alert.message.trim()) || DEFAULT_NON_INCIDENT_WARNING_MESSAGE
        : alert.message || undefined,
      category: alert.category,
      status: alert.status,
      statusLabel: isNonIncidentWarning ? 'Non-Incident Warning' : undefined,
      aiVerificationStatus: alert.aiVerificationStatus,
      isNonIncidentWarning,
      pointerIconType: alertWithPointer.pointerIconType,
      incidentCategory: alert.category,
      severity: alert.severity,
      timestamp: alert.timestamp,
      isRead: alert.isRead,
      notificationType: notifType
    },
    idx,
    readIds,
    activeRole,
    activeUnit
  );
};

const mapReportToNotification = (
  report: ReportItem,
  idx: number,
  readIds: string[],
  activeRole: string,
  activeUnit: string,
  fromCivilianMine = false
): ResponderNotificationItem => {
  const reportWithWarningFlag = report as ReportItem & { isNonIncidentWarning?: boolean };
  const statusLower = (report.status || '').trim().toLowerCase();
  const aiStatusUpper = (report.aiVerificationStatus || '').trim().toUpperCase();
  const isNonIncidentWarning =
    reportWithWarningFlag.isNonIncidentWarning === true ||
    (report.referenceCode || '').toUpperCase().startsWith('WRN-') ||
    (report.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
    statusLower === 'rejected' ||
    aiStatusUpper === 'REJECTED_NON_INCIDENT';

  const isDone =
    !isNonIncidentWarning &&
    (statusLower === 'resolved' ||
      statusLower === 'closed' ||
      statusLower === 'completed' ||
      statusLower === 'responded' ||
      Boolean(report.closedAt) ||
      Boolean(report.resolvedAt));
  const isWorking =
    !isNonIncidentWarning &&
    (statusLower === 'inprogress' ||
      statusLower === 'in_progress' ||
      statusLower === 'allocated' ||
      statusLower === 'enroute' ||
      statusLower === 'onscene' ||
      statusLower === 'dispatched');
  const isApproved =
    !isNonIncidentWarning &&
    (statusLower === 'verified' ||
      Boolean(report.aiAutoApproved) ||
      report.aiVerificationStatus === 'AI_AUTO_APPROVED');

  const notifType: ResponderNotificationCategory = isNonIncidentWarning
    ? 'NON-INCIDENT WARNING'
    : isDone
    ? 'CLOSE CASE'
    : isWorking
    ? 'SUBMITTED INCIDENT LOGS'
    : isApproved
    ? 'VERIFIED SUBMITTED INCIDENT LOGS'
    : 'INCIDENT HAPPENS ON';

  return normalizeRawNotification(
    {
      id: report.id,
      reportId: report.id,
      sourceKind: 'report',
      referenceCode: report.referenceCode || report.id.slice(0, 8).toUpperCase(),
      reporterId: report.reporterId,
      targetAudience: fromCivilianMine ? 'CIVILIAN' : undefined,
      title: isNonIncidentWarning ? 'Non-Incident Warning' : report.title,
      message: isNonIncidentWarning
        ? (report.closureSummary && report.closureSummary.trim()) ||
          DEFAULT_NON_INCIDENT_WARNING_MESSAGE
        : report.note || `${report.category} reported at ${report.locationLabel || 'Katipunan'}`,
      closureSummary: report.closureSummary,
      category: report.category,
      status: isNonIncidentWarning ? 'Rejected' : isDone ? 'Resolved' : report.status,
      statusLabel: isNonIncidentWarning ? 'Non-Incident Warning' : undefined,
      aiAutoApproved: report.aiAutoApproved,
      aiVerificationStatus: report.aiVerificationStatus,
      isNonIncidentWarning,
      pointerIconType: report.pointerIconType,
      incidentCategory: report.category,
      targetUnit: report.allocatedUnitCode || report.recommendedAgencyUnit || undefined,
      severity: report.severity,
      timestamp: report.createdAt,
      locationLabel: report.locationLabel,
      notificationType: notifType
    },
    idx + 500,
    readIds,
    activeRole,
    activeUnit
  );
};

const mapDispatchToNotification = (
  dispatch: DispatchRequestRecord,
  idx: number,
  readIds: string[],
  activeRole: string,
  activeUnit: string
): ResponderNotificationItem => {
  const notifType: ResponderNotificationCategory =
    dispatch.status === 'CLOSED'
      ? 'CLOSE CASE'
      : dispatch.status === 'RESPONDED'
      ? 'SUBMITTED INCIDENT LOGS'
      : dispatch.direction === 'ADMIN_ORDER'
      ? 'ADMIN REQUEST YOU TO DEPLOY'
      : 'REQUEST DISPATCH DEPLOY';

  const statusLabel =
    dispatch.status === 'CLOSED'
      ? 'Mark as Done'
      : dispatch.status === 'RESPONDED'
      ? 'Working Progress'
      : dispatch.status === 'DECLINED'
      ? 'Declined'
      : dispatch.status === 'DEPLOY'
      ? 'Deployed'
      : dispatch.direction === 'ADMIN_ORDER'
      ? 'Admin Deploy Order'
      : 'Request Dispatch Deploy';

  return normalizeRawNotification(
    {
      id: dispatch.id,
      reportId: dispatch.incidentId,
      sourceKind: 'dispatch',
      referenceCode: dispatch.incidentCode || dispatch.id,
      title: `${dispatch.incidentTitle} (${dispatch.status})`,
      message: dispatch.notes || `${dispatch.responderName} — ${dispatch.location}`,
      category: dispatch.category,
      statusLabel,
      incidentCategory: dispatch.category,
      targetUnit: dispatch.targetUnit || dispatch.responderId || dispatch.responderName,
      originUnit: dispatch.originUnit,
      severity: dispatch.severity,
      timestamp: dispatch.updatedAt || dispatch.requestedAt,
      locationLabel: dispatch.location,
      isRead: dispatch.status === 'CLOSED',
      notificationType: notifType
    },
    idx + 1000,
    readIds,
    activeRole,
    activeUnit
  );
};

const formatTimeAgo = (iso?: string): string => {
  if (!iso) return 'JUST NOW';
  const parsed = parseUtcTimestamp(iso)?.getTime() ?? Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 60) return `${diffSec}S AGO`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}M AGO`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}H AGO`;
  return `${Math.floor(diffHr / 24)}D AGO`;
};

export const Header: React.FC<HeaderProps> = ({ user }) => {
  const [isAlertsOpen, setIsAlertsOpen] = useState<boolean>(false);
  const [isMessagesOpen, setIsMessagesOpen] = useState<boolean>(false);
  const [isHelpOpen, setIsHelpOpen] = useState<boolean>(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState<boolean>(false);
  const [messageUnreadCount, setMessageUnreadCount] = useState<number>(0);
  const [notifications, setNotifications] = useState<ResponderNotificationItem[]>([]);
  const [sirenMuted, setSirenMuted] = useState<boolean>(() => {
    try {
      const raw = window.localStorage.getItem('resqtrack.platform.settings');
      if (raw) {
        const parsed = JSON.parse(raw) as { audioChimesEnabled?: boolean };
        if (parsed.audioChimesEnabled === false) return true;
      }
    } catch {
      // Ignore storage error
    }
    return false;
  });
  const [searchQuery, setSearchQuery] = useState<string>('');
  const { isCollapsed } = useDrawerSidebar();
  const { isMobile } = useFluidResposiveness();
  const navigate = useNavigate();
  const bellWrapperRef = useRef<HTMLDivElement | null>(null);
  const alertsPanelRef = useRef<HTMLElement | null>(null);
  const helpWrapperRef = useRef<HTMLDivElement | null>(null);
  const helpPanelRef = useRef<HTMLElement | null>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement | null>(null);
  const isNotificationsSyncInFlightRef = useRef<boolean>(false);
  const isMessageUnreadSyncInFlightRef = useRef<boolean>(false);
  const isMessagesOpenRef = useRef<boolean>(false);
  isMessagesOpenRef.current = isMessagesOpen;
  const liveEventsRef = useRef<ResponderNotificationItem[]>([]);
  const hasSyncedOnceRef = useRef<boolean>(false);
  const prevUnreadCountRef = useRef<number | null>(null);
  const hasUserGestureRef = useRef<boolean>(false);
  const audioContextRef = useRef<AudioContext | null>(null);

  const sessionScope = useMemo(() => resolveActiveSessionScope(user), [user]);
  const scopeMeta = useMemo(() => getScopeDisplayMeta(sessionScope), [sessionScope]);
  const canAccessResponderMessaging =
    sessionScope.role === 'responder' || sessionScope.role === 'admin';

  const readStorageKey = useMemo(() => getScopedReadStorageKey(sessionScope), [sessionScope]);

  const getLocallyReadIds = useCallback((): string[] => {
    try {
      const raw = window.localStorage.getItem(readStorageKey);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  }, [readStorageKey]);

  const playAlertChime = useCallback(() => {
    if (typeof window === 'undefined' || sirenMuted || !hasUserGestureRef.current) {
      return;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = audioContextRef.current ?? new AudioCtx();
      audioContextRef.current = ctx;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      if (ctx.state !== 'running') return;

      const now = ctx.currentTime;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, now);
      oscillator.frequency.setValueAtTime(1046.5, now + 0.08);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.055, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.23);
    } catch {
      // Non-blocking Web Audio fallback
    }
  }, [sirenMuted]);

  const synchronizeAllNotifications = useCallback(async () => {
    if (isNotificationsSyncInFlightRef.current) {
      return;
    }
    isNotificationsSyncInFlightRef.current = true;
    try {
      const readIds = getLocallyReadIds();
      const isCivilian = sessionScope.role === 'civilian';

      const [alertsRes, reportsRes, dispatchesRes] = await Promise.allSettled([
        getAlerts(),
        isCivilian ? getMyReports() : getAllReports(),
        !isCivilian ? getDispatchRequests() : Promise.resolve([] as DispatchRequestRecord[])
      ]);

      const itemMap = new Map<string, ResponderNotificationItem>();

      // 1. Live in-session custom events
      for (const evtItem of liveEventsRef.current) {
        if (isNotificationExclusiveToSession(evtItem, sessionScope)) {
          const milestoneKey = buildReadMilestoneKey(evtItem.id, evtItem.statusLabel);
          itemMap.set(evtItem.id, {
            ...evtItem,
            isRead: evtItem.isRead || readIds.includes(milestoneKey)
          });
        }
      }

      // 2. Role/Unit-exclusive /api/alerts feed
      if (alertsRes.status === 'fulfilled' && Array.isArray(alertsRes.value)) {
        alertsRes.value.forEach((alertItem, idx) => {
          const normalized = mapAlertToNotification(
            alertItem,
            idx,
            readIds,
            sessionScope.role,
            sessionScope.unit
          );
          if (isNotificationExclusiveToSession(normalized, sessionScope)) {
            itemMap.set(normalized.id, normalized);
          }
        });
      }

      // 3. Role-exclusive report status feed (filter & sort BEFORE slicing top 25)
      if (reportsRes.status === 'fulfilled' && Array.isArray(reportsRes.value)) {
        const scopedReports = reportsRes.value
          .map((reportItem, idx) =>
            mapReportToNotification(
              reportItem,
              idx,
              readIds,
              sessionScope.role,
              sessionScope.unit,
              isCivilian
            )
          )
          .filter((normalized) => !itemMap.has(normalized.id) && isNotificationExclusiveToSession(normalized, sessionScope))
          .sort((a, b) => {
            const tsA = parseUtcTimestamp(a.timestamp)?.getTime() ?? (Date.parse(a.timestamp) || 0);
            const tsB = parseUtcTimestamp(b.timestamp)?.getTime() ?? (Date.parse(b.timestamp) || 0);
            return tsB - tsA;
          })
          .slice(0, 25);

        scopedReports.forEach((normalized) => {
          itemMap.set(normalized.id, normalized);
        });
      }

      // 4. Dispatch requests (filter & sort BEFORE slicing top 25)
      if (!isCivilian && dispatchesRes.status === 'fulfilled' && Array.isArray(dispatchesRes.value)) {
        const scopedDispatches = dispatchesRes.value
          .map((dispatchItem, idx) =>
            mapDispatchToNotification(
              dispatchItem,
              idx,
              readIds,
              sessionScope.role,
              sessionScope.unit
            )
          )
          .filter((normalized) => isNotificationExclusiveToSession(normalized, sessionScope))
          .sort((a, b) => {
            const tsA = parseUtcTimestamp(a.timestamp)?.getTime() ?? (Date.parse(a.timestamp) || 0);
            const tsB = parseUtcTimestamp(b.timestamp)?.getTime() ?? (Date.parse(b.timestamp) || 0);
            return tsB - tsA;
          })
          .slice(0, 25);

        scopedDispatches.forEach((normalized) => {
          itemMap.set(normalized.id, normalized);
        });
      }

      hasSyncedOnceRef.current = true;
      setNotifications(Array.from(itemMap.values()));
    } finally {
      isNotificationsSyncInFlightRef.current = false;
    }
  }, [getLocallyReadIds, sessionScope]);

  useEffect(() => {
    hasSyncedOnceRef.current = false;
    prevUnreadCountRef.current = null;
  }, [sessionScope.role, sessionScope.unit, sessionScope.userId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const markUserGesture = () => {
      hasUserGestureRef.current = true;
      if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
        void audioContextRef.current.resume().catch(() => undefined);
      }
    };
    window.addEventListener('pointerdown', markUserGesture, { passive: true });
    window.addEventListener('keydown', markUserGesture, { passive: true });
    const handleSettingsUpdate = (ev: Event) => {
      const customEv = ev as CustomEvent<{ audioChimesEnabled?: boolean } | undefined>;
      if (typeof customEv.detail?.audioChimesEnabled === 'boolean') {
        setSirenMuted(!customEv.detail.audioChimesEnabled);
      }
    };
    window.addEventListener('resqtrack:settings_updated', handleSettingsUpdate);
    return () => {
      window.removeEventListener('pointerdown', markUserGesture);
      window.removeEventListener('keydown', markUserGesture);
      window.removeEventListener('resqtrack:settings_updated', handleSettingsUpdate);
      if (audioContextRef.current) {
        void audioContextRef.current.close().catch(() => undefined);
        audioContextRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    void synchronizeAllNotifications();
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      if (isNotificationsSyncInFlightRef.current) {
        return;
      }
      void synchronizeAllNotifications();
    }, ALERT_POLL_INTERVAL_MS);

    const handleCustomNotification = (event: Event) => {
      const customEvent = event as CustomEvent<RawNotificationPayload | undefined>;
      const detail = customEvent.detail;
      const readIds = getLocallyReadIds();

      if (detail && typeof detail === 'object') {
        const incoming = normalizeRawNotification(
          {
            ...detail,
            sourceKind: detail.sourceKind || 'live'
          },
          Date.now() % 1000,
          readIds,
          sessionScope.role,
          sessionScope.unit
        );
        if (isNotificationExclusiveToSession(incoming, sessionScope)) {
          liveEventsRef.current = [
            incoming,
            ...liveEventsRef.current.filter((item) => item.id !== incoming.id)
          ].slice(0, 30);
        }
      }
      void synchronizeAllNotifications();
    };

    const handleCustomReport = (event: Event) => {
      const customEvent = event as CustomEvent<RawNotificationPayload | undefined>;
      const detail = customEvent.detail;
      const readIds = getLocallyReadIds();

      if (detail && typeof detail === 'object') {
        const isWarningReport =
          detail.isNonIncidentWarning === true ||
          (detail.referenceCode || '').toUpperCase().startsWith('WRN-') ||
          (detail.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
          (detail.status || '').trim().toLowerCase() === 'rejected' ||
          (detail.aiVerificationStatus || '').trim().toUpperCase() === 'REJECTED_NON_INCIDENT';
        const trimmedTitle = typeof detail.title === 'string' ? detail.title.trim() : '';
        if (trimmedTitle.length > 0 || isWarningReport) {
          const incoming = normalizeRawNotification(
            {
              ...detail,
              title: isWarningReport ? 'Non-Incident Warning' : trimmedTitle,
              message: isWarningReport
                ? (detail.message && detail.message.trim()) ||
                  (detail.closureSummary && detail.closureSummary.trim()) ||
                  DEFAULT_NON_INCIDENT_WARNING_MESSAGE
                : detail.message,
              sourceKind: detail.sourceKind || 'live',
              targetAudience:
                detail.targetAudience ||
                (isWarningReport && sessionScope.role === 'civilian' ? 'CIVILIAN' : undefined),
              incidentCategory: detail.incidentCategory || detail.category,
              notificationType: isWarningReport
                ? 'NON-INCIDENT WARNING'
                : detail.notificationType || 'INCIDENT HAPPENS ON'
            },
            Date.now() % 1000,
            readIds,
            sessionScope.role,
            sessionScope.unit
          );
          if (isNotificationExclusiveToSession(incoming, sessionScope)) {
            liveEventsRef.current = [
              incoming,
              ...liveEventsRef.current.filter((item) => item.id !== incoming.id)
            ].slice(0, 30);
          }
        } else if (detail.id || detail.reportId) {
          const targetId = detail.id || detail.reportId;
          liveEventsRef.current = liveEventsRef.current.filter((item) => item.id !== targetId);
        }
      }
      void synchronizeAllNotifications();
    };

    const handleStorageOrAlertsUpdated = () => {
      void synchronizeAllNotifications();
    };

    window.addEventListener('resqtrack:notification', handleCustomNotification);
    window.addEventListener('resqtrack:report', handleCustomReport);
    window.addEventListener('resqtrack:alerts-updated', handleStorageOrAlertsUpdated);
    window.addEventListener('storage', handleStorageOrAlertsUpdated);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('resqtrack:notification', handleCustomNotification);
      window.removeEventListener('resqtrack:report', handleCustomReport);
      window.removeEventListener('resqtrack:alerts-updated', handleStorageOrAlertsUpdated);
      window.removeEventListener('storage', handleStorageOrAlertsUpdated);
    };
  }, [
    getLocallyReadIds,
    sessionScope,
    synchronizeAllNotifications
  ]);

  useEffect(() => {
    if (!canAccessResponderMessaging || !getAuthToken()) {
      setMessageUnreadCount(0);
      setIsMessagesOpen(false);
      return;
    }

    let isCancelled = false;
    const syncMessageUnreadCount = async (): Promise<void> => {
      if (isMessageUnreadSyncInFlightRef.current) {
        return;
      }
      isMessageUnreadSyncInFlightRef.current = true;
      try {
        const channels = await fetchMessageChannels();
        if (!isCancelled && Array.isArray(channels)) {
          const totalUnread = channels.reduce(
            (sum, channel) => sum + Math.max(0, channel.unreadCount || 0),
            0
          );
          setMessageUnreadCount(totalUnread);
        }
      } catch {
        // Non-blocking background unread count poll
      } finally {
        isMessageUnreadSyncInFlightRef.current = false;
      }
    };

    void syncMessageUnreadCount();
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      if (isMessagesOpenRef.current || isMessageUnreadSyncInFlightRef.current) {
        return;
      }
      void syncMessageUnreadCount();
    }, MESSAGE_UNREAD_POLL_INTERVAL_MS);

    return () => {
      isCancelled = true;
      window.clearInterval(intervalId);
    };
  }, [canAccessResponderMessaging, sessionScope.userId, sessionScope.unit]);

  useEffect(() => {
    if (!isAlertsOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const targetNode = e.target as Node | null;
      if (!targetNode) return;
      const inBell = bellWrapperRef.current?.contains(targetNode) ?? false;
      const inPanel = alertsPanelRef.current?.contains(targetNode) ?? false;
      if (!inBell && !inPanel) {
        setIsAlertsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isAlertsOpen]);

  useEffect(() => {
    if (!isHelpOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const targetNode = e.target as Node | null;
      if (!targetNode) return;
      const inHelpTrigger = helpWrapperRef.current?.contains(targetNode) ?? false;
      const inHelpPanel = helpPanelRef.current?.contains(targetNode) ?? false;
      if (!inHelpTrigger && !inHelpPanel) {
        setIsHelpOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsHelpOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isHelpOpen]);

  useEffect(() => {
    if (!isMobileSearchOpen) return;
    const focusTimer = window.setTimeout(() => {
      mobileSearchInputRef.current?.focus();
    }, 30);
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMobileSearchOpen(false);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isMobileSearchOpen]);

  useEffect(() => {
    if (!isMobile && isMobileSearchOpen) {
      setIsMobileSearchOpen(false);
    }
  }, [isMobile, isMobileSearchOpen]);

  const helpGuidanceItems = useMemo(() => {
    if (sessionScope.role === 'admin') {
      return [
        {
          icon: MapPin,
          title: 'Live Map',
          detail: 'Inspect active Katipunan GPS pins and sector overlays on Strategic Map.'
        },
        {
          icon: ShieldCheck,
          title: 'Incident Verification',
          detail: 'Review AI-verified reports in Dispatch Manager and assign RHU, BFP, or PNP units.'
        },
        {
          icon: MessageSquare,
          title: 'Messaging',
          detail: 'Coordinate live orders and unit updates through Responder Messaging.'
        }
      ];
    }
    if (sessionScope.role === 'responder') {
      return [
        {
          icon: MapPin,
          title: 'Live Map',
          detail: 'Monitor assigned incident coordinates and deploy routes in real time.'
        },
        {
          icon: ShieldCheck,
          title: 'Incident Verification',
          detail: 'Submit field progress logs and mark completed responses in Incident Logs.'
        },
        {
          icon: MessageSquare,
          title: 'Messaging',
          detail: 'Use Responder Messaging to request backup or report status to LDRRMO Command.'
        }
      ];
    }
    return [
      {
        icon: MapPin,
        title: 'Live Map',
        detail: 'Check active Katipunan advisories and verified emergency zones on Live Map.'
      },
      {
        icon: ShieldCheck,
        title: 'Incident Verification',
        detail: 'Attach a clear scene photo in Report Incident for rapid AI and LDRRMO triage.'
      },
      {
        icon: Bell,
        title: 'Status & Alerts',
        detail: 'Track responder dispatch milestones in My Reports and Header Notifications.'
      }
    ];
  }, [sessionScope.role]);

  const unitScopedNotifications = useMemo(
    () =>
      notifications
        .filter((item) => isNotificationExclusiveToSession(item, sessionScope))
        .sort((a, b) => {
          const tsA = parseUtcTimestamp(a.timestamp)?.getTime() ?? (Date.parse(a.timestamp) || 0);
          const tsB = parseUtcTimestamp(b.timestamp)?.getTime() ?? (Date.parse(b.timestamp) || 0);
          return tsB - tsA;
        }),
    [notifications, sessionScope]
  );

  const unreadCount = useMemo(
    () => unitScopedNotifications.filter((item) => !item.isRead).length,
    [unitScopedNotifications]
  );

  useEffect(() => {
    if (!hasSyncedOnceRef.current) return;
    if (prevUnreadCountRef.current === null) {
      prevUnreadCountRef.current = unreadCount;
      return;
    }
    if (unreadCount > prevUnreadCountRef.current) {
      playAlertChime();
    }
    prevUnreadCountRef.current = unreadCount;
  }, [playAlertChime, unreadCount]);

  const handleMarkSingleRead = async (item: ResponderNotificationItem, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const readIds = getLocallyReadIds();
    const milestoneKey = buildReadMilestoneKey(item.id, item.statusLabel);
    const additions = [milestoneKey, item.id].filter((entry) => !readIds.includes(entry));
    if (additions.length > 0) {
      const nextReadIds = [...readIds, ...additions];
      try {
        window.localStorage.setItem(readStorageKey, JSON.stringify(nextReadIds));
      } catch {
        // Ignore storage error
      }
    }

    liveEventsRef.current = liveEventsRef.current.map((n) =>
      n.id === item.id ? { ...n, isRead: true } : n
    );
    setNotifications((prev) =>
      prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
    );

    const isDispatchItem =
      item.sourceKind === 'dispatch' ||
      item.category === 'REQUEST DISPATCH DEPLOY' ||
      item.category === 'ADMIN REQUEST YOU TO DEPLOY';
    const targetAlertReportId = item.reportId || item.id;
    const isReportAlert =
      !isDispatchItem &&
      Boolean(item.reportId || item.sourceKind === 'alert' || item.sourceKind === 'report') &&
      UUID_PATTERN.test(targetAlertReportId);

    if (isReportAlert) {
      try {
        await markAlertRead(targetAlertReportId);
      } catch {
        // Non-blocking backend acknowledge
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('resqtrack:alerts-updated'));
    }
  };

  const handleNotificationClick = (item: ResponderNotificationItem) => {
    void handleMarkSingleRead(item);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('resqtrack:alerts-updated'));
    }
    setIsAlertsOpen(false);
    navigate(item.targetRoute || '/');
  };

  const handleMarkAllRead = async () => {
    const allKeys = unitScopedNotifications.flatMap((n) => [
      buildReadMilestoneKey(n.id, n.statusLabel),
      n.id
    ]);
    const combinedRead = Array.from(new Set([...getLocallyReadIds(), ...allKeys]));
    try {
      window.localStorage.setItem(readStorageKey, JSON.stringify(combinedRead));
    } catch {
      // Ignore storage error
    }

    liveEventsRef.current = liveEventsRef.current.map((n) => ({ ...n, isRead: true }));
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));

    try {
      await markAllAlertsRead();
    } catch {
      // Non-blocking backend mark-all-read
    } finally {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('resqtrack:alerts-updated'));
      }
    }
  };

  const getCategoryVisuals = (category: ResponderNotificationCategory, statusLabel?: string) => {
    switch (category) {
      case 'REQUEST DISPATCH DEPLOY':
        return {
          icon: Send,
          badgeClass: 'bg-[#E9D9D0] text-[#670626] border-[#A83B4D]/35',
          iconWrapClass: 'bg-[#E9D9D0] border-[#A83B4D]/35 text-[#670626]',
          displayLabel: statusLabel || 'Request Dispatch Deploy',
          routeLabel: 'Request & Deploy'
        };
      case 'ADMIN REQUEST YOU TO DEPLOY':
        return {
          icon: Radio,
          badgeClass: 'bg-[#670626] text-[#F7F1EA] border-[#4A041A]',
          iconWrapClass: 'bg-[#670626] border-[#4A041A] text-[#F7F1EA]',
          displayLabel: statusLabel || 'Admin Deploy Order',
          routeLabel: 'Deploy Order'
        };
      case 'INCIDENT HAPPENS ON':
        return {
          icon: AlertTriangle,
          badgeClass: 'bg-[#FAF5EE] text-[#670626] border-[#A83B4D]/45',
          iconWrapClass: 'bg-[#E9D9D0] border-[#670626]/30 text-[#670626]',
          displayLabel: statusLabel || 'Incident Alert',
          routeLabel: sessionScope.unit === 'PNP' ? 'Incident Logs' : 'Incident Feed'
        };
      case 'SUBMITTED INCIDENT LOGS':
        return {
          icon: FileText,
          badgeClass: 'bg-amber-100 text-amber-900 border-amber-700/30',
          iconWrapClass: 'bg-amber-100 border-amber-700/30 text-amber-900',
          displayLabel: statusLabel || 'Working Progress',
          routeLabel: 'Working Progress'
        };
      case 'VERIFIED SUBMITTED INCIDENT LOGS':
        return {
          icon: ShieldCheck,
          badgeClass: 'bg-[#670626]/15 text-[#670626] border-[#670626]/35',
          iconWrapClass: 'bg-[#E9D9D0] border-[#670626]/35 text-[#670626]',
          displayLabel: statusLabel || 'Manual Approved',
          routeLabel: 'Approved Incidents'
        };
      case 'CLOSE CASE':
        return {
          icon: CheckCircle2,
          badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-700/30',
          iconWrapClass: 'bg-emerald-100 border-emerald-700/30 text-emerald-900',
          displayLabel: statusLabel || 'Mark as Done',
          routeLabel: 'Mark as Done'
        };
      case 'NON-INCIDENT WARNING':
        return {
          icon: AlertTriangle,
          badgeClass: 'bg-amber-100 text-rose-900 border-rose-600/45',
          iconWrapClass: 'bg-amber-100 border-rose-600/40 text-rose-800',
          displayLabel: statusLabel || 'Non-Incident Warning',
          routeLabel: 'Policy Warning'
        };
    }
  };

  const handleSearchSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    const querySuffix = trimmed ? `?q=${encodeURIComponent(trimmed)}` : '';
    setIsMobileSearchOpen(false);

    if (sessionScope.role === 'admin') {
      navigate(`/admin/incidents${querySuffix}`);
    } else if (sessionScope.role === 'civilian') {
      navigate(`/civilian/my-reports${querySuffix}`);
    } else {
      navigate(`/responder/incidents${querySuffix}`);
    }
  };

  const handleSettingsClick = () => {
    setIsHelpOpen(false);
    setIsMobileSearchOpen(false);
    const role = (user?.role || '').toLowerCase();
    if (role === 'ldrrmo_admin' || role === 'admin') {
      navigate('/admin/settings');
    } else if (role === 'responder') {
      navigate('/responder/profile');
    } else {
      navigate('/civilian/profile');
    }
  };

  const handleHelpClick = () => {
    setIsAlertsOpen(false);
    setIsMessagesOpen(false);
    setIsMobileSearchOpen(false);
    setIsHelpOpen((prev) => !prev);
  };

  const handleLogout = async () => {
    try {
      await logoutUser();
    } catch (err) {
      console.error('Logout error encountered:', err);
    } finally {
      if (typeof window !== 'undefined') {
        const port = window.location.port || '1998';
        const tabUnit = (window.sessionStorage.getItem('resqtrack_unit') || '').toLowerCase().trim();
        window.sessionStorage.removeItem('resqtrack_token');
        window.sessionStorage.removeItem('resqtrack_session');
        window.sessionStorage.removeItem('resqtrack_user');
        window.sessionStorage.removeItem('resqtrack_unit');
        if (tabUnit && tabUnit !== 'none') {
          window.localStorage.removeItem(`resqtrack_token_${tabUnit}`);
          window.localStorage.removeItem(`resqtrack_session_${tabUnit}`);
          window.localStorage.removeItem(`resqtrack_user_${tabUnit}`);
        }
        window.localStorage.removeItem(`resqtrack_token_${port}`);
        window.localStorage.removeItem(`resqtrack_session_${port}`);
        window.localStorage.removeItem(`resqtrack_user_${port}`);
        window.localStorage.removeItem('resqtrack_token');
        window.localStorage.removeItem('resqtrack_session');
        window.localStorage.removeItem('resqtrack_user');
      }
    }
    const port = typeof window !== 'undefined' ? window.location.port : '';
    navigate(port === '1996' ? '/admin/login' : '/login');
  };

  const handleToggleAlerts = () => {
    setIsMessagesOpen(false);
    setIsHelpOpen(false);
    setIsMobileSearchOpen(false);
    setIsAlertsOpen((prev) => !prev);
  };

  const handleToggleMessages = () => {
    setIsAlertsOpen(false);
    setIsHelpOpen(false);
    setIsMobileSearchOpen(false);
    setIsMessagesOpen((prev) => !prev);
  };

  const handleToggleMobileSearch = () => {
    setIsAlertsOpen(false);
    setIsMessagesOpen(false);
    setIsHelpOpen(false);
    setIsMobileSearchOpen((prev) => !prev);
  };

  return (
    <header
      className="topbar select-none relative bg-[#400014]/95 backdrop-blur-xl border-b border-[#FFD9DD]/18 shadow-[0_8px_28px_rgba(43,1,14,0.45)]"
      style={{ zIndex: isAlertsOpen || isMessagesOpen || isHelpOpen || isMobileSearchOpen ? 999999 : 100000 }}
      role="banner"
    >
      <div
        className="brandbar flex items-center justify-between transition-all duration-200 border-r border-[#FFD9DD]/15 pr-3 overflow-hidden"
        style={{
          width: isCollapsed ? COLLAPSED_SIDEBAR_WIDTH : EXPANDED_SIDEBAR_VAR,
          minWidth: isCollapsed ? COLLAPSED_SIDEBAR_WIDTH : EXPANDED_SIDEBAR_VAR
        }}
      >
        {!isCollapsed ? (
          <div className="flex flex-col gap-0.5">
            <span className="brandbar__mark !text-xl font-black text-[#F7F1EA]">
              Res<span className="brandbar__accent text-[#FFD9DD]">Qtrack</span>
            </span>
            <span className="brandbar__sub !text-xs !tracking-wider !text-[#E9D9D0] !font-semibold !normal-case">
              Katipunan Dispatch
            </span>
          </div>
        ) : (
          <div className="flex items-center justify-center w-full">
            <span className="brandbar__mark !text-lg font-black text-[#F7F1EA]">
              R<span className="brandbar__accent text-[#FFD9DD]">Q</span>
            </span>
          </div>
        )}
      </div>

      <form className="search !hidden md:!block" id="search-form" role="search" onSubmit={handleSearchSubmit}>
        <Search className="search__icon w-4 h-4 text-[#FFD9DD]/80 pointer-events-none flex-shrink-0" aria-hidden="true" />
        <input
          className="search__input !h-9 !text-sm !bg-[#670626]/75 !border !border-[#FFD9DD]/25 focus:!border-[#F7F1EA] !text-[#F7F1EA] placeholder:!text-[#FFD9DD]/65 rounded-xl"
          id="search"
          type="search"
          name="q"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search incidents..."
          autoComplete="off"
          spellCheck={false}
          aria-label="Search incidents"
        />
      </form>

      <div className="topbar__actions flex items-center gap-1.5 sm:gap-2">
        <button
          className={`iconbtn md:!hidden relative flex items-center justify-center p-2 rounded-xl border transition-all ${
            isMobileSearchOpen
              ? 'bg-[#F7F1EA] text-[#670626] border-[#F7F1EA] shadow-sm'
              : 'text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] border-transparent hover:border-[#FFD9DD]/25'
          }`}
          type="button"
          id="btn-mobile-search"
          title="Search incidents"
          aria-label="Toggle search"
          aria-expanded={isMobileSearchOpen}
          aria-controls="mobile-search-bar"
          onClick={handleToggleMobileSearch}
        >
          <Search className="w-4 h-4 text-current transition-colors" aria-hidden="true" />
        </button>

        {canAccessResponderMessaging && (
          <button
            className="iconbtn relative flex items-center justify-center p-2 rounded-xl text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] border border-transparent hover:border-[#FFD9DD]/25 transition-all"
            type="button"
            id="btn-responder-messages"
            title="Responder Messaging"
            aria-label={`Responder Messaging (${messageUnreadCount} unread)`}
            aria-haspopup="dialog"
            aria-expanded={isMessagesOpen}
            onClick={handleToggleMessages}
          >
            <MessageSquare className="w-4 h-4 text-current transition-colors" aria-hidden="true" />
            {messageUnreadCount > 0 && (
              <span
                className="iconbtn__dot absolute -top-1 -right-1 min-w-[20px] h-[20px] px-1 bg-[#F7F1EA] text-[#670626] text-xs font-extrabold font-mono rounded-full flex items-center justify-center border border-[#670626] shadow-md"
                aria-label={`${messageUnreadCount} unread messages`}
              >
                {messageUnreadCount > MAX_DISPLAY_UNREAD_COUNT
                  ? `${MAX_DISPLAY_UNREAD_COUNT}+`
                  : messageUnreadCount}
              </span>
            )}
          </button>
        )}

        <div className={`alerts relative ${isAlertsOpen ? 'z-[999999]' : ''}`} id="alerts" ref={bellWrapperRef}>
          <button
            className="iconbtn relative flex items-center justify-center p-2 rounded-xl text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] border border-transparent hover:border-[#FFD9DD]/25 transition-all"
            type="button"
            id="btn-alerts"
            title="Notifications"
            aria-label={`Notifications (${unreadCount} unread)`}
            aria-haspopup="true"
            aria-expanded={isAlertsOpen}
            aria-controls="alerts-panel"
            onClick={handleToggleAlerts}
          >
            <Bell className="w-4 h-4 text-current transition-colors" aria-hidden="true" />
            {unreadCount > 0 && (
              <span
                className="iconbtn__dot absolute -top-1 -right-1 min-w-[20px] h-[20px] px-1 bg-[#F7F1EA] text-[#670626] text-xs font-extrabold font-mono rounded-full flex items-center justify-center border border-[#670626] shadow-md"
                aria-label={`${unreadCount} unread alerts`}
              >
                {unreadCount > MAX_DISPLAY_UNREAD_COUNT ? `${MAX_DISPLAY_UNREAD_COUNT}+` : unreadCount}
              </span>
            )}
          </button>

          {/* Notification Bell Popover (Warm Ivory Clay Drawer + Cherry Header) */}
          {isAlertsOpen && typeof document !== 'undefined' && createPortal(
            <>
              <div
                className="fixed inset-0 z-[999998] bg-[#2B010E]/45 backdrop-blur-[2px]"
                onClick={() => setIsAlertsOpen(false)}
                aria-hidden="true"
              />
              <section
                ref={alertsPanelRef}
                className={`alerts__panel clay-surface fixed top-14 right-2 sm:right-4 z-[999999] rounded-2xl ${
                  isMobile ? 'inset-x-2 w-auto' : 'w-[440px] sm:w-[520px] md:w-[580px]'
                } max-w-[calc(100vw-1rem)] max-h-[85vh] overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150`}
                id="alerts-panel"
                aria-label="Notifications"
                role="region"
                onClick={(e: React.MouseEvent<HTMLElement>) => e.stopPropagation()}
              >
                {/* Popover Header */}
                <header className="alerts__head flex flex-col gap-2 px-4 py-3.5 bg-[#670626] text-[#F7F1EA] border-b border-[#FFD9DD]/20">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2 h-2 rounded-full bg-[#FFD9DD] animate-ping flex-shrink-0" />
                        <Bell className="w-4 h-4 text-[#FFD9DD] flex-shrink-0" aria-hidden="true" />
                        <h2 className="text-sm font-black tracking-wide text-[#F7F1EA] truncate">
                          Notifications
                        </h2>
                        <span className="px-2 py-0.5 text-xs font-mono font-bold bg-[#400014] text-[#FFD9DD] border border-[#FFD9DD]/25 rounded-md flex-shrink-0">
                          {scopeMeta.badge}
                        </span>
                        {unreadCount > 0 ? (
                          <span className="px-2 py-0.5 text-xs font-mono font-bold bg-[#F7F1EA] text-[#670626] rounded-md flex-shrink-0">
                            {unreadCount} New
                          </span>
                        ) : (
                          <span className="text-xs font-mono text-[#FFD9DD] flex-shrink-0">
                            All Clear
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#FFD9DD] font-medium leading-snug">
                        {scopeMeta.subtitle}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => setIsAlertsOpen(false)}
                      aria-label="Close notifications panel"
                      className="relative z-10 pointer-events-auto cursor-pointer p-1.5 rounded-lg text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#4A041A] transition-colors flex-shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Single Action Strip: Sound State & Mark Read */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#FFD9DD]/15">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSirenMuted((prev) => !prev)}
                        className={`relative z-10 pointer-events-auto cursor-pointer px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border inline-flex items-center gap-1 transition-all ${
                          sirenMuted
                            ? 'bg-[#400014] text-[#FFD9DD] border-[#FFD9DD]/20'
                            : 'bg-[#F7F1EA] text-[#670626] border-[#F7F1EA]'
                        }`}
                      >
                        {sirenMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                        <span>{sirenMuted ? 'Muted' : 'Active'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          void handleMarkAllRead();
                        }}
                        className="relative z-10 pointer-events-auto cursor-pointer flex items-center gap-1 text-[11px] font-mono font-bold text-[#F7F1EA] hover:bg-[#4A041A] px-2.5 py-1 rounded-lg bg-[#400014] border border-[#FFD9DD]/25 transition-colors"
                        title="Mark all notifications as read"
                      >
                        <CheckCheck className="w-3 h-3" />
                        <span>Mark Read</span>
                      </button>
                    </div>
                  </div>
                </header>

                {/* Notification Items Feed (Warm Ivory) */}
                <ul className="divide-y divide-[#A83B4D]/15 max-h-[420px] overflow-y-auto bg-[#F7F1EA]" id="alerts-list">
                  {unitScopedNotifications.length === 0 ? (
                    <li className="p-8 text-center text-[#670626] flex flex-col items-center justify-center gap-2">
                      <Bell className="w-7 h-7 text-[#A83B4D]" />
                      <p className="text-sm font-mono font-bold text-[#2B010E]">
                        No notifications in this channel
                      </p>
                    </li>
                  ) : (
                    unitScopedNotifications.map((item) => {
                      const visuals = getCategoryVisuals(item.category, item.statusLabel);
                      const CategoryIcon = visuals.icon;

                      return (
                        <li
                          key={item.id}
                          onClick={() => handleNotificationClick(item)}
                          className={`p-3.5 transition-all cursor-pointer flex items-start gap-3 ${
                            item.category === 'NON-INCIDENT WARNING'
                              ? !item.isRead
                                ? 'bg-amber-50/95 hover:bg-amber-100/80 border-l-4 border-l-rose-700'
                                : 'bg-amber-50/55 hover:bg-amber-100/65 border-l-4 border-l-amber-600/60 opacity-90 hover:opacity-100'
                              : !item.isRead
                              ? 'bg-[#FAF5EE] hover:bg-[#E9D9D0]/75 border-l-4 border-l-[#670626]'
                              : 'bg-[#F7F1EA] hover:bg-[#E9D9D0]/55 opacity-85 hover:opacity-100'
                          }`}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              handleNotificationClick(item);
                            }
                          }}
                        >
                          <div
                            className={`w-9 h-9 rounded-xl border flex items-center justify-center flex-shrink-0 mt-0.5 ${visuals.iconWrapClass}`}
                          >
                            <CategoryIcon className="w-4 h-4" />
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                              <span
                                className={`px-2 py-0.5 rounded-md text-xs font-mono font-bold uppercase tracking-wider border ${visuals.badgeClass}`}
                              >
                                {visuals.displayLabel}
                              </span>

                              <div className="flex items-center gap-1.5 text-xs font-mono text-[#A83B4D]">
                                <span className="text-[#670626] font-bold">{item.referenceCode}</span>
                                <span>&bull;</span>
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3.5 h-3.5 text-[#A83B4D]" />
                                  {formatTimeAgo(item.timestamp)}
                                </span>
                              </div>
                            </div>

                            <p className="text-sm font-extrabold text-[#2B010E] leading-snug">
                              {item.title}
                            </p>
                            <p className="text-xs sm:text-sm text-[#670626]/90 font-sans mt-1 line-clamp-2 leading-relaxed">
                              {item.message}
                            </p>

                            <div className="mt-2.5 flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-[#670626] hover:underline">
                                <span>{visuals.routeLabel}</span>
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              </span>

                              {!item.isRead ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    void handleMarkSingleRead(item, e);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-[#670626] hover:bg-[#4A041A] text-[#F7F1EA] text-xs font-mono font-bold inline-flex items-center gap-1 shadow-sm"
                                >
                                  <Check className="w-3.5 h-3.5 text-[#FFD9DD]" />
                                  <span>Acknowledge</span>
                                </button>
                              ) : (
                                <span className="text-xs font-mono text-[#A83B4D] inline-flex items-center gap-1">
                                  <Check className="w-3.5 h-3.5 text-[#670626]" />
                                  <span>Acknowledged</span>
                                </span>
                              )}
                            </div>
                          </div>
                        </li>
                      );
                    })
                  )}
                </ul>
              </section>
            </>,
            document.body
          )}
        </div>

        <button
          className="iconbtn iconbtn--desk p-2 rounded-xl text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] border border-transparent hover:border-[#FFD9DD]/25 transition-all hidden sm:flex items-center justify-center"
          type="button"
          id="btn-settings"
          aria-label="Settings"
          title="Profile Settings"
          onClick={handleSettingsClick}
        >
          <Settings className="w-4 h-4 text-current transition-colors" aria-hidden="true" />
        </button>

        <div className="relative hidden md:flex items-center" ref={helpWrapperRef}>
          <button
            className={`iconbtn iconbtn--desk p-2 rounded-xl border transition-all hidden sm:flex items-center justify-center ${
              isHelpOpen
                ? 'bg-[#F7F1EA] text-[#670626] border-[#F7F1EA] shadow-sm'
                : 'text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] border-transparent hover:border-[#FFD9DD]/25'
            }`}
            type="button"
            id="btn-help"
            aria-label="Help"
            title="Emergency Command Support"
            aria-haspopup="dialog"
            aria-expanded={isHelpOpen}
            aria-controls="help-support-panel"
            onClick={handleHelpClick}
          >
            <HelpCircle className="w-4 h-4 text-current transition-colors" aria-hidden="true" />
          </button>

          {isHelpOpen && (
            <section
              ref={helpPanelRef}
              id="help-support-panel"
              role="dialog"
              aria-label="Emergency Command Support"
              className="clay-surface absolute right-0 top-full mt-2 w-[360px] max-w-[calc(100vw-1.5rem)] rounded-2xl overflow-hidden border border-[#670626]/25 shadow-[0_18px_40px_rgba(43,1,14,0.5)] z-[999999] bg-[#F7F1EA] text-[#2B010E]"
            >
              <header className="px-4 py-3 bg-[#670626] text-[#F7F1EA] border-b border-[#FFD9DD]/20 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <HelpCircle className="w-4 h-4 text-[#FFD9DD] flex-shrink-0" aria-hidden="true" />
                    <h2 className="text-sm font-black tracking-wide text-[#F7F1EA] truncate">
                      Emergency Command Support
                    </h2>
                  </div>
                  <p className="text-xs text-[#FFD9DD] font-mono mt-0.5">
                    Katipunan LDRRMO Command &bull; {scopeMeta.badge}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsHelpOpen(false)}
                  aria-label="Close help support"
                  className="p-1 rounded-lg text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#400014] transition-colors flex-shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </header>

              <div className="p-3.5 space-y-3 bg-[#F7F1EA]">
                <div className="px-3 py-2 rounded-xl bg-[#E9D9D0]/75 border border-[#A83B4D]/25 flex items-center gap-2">
                  <Radio className="w-4 h-4 text-[#670626] flex-shrink-0" aria-hidden="true" />
                  <p className="text-xs font-semibold text-[#400014] leading-snug">
                    Multi-Agency Dispatch Mesh Online: LDRRMO, RHU Medic, BFP Fire &amp; PNP Police.
                  </p>
                </div>

                <ul className="space-y-2">
                  {helpGuidanceItems.map((tip) => {
                    const TipIcon = tip.icon;
                    return (
                      <li
                        key={tip.title}
                        className="flex items-start gap-2.5 p-2 rounded-xl bg-[#FAF5EE] border border-[#A83B4D]/15"
                      >
                        <div className="w-7 h-7 rounded-lg bg-[#E9D9D0] text-[#670626] flex items-center justify-center flex-shrink-0 mt-0.5">
                          <TipIcon className="w-3.5 h-3.5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-extrabold text-[#2B010E] leading-tight">
                            {tip.title}
                          </p>
                          <p className="text-xs text-[#670626]/90 leading-snug mt-0.5">
                            {tip.detail}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <div className="pt-2 border-t border-[#A83B4D]/20 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#670626]">
                  <span className="inline-flex items-center gap-1 font-bold">
                    <Keyboard className="w-3.5 h-3.5 text-[#A83B4D]" aria-hidden="true" />
                    <span>Shortcuts</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <span>
                      <kbd className="px-1.5 py-0.5 rounded bg-[#E9D9D0] text-[#400014] border border-[#A83B4D]/30 font-bold">
                        Enter
                      </kbd>{' '}
                      Search
                    </span>
                    <span>
                      <kbd className="px-1.5 py-0.5 rounded bg-[#E9D9D0] text-[#400014] border border-[#A83B4D]/30 font-bold">
                        Esc
                      </kbd>{' '}
                      Close
                    </span>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>

        <span className="topbar__sep w-px h-5 bg-[#FFD9DD]/20 mx-1" aria-hidden="true" />

        {/* User profile avatar session chip with profile card toggle */}
        <UserSessionChip user={user} />

        {/* Dedicated Logout button cleanly positioned after avatar */}
        <button
          className="iconbtn iconbtn--logout group flex items-center justify-center p-2 rounded-xl text-[#FFD9DD] hover:text-[#670626] hover:bg-[#F7F1EA] border border-[#FFD9DD]/25 hover:border-[#F7F1EA] ml-1.5 transition-all focus:outline-none focus:ring-2 focus:ring-[#FFD9DD]/60"
          type="button"
          id="btn-logout"
          title="Sign Out of Session"
          aria-label="Sign Out"
          onClick={() => {
            void handleLogout();
          }}
        >
          <LogOut className="w-4 h-4 text-current transition-colors" aria-hidden="true" />
        </button>
      </div>

      {isMobileSearchOpen && (
        <div
          id="mobile-search-bar"
          className="md:!hidden absolute top-full left-0 right-0 z-[999990] bg-[#400014]/98 backdrop-blur-xl border-b border-[#FFD9DD]/20 px-3 py-2.5 shadow-[0_12px_28px_rgba(43,1,14,0.5)]"
        >
          <form
            role="search"
            onSubmit={handleSearchSubmit}
            className="flex items-center gap-2 w-full"
          >
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-4 h-4 text-[#FFD9DD]/80 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                ref={mobileSearchInputRef}
                className="w-full h-10 pl-9 pr-3 text-sm bg-[#670626]/85 border border-[#FFD9DD]/30 focus:border-[#F7F1EA] focus:outline-none text-[#F7F1EA] placeholder:text-[#FFD9DD]/65 rounded-xl"
                id="mobile-search-input"
                type="search"
                name="q"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search incidents..."
                autoComplete="off"
                spellCheck={false}
                aria-label="Search incidents"
              />
            </div>
            <button
              type="submit"
              className="h-10 px-3 rounded-xl bg-[#F7F1EA] text-[#670626] hover:bg-[#E9D9D0] text-xs font-extrabold uppercase tracking-wider flex-shrink-0 transition-colors"
            >
              Go
            </button>
            <button
              type="button"
              onClick={() => setIsMobileSearchOpen(false)}
              aria-label="Close search"
              className="h-10 w-10 rounded-xl flex items-center justify-center text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] border border-[#FFD9DD]/20 flex-shrink-0 transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      )}

      {canAccessResponderMessaging && (
        <ResponderMessagesDrawer
          isOpen={isMessagesOpen}
          onClose={() => setIsMessagesOpen(false)}
          currentUserId={sessionScope.userId}
          currentUserRole={sessionScope.role === 'admin' ? 'admin' : 'responder'}
          currentUserUnit={sessionScope.unit}
          onUnreadCountChange={setMessageUnreadCount}
        />
      )}
    </header>
  );
};

export default Header;
