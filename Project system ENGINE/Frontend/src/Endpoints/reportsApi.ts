// [Layer: Endpoints]
// Responsibility: Incident reporting, evidence media, feedback, and alert endpoint stubs using universal arrow lambda syntax (=>).
// Katipuneros Architecture: Strictly typed request/response contracts with ZERO 'any' usage.

import { requestJson } from './apiClient';
import { PoliceBlotterEntry } from './responderOpsApi';

export type IncidentPointerIconType = 'car-crash' | 'fire' | 'medical' | 'crime' | 'non-incident';

export type InvestigationStatus =
  | 'Unspecified'
  | 'OngoingInvestigation'
  | 'OpenInvestigation'
  | 'PreliminaryInvestigation'
  | 'InactiveColdCase'
  | 'ActiveCase'
  | 'PendingCase'
  | 'ClosedCase'
  | 'ResolvedCase'
  | 'SolvedCleared'
  | 'DismissedArchived';

export type ResponderVisibilityScope =
  | 'UnassignedOrAdminOnly'
  | 'MedicOnly'
  | 'FireOnly'
  | 'FireAndMedic'
  | 'PnpOnly'
  | 'PnpAndMedic'
  | 'FireAndPnp'
  | 'AllResponders';

export interface TaggedColleagueItem {
  userId: string;
  fullName: string;
  unit: string;
  rankOrTitle: string;
}

export type CameraFovMode = 'WIDE_ANGLE' | 'STANDARD';

export interface IncidentImageAiAnalysisRequest {
  imageDataUrl: string;
  captureSource?: 'LIVE_CAMERA' | 'MANUAL_UPLOAD';
  titleHint?: string;
  noteHint?: string;
  categoryHint?: string;
  isBlurry?: boolean;
  latitude?: number | null;
  longitude?: number | null;
  gpsAccuracyMeters?: number | null;
  plusCode?: string | null;
  locationLabel?: string | null;
  cameraFovMode?: CameraFovMode;
}

export type AnalyzeIncidentImagePayload = IncidentImageAiAnalysisRequest;

export interface IncidentImageAiAnalysisResponse {
  roboflowModelId: string;
  roboflowPrediction: string;
  roboflowConfidence: number;
  roboflowNeedsReview: boolean;
  roboflowAuthTransport: string;
  claudeModelUsed: string;
  claudeRanOnline?: boolean;
  isGenuineIncident: boolean;
  autoApproveEligible?: boolean;
  aiVerificationStatus?: string | null;
  detectedCategory: string;
  recommendedSeverity: string;
  pointerIconType: IncidentPointerIconType;
  situationDescription: string;
  visibleHazards: string;
  uncertaintyNotes: string;
  verificationStatus: string;
  recommendedAgencyUnit: string;
  recommendedAgencies?: string[];
  isBlurryImage?: boolean;
  isNonIncidentRejection?: boolean;
  nonIncidentReason?: string | null;
  visibleLandmarks?: string | null;
  roadContext?: string | null;
  locationContextUsed?: string | null;
  roboflowOnline?: boolean | null;
  claudeOnline?: boolean | null;
  diagnosticReason?: string | null;
  requiresManualVerification?: boolean | null;
}

export type IncidentImageAiAnalysisResult = IncidentImageAiAnalysisResponse;

export interface CreateReportPayload {
  title: string;
  note?: string;
  category: string;
  severity: string;
  latitude: number;
  longitude: number;
  locationLabel?: string;
  imageDataUrl?: string;
  captureSource?: 'LIVE_CAMERA' | 'MANUAL_UPLOAD';
  gpsAccuracyMeters?: number;
  isHardwareGeolocated?: boolean;
  isBlurry?: boolean;
  requiresManualVerification?: boolean;
  reporterContactNumber?: string;
  roboflowModelId?: string | null;
  roboflowPrediction?: string | null;
  roboflowConfidence?: number | null;
  roboflowNeedsReview?: boolean;
  claudeModelUsed?: string | null;
  claudeIncidentCategory?: string | null;
  claudeSituationSummary?: string | null;
  claudeVisibleHazards?: string | null;
  claudeUncertaintyNotes?: string | null;
  pointerIconType?: string | null;
  visibilityScope?: ResponderVisibilityScope;
  taggedColleagueIds?: string[];
  requestedResponderAgencies?: string[];
  requestedResponderUnitIds?: string[];
  autoSelectRespondersWithAi?: boolean;
}

