// [Layer: UserRoles/Features/Pages/CiviliansPanel]
// Responsibility: Detailed incident submission screen ("Reports Incident") with live GPS tracking,
// auto-resolved Katipunan street address, live camera capture / image upload with clean un-watermarked AI vision analysis,
// visible AI Processing & Auto-Approve Evaluation indicator synced with fail-closed server rules,
// optional personal contact text field (no tel: links), pre-submission confirmation modal, and clean receipt.
// Strictly 100% arrow functions (=>), ZERO 'any', and ZERO emojis.

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Camera,
  Upload,
  Sparkles,
  Car,
  Flame,
  HeartPulse,
  ShieldAlert,
  Zap,
  Clock,
  MapPin,
  Radio
} from 'lucide-react';
import { ApiError } from '@/Endpoints/apiClient';
import {
  analyzeIncidentImage,
  createReport,
  CreateReportPayload,
  IncidentImageAiAnalysisResponse,
  IncidentPointerIconType,
  ReportItem
} from '@/Endpoints/reportsApi';
import { CameraCaptureModal, CameraCaptureMetadata } from '@/Shared/CameraCaptureModal';
import { resolveAccuratePointerIconKey } from '@/Shared/radarPointerCategories';
import { useGpsLocation } from '@/Hooks/useGpsLocation';
import { useSession } from '@/Hooks/useSession';
import { useReportEventBus } from '@/Hooks/useReportEventBus';
import { useDistressBeacon } from '@/Hooks/useDistressBeacon';
import { resolveStreetAddressSync } from '@/Libs/Map/addressResolver';
import {
  computeLaplacianVariance,
  calculateDynamicClarityThreshold,
  DEFAULT_CLARITY_THRESHOLD
} from '@/Libs/Vision/cameraClarityHelper';
import { CivilianButton } from './Shared/CivilianButton';
import { CivilianModalCard } from './Shared/CivilianModalCard';

const RESYNC_ANIMATION_MS = 1200;
const CONTACT_STORAGE_KEY = 'resqtrack_reporter_contact_number';
const AI_VISION_CACHE_KEY = 'resqtrack_ai_vision_by_report';

const VALID_SEVERITIES = ['Critical', 'High', 'Medium', 'Low'] as const;

const ACTIVE_CATEGORY_LABELS: Record<string, string> = {
  VehicularAccident: 'Vehicular Accident',
  MedicalEmergency: 'Medical Emergency',
  StructuralFire: 'Structural Fire',
  CrimeOrSecurity: 'Crime / Security Incident'
};

interface ActiveCategoryOption {
  key: string;
  label: string;
  agencies: string;
  iconType: IncidentPointerIconType;
}

const ACTIVE_CATEGORY_OPTIONS: ActiveCategoryOption[] = [
  {
    key: 'VehicularAccident',
    label: 'Vehicular Accident',
    agencies: 'RHU (Medics), PNP (Traffic)',
    iconType: 'car-crash'
  },
  {
    key: 'MedicalEmergency',
    label: 'Medical Emergency',
    agencies: 'RHU (Paramedics)',
    iconType: 'medical'
  },
  {
    key: 'StructuralFire',
    label: 'Structural Fire',
    agencies: 'BFP (Fire), RHU (Triage)',
    iconType: 'fire'
  },
  {
    key: 'CrimeOrSecurity',
    label: 'Crime / Security Incident',
    agencies: 'PNP (Patrol)',
    iconType: 'crime'
  }
];

type ExtendedAiAnalysisResponse = IncidentImageAiAnalysisResponse & {
  autoApproveEligible?: boolean;
  aiVerificationStatus?: string | null;
};

type ExtendedReportItem = ReportItem & {
  aiAutoApproved?: boolean;
  aiVerificationStatus?: string | null;
};

const resolveValidCategoryKey = (candidate?: string | null): string | null => {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (trimmed in ACTIVE_CATEGORY_LABELS) return trimmed;
  const lower = trimmed.toLowerCase();
  for (const [key, label] of Object.entries(ACTIVE_CATEGORY_LABELS)) {
    if (key.toLowerCase() === lower || label.toLowerCase() === lower) {
      return key;
    }
  }
  if (lower.includes('road rage') || lower.includes('altercation') || lower.includes('confrontation')) {
    return 'CrimeOrSecurity';
  }
  if (lower.includes('vehicular') || lower.includes('accident') || lower.includes('collision') || lower.includes('crash')) {
    return 'VehicularAccident';
  }
  if (lower.includes('fire') || lower.includes('flame') || lower.includes('smoke')) {
    return 'StructuralFire';
  }
  if (lower.includes('medical') || lower.includes('injury') || lower.includes('cardiac') || lower.includes('trauma')) {
    return 'MedicalEmergency';
  }
  if (lower.includes('crime') || lower.includes('security') || lower.includes('police')) {
    return 'CrimeOrSecurity';
  }
  return null;
};

const resolveValidSeverity = (candidate?: string | null): string | null => {
  if (!candidate) return null;
  const lower = candidate.trim().toLowerCase();
  const matched = VALID_SEVERITIES.find((s) => s.toLowerCase() === lower);
  return matched || null;
};

const derivePointerIconFromCategory = (catKey: string): IncidentPointerIconType =>
  resolveAccuratePointerIconKey({ category: catKey });

const renderPointerTypeIcon = (pointerType?: string | null): React.ReactNode => {
  const resolved = resolveAccuratePointerIconKey({ pointerIconType: pointerType });
  switch (resolved) {
    case 'car-crash':
      return <Car className="w-4 h-4 text-[#670626]" />;
    case 'fire':
      return <Flame className="w-4 h-4 text-[#670626]" />;
    case 'medical':
      return <HeartPulse className="w-4 h-4 text-[#670626]" />;
    case 'crime':
      return <ShieldAlert className="w-4 h-4 text-[#670626]" />;
  }
};

interface CivilianCreateReportPayload extends CreateReportPayload {
  reporterContactNumber?: string;
}

