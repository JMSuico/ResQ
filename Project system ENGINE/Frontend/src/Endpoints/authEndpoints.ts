// [Layer: Endpoints]
// Responsibility: Authentication, session verification, and token lifecycle endpoint stubs using universal arrow lambdas (=>).
// Katipuneros Architecture: Strictly typed request/response contracts with ZERO 'any' usage.

import { ApiError, requestJson } from './apiClient';

export type UserRole = 'LDRRMO_Admin' | 'Responder' | 'Civilian';
export type ResponderUnit = 'None' | 'LDRRMO' | 'RHU' | 'FIRE' | 'PNP' | 'Security';
export type AccountStatus = 'Verified' | 'Suspended' | 'Pending';

export interface UserSession {
  userId: string;
  fullName: string;
  displayName?: string;
  email: string;
  employeeOrResidentId: string;
  role: UserRole;
  unit: ResponderUnit;
  status: AccountStatus;
  faceVerified: boolean;
  identityVerificationStatus?: string;
  facialVerificationStatus?: string;
  departmentOrBarangay?: string;
  rankOrTitle?: string;
  targetDashboardUrl: string;
  autoApprovedByAi?: boolean;
  autoApprovalReason?: string;
}

export interface RegisterPayload {
  email: string;
  displayName?: string;
  password: string;
  confirmPassword?: string;
  fullName: string;
  firstName?: string;
  middleName?: string;
  surname?: string;
  suffix?: string;
  dateOfBirth?: string;
  sex?: string;
  age?: number | string;
  province?: string;
  cityOrMunicipality?: string;
  barangay?: string;
  streetOrPurok?: string;
  weight?: string;
  height?: string;
  phoneNumber?: string;
  employeeOrResidentId?: string;
  validIdType?: string;
  governmentIdType?: string;
  governmentIdNumber?: string;
  role: UserRole;
  unit: ResponderUnit;
  departmentOrBarangay?: string;
  rankOrTitle?: string;
  idCaptureDataUrl?: string;
  idBackCaptureDataUrl?: string;
  faceCaptureDataUrl?: string;
  consentAccepted?: boolean;
  consentNoticeVersion?: string;
  minImageDimension?: number;
  biometricDescriptorVector?: number[];
  ocrConfidenceScore?: number;
  documentVersion?: string;
  issuingAgency?: string;
  detectedSide?: string;
  documentCheckStatus?: string;
  officialVerificationStatus?: string;
  fieldProvenanceJson?: string;
  geometricSignatureJson?: string;
  poseFramesJson?: string;
  aiBiometricStrategyName?: string;
  idVerificationToken?: string;
  facialVerificationToken?: string;
}

export interface IdentityDocumentAnalysisRequest {
  selectedIdCategory?: string;
  manualTemplateOverride?: string;
  frontRawText?: string;
  backRawText?: string;
  frontImageDataUrl?: string;
  backImageDataUrl?: string;
  extractedFields?: Record<string, string | undefined>;
}

export interface IdentityDocumentAnalysisResponse {
  documentFamily: string;
  categoryKey: string;
  issuer: string;
  version: string;
  detectedSide: string;
  templateId: string;
  calibratedConfidence: number;
  overallStatus: 'READY_FOR_PREFILL' | 'OCR_NEEDS_REVIEW' | 'UNSUPPORTED_DOCUMENT';
  officialVerificationStatus: 'not_checked' | 'verified' | 'failed';
  allowBiometricProfiling: boolean;
  warnings: string[];
  normalizedFields: Record<string, string>;
}

export interface RegisterResponse {
  message: string;
  userId?: string;
  email?: string;
  displayName?: string;
  fullName?: string;
  role?: UserRole;
  unit?: ResponderUnit;
  status: string;
  faceVerified: boolean;
  identityVerificationStatus?: string;
  facialVerificationStatus?: string;
  identityVerificationProvider?: string;
  facialVerificationProvider?: string;
  hasIdFrontCapture?: boolean;
  hasIdBackCapture?: boolean;
  hasFaceCapture?: boolean;
  autoApprovedByAi?: boolean;
  autoApprovalReason?: string;
  biometricTrainingStatus?: string;
  biometricTrainingReadyTargetUtc?: string;
  trainedFrameCount?: number;
  createdAt?: string;
}

export interface BiometricTrainingStatusResponse {
  email?: string;
  exists?: boolean;
  found?: boolean;
  hasBiometricEnrollment?: boolean;
  biometricTrainingStatus?: string;
  trainingStatus?: string;
  isReady?: boolean;
  ready?: boolean;
  remainingSeconds?: number;
  remainingMinutes?: number;
  biometricTrainingReadyTargetUtc?: string;
  readyTargetUtc?: string | null;
  completedAtUtc?: string | null;
  trainedFrameCount?: number;
  message?: string;
}

export interface LoginPayload {
  email: string;
  password: string;
  selectedTabRole?: string;
  portalOrigin?: string;
}

export interface BiometricLoginPayload {
  email?: string;
  liveDescriptorVector: number[];
  liveDescriptorVectorJson?: string;
  liveGeometricSignatureJson?: string;
  liveCaptureBase64?: string;
  liveCaptureFramesBase64?: string[];
  livenessScore?: number;
  portalOrigin?: string;
}

export interface BiometricValidationLayerTelemetry {
  layerNumber?: number;
  layer?: number;
  layerCode?: string;
  name?: string;
  layerName?: string;
  status?: string;
  passed?: boolean;
  score?: number;
  detail?: string;
  cosineSimilarity?: number | null;
  verdict?: string | null;
}

export interface LoginResponse {
  token: string;
  session: UserSession;
  redirectUrl: string;
  validationVerdict?: string;
  biometricStrategyUsed?: string;
  validationLayers?: BiometricValidationLayerTelemetry[];
}