export interface IncidentEvidenceItem {
  id?: string;
  url: string;
  caption?: string;
  timestamp?: string;
  type?: string;
}

export interface ReportEvidenceRecordDto {
  id: string;
  reportId: string;
  filePath?: string;
  url?: string;
  dataUrl?: string;
  mediaType?: string;
  caption?: string;
  uploadedByUserId?: string | null;
  uploadedByName?: string;
  createdAtUtc?: string;
  createdAt?: string;
  closureOutcome?: string;
  aiVerdict?: string;
  aiReasoning?: string;
  taggedColleagues?: TaggedColleagueItem[];
  approvedByUserId?: string | null;
  approvedAtUtc?: string | null;
}

export interface ReportFeedbackRecordDto {
  id: string;
  reportId: string;
  userId?: string;
  rating: number;
  comment: string;
  createdAtUtc?: string;
  createdAt?: string;
}

export interface DispatchedUnitSummary {
  unitId: string;
  unitCode: string;
  unitName: string;
  agency: string;
  unitStatus: string;
  dispatchRequestId?: string | null;
  dispatchRequestCode?: string | null;
  dispatchStatus: string;
  isPrimary: boolean;
  dispatchedAtUtc?: string | null;
  requestedResponderCount?: number;
}

export interface ReportItem {
  id: string;
  referenceCode: string;
  reporterId: string;
  reporterName: string;
  reporterRole: string;
  title: string;
  note: string;
  category: string;
  severity: string;
  status: string;
  latitude: number;
  longitude: number;
  currentLatitude?: number | null;
  currentLongitude?: number | null;
  lastBeaconAt?: string | null;
  beaconCount?: number;
  locationLabel: string;
  hasImage: boolean;
  imageUrl?: string | null;
  allocatedUnitId?: string | null;
  allocatedUnitCode?: string | null;
  dispatchedUnits?: DispatchedUnitSummary[];
  policeBlotters?: PoliceBlotterEntry[] | null;
  createdAt: string;
  verifiedAt?: string | null;
  resolvedAt?: string | null;
  gpsAccuracyMeters?: number | null;
  isHardwareGeolocated: boolean;
  isBlurry: boolean;
  requiresManualVerification: boolean;
  recommendedAgencyUnit?: string | null;
  visibilityScope?: ResponderVisibilityScope;
  involvedAgencies?: string[];
  evidences?: IncidentEvidenceItem[];
  evidencePhotos?: string[];
  isVerified?: boolean;
  adminAiVerified?: boolean;
  submittedAt?: string;
  submittedIpAddress?: string | null;
  reporterContactNumber?: string | null;
  roboflowModelId?: string | null;
  roboflowPrediction?: string | null;
  roboflowConfidence?: number | null;
  roboflowNeedsReview?: boolean;
  claudeModelUsed?: string | null;
  claudeIncidentCategory?: string | null;
  claudeSituationSummary?: string | null;
  claudeVisibleHazards?: string | null;
  claudeUncertaintyNotes?: string | null;
  pointerIconType?: string | null;
  aiAutoApproved?: boolean;
  aiVerificationStatus?: string | null;
  feedbackRating?: number | null;
  feedbackComment?: string | null;
  closedAt?: string | null;
  closureSummary?: string | null;
  closureApprovalMode?: string | null;
  investigationStatus?: InvestigationStatus;
  investigationStatusUpdatedAt?: string | null;
  taggedColleagues?: TaggedColleagueItem[];
  lastEditedAtUtc?: string | null;
  editCount?: number;
}

export interface UpdateReportPayload {
  title: string;
  note?: string;
  category?: string;
  severity?: string;
  locationLabel?: string;
  reporterContactNumber?: string;
  editReason?: string;
}