const getInitialStoredContact = (): string => {
  try {
    return localStorage.getItem(CONTACT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
};

export const ReportAccidentPage: React.FC = () => {
  const { session } = useSession();
  const {
    coords,
    isHardwareGeolocated,
    signalQuality,
    error: gpsError,
    resolvedAddress,
    refreshGps,
    refreshLocation
  } = useGpsLocation();
  const { dispatchReportEvent } = useReportEventBus();
  const navigate = useNavigate();

  const autoResolvedStreet = useMemo(
    () => resolvedAddress || resolveStreetAddressSync(coords.latitude, coords.longitude),
    [resolvedAddress, coords.latitude, coords.longitude]
  );

  const [title, setTitle] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [category, setCategory] = useState<string>('VehicularAccident');
  const [severity, setSeverity] = useState<string>('Critical');
  const [locationLabel, setLocationLabel] = useState<string>(() =>
    resolveStreetAddressSync(coords.latitude, coords.longitude)
  );
  const [hasEditedLocation, setHasEditedLocation] = useState<boolean>(false);
  const [reporterContactNumber, setReporterContactNumber] = useState<string>(() =>
    getInitialStoredContact()
  );
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [captureMetadata, setCaptureMetadata] = useState<CameraCaptureMetadata | null>(null);
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [isAnalyzingAi, setIsAnalyzingAi] = useState<boolean>(false);
  const [aiAnalysis, setAiAnalysis] = useState<ExtendedAiAnalysisResponse | null>(null);
  const [aiAnalysisUnavailable, setAiAnalysisUnavailable] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionExpiredError, setSessionExpiredError] = useState<boolean>(false);
  const [isResyncing, setIsResyncing] = useState<boolean>(false);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(false);
  const [submittedReport, setSubmittedReport] = useState<ExtendedReportItem | null>(null);

  const isSubmittedReportActive = Boolean(
    submittedReport?.id &&
      !['responded', 'resolved', 'closed', 'rejected'].includes(
        (submittedReport.status || '').trim().toLowerCase()
      )
  );

  const distressBeacon = useDistressBeacon({
    activeIncidentId: isSubmittedReportActive ? submittedReport?.id ?? null : null,
    intervalMs: 60000,
    enabled: isSubmittedReportActive
  });

  const stepGpsRef = useRef<HTMLDivElement>(null);
  const stepCameraRef = useRef<HTMLDivElement>(null);
  const stepTriageRef = useRef<HTMLDivElement>(null);
  const fileUploadInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!hasEditedLocation && autoResolvedStreet) {
      setLocationLabel(autoResolvedStreet);
    }
  }, [hasEditedLocation, autoResolvedStreet]);

  const scrollToStep = (ref: React.RefObject<HTMLDivElement | null>): void => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const applyAiAnalysisResult = (res: ExtendedAiAnalysisResponse): void => {
    setAiAnalysisUnavailable(null);
    setAiAnalysis(res);
    if (res.isGenuineIncident === true && res.detectedCategory !== 'NonIncident') {
      const matchedCategory = resolveValidCategoryKey(res.detectedCategory);
      if (matchedCategory) {
        setCategory(matchedCategory);
      }
      const matchedSeverity = resolveValidSeverity(res.recommendedSeverity);
      if (matchedSeverity) {
        setSeverity(matchedSeverity);
      }
    }
  };

  const triggerDualAiVisionAnalysis = async (
    nextImageDataUrl: string,
    preserveExistingOnFailure = false,
    captureSourceOverride?: 'LIVE_CAMERA' | 'MANUAL_UPLOAD'
  ): Promise<void> => {
    setIsAnalyzingAi(true);
    setAiAnalysisUnavailable(null);
    const captureSource =
      captureSourceOverride || captureMetadata?.captureSource || 'MANUAL_UPLOAD';
    try {
      const res = (await analyzeIncidentImage({
        imageDataUrl: nextImageDataUrl,
        captureSource,
        titleHint: title.trim() || undefined,
        noteHint: note.trim() || undefined,
        categoryHint: category
      })) as ExtendedAiAnalysisResponse;
      applyAiAnalysisResult(res);
    } catch {
      if (!preserveExistingOnFailure) {
        setAiAnalysis(null);
      }
      setAiAnalysisUnavailable(
        'AI scene analysis service is currently unavailable. Your report will be routed for duty officer triage.'
      );
    } finally {
      setIsAnalyzingAi(false);
    }
  };

  const handleCaptureComplete = (dataUrl: string, meta: CameraCaptureMetadata): void => {
    setError(null);
    const resolvedSource = meta.captureSource || 'LIVE_CAMERA';
    setImageDataUrl(dataUrl);
    setCaptureMetadata({
      ...meta,
      captureSource: resolvedSource
    });
    if (meta.aiPreview) {
      applyAiAnalysisResult(meta.aiPreview);
      setIsAnalyzingAi(false);
      return;
    }
    setAiAnalysis(null);
    void triggerDualAiVisionAnalysis(
      meta.analysisImageDataUrl || dataUrl,
      false,
      resolvedSource
    );
  };

  const handleFileUploadChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawDataUrl) return;

      const img = new Image();
      img.onload = () => {
        const maxW = 1280;
        const maxH = 720;
        const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth), maxH / Math.max(1, img.naturalHeight));
        const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
        const targetH = Math.max(1, Math.round(img.naturalHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        let varianceScore = 0;
        let dynamicThreshold = DEFAULT_CLARITY_THRESHOLD;
        let thresholdReasoning = 'Uploaded Photo · Canvas unavailable';
        let isBlurry = false;
        let compressedDataUrl = rawDataUrl;

        if (ctx) {
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const lap = computeLaplacianVariance(ctx, targetW, targetH);
          const dyn = calculateDynamicClarityThreshold(targetW, targetH, lap.meanLuminance);
          varianceScore = lap.variance;
          dynamicThreshold = dyn.threshold;
          thresholdReasoning = `Uploaded Photo · ${dyn.reasoning}`;
          isBlurry = varianceScore < dynamicThreshold;
          compressedDataUrl = canvas.toDataURL('image/jpeg', 0.90);
        } else if (rawDataUrl.length > 3_500_000) {
          setError('Uploaded photo exceeds size limit and could not be compressed in this browser.');
          return;
        }

        if (compressedDataUrl.length > 3_500_000) {
          setError('Uploaded photo is too large even after compression. Please choose a smaller image.');
          return;
        }

        setAiAnalysis(null);
        setImageDataUrl(compressedDataUrl);
        setCaptureMetadata({
          varianceScore,
          isBlurry,
          requiresManualVerification: isBlurry,
          dynamicThreshold,
          thresholdReasoning,
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracyMeters: coords.accuracy,
          isHardwareGeolocated,
          captureSource: 'MANUAL_UPLOAD',
          analysisImageDataUrl: compressedDataUrl
        });
        void triggerDualAiVisionAnalysis(compressedDataUrl, false, 'MANUAL_UPLOAD');
      };
      img.onerror = () => {
        setError('Unable to decode uploaded image file.');
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleForceResync = (): void => {
    setIsResyncing(true);
    refreshLocation();
    refreshGps();
    setTimeout(() => setIsResyncing(false), RESYNC_ANIMATION_MS);
  };

  const handleContactInput = (val: string) => {
    setReporterContactNumber(val);
    try {
      localStorage.setItem(CONTACT_STORAGE_KEY, val);
    } catch {
      // Storage guard
    }
  };

  const handleOpenConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (isAnalyzingAi) {
      return;
    }
    if (!title.trim()) {
      setError('Incident title is required.');
      scrollToStep(stepTriageRef);
      return;
    }
    setError(null);
    setIsConfirmModalOpen(true);
  };

  const isAutoApproveEligible = Boolean(
    aiAnalysis &&
      aiAnalysis.isGenuineIncident === true &&
      !captureMetadata?.isBlurry &&
      aiAnalysis.detectedCategory !== 'NonIncident' &&
      (typeof aiAnalysis.autoApproveEligible === 'boolean'
        ? aiAnalysis.autoApproveEligible
        : !aiAnalysis.roboflowNeedsReview)
  );

  const handleFinalSubmit = async () => {
    if (isAnalyzingAi) return;
    setIsLoading(true);
    setError(null);
    setSessionExpiredError(false);

    try {
      const trimmedContact = reporterContactNumber.trim();
      const isFallbackGps = !isHardwareGeolocated || coords.isFallback;
      const requiresManualVerification =
        isFallbackGps ||
        Boolean(captureMetadata?.isBlurry) ||
        (aiAnalysis ? !isAutoApproveEligible : Boolean(captureMetadata?.requiresManualVerification));

      const resolvedIconKey = resolveAccuratePointerIconKey({
        category,
        title: title.trim(),
        description: note.trim(),
        pointerIconType: aiAnalysis?.pointerIconType
      });
      const effectiveCategory =
        resolvedIconKey === 'crime' && category === 'VehicularAccident'
          ? 'CrimeOrSecurity'
          : category;

      const payload: CivilianCreateReportPayload = {
        title: title.trim(),
        note: note.trim(),
        category: effectiveCategory,
        severity,
        latitude: coords.latitude,
        longitude: coords.longitude,
        gpsAccuracyMeters: coords.accuracy,
        isHardwareGeolocated: !isFallbackGps,
        isBlurry: captureMetadata?.isBlurry ?? false,
        requiresManualVerification,
        locationLabel: locationLabel.trim() || autoResolvedStreet,
        imageDataUrl: captureMetadata?.analysisImageDataUrl || imageDataUrl || undefined,
        captureSource: captureMetadata?.captureSource || 'MANUAL_UPLOAD',
        reporterContactNumber: trimmedContact || undefined,
        roboflowModelId: aiAnalysis?.roboflowModelId ?? null,
        roboflowPrediction: aiAnalysis?.roboflowPrediction ?? null,
        roboflowConfidence:
          typeof aiAnalysis?.roboflowConfidence === 'number' ? aiAnalysis.roboflowConfidence : null,
        roboflowNeedsReview: aiAnalysis?.roboflowNeedsReview ?? false,
        claudeModelUsed: aiAnalysis?.claudeModelUsed ?? null,
        claudeIncidentCategory: aiAnalysis?.detectedCategory ?? null,
        claudeSituationSummary: aiAnalysis?.situationDescription ?? null,
        claudeVisibleHazards: aiAnalysis?.visibleHazards ?? null,
        claudeUncertaintyNotes: aiAnalysis?.uncertaintyNotes ?? null,
        pointerIconType: resolvedIconKey ?? derivePointerIconFromCategory(effectiveCategory)
      };

      const res = await createReport(payload);
      const rawReport = res.report as ExtendedReportItem;
      const enrichedReport: ExtendedReportItem = {
        ...rawReport,
        roboflowModelId: rawReport.roboflowModelId ?? payload.roboflowModelId,
        roboflowPrediction: rawReport.roboflowPrediction ?? payload.roboflowPrediction,
        roboflowConfidence: rawReport.roboflowConfidence ?? payload.roboflowConfidence,
        roboflowNeedsReview: rawReport.roboflowNeedsReview ?? payload.roboflowNeedsReview,
        claudeModelUsed: rawReport.claudeModelUsed ?? payload.claudeModelUsed,
        claudeIncidentCategory: rawReport.claudeIncidentCategory ?? payload.claudeIncidentCategory,
        claudeSituationSummary: rawReport.claudeSituationSummary ?? payload.claudeSituationSummary,
        claudeVisibleHazards: rawReport.claudeVisibleHazards ?? payload.claudeVisibleHazards,
        claudeUncertaintyNotes: rawReport.claudeUncertaintyNotes ?? payload.claudeUncertaintyNotes,
        pointerIconType: rawReport.pointerIconType ?? payload.pointerIconType
      };
      dispatchReportEvent(enrichedReport);

      try {
        const existing = JSON.parse(localStorage.getItem('resqtrack_submitted_report_ids') || '[]') as string[];
        if (!existing.includes(enrichedReport.id)) {
          existing.unshift(enrichedReport.id);
        }
        localStorage.setItem('resqtrack_submitted_report_ids', JSON.stringify(existing));
        localStorage.setItem('resqtrack_active_distress_incident_id', enrichedReport.id);
        if (enrichedReport.reporterId) {
          localStorage.setItem('resqtrack_reporter_id', enrichedReport.reporterId);
        }
        if (aiAnalysis) {
          const cachedRaw = localStorage.getItem(AI_VISION_CACHE_KEY);
          const cachedMap = cachedRaw ? (JSON.parse(cachedRaw) as Record<string, Partial<ExtendedReportItem>>) : {};
          const aiEntry: Partial<ExtendedReportItem> = {
            roboflowModelId: enrichedReport.roboflowModelId,
            roboflowPrediction: enrichedReport.roboflowPrediction,
            roboflowConfidence: enrichedReport.roboflowConfidence,
            roboflowNeedsReview: enrichedReport.roboflowNeedsReview,
            claudeModelUsed: enrichedReport.claudeModelUsed,
            claudeIncidentCategory: enrichedReport.claudeIncidentCategory,
            claudeSituationSummary: enrichedReport.claudeSituationSummary,
            claudeVisibleHazards: enrichedReport.claudeVisibleHazards,
            claudeUncertaintyNotes: enrichedReport.claudeUncertaintyNotes,
            pointerIconType: enrichedReport.pointerIconType
          };
          cachedMap[enrichedReport.id] = aiEntry;
          if (enrichedReport.referenceCode) {
            cachedMap[enrichedReport.referenceCode] = aiEntry;
          }
          localStorage.setItem(AI_VISION_CACHE_KEY, JSON.stringify(cachedMap));
        }
      } catch {
        // Storage access safeguard
      }

      setIsConfirmModalOpen(false);
      setSubmittedReport(enrichedReport);
    } catch (err: unknown) {
      const isUnauthorized =
        (err instanceof ApiError && err.status === 401) ||
        (err instanceof Error &&
          (err.message.toLowerCase().includes('401') ||
            err.message.toLowerCase().includes('unauthorized') ||
            err.message.toLowerCase().includes('session expired')));
      if (isUnauthorized) {
        setSessionExpiredError(true);
        setError('Your session has expired (401 Unauthorized). Please sign in again to submit your report.');
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to submit report.';
        setError(msg);
      }
      setIsConfirmModalOpen(false);
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetForNewReport = (): void => {
    setSubmittedReport(null);
    setTitle('');
    setNote('');
    setHasEditedLocation(false);
    setLocationLabel(autoResolvedStreet);
    setImageDataUrl(null);
    setCaptureMetadata(null);
    setAiAnalysis(null);
    setAiAnalysisUnavailable(null);
    setIsAnalyzingAi(false);
    setError(null);
  };

  const getCategoryRoutingTag = (catKey: string): { agencies: string[]; desc: string } => {
    switch (catKey) {
      case 'MedicalEmergency':
        return { agencies: ['RHU (Paramedics)'], desc: 'Medical routing' };
      case 'StructuralFire':
        return { agencies: ['BFP (Fire)', 'RHU (Triage)'], desc: 'Fire & triage routing' };
      case 'CrimeOrSecurity':
        return { agencies: ['PNP (Patrol)'], desc: 'Police patrol routing' };
      case 'VehicularAccident':
      default:
        return { agencies: ['RHU (Medics)', 'PNP (Traffic)'], desc: 'Trauma & traffic routing' };
    }
  };

  const resolvedRoutingIcon = resolveAccuratePointerIconKey({
    category,
    title: title.trim(),
    description: note.trim(),
    pointerIconType: aiAnalysis?.pointerIconType
  });
  const effectiveRoutingCategory =
    resolvedRoutingIcon === 'crime' && category === 'VehicularAccident'
      ? 'CrimeOrSecurity'
      : category;
  const routingInfo = getCategoryRoutingTag(effectiveRoutingCategory);

  if (submittedReport) {
    const isReceiptVerified =
      submittedReport.status === 'Verified' || Boolean(submittedReport.aiAutoApproved);
    const receiptStatusLabel = isReceiptVerified
      ? 'AI Auto-Approved (Verified)'
      : submittedReport.aiVerificationStatus || 'Awaiting Triage (AI Verification & Approval)';

    return (
      <div className="flex flex-col gap-6 w-full pb-12">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#F7F1EA]/20 pb-4">
          <div>
            <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#E9D9D0]">
              Submission Receipt
            </span>
            <h1 className="text-2xl md:text-3xl font-black text-[#F7F1EA] tracking-tight mt-0.5">
              Reports Incident Logged
            </h1>
          </div>
          <CivilianButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigate('/civilian/dashboard')}
            icon={<ArrowLeft className="w-4 h-4" />}
          >
            Dashboard
          </CivilianButton>
        </div>

        <div className="clay-surface p-6 sm:p-8 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/20 shadow-[0_18px_42px_rgba(74,4,26,0.28)] flex flex-col gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#670626]/15 pb-4">
            <div className="flex items-center gap-3">
              <div
                className={`w-11 h-11 rounded-xl border flex items-center justify-center flex-shrink-0 ${
                  isReceiptVerified
                    ? 'bg-emerald-100 border-emerald-400 text-emerald-800'
                    : 'bg-[#E9D9D0] border-[#670626]/20 text-[#670626]'
                }`}
              >
                {isReceiptVerified ? (
                  <CheckCircle2 className="w-6 h-6" />
                ) : (
                  <Clock className="w-6 h-6" />
                )}
              </div>
              <div>
                <span className="text-xs font-mono font-bold uppercase text-[#A83B4D] block">
                  Reference #{submittedReport.referenceCode}
                </span>
                <h2 className="text-xl font-black text-[#670626]">
                  {submittedReport.title}
                </h2>
              </div>
            </div>

            <span
              className={`px-4 py-1.5 rounded-full border text-xs font-mono font-bold uppercase self-start sm:self-auto ${
                isReceiptVerified
                  ? 'bg-emerald-100 text-emerald-900 border-emerald-400'
                  : 'bg-[#E9D9D0] text-[#670626] border-[#A83B4D]/50'
              }`}
            >
              {receiptStatusLabel}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2.5 text-sm font-mono">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#A83B4D]">Status</span>
              <span className={isReceiptVerified ? 'text-emerald-800 font-black' : 'text-[#670626] font-black'}>
                {receiptStatusLabel}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#A83B4D]">Street Address</span>
              <span className="text-[#670626] font-bold text-right">
                {submittedReport.locationLabel || autoResolvedStreet}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#A83B4D]">Coordinates</span>
              <span className="text-[#670626] font-bold">
                {Number(submittedReport.latitude).toFixed(5)}° N,{' '}
                {Number(submittedReport.longitude).toFixed(5)}° E
              </span>
            </div>
            {reporterContactNumber.trim() && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#A83B4D]">Contact</span>
                <span className="text-[#670626] font-bold">
                  {reporterContactNumber.trim()}
                </span>
              </div>
            )}
            {distressBeacon.isBeaconsActive && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#A83B4D]">1-BPM GPS Beacon</span>
                <span className="text-rose-800 font-bold inline-flex items-center gap-1.5">
                  <Radio className="w-3.5 h-3.5 animate-pulse" />
                  <span>
                    Active (Ping #{distressBeacon.beaconCount} / 60s cadence)
                  </span>
                </span>
              </div>
            )}
          </div>

          <p className={`text-sm leading-relaxed font-medium ${isReceiptVerified ? 'text-emerald-900' : 'text-[#A83B4D]'}`}>
            {isReceiptVerified
              ? 'AI verified this incident scene. Dispatched to active responders.'
              : 'Logged in the Katipunan dispatch queue for duty officer verification.'}
          </p>

          <div className="flex flex-col sm:flex-row items-center gap-3 pt-2">
            <CivilianButton
              type="button"
              variant="primary"
              size="lg"
              onClick={() => navigate('/civilian/my-reports')}
              icon={<ArrowRight className="w-4 h-4" />}
              iconPosition="right"
              className="w-full sm:flex-1"
            >
              Track in My Reports
            </CivilianButton>
            <CivilianButton
              type="button"
              variant="outline"
              size="lg"
              onClick={handleResetForNewReport}
              className="w-full sm:w-auto"
            >
              Submit Another Report
            </CivilianButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 w-full pb-12">
      {/* 1. Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#F7F1EA]/20 pb-4">
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#E9D9D0]">
            Katipunan Incident Filing
          </span>
          <h1 className="text-2xl md:text-3xl font-black text-[#F7F1EA] tracking-tight mt-0.5">
            Reports Incident
          </h1>
          <p className="text-sm text-[#E9D9D0] mt-1">
            Direct to LDRRMO, RHU, BFP, and PNP.
          </p>
        </div>

        <CivilianButton
          type="button"
          variant="outline"
          size="sm"
          onClick={() => navigate('/civilian/dashboard')}
          icon={<ArrowLeft className="w-4 h-4" />}
          className="self-start sm:self-auto"
        >
          Back
        </CivilianButton>
      </div>

      {/* 2. Stepped Progress Track */}
      <div className="clay-surface grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 text-sm font-mono shadow-[0_12px_28px_rgba(74,4,26,0.22)]">
        <button
          type="button"
          onClick={() => scrollToStep(stepGpsRef)}
          className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-left hover:border-[#670626] transition-colors cursor-pointer"
        >
          <span className="w-6 h-6 rounded-full bg-[#670626] text-[#F7F1EA] flex items-center justify-center font-bold text-xs flex-shrink-0">
            1
          </span>
          <span className="text-[#670626] text-sm font-bold truncate">1. GPS Location</span>
        </button>

        <button
          type="button"
          onClick={() => scrollToStep(stepCameraRef)}
          className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
            imageDataUrl
              ? 'bg-[#E9D9D0] border-[#670626]/35'
              : 'bg-[#E9D9D0] border-[#A83B4D]/50 hover:border-[#670626]'
          }`}
        >
          <span
            className={`w-6 h-6 rounded-full flex items-center justify-center font-bold text-xs flex-shrink-0 ${
              imageDataUrl ? 'bg-[#670626] text-[#F7F1EA]' : 'bg-[#A83B4D] text-[#F7F1EA]'
            }`}
          >
            {imageDataUrl ? <CheckCircle2 className="w-4 h-4" /> : '2'}
          </span>
          <span className="text-[#670626] text-sm font-bold truncate">2. Scene Photo</span>
        </button>

        <button
          type="button"
          onClick={() => scrollToStep(stepTriageRef)}
          className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-left hover:border-[#670626] transition-colors cursor-pointer"
        >
          <span className="w-6 h-6 rounded-full bg-[#670626] text-[#F7F1EA] flex items-center justify-center font-bold text-xs flex-shrink-0">
            3
          </span>
          <span className="text-[#670626] text-sm font-bold truncate">3. Details</span>
        </button>
      </div>

      {/* 3. Auth Session & Error Callouts */}
      {(!session || sessionExpiredError) && (
        <div className="clay-surface p-4 rounded-xl bg-amber-50 border-2 border-amber-400 text-sm text-amber-950 font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0" />
            <span>
              {sessionExpiredError
                ? 'Session expired (401 Unauthorized). Please sign in again before submitting your report.'
                : 'No active civilian session detected. You may need to sign in before submitting a report.'}
            </span>
          </div>
          <CivilianButton
            type="button"
            variant="primary"
            size="sm"
            onClick={() => navigate('/login')}
            className="whitespace-nowrap self-start sm:self-auto"
          >
            Sign In Again
          </CivilianButton>
        </div>
      )}

      {error && (
        <div className="clay-surface p-4 rounded-xl bg-[#F7F1EA] border-2 border-[#670626] text-sm text-[#670626] font-bold flex items-center gap-3 shadow-lg">
          <AlertTriangle className="w-5 h-5 text-[#670626] flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 4. Form Container */}
      <form onSubmit={handleOpenConfirm} className="flex flex-col gap-6">
        {/* STEP 1: GPS LOCATION */}
        <div
          ref={stepGpsRef}
          className="clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 flex flex-col gap-4 shadow-[0_14px_34px_rgba(74,4,26,0.22)]"
        >
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-3">
            <div className="flex items-center gap-2.5">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  isHardwareGeolocated ? 'bg-emerald-600 animate-pulse' : 'bg-[#A83B4D]'
                }`}
              />
              <h2 className="text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                1. GPS Location
              </h2>
            </div>
            <button
              type="button"
              onClick={handleForceResync}
              className="text-xs font-mono font-bold text-[#670626] hover:text-[#4A041A] flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 hover:border-[#670626] transition-colors cursor-pointer"
              title="Resync GPS"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isResyncing ? 'animate-spin' : ''}`} />
              <span>{isResyncing ? 'Resyncing...' : 'Resync'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
            <div className="flex flex-col">
              <span className="text-xs font-mono uppercase font-bold text-[#A83B4D]">
                Coordinates
              </span>
              <span className="text-base sm:text-lg font-mono font-black text-[#670626] mt-1">
                {coords.latitude.toFixed(6)}° N, {coords.longitude.toFixed(6)}° E
              </span>
              <span className="text-xs font-sans font-semibold text-[#670626]/90 mt-1 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                <span>{autoResolvedStreet}</span>
              </span>
            </div>

            <div className="flex flex-col sm:items-end justify-center">
              <span className="text-xs font-mono uppercase font-bold text-[#A83B4D]">
                Accuracy
              </span>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-sm font-mono text-[#670626]">
                  ±<strong>{Math.round(coords.accuracy)}</strong> m
                </span>
                <span className="px-2.5 py-0.5 rounded-lg text-xs font-mono font-bold uppercase bg-[#F7F1EA] text-[#670626] border border-[#670626]/25">
                  {signalQuality}
                </span>
              </div>
            </div>
          </div>

          {(gpsError || (!isHardwareGeolocated && coords.isFallback)) && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-mono flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0 mt-0.5" />
              <span>
                {gpsError ||
                  'Hardware GPS unavailable on this connection. Municipal Katipunan fallback coordinates are active; your report can still be submitted and will be flagged for manual verification.'}
              </span>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-bold text-[#670626]">
                Street Address / Landmark
              </label>
              {hasEditedLocation && (
                <button
                  type="button"
                  onClick={() => {
                    setHasEditedLocation(false);
                    setLocationLabel(autoResolvedStreet);
                  }}
                  className="text-xs font-mono font-bold text-[#A83B4D] hover:text-[#670626] underline cursor-pointer"
                >
                  Use GPS Street Address
                </button>
              )}
            </div>
            <input
              type="text"
              value={locationLabel}
              maxLength={255}
              onChange={(e) => {
                setHasEditedLocation(true);
                setLocationLabel(e.target.value);
              }}
              placeholder="e.g. National Highway, Brgy. Dos, Katipunan, ZN"
              className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626]"
            />
          </div>
        </div>

        {/* STEP 2: LIVE PHOTO OR IMAGE UPLOAD + DUAL-AI VISION ANALYSIS */}
        <div
          ref={stepCameraRef}
          className="clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 flex flex-col gap-4 shadow-[0_14px_34px_rgba(74,4,26,0.22)]"
        >
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#670626] animate-pulse" />
              <h2 className="text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                2. Scene Photo
              </h2>
            </div>
            <span className="text-xs font-mono font-bold text-[#A83B4D] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#670626] flex-shrink-0" />
              <span>Roboflow CV + Claude Haiku 4.5</span>
            </span>
          </div>

          <input
            ref={fileUploadInputRef}
            id="incident-image-upload-input"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleFileUploadChange}
            className="hidden"
          />

          <div className="flex flex-col sm:flex-row items-center gap-5 p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
            {imageDataUrl ? (
              <div className="relative w-full sm:w-64 h-44 rounded-xl overflow-hidden border-2 border-[#670626] shadow-md flex-shrink-0">
                <img
                  src={imageDataUrl}
                  alt="Captured emergency scene"
                  className="w-full h-full object-cover"
                />

                <div className="absolute top-0 inset-x-0 bg-[#2B010E]/85 px-2.5 py-1 text-xs font-mono text-[#F7F1EA] flex items-center justify-between">
                  <span>
                    {coords.latitude.toFixed(4)}°, {coords.longitude.toFixed(4)}°
                  </span>
                  <span>±{Math.round(coords.accuracy)}m</span>
                </div>

                {isAnalyzingAi && (
                  <div className="absolute inset-0 bg-[#2B010E]/60 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 text-[#F7F1EA] px-3 text-center">
                    <RefreshCw className="w-5 h-5 animate-spin" />
                    <span className="text-xs font-mono font-black uppercase">AI Analyzing...</span>
                  </div>
                )}

                {captureMetadata?.isBlurry ? (
                  <div className="absolute bottom-1 left-1 right-1 px-2.5 py-1 bg-[#670626] text-[#F7F1EA] text-xs font-mono font-bold rounded flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>BLUR: {captureMetadata.varianceScore.toFixed(1)}</span>
                  </div>
                ) : (
                  <div className="absolute bottom-1 left-1 right-1 px-2.5 py-1 bg-[#2B010E]/90 text-[#F7F1EA] text-xs font-mono font-bold rounded flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>
                      {captureMetadata
                        ? `CLARITY: ${captureMetadata.varianceScore.toFixed(1)}`
                        : 'CLARITY OK'}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="relative w-full sm:w-64 h-44 rounded-xl bg-[#F7F1EA] border-2 border-dashed border-[#670626]/30 flex flex-col items-center justify-center p-4 text-center flex-shrink-0">
                <div className="w-12 h-12 rounded-full border border-[#670626]/35 flex items-center justify-center mb-2">
                  <Camera className="w-5 h-5 text-[#670626]" />
                </div>
                <span className="text-sm font-mono font-bold text-[#670626]">Camera or Photo Ready</span>
              </div>
            )}

            <div className="flex flex-col gap-3 w-full">
              {!imageDataUrl ? (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <CivilianButton
                    type="button"
                    variant="danger"
                    size="lg"
                    onClick={() => {
                      if (!isHardwareGeolocated && coords.isFallback) {
                        refreshLocation();
                      }
                      setIsCameraOpen(true);
                    }}
                    icon={<Camera className="w-5 h-5" />}
                    className="w-full sm:w-auto min-h-[50px] uppercase tracking-wider"
                  >
                    OPEN LIVE CAMERA
                  </CivilianButton>

                  <CivilianButton
                    type="button"
                    variant="outline"
                    size="lg"
                    onClick={() => fileUploadInputRef.current?.click()}
                    icon={<Upload className="w-5 h-5" />}
                    className="w-full sm:w-auto min-h-[50px] uppercase tracking-wider"
                  >
                    UPLOAD INCIDENT PHOTO
                  </CivilianButton>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-mono font-bold text-[#670626] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Photo Attached</span>
                    </span>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setIsCameraOpen(true)}
                        className="text-sm font-mono text-[#670626] hover:text-[#4A041A] underline font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>OPEN LIVE CAMERA</span>
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => fileUploadInputRef.current?.click()}
                        className="text-sm font-mono text-[#670626] hover:text-[#4A041A] underline font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>UPLOAD INCIDENT PHOTO</span>
                        <Upload className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <p className="text-sm text-[#A83B4D] leading-relaxed font-medium">
                    {captureMetadata?.isBlurry
                      ? `Low clarity (${captureMetadata.varianceScore.toFixed(1)}) — flagged for duty officer triage.`
                      : captureMetadata
                      ? `Clarity verified (${captureMetadata.varianceScore.toFixed(1)}).`
                      : 'Clarity check ready.'}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* High-Visibility AI Processing & Auto-Approve Evaluation Banner */}
          {isAnalyzingAi && (
            <div
              id="incident-ai-analyzing-banner"
              className="p-4 rounded-xl bg-[#670626] border border-[#2B010E] text-[#F7F1EA] font-mono flex flex-col gap-2.5 shadow-lg"
            >
              <div className="flex items-center gap-3">
                <RefreshCw className="w-5 h-5 text-[#F7F1EA] animate-spin flex-shrink-0" />
                <div className="flex flex-col">
                  <span className="text-sm font-black uppercase tracking-wide">
                    AI Processing &amp; Auto-Approve Evaluation...
                  </span>
                  <span className="text-xs text-[#E9D9D0]">
                    Checking Scene Clarity -&gt; Running Roboflow &amp; Claude Haiku 4.5 Verification...
                  </span>
                </div>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#F7F1EA]/25 overflow-hidden">
                <div className="h-full w-2/3 bg-[#F7F1EA] rounded-full animate-pulse" />
              </div>
            </div>
          )}

          {/* AI Service Unavailable Notice */}
          {aiAnalysisUnavailable && !isAnalyzingAi && !aiAnalysis && (
            <div
              id="incident-ai-unavailable-banner"
              className="p-4 rounded-xl bg-[#E9D9D0] border border-[#A83B4D]/45 text-[#670626] font-mono text-xs flex items-center gap-3"
              role="status"
            >
              <AlertTriangle className="w-4 h-4 text-[#A83B4D] flex-shrink-0" />
              <span>{aiAnalysisUnavailable}</span>
            </div>
          )}

          {/* Dual-AI Incident Vision Card */}
          {aiAnalysis && !isAnalyzingAi && (
            <div
              id="incident-ai-vision-card"
              className="p-4 sm:p-5 rounded-2xl bg-[#F7F1EA] border-2 border-[#670626]/25 shadow-[0_10px_26px_rgba(74,4,26,0.16)] flex flex-col gap-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#670626]/15 pb-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#670626]" />
                  <h3 className="text-xs sm:text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                    AI Scene Analysis
                  </h3>
                </div>
                <span
                  className={`px-3 py-1 rounded-full font-mono text-xs font-bold border ${
                    aiAnalysis.isGenuineIncident === false || aiAnalysis.detectedCategory === 'NonIncident'
                      ? 'bg-[#FFF5D6] border-[#B45309]/50 text-[#7C2D12]'
                      : isAutoApproveEligible
                      ? 'bg-emerald-100 border-emerald-400 text-emerald-900'
                      : 'bg-[#E9D9D0] border-[#A83B4D]/50 text-[#670626]'
                  }`}
                >
                  {aiAnalysis.isGenuineIncident === false || aiAnalysis.detectedCategory === 'NonIncident'
                    ? 'Non-incident detected — flagged for duty officer triage'
                    : isAutoApproveEligible
                    ? 'AI Verified — AI Auto-Approved Eligible'
                    : 'Incident detected — queued for duty officer verification'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs font-mono">
                {/* Roboflow CV Badge */}
                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D] font-bold uppercase">Roboflow CV</span>
                    <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold">
                      {aiAnalysis.roboflowAuthTransport?.startsWith('LOCAL_FALLBACK') ||
                      aiAnalysis.roboflowAuthTransport === 'OFFLINE_FALLBACK'
                        ? 'Local Fallback'
                        : `${Math.round((aiAnalysis.roboflowConfidence ?? 0) * 100)}%`}
                    </span>
                  </div>
                  <div className="text-[#670626] font-bold break-all">
                    {aiAnalysis.roboflowModelId || 'Unavailable'}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D]">Prediction:</span>
                    <span className="text-[#670626] font-black uppercase">
                      {aiAnalysis.roboflowPrediction || 'AI Reviewing'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D]">Status:</span>
                    <span className="text-[#670626] font-bold">
                      {aiAnalysis.roboflowNeedsReview ? 'Duty Officer Triage' : 'Scene Match'}
                    </span>
                  </div>
                </div>

                {/* Claude Haiku 4.5 Vision Analysis */}
                <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D] font-bold uppercase">Claude Haiku 4.5</span>
                    <span className="px-2 py-0.5 rounded bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold">
                      {aiAnalysis.claudeRanOnline === false
                        ? 'Local Fallback'
                        : aiAnalysis.claudeModelUsed || 'Unavailable'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D]">Category:</span>
                    <span className="text-[#670626] font-black">
                      {ACTIVE_CATEGORY_LABELS[aiAnalysis.detectedCategory] || aiAnalysis.detectedCategory}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D]">Map Icon:</span>
                    {(() => {
                      const aiIconKey = resolveAccuratePointerIconKey({
                        category: aiAnalysis.detectedCategory,
                        title: title.trim(),
                        description: aiAnalysis.situationDescription,
                        pointerIconType: aiAnalysis.pointerIconType
                      });
                      return (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-[#F7F1EA] border border-[#670626]/25 text-[#670626] font-bold uppercase">
                          {renderPointerTypeIcon(aiIconKey)}
                          <span>{aiIconKey}</span>
                        </span>
                      );
                    })()}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D]">Unit:</span>
                    <span className="text-[#670626] font-bold">
                      {aiAnalysis.recommendedAgencyUnit || routingInfo.agencies.join(', ')}
                    </span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Situation
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis.situationDescription}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Hazards
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis.visibleHazards}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  <span className="font-mono font-bold uppercase text-[#A83B4D] block mb-1">
                    Notes
                  </span>
                  <p className="text-[#670626] font-medium leading-relaxed">
                    {aiAnalysis.uncertaintyNotes}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* STEP 3: DETAILS */}
        <div
          ref={stepTriageRef}
          className="clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 flex flex-col gap-4 shadow-[0_14px_34px_rgba(74,4,26,0.22)]"
        >
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#A83B4D]" />
              <h2 className="text-sm font-mono font-black uppercase tracking-wider text-[#670626]">
                3. Details
              </h2>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-bold text-[#670626]">
              Title <span className="text-[#A83B4D]">*</span>
            </label>
            <input
              type="text"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Motorcycle collision along National Hwy"
              required
              className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-base text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626]"
            />
          </div>

          {/* Active 4-Category Selection Cards */}
          <div className="flex flex-col gap-2">
            <span className="text-sm font-bold text-[#670626]">Incident Category</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {ACTIVE_CATEGORY_OPTIONS.map((opt) => {
                const isSelected = category === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setCategory(opt.key)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-2.5 ${
                      isSelected
                        ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] shadow-md'
                        : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:border-[#670626]'
                    }`}
                  >
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                        isSelected ? 'bg-[#F7F1EA]' : 'bg-[#F7F1EA] border border-[#670626]/20'
                      }`}
                    >
                      {renderPointerTypeIcon(opt.iconType)}
                    </div>
                    <div className="min-w-0">
                      <span className="text-xs font-black block leading-tight">{opt.label}</span>
                      <span
                        className={`text-[11px] font-mono block mt-0.5 truncate ${
                          isSelected ? 'text-[#E9D9D0]' : 'text-[#A83B4D]'
                        }`}
                      >
                        {opt.agencies}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-bold text-[#670626]">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] font-bold focus:outline-none focus:border-[#670626]"
              >
                {ACTIVE_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <div className="mt-1 p-2.5 rounded-lg bg-[#E9D9D0] border border-[#670626]/15 text-xs font-mono">
                <span className="text-[#A83B4D]">Routes to: </span>
                <span className="text-[#670626] font-bold">{routingInfo.agencies.join(', ')}</span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-bold text-[#670626]">Severity</label>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value)}
                className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] font-bold focus:outline-none focus:border-[#670626]"
              >
                <option value="Critical">Critical — Immediate</option>
                <option value="High">High — Injuries / Hazard</option>
                <option value="Medium">Medium — Assistance</option>
                <option value="Low">Low — Minor</option>
              </select>
            </div>
          </div>

          {/* Personal Contact Number Text Input (Strictly text only, ZERO tel: links) */}
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-bold text-[#670626]">
              Contact Number{' '}
              <span className="text-[#A83B4D] font-normal">(Optional — text reference only)</span>
            </label>
            <input
              type="text"
              value={reporterContactNumber}
              maxLength={40}
              onChange={(e) => handleContactInput(e.target.value)}
              placeholder="e.g. 0917 123 4567"
              className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm font-mono text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626]"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-bold text-[#670626]">
              Notes <span className="text-[#A83B4D] font-normal">(Optional)</span>
            </label>
            <textarea
              value={note}
              maxLength={2000}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              placeholder="Injuries, hazards, or traffic details..."
              className="px-4 py-3 bg-[#E9D9D0] border border-[#670626]/20 rounded-xl text-sm text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626] leading-relaxed"
            />
          </div>
        </div>

        {/* Submit Review Button */}
        <div className="flex flex-col gap-2">
          <CivilianButton
            type="submit"
            variant="danger"
            size="lg"
            isLoading={isLoading}
            disabled={isLoading || isAnalyzingAi}
            className="w-full !py-4 font-black uppercase tracking-wider text-base rounded-xl"
            icon={<Zap className="w-5 h-5" />}
          >
            {isLoading
              ? 'AI Verifying & Submitting Report...'
              : isAnalyzingAi
              ? 'AI Analyzing Photo...'
              : 'Submit Reports Incident'}
          </CivilianButton>
        </div>
      </form>

      {/* Pre-submission Confirmation Modal */}
      <CivilianModalCard
        isOpen={isConfirmModalOpen}
        onClose={() => setIsConfirmModalOpen(false)}
        title="Confirm Reports Incident"
        size="md"
      >
        {(() => {
          const hasHardwareGpsLock = isHardwareGeolocated && !coords.isFallback;
          const isConfirmAutoApproveReady = isAutoApproveEligible && hasHardwareGpsLock;

          return (
            <div className="flex flex-col gap-4 text-[#670626]">
              {!hasHardwareGpsLock && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-mono flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0 mt-0.5" />
                  <span>
                    Hardware GPS lock is unavailable (fallback coordinates active). Even with AI scene verification, this report will require manual duty officer triage instead of auto-dispatch.
                  </span>
                </div>
              )}

              <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-3 text-sm font-mono">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Title</span>
                  <span className="text-[#670626] font-bold truncate max-w-[240px]">{title}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Verification</span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full border font-bold text-xs ${
                      isConfirmAutoApproveReady
                        ? 'bg-emerald-100 border-emerald-400 text-emerald-900'
                        : isAutoApproveEligible && !hasHardwareGpsLock
                        ? 'bg-amber-100 border-amber-400 text-amber-900'
                        : 'bg-[#F7F1EA] border-[#A83B4D]/45 text-[#670626]'
                    }`}
                  >
                    {isConfirmAutoApproveReady
                      ? 'AI Auto-Approved Eligible'
                      : isAutoApproveEligible && !hasHardwareGpsLock
                      ? 'Awaiting Triage (No Hardware GPS)'
                      : 'Awaiting Triage'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Routing</span>
                  <span className="text-[#670626] font-bold">{routingInfo.agencies.join(', ')}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Severity</span>
                  <span className="text-[#670626] font-black uppercase">{severity}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Address</span>
                  <span className="text-[#670626] font-bold text-right truncate max-w-[240px]">
                    {locationLabel.trim() || autoResolvedStreet}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Location</span>
                  <span className="text-[#670626] font-bold">
                    {coords.latitude.toFixed(5)}° N, {coords.longitude.toFixed(5)}° E (±
                    {Math.round(coords.accuracy)}m)
                  </span>
                </div>
                {reporterContactNumber.trim() && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#A83B4D]">Contact</span>
                    <span className="text-[#670626] font-bold">{reporterContactNumber.trim()}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#A83B4D]">Photo</span>
                  <span className="text-[#670626] font-bold flex items-center gap-1.5">
                    {imageDataUrl ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          Attached ({captureMetadata?.captureSource === 'LIVE_CAMERA' ? 'Live Camera' : 'Manual Upload'})
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-4 h-4 text-[#A83B4D]" />
                        <span>None</span>
                      </>
                    )}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <CivilianButton
                  variant="danger"
                  size="lg"
                  isLoading={isLoading}
                  disabled={isLoading || isAnalyzingAi}
                  onClick={handleFinalSubmit}
                  className="flex-1 !py-3.5 font-black uppercase tracking-wider text-sm"
                >
                  {isLoading ? 'AI Verifying & Submitting Report...' : 'Submit Report'}
                </CivilianButton>
                <CivilianButton
                  variant="outline"
                  size="md"
                  onClick={() => setIsConfirmModalOpen(false)}
                >
                  Cancel
                </CivilianButton>
              </div>
            </div>
          );
        })()}
      </CivilianModalCard>

      {/* Incident Camera Capture Modal */}
      <CameraCaptureModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCapture={handleCaptureComplete}
        title="Reports Incident Camera"
        categoryHint={category}
        titleHint={title}
        noteHint={note}
      />
    </div>
  );
};

export default ReportAccidentPage;