const normalizeOptionalToken = (token?: string | null): string | undefined => {
  if (typeof token !== 'string') return undefined;
  const trimmed = token.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const registerUser = (payload: RegisterPayload): Promise<RegisterResponse> => {
  const idVerificationToken = normalizeOptionalToken(payload.idVerificationToken);
  const facialVerificationToken = normalizeOptionalToken(payload.facialVerificationToken);
  const requestBody: RegisterPayload = {
    ...payload,
    idVerificationToken,
    facialVerificationToken
  };

  return requestJson<RegisterResponse>('/api/register', {
    method: 'POST',
    body: JSON.stringify(requestBody)
  });
};

export const analyzeIdentityDocument = (
  payload: IdentityDocumentAnalysisRequest
): Promise<IdentityDocumentAnalysisResponse> =>
  requestJson<IdentityDocumentAnalysisResponse>('/api/identity-documents/analyze', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export const loginUser = (payload: LoginPayload): Promise<LoginResponse> =>
  requestJson<LoginResponse>('/api/login', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export interface BiometricLoginErrorPayload {
  message?: string;
  error?: string;
  detail?: string;
  validationLayers?: BiometricValidationLayerTelemetry[];
  validationVerdict?: string;
  failureReason?: string;
  cosineSimilarity?: number;
  similarityThreshold?: number;
  geometricAlignmentScore?: number;
}

export class BiometricLoginApiError extends ApiError {
  readonly validationLayers?: BiometricValidationLayerTelemetry[];
  readonly validationVerdict?: string;
  readonly failureReason?: string;
  readonly cosineSimilarity?: number;
  readonly similarityThreshold?: number;
  readonly geometricAlignmentScore?: number;

  constructor(
    message: string,
    status: number,
    payload?: BiometricLoginErrorPayload | null,
    rawData?: unknown
  ) {
    super(message, status, rawData ?? payload ?? null);
    this.name = 'BiometricLoginApiError';
    Object.setPrototypeOf(this, BiometricLoginApiError.prototype);
    this.validationLayers = Array.isArray(payload?.validationLayers)
      ? payload.validationLayers
      : undefined;
    this.validationVerdict =
      typeof payload?.validationVerdict === 'string' ? payload.validationVerdict : undefined;
    this.failureReason =
      typeof payload?.failureReason === 'string' ? payload.failureReason : undefined;
    this.cosineSimilarity =
      typeof payload?.cosineSimilarity === 'number' ? payload.cosineSimilarity : undefined;
    this.similarityThreshold =
      typeof payload?.similarityThreshold === 'number' ? payload.similarityThreshold : undefined;
    this.geometricAlignmentScore =
      typeof payload?.geometricAlignmentScore === 'number'
        ? payload.geometricAlignmentScore
        : undefined;
  }
}

export const biometricLoginUser = async (
  payload: BiometricLoginPayload
): Promise<LoginResponse> => {
  try {
    return await requestJson<LoginResponse>('/api/biometric-login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  } catch (err: unknown) {
    if (err instanceof ApiError) {
      const dataObj =
        err.data && typeof err.data === 'object'
          ? (err.data as BiometricLoginErrorPayload)
          : null;
      throw new BiometricLoginApiError(err.message, err.status, dataObj, err.data);
    }
    throw err;
  }
};

export const getBiometricTrainingStatus = (
  email: string
): Promise<BiometricTrainingStatusResponse> =>
  requestJson<BiometricTrainingStatusResponse>(
    `/api/identity/biometrics/training-status?email=${encodeURIComponent(email.trim().toLowerCase())}`,
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache'
      }
    }
  );

export const getSession = (): Promise<UserSession> =>
  requestJson<UserSession>('/api/session', { method: 'GET' });

export const getUserSession = (): Promise<UserSession> =>
  requestJson<UserSession>('/api/session', { method: 'GET' });

export const getUserProfile = (): Promise<UserSession> =>
  requestJson<UserSession>('/api/session', { method: 'GET' });

export const fetchSessionWithClientHeaders = async (
  clientPort: string,
  token?: string | null
): Promise<{ ok: boolean; status: number; data: UserSession | null }> => {
  const headers: Record<string, string> = {
    'X-Client-Port': clientPort
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
    headers['X-Session-Token'] = token;
  }
  const res = await fetch('/api/session', { headers, credentials: 'include' });
  const data = res.ok ? ((await res.json()) as UserSession) : null;
  return { ok: res.ok, status: res.status, data };
};

export const logoutSessionWithClientHeaders = async (
  clientPort: string,
  token?: string | null
): Promise<void> => {
  const headers: Record<string, string> = {
    'X-Client-Port': clientPort
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
    headers['X-Session-Token'] = token;
  }
  await fetch('/api/logout', { method: 'POST', headers, credentials: 'include' });
};

export const logoutUser = async (): Promise<{ message: string }> => {
  try {
    return await requestJson<{ message: string }>('/api/logout', { method: 'POST' });
  } finally {
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.removeItem('resqtrack_token');
        sessionStorage.removeItem('resqtrack_session');
        sessionStorage.removeItem('resqtrack_user');
        const port = window.location.port;
        if (port) {
          localStorage.removeItem(`resqtrack_token_${port}`);
          localStorage.removeItem(`resqtrack_session_${port}`);
          localStorage.removeItem(`resqtrack_user_${port}`);
        }
        localStorage.removeItem('resqtrack_token');
        localStorage.removeItem('resqtrack_session');
        localStorage.removeItem('resqtrack_user');
      } catch {
        // Storage cleanup safeguard
      }
    }
  }
};