export interface SubmitClosureEvidencePayload {
  imageDataUrl: string;
  notes?: string;
  requestedOutcome?: 'InProgress' | 'Resolved' | 'Auto';
  taggedColleagueIds?: string[];
  triggerAiAutoApprove?: boolean;
}

export interface ClosureEvidenceSubmissionResult {
  success: boolean;
  message: string;
  verdict: string;
  autoApproved: boolean;
  approvalMode: string;
  reportStatus: string;
  aiReasoning: string;
  modelUsed: string;
  report: ReportItem;
  evidence: ReportEvidenceRecordDto;
}

export interface ApproveClosurePayload {
  useAi?: boolean;
  targetStatus?: 'Resolved' | 'Closed' | 'InProgress';
  adminNote?: string;
}

export interface AiAutoApproveReportResponse {
  autoApproved: boolean;
  status: string;
  aiVerificationStatus: string;
  message: string;
  report?: ReportItem;
}

export interface ModifyDeployPayload {
  keepUnitIds?: string[];
  addUnitIds?: string[];
  cancelUnitIds?: string[];
  reason?: string;
  unitResponderCounts?: Record<string, number>;
}

export interface ModifyDeployResponse {
  success: boolean;
  message: string;
  report: ReportItem;
  activeDispatchedUnits: DispatchedUnitSummary[];
  addedUnitIds: string[];
  cancelledUnitIds: string[];
  releasedToOnDutyUnitIds: string[];
}

export interface AlertItem {
  reportId: string;
  referenceCode: string;
  title: string;
  category: string;
  severity: string;
  status: string;
  timestamp: string;
  isRead: boolean;
  hasImage: boolean;
  imageUrl?: string | null;
  targetAudience?: string | null;
  targetUnit?: string | null;
  reporterId?: string | null;
  message?: string | null;
  aiVerificationStatus?: string | null;
  isNonIncidentWarning?: boolean;
}

export interface EmergencyBroadcastPayload {
  title: string;
  message: string;
  severity: string;
  externalLink?: string;
  hasImage?: boolean;
  hasVideo?: boolean;
  imageDataUrl?: string;
}

export const analyzeIncidentImage = (
  payload: IncidentImageAiAnalysisRequest
): Promise<IncidentImageAiAnalysisResponse> => {
  const requestBody: IncidentImageAiAnalysisRequest = {
    imageDataUrl: payload.imageDataUrl,
    captureSource: payload.captureSource,
    titleHint: payload.titleHint,
    noteHint: payload.noteHint,
    categoryHint: payload.categoryHint,
    isBlurry: payload.isBlurry,
    ...(typeof payload.latitude === 'number' && Number.isFinite(payload.latitude)
      ? { latitude: payload.latitude }
      : payload.latitude === null
      ? { latitude: null }
      : {}),
    ...(typeof payload.longitude === 'number' && Number.isFinite(payload.longitude)
      ? { longitude: payload.longitude }
      : payload.longitude === null
      ? { longitude: null }
      : {}),
    ...(typeof payload.gpsAccuracyMeters === 'number' && Number.isFinite(payload.gpsAccuracyMeters)
      ? { gpsAccuracyMeters: payload.gpsAccuracyMeters }
      : payload.gpsAccuracyMeters === null
      ? { gpsAccuracyMeters: null }
      : {}),
    ...(payload.plusCode !== undefined ? { plusCode: payload.plusCode } : {}),
    ...(payload.locationLabel !== undefined ? { locationLabel: payload.locationLabel } : {}),
    ...(payload.cameraFovMode !== undefined ? { cameraFovMode: payload.cameraFovMode } : {})
  };
  return requestJson<IncidentImageAiAnalysisResponse>('/api/reports/analyze-image', {
    method: 'POST',
    body: JSON.stringify(requestBody)
  });
};

export const createReport = (
  payload: CreateReportPayload
): Promise<{ message: string; report: ReportItem; event: string }> =>
  requestJson<{ message: string; report: ReportItem; event: string }>('/api/reports', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export const updateReport = (
  reportId: string,
  payload: UpdateReportPayload
): Promise<{ message: string; report: ReportItem; event?: string }> =>
  requestJson<{ message: string; report: ReportItem; event?: string }>(`/api/reports/${encodeURIComponent(reportId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });

export const getAllReports = (): Promise<ReportItem[]> =>
  requestJson<ReportItem[]>('/api/reports', { method: 'GET' });

export const getMyReports = (): Promise<ReportItem[]> =>
  requestJson<ReportItem[]>('/api/reports/mine', { method: 'GET' });

export const getAgencyReports = (agency: string): Promise<ReportItem[]> =>
  requestJson<ReportItem[]>(`/api/reports/agency/${agency}`, { method: 'GET' });

export const getReportEvidences = (reportId: string): Promise<ReportEvidenceRecordDto[]> =>
  requestJson<ReportEvidenceRecordDto[]>(`/api/reports/${encodeURIComponent(reportId)}/evidences`, {
    method: 'GET'
  });

export const uploadReportEvidence = (
  reportId: string,
  dataUrl: string,
  caption?: string
): Promise<{ message?: string; data?: ReportEvidenceRecordDto } & Partial<ReportEvidenceRecordDto>> =>
  requestJson<{ message?: string; data?: ReportEvidenceRecordDto } & Partial<ReportEvidenceRecordDto>>(
    `/api/reports/${encodeURIComponent(reportId)}/evidences`,
    {
      method: 'POST',
      body: JSON.stringify({
        dataUrl,
        imageDataUrl: dataUrl,
        caption: caption || '',
        mediaType: 'image'
      })
    }
  );

export const submitClosureEvidence = (
  reportId: string,
  payload: SubmitClosureEvidencePayload
): Promise<ClosureEvidenceSubmissionResult> =>
  requestJson<ClosureEvidenceSubmissionResult>(
    `/api/reports/${encodeURIComponent(reportId)}/submit-closure-evidence`,
    {
      method: 'POST',
      body: JSON.stringify(payload)
    }
  );

export const approveReportClosure = (
  reportId: string,
  payload: ApproveClosurePayload
): Promise<ClosureEvidenceSubmissionResult> =>
  requestJson<ClosureEvidenceSubmissionResult>(
    `/api/reports/${encodeURIComponent(reportId)}/approve-closure`,
    {
      method: 'POST',
      body: JSON.stringify(payload)
    }
  );

export const submitReportFeedback = (
  reportId: string,
  rating: number,
  comment: string
): Promise<{ message?: string; data?: ReportFeedbackRecordDto } & Partial<ReportFeedbackRecordDto>> =>
  requestJson<{ message?: string; data?: ReportFeedbackRecordDto } & Partial<ReportFeedbackRecordDto>>(
    `/api/reports/${encodeURIComponent(reportId)}/feedback`,
    {
      method: 'POST',
      body: JSON.stringify({ rating, comment })
    }
  );

export const getAlerts = (): Promise<AlertItem[]> =>
  requestJson<AlertItem[]>('/api/alerts', { method: 'GET' });

export const markAlertRead = (reportId: string): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/api/alerts/${encodeURIComponent(reportId)}/read`, { method: 'POST' });

export const markAllAlertsRead = (): Promise<{ message: string }> =>
  requestJson<{ message: string }>('/api/alerts/mark-all-read', { method: 'POST' });

export const verifyReport = (
  reportId: string,
  status: string,
  note?: string,
  severity?: string
): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/api/reports/${reportId}/verify`, {
    method: 'POST',
    body: JSON.stringify({
      status,
      adminNote: note,
      severity
    })
  });

export const autoApproveReportWithAi = (id: string): Promise<AiAutoApproveReportResponse> =>
  requestJson<AiAutoApproveReportResponse>(`/api/reports/${encodeURIComponent(id)}/ai-auto-approve`, {
    method: 'POST'
  });

export const updateReportSeverity = async (
  reportId: string,
  severity: string,
  status?: string
): Promise<{ message: string }> => {
  try {
    return await requestJson<{ message: string }>(`/api/reports/${reportId}/severity`, {
      method: 'PUT',
      body: JSON.stringify({ severity })
    });
  } catch (err: unknown) {
    const trimmedStatus = status?.trim();
    if (trimmedStatus) {
      return await requestJson<{ message: string }>(`/api/reports/${reportId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ status: trimmedStatus, severity })
      });
    }
    throw err;
  }
};

export const updateReportInvestigationStatus = (
  reportId: string,
  investigationStatus: InvestigationStatus,
  adminNote?: string
): Promise<{ message: string; report: ReportItem }> =>
  requestJson<{ message: string; report: ReportItem }>(
    `/api/reports/${encodeURIComponent(reportId)}/investigation-status`,
    {
      method: 'PUT',
      body: JSON.stringify({
        investigationStatus,
        adminNote
      })
    }
  );

export const getReportDispatchedUnits = (reportId: string): Promise<DispatchedUnitSummary[]> =>
  requestJson<DispatchedUnitSummary[]>(`/api/reports/${encodeURIComponent(reportId)}/dispatched-units`, {
    method: 'GET'
  });

export const modifyReportDeploy = (
  reportId: string,
  payload: ModifyDeployPayload
): Promise<ModifyDeployResponse> =>
  requestJson<ModifyDeployResponse>(`/api/reports/${encodeURIComponent(reportId)}/modify-deploy`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });

export const allocateReportUnits = async (
  reportId: string,
  unitIds: string[],
  append = true,
  unitResponderCounts?: Record<string, number>
): Promise<{ message: string; reportId: string; unitIds: string[] }> => {
  const firstUnitId = unitIds[0];
  const requestedResponderCount = firstUnitId && unitResponderCounts ? unitResponderCounts[firstUnitId] : undefined;
  const res = await requestJson<{ message: string; reportId?: string; unitIds?: string[] }>(
    `/api/reports/${encodeURIComponent(reportId)}/allocate`,
    {
      method: 'POST',
      body: JSON.stringify({
        unitId: firstUnitId,
        unitIds,
        append,
        ...(unitResponderCounts ? { unitResponderCounts } : {}),
        ...(typeof requestedResponderCount === 'number' ? { requestedResponderCount } : {})
      })
    }
  );
  return {
    message: res.message,
    reportId: res.reportId ?? reportId,
    unitIds: res.unitIds ?? unitIds
  };
};

export const assignUnitToReport = async (
  reportId: string,
  unitId: string
): Promise<{ message: string; reportId: string; unitId: string }> => {
  const encodedReportId = encodeURIComponent(reportId);
  try {
    const res = await requestJson<{ message: string }>(`/api/reports/${encodedReportId}/allocate`, {
      method: 'POST',
      body: JSON.stringify({ unitId })
    });
    return { ...res, reportId, unitId };
  } catch {
    const fallbackRes = await requestJson<{ message: string }>(`/api/reports/${encodedReportId}/assign`, {
      method: 'POST',
      body: JSON.stringify({ unitId, responderId: unitId })
    });
    return { ...fallbackRes, reportId, unitId };
  }
};

export const assignResponderToReport = (
  reportId: string,
  responderId: string
): Promise<{ message: string; reportId: string; responderId: string }> =>
  assignUnitToReport(reportId, responderId).then((res) => ({
    message: res.message,
    reportId: res.reportId,
    responderId: res.unitId
  }));

export const sendDistressBeacon = (
  reportId: string,
  payload: {
    latitude: number;
    longitude: number;
    gpsAccuracyMeters?: number;
    timestamp?: number;
    locationLabel?: string;
  }
): Promise<{ message: string }> =>
  requestJson<{ message: string }>(`/api/reports/${encodeURIComponent(reportId)}/beacon`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export const sendEmergencyBroadcast = (
  payload: EmergencyBroadcastPayload
): Promise<{ message: string; alertId: string }> =>
  requestJson<{ message: string; alertId: string }>('/api/alerts/broadcast', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export const sendNonIncidentWarning = (payload: {
  reportId?: string;
  reason?: string;
  imageSummary?: string;
}): Promise<{ message: string; alertId?: string }> =>
  requestJson<{ message: string; alertId?: string }>('/api/alerts/non-incident-warning', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
