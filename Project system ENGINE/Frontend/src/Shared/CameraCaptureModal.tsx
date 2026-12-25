// [Layer: Shared]
// Responsibility: WebRTC live camera modal with anti-spoofing single-snap, zero-retake enforcement,
// clean un-watermarked AI analysis frame capture, slim translucent telemetry badge, Laplacian clarity check,
// and real-time Claude Haiku 4.5 incident pre-verification with responder dispatch selection.
// Universal lambda expressions (=>). ZERO 'any', ZERO emojis.

import React, { FC, useState, useRef, useEffect, useCallback } from 'react';
import {
  Camera,
  AlertTriangle,
  CheckCircle2,
  Check,
  RefreshCw,
  Sparkles,
  Users,
  Cpu,
  User,
  Maximize2,
  Minimize2,
  MapPin,
  Compass
} from 'lucide-react';
import { DefaultFloatingModalCard } from './DefaultFloatingModalCard';
import { Button } from './Button';
import { useGpsLocation } from '../Hooks/useGpsLocation';
import {
  analyzeIncidentImage,
  CameraFovMode,
  IncidentImageAiAnalysisResponse
} from '@/Endpoints/reportsApi';
import { getDutyRoster, DutyUnit } from '@/Endpoints/responderOpsApi';
import {
  AGENCY_BRAND_COLORS,
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses
} from '@/Shared/radarPointerCategories';
import {
  computeLaplacianVariance,
  calculateDynamicClarityThreshold,
  DEFAULT_CLARITY_THRESHOLD,
  CANVAS_WIDTH,
  CANVAS_HEIGHT
} from '@/Libs/Vision/cameraClarityHelper';
import { extractLeadingPlusCode, formatLocationPlusCode } from '@/Libs/Map/plusCode';
import { isWithinKatipunanBounds } from '@/Libs/Map/mapAccuracy';

export type CanonicalResponderAgency = 'RHU' | 'FIRE' | 'PNP';

const RESPONDER_AGENCY_OPTIONS: ReadonlyArray<{
  code: CanonicalResponderAgency;
  label: string;
}> = [
  { code: 'RHU', label: 'RHU (Medics)' },
  { code: 'FIRE', label: 'FIRE (BFP)' },
  { code: 'PNP', label: 'PNP (Police)' }
];

const normalizeCanonicalResponderAgencies = (
  raw?: ReadonlyArray<string> | null
): CanonicalResponderAgency[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<CanonicalResponderAgency>();
  const normalized: CanonicalResponderAgency[] = [];
  for (const item of raw) {
    const upper = (item || '').trim().toUpperCase();
    if (!upper || upper.includes('LDRRMO')) continue;
    let mapped: CanonicalResponderAgency | null = null;
    if (upper === 'RHU' || upper === 'MEDIC' || upper === 'MEDICS' || upper === 'PARAMEDICS') {
      mapped = 'RHU';
    } else if (upper === 'FIRE' || upper === 'BFP') {
      mapped = 'FIRE';
    } else if (upper === 'PNP' || upper === 'POLICE') {
      mapped = 'PNP';
    }
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      normalized.push(mapped);
    }
  }
  return normalized;
};

export type CameraCaptureAiPreview = IncidentImageAiAnalysisResponse & {
  autoApproveEligible?: boolean;
  aiVerificationStatus?: string | null;
};

export interface CameraCaptureMetadata {
  isBlurry: boolean;
  requiresManualVerification: boolean;
  varianceScore: number;
  dynamicThreshold: number;
  thresholdReasoning: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  isHardwareGeolocated: boolean;
  captureSource?: 'LIVE_CAMERA' | 'MANUAL_UPLOAD';
  cameraFovMode?: CameraFovMode;
  analysisImageDataUrl?: string;
  aiPreview?: CameraCaptureAiPreview;
  responderSelectionMode?: 'AI_AUTO' | 'MANUAL';
  selectedResponderAgencies?: string[];
  selectedResponderUnitIds?: string[];
}

export interface CameraCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCapture: (dataUrl: string, metadata: CameraCaptureMetadata) => void;
  title?: string;
  instructionText?: string;
  categoryHint?: string;
  titleHint?: string;
  noteHint?: string;
  externalCoords?: {
    latitude: number;
    longitude: number;
    accuracy: number;
    isFallback: boolean;
  };
  locationLabel?: string;
  plusCode?: string;
  gpsAccuracyMeters?: number | null;
}

export const CameraCaptureModal: FC<CameraCaptureModalProps> = ({
  isOpen,
  onClose,
  onCapture,
  title = 'Reports Incident Camera',
  instructionText = 'Take a live scene photo for AI verification.',
  categoryHint,
  titleHint,
  noteHint,
  externalCoords,
  locationLabel,
  plusCode,
  gpsAccuracyMeters
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const isMountedOpenRef = useRef<boolean>(false);
  const hasAttemptedRosterRef = useRef<boolean>(false);
  const selectedDeviceIdRef = useRef<string>('');
  const cameraFovModeRef = useRef<CameraFovMode>('WIDE_ANGLE');

  const { coords, isHardwareGeolocated, signalQuality } = useGpsLocation();

  const hasExternalHardwareFix = Boolean(
    externalCoords &&
      !externalCoords.isFallback &&
      Number.isFinite(externalCoords.latitude) &&
      Number.isFinite(externalCoords.longitude)
  );
  const hasOwnHardwareFix =
    isHardwareGeolocated &&
    !coords.isFallback &&
    Number.isFinite(coords.latitude) &&
    Number.isFinite(coords.longitude);

  const effectiveCoords =
    hasExternalHardwareFix && externalCoords
      ? externalCoords
      : hasOwnHardwareFix
      ? coords
      : externalCoords &&
        Number.isFinite(externalCoords.latitude) &&
        Number.isFinite(externalCoords.longitude)
      ? externalCoords
      : coords;
  const effectiveIsHardwareGeolocated = hasExternalHardwareFix || hasOwnHardwareFix;

  const [stream, setStream] = useState<MediaStream | null>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [cleanAnalysisUrl, setCleanAnalysisUrl] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isUsingFallback, setIsUsingFallback] = useState<boolean>(false);
  const [blurrinessScore, setBlurrinessScore] = useState<number | null>(null);
  const [activeThreshold, setActiveThreshold] = useState<number>(DEFAULT_CLARITY_THRESHOLD);
  const [thresholdReasoning, setThresholdReasoning] = useState<string>(`Default: ${DEFAULT_CLARITY_THRESHOLD}`);
  const [isBlurry, setIsBlurry] = useState<boolean>(false);
  const [isAnalyzingAi, setIsAnalyzingAi] = useState<boolean>(false);
  const [aiPreview, setAiPreview] = useState<CameraCaptureAiPreview | null>(null);
  const [responderSelectionMode, setResponderSelectionMode] = useState<'AI_AUTO' | 'MANUAL'>('AI_AUTO');
  const [selectedResponderAgencies, setSelectedResponderAgencies] = useState<CanonicalResponderAgency[]>([]);
  const [selectedResponderUnitIds, setSelectedResponderUnitIds] = useState<string[]>([]);
  const [availableDutyUnits, setAvailableDutyUnits] = useState<DutyUnit[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [cameraFovMode, setCameraFovMode] = useState<CameraFovMode>('WIDE_ANGLE');

  const stopActiveStream = useCallback((): void => {
    if (activeStreamRef.current) {
      activeStreamRef.current.getTracks().forEach((track) => track.stop());
      activeStreamRef.current = null;
    }
    setStream(null);
  }, []);

  const refreshVideoDevices = useCallback(async (activeTrackDeviceId?: string): Promise<void> => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (!isMountedOpenRef.current) return;
      const cameras = devices.filter(
        (device) => device.kind === 'videoinput' && Boolean(device.deviceId)
      );
      setVideoDevices(cameras);
      if (!selectedDeviceIdRef.current && activeTrackDeviceId) {
        selectedDeviceIdRef.current = activeTrackDeviceId;
        setSelectedDeviceId(activeTrackDeviceId);
      } else if (!selectedDeviceIdRef.current && cameras.length > 0) {
        selectedDeviceIdRef.current = cameras[0].deviceId;
        setSelectedDeviceId(cameras[0].deviceId);
      }
    } catch {
      // Ignore device enumeration permission failures cleanly
    }
  }, []);

  const startCamera = useCallback(
    async (deviceIdOverride?: string, fovModeOverride?: CameraFovMode): Promise<void> => {
      stopActiveStream();
      setCameraError(null);
      setIsUsingFallback(false);
      const effectiveDeviceId =
        deviceIdOverride !== undefined ? deviceIdOverride : selectedDeviceIdRef.current;
      const effectiveFovMode = fovModeOverride ?? cameraFovModeRef.current;
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('Camera unavailable — use Upload Photo.');
        }

        const videoConstraints: MediaTrackConstraints =
          effectiveFovMode === 'WIDE_ANGLE'
            ? {
                width: { ideal: CANVAS_WIDTH },
                height: { ideal: Math.round((CANVAS_WIDTH * 3) / 4) },
                aspectRatio: { ideal: 4 / 3 },
                ...(effectiveDeviceId
                  ? { deviceId: { exact: effectiveDeviceId } }
                  : { facingMode: 'environment' })
              }
            : {
                width: { ideal: CANVAS_WIDTH },
                height: { ideal: CANVAS_HEIGHT },
                ...(effectiveDeviceId
                  ? { deviceId: { exact: effectiveDeviceId } }
                  : { facingMode: 'environment' })
              };

        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false
        });

        if (!isMountedOpenRef.current) {
          mediaStream.getTracks().forEach((track) => track.stop());
          return;
        }

        activeStreamRef.current = mediaStream;
        setStream(mediaStream);
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          videoRef.current.play().catch(() => {});
        }
        setIsUsingFallback(false);
        setCameraError(null);

        const activeTrackDeviceId = mediaStream.getVideoTracks()[0]?.getSettings?.().deviceId;
        void refreshVideoDevices(activeTrackDeviceId);
      } catch (err: unknown) {
        if (!isMountedOpenRef.current) {
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : 'Camera unavailable — use Upload Photo.';
        setCameraError(msg);
        setIsUsingFallback(true);
        setStream(null);
      }
    },
    [stopActiveStream, refreshVideoDevices]
  );

  const handleSelectCameraDevice = useCallback(
    (nextDeviceId: string): void => {
      selectedDeviceIdRef.current = nextDeviceId;
      setSelectedDeviceId(nextDeviceId);
      if (!capturedUrl && isMountedOpenRef.current) {
        void startCamera(nextDeviceId, cameraFovModeRef.current);
      }
    },
    [capturedUrl, startCamera]
  );

  const handleSelectFovMode = useCallback(
    (nextMode: CameraFovMode): void => {
      if (nextMode === cameraFovModeRef.current) return;
      cameraFovModeRef.current = nextMode;
      setCameraFovMode(nextMode);
      if (!capturedUrl && isMountedOpenRef.current) {
        void startCamera(selectedDeviceIdRef.current, nextMode);
      }
    },
    [capturedUrl, startCamera]
  );

  useEffect(() => {
    isMountedOpenRef.current = isOpen;
    if (!isOpen) {
      stopActiveStream();
      setCapturedUrl(null);
      setCleanAnalysisUrl(null);
      setCameraError(null);
      setIsUsingFallback(false);
      setBlurrinessScore(null);
      setIsBlurry(false);
      setIsAnalyzingAi(false);
      setAiPreview(null);
      setActiveThreshold(DEFAULT_CLARITY_THRESHOLD);
      setResponderSelectionMode('AI_AUTO');
      setSelectedResponderAgencies([]);
      setSelectedResponderUnitIds([]);
      setAvailableDutyUnits([]);
      setVideoDevices([]);
      selectedDeviceIdRef.current = '';
      setSelectedDeviceId('');
      cameraFovModeRef.current = 'WIDE_ANGLE';
      setCameraFovMode('WIDE_ANGLE');
      hasAttemptedRosterRef.current = false;
      return;
    }

    void startCamera();

    return () => {
      isMountedOpenRef.current = false;
      stopActiveStream();
    };
  }, [isOpen, startCamera, stopActiveStream]);

  useEffect(() => {
    if (!isOpen || !capturedUrl || isAnalyzingAi || hasAttemptedRosterRef.current) {
      return;
    }
    hasAttemptedRosterRef.current = true;
    const loadRosterSafely = async (): Promise<void> => {
      try {
        const units = await getDutyRoster();
        if (isMountedOpenRef.current && Array.isArray(units)) {
          setAvailableDutyUnits(
            units.filter((u) => {
              if (u.status === 'OffDuty') return false;
              const agencyUpper = (u.agency || '').trim().toUpperCase();
              return agencyUpper !== 'LDRRMO' && !agencyUpper.includes('LDRRMO');
            })
          );
        }
      } catch {
        // Civilians may receive 401/403 on roster endpoint; gracefully ignore
        if (isMountedOpenRef.current) {
          setAvailableDutyUnits([]);
        }
      }
    };
    void loadRosterSafely();
  }, [isOpen, capturedUrl, isAnalyzingAi]);

  const runLiveAiPreCheck = useCallback(async (cleanDataUrl: string, blurred: boolean) => {
    setIsAnalyzingAi(true);
    setAiPreview(null);
    const trimmedLocationLabel = locationLabel?.trim() || undefined;
    const effectiveLatitude = Number.isFinite(effectiveCoords.latitude)
      ? effectiveCoords.latitude
      : null;
    const effectiveLongitude = Number.isFinite(effectiveCoords.longitude)
      ? effectiveCoords.longitude
      : null;
    const effectiveGpsAccuracy =
      typeof gpsAccuracyMeters === 'number' && Number.isFinite(gpsAccuracyMeters)
        ? gpsAccuracyMeters
        : Number.isFinite(effectiveCoords.accuracy)
        ? effectiveCoords.accuracy
        : null;
    const derivedPlusCode =
      plusCode?.trim() ||
      extractLeadingPlusCode(trimmedLocationLabel) ||
      (effectiveLatitude !== null && effectiveLongitude !== null
        ? formatLocationPlusCode(
            effectiveLatitude,
            effectiveLongitude,
            isWithinKatipunanBounds(effectiveLatitude, effectiveLongitude)
          ) || undefined
        : undefined);
    try {
      const res = (await analyzeIncidentImage({
        imageDataUrl: cleanDataUrl,
        captureSource: 'LIVE_CAMERA',
        categoryHint: categoryHint?.trim() || undefined,
        titleHint: titleHint?.trim() || undefined,
        noteHint: noteHint?.trim() || undefined,
        isBlurry: blurred,
        latitude: effectiveLatitude,
        longitude: effectiveLongitude,
        gpsAccuracyMeters: effectiveGpsAccuracy,
        plusCode: derivedPlusCode ?? null,
        locationLabel: trimmedLocationLabel ?? null,
        cameraFovMode: cameraFovModeRef.current
      })) as CameraCaptureAiPreview;
      if (isMountedOpenRef.current) {
        setAiPreview(res);
        const aiTaggedAgencies = normalizeCanonicalResponderAgencies(res.recommendedAgencies);
        if (aiTaggedAgencies.length > 0) {
          setSelectedResponderAgencies(aiTaggedAgencies);
        }
      }
    } catch {
      if (isMountedOpenRef.current) {
        setAiPreview(null);
      }
    } finally {
      if (isMountedOpenRef.current) {
        setIsAnalyzingAi(false);
      }
    }
  }, [
    categoryHint,
    titleHint,
    noteHint,
    effectiveCoords.latitude,
    effectiveCoords.longitude,
    effectiveCoords.accuracy,
    gpsAccuracyMeters,
    plusCode,
    locationLabel
  ]);

  const handleCaptureFrame = useCallback(() => {
    if (isUsingFallback || !stream || !videoRef.current) {
      setCameraError('Camera unavailable — use Upload Photo.');
      return;
    }

    const videoEl = videoRef.current;
    if (videoEl.readyState < 2 || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      setCameraError('Camera starting — try again.');
      return;
    }

    const rawWidth = videoEl.videoWidth;
    const rawHeight = videoEl.videoHeight;
    const maxCanvasHeight =
      cameraFovModeRef.current === 'WIDE_ANGLE'
        ? Math.round((CANVAS_WIDTH * 3) / 4)
        : CANVAS_HEIGHT;
    const scale = Math.min(
      1,
      CANVAS_WIDTH / Math.max(1, rawWidth),
      maxCanvasHeight / Math.max(1, rawHeight)
    );
    const targetWidth = Math.max(1, Math.round(rawWidth * scale));
    const targetHeight = Math.max(1, Math.round(rawHeight * scale));

    const canvas = canvasRef.current || document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    if (!ctx) return;

    let trackSettings: MediaTrackSettings | undefined;
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      trackSettings = videoTrack.getSettings ? videoTrack.getSettings() : undefined;
    }

    ctx.drawImage(videoEl, 0, 0, targetWidth, targetHeight);

    // 1. Capture clean un-watermarked pixels for AI object detection BEFORE drawing any overlay
    const cleanDataUrl = canvas.toDataURL('image/jpeg', 0.92);
    setCleanAnalysisUrl(cleanDataUrl);

    // 2. Run Laplacian blurriness variance test on clean native-aspect pixels
    const { variance, meanLuminance } = computeLaplacianVariance(ctx, targetWidth, targetHeight);
    const dynamicCheck = calculateDynamicClarityThreshold(
      targetWidth,
      targetHeight,
      meanLuminance,
      trackSettings
    );
    const blurry = variance < dynamicCheck.threshold;

    setBlurrinessScore(variance);
    setActiveThreshold(dynamicCheck.threshold);
    setThresholdReasoning(dynamicCheck.reasoning);
    setIsBlurry(blurry);

    // 3. Burn a compact, slim translucent 36px telemetry badge on the display copy
    const nowTime = new Date().toISOString().slice(11, 19);
    const gpsTag = effectiveIsHardwareGeolocated ? `GPS ${signalQuality.toUpperCase()}` : 'SECTOR GPS';
    const badgeHeight = 36;

    ctx.fillStyle = 'rgba(43, 1, 14, 0.72)';
    ctx.fillRect(0, targetHeight - badgeHeight, targetWidth, badgeHeight);
    ctx.fillStyle = '#670626';
    ctx.fillRect(0, targetHeight - badgeHeight, targetWidth, 2);

    ctx.fillStyle = '#F7F1EA';
    ctx.font = targetWidth < 720 ? 'bold 10px "JetBrains Mono", monospace' : 'bold 12px "JetBrains Mono", monospace';
    ctx.fillText(
      `RESQTRACK  |  ${effectiveCoords.latitude.toFixed(5)}N, ${effectiveCoords.longitude.toFixed(5)}E (±${Math.round(effectiveCoords.accuracy)}m ${gpsTag})  |  CLARITY ${variance}/${dynamicCheck.threshold}  |  ${nowTime}Z`,
      12,
      targetHeight - 13,
      Math.max(120, targetWidth - 24)
    );

    const displayDataUrl = canvas.toDataURL('image/jpeg', 0.92);
    setCapturedUrl(displayDataUrl);

    // Stop video stream immediately upon single snapshot
    stopActiveStream();

    // 4. Immediately trigger live AI pre-check on the clean un-watermarked frame
    void runLiveAiPreCheck(cleanDataUrl, blurry);
  }, [effectiveCoords, effectiveIsHardwareGeolocated, signalQuality, isUsingFallback, stream, stopActiveStream, runLiveAiPreCheck]);

  const isBlurryPhoto = Boolean(isBlurry || aiPreview?.isBlurryImage);

  const isAiNonIncident = Boolean(
    aiPreview &&
      (aiPreview.isGenuineIncident === false ||
        aiPreview.detectedCategory === 'NonIncident' ||
        aiPreview.pointerIconType === 'non-incident')
  );

  const isBlockedNonIncident =
    !isBlurryPhoto &&
    Boolean(
      aiPreview?.isNonIncidentRejection ||
        (aiPreview && (!aiPreview.isGenuineIncident || aiPreview.pointerIconType === 'non-incident'))
    );

  const isAiFaceScene = Boolean(
    isBlockedNonIncident &&
      ['face', 'portrait', 'selfie', 'groupie', 'joke'].some((kw) =>
        `${aiPreview?.situationDescription || ''} ${aiPreview?.nonIncidentReason || ''}`.toLowerCase().includes(kw)
      )
  );

  const isAiAutoApproveReady = Boolean(
    aiPreview &&
      !isBlockedNonIncident &&
      !isAiNonIncident &&
      !isBlurryPhoto &&
      (typeof aiPreview.autoApproveEligible === 'boolean'
        ? aiPreview.autoApproveEligible
        : !aiPreview.roboflowNeedsReview)
  );

  const toggleResponderAgency = (agencyCode: CanonicalResponderAgency): void => {
    setSelectedResponderAgencies((prev) =>
      prev.includes(agencyCode) ? prev.filter((item) => item !== agencyCode) : [...prev, agencyCode]
    );
  };

  const toggleResponderUnit = (unitId: string): void => {
    setSelectedResponderUnitIds((prev) =>
      prev.includes(unitId) ? prev.filter((item) => item !== unitId) : [...prev, unitId]
    );
  };

  const handleConfirmAndSend = () => {
    if (!capturedUrl || !cleanAnalysisUrl || isUsingFallback || isBlockedNonIncident) return;

    const requiresManualVerification = aiPreview
      ? isBlurryPhoto || !isAiAutoApproveReady
      : isBlurryPhoto;

    const effectiveAgencies =
      selectedResponderAgencies.length > 0
        ? selectedResponderAgencies
        : normalizeCanonicalResponderAgencies(aiPreview?.recommendedAgencies);

    const hasManualSelections =
      responderSelectionMode === 'MANUAL' &&
      (effectiveAgencies.length > 0 || selectedResponderUnitIds.length > 0);

    onCapture(capturedUrl, {
      isBlurry: isBlurryPhoto,
      requiresManualVerification,
      varianceScore: blurrinessScore ?? 0,
      dynamicThreshold: activeThreshold,
      thresholdReasoning,
      latitude: effectiveCoords.latitude,
      longitude: effectiveCoords.longitude,
      accuracyMeters: effectiveCoords.accuracy,
      isHardwareGeolocated: effectiveIsHardwareGeolocated,
      captureSource: 'LIVE_CAMERA',
      cameraFovMode: cameraFovModeRef.current,
      analysisImageDataUrl: cleanAnalysisUrl,
      aiPreview: aiPreview ?? undefined,
      responderSelectionMode: hasManualSelections ? 'MANUAL' : responderSelectionMode,
      selectedResponderAgencies: effectiveAgencies,
      selectedResponderUnitIds:
        responderSelectionMode === 'MANUAL' ? selectedResponderUnitIds : []
    });

    onClose();
  };

  const handleDiscardAndClose = () => {
    isMountedOpenRef.current = false;
    stopActiveStream();
    setCapturedUrl(null);
    setCleanAnalysisUrl(null);
    setAiPreview(null);
    setIsAnalyzingAi(false);
    setResponderSelectionMode('AI_AUTO');
    setSelectedResponderAgencies([]);
    setSelectedResponderUnitIds([]);
    onClose();
  };

  return (
    <DefaultFloatingModalCard isOpen={isOpen} onClose={handleDiscardAndClose} title={title} maxWidth="2xl">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-[#5C313E] leading-snug">{instructionText}</p>

        {/* Framing Mode Toggle (Standard vs Wide 4:3) & Lens/Device Selector */}
        {!capturedUrl && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex items-center rounded-xl bg-[#E9D9D0] p-1 border border-[#670626]/20"
                role="group"
                aria-label="Camera framing mode"
              >
                <button
                  type="button"
                  onClick={() => handleSelectFovMode('WIDE_ANGLE')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
                    cameraFovMode === 'WIDE_ANGLE'
                      ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                      : 'text-[#670626] hover:bg-[#F7F1EA]/70'
                  }`}
                >
                  <Maximize2 className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>Wide (4:3)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectFovMode('STANDARD')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
                    cameraFovMode === 'STANDARD'
                      ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                      : 'text-[#670626] hover:bg-[#F7F1EA]/70'
                  }`}
                >
                  <Minimize2 className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>Standard</span>
                </button>
              </div>

              {videoDevices.length > 1 && (
                <div className="flex items-center gap-2 min-w-0">
                  <label
                    htmlFor="camera-lens-device-select"
                    className="text-[11px] font-mono font-bold uppercase text-[#A83B4D] flex-shrink-0"
                  >
                    Lens
                  </label>
                  <select
                    id="camera-lens-device-select"
                    value={selectedDeviceId}
                    onChange={(e) => handleSelectCameraDevice(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#E9D9D0] border border-[#670626]/25 text-xs font-mono font-bold text-[#670626] focus:outline-none focus:border-[#670626] max-w-[220px] truncate cursor-pointer"
                  >
                    {videoDevices.map((device, index) => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.label?.trim() || `Camera ${index + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {cameraFovMode === 'WIDE_ANGLE' && (
              <div className="px-3 py-2 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-xs text-[#670626] flex items-start gap-2">
                <Compass className="w-4 h-4 text-[#A83B4D] flex-shrink-0 mt-0.5" />
                <span className="leading-snug">
                  Wide-angle mode: step back to include surrounding landmarks, road signs, and nearby structures for AI location analysis.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Live Viewfinder / Single Snapshot Freeze */}
        <div className="relative aspect-video bg-[#2B010E] rounded-2xl overflow-hidden border-2 border-[#E9D9D0] shadow-[inset_0_2px_6px_rgba(0,0,0,0.45)] flex items-center justify-center">
          {capturedUrl ? (
            <img src={capturedUrl} alt="Captured evidence" className="w-full h-full object-contain" />
          ) : !isUsingFallback ? (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full ${
                cameraFovMode === 'WIDE_ANGLE' ? 'object-contain' : 'object-cover'
              }`}
            />
          ) : (
            <div className="flex flex-col items-center justify-center p-6 text-center text-[#E9D9D0] gap-2.5">
              <div className="w-12 h-12 rounded-full bg-[#670626]/60 border border-[#A83B4D]/50 flex items-center justify-center text-[#F7F1EA]">
                <Camera className="w-6 h-6" />
              </div>
              <p className="text-sm font-semibold text-[#F7F1EA]">Camera Unavailable</p>
              <p className="text-xs text-[#E9D9D0]/85 max-w-sm">
                {cameraError || 'Camera unavailable — use Upload Photo.'}
              </p>
            </div>
          )}

          {/* Tactical HUD Header */}
          <div className="absolute top-2.5 left-2.5 px-2.5 py-1 bg-[#F7F1EA]/95 backdrop-blur-md rounded-lg text-xs font-mono font-bold text-[#670626] flex items-center gap-2 border border-[#E9D9D0] shadow">
            <span className="w-2 h-2 rounded-full bg-emerald-600 animate-ping" />
            <span>GPS: {effectiveCoords.latitude.toFixed(4)}, {effectiveCoords.longitude.toFixed(4)}</span>
          </div>

          <div className="absolute top-2.5 right-2.5 px-2 py-1 bg-[#F7F1EA]/95 backdrop-blur-md rounded-lg text-[11px] font-mono font-bold text-[#670626] border border-[#E9D9D0] shadow uppercase">
            {cameraFovMode === 'WIDE_ANGLE' ? 'Wide 4:3' : 'Standard'}
          </div>

          {/* Live AI Processing Scan Overlay on Captured Preview */}
          {capturedUrl && isAnalyzingAi && (
            <div className="absolute inset-0 bg-[#2B010E]/55 backdrop-blur-[2px] flex flex-col items-center justify-center p-4 text-center gap-2.5">
              <div className="w-full max-w-xs h-1.5 rounded-full bg-[#F7F1EA]/25 overflow-hidden">
                <div className="h-full w-1/2 bg-[#F7F1EA] rounded-full animate-pulse" />
              </div>
              <div className="px-4 py-2.5 rounded-xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/30 shadow-lg flex items-center gap-2.5">
                <RefreshCw className="w-4 h-4 animate-spin text-[#670626] flex-shrink-0" />
                <div className="text-left">
                  <p className="text-xs font-mono font-black uppercase">AI Verifying Scene...</p>
                  <p className="text-[11px] font-mono text-[#A83B4D]">
                    Clarity &amp; Scene Vision
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Quality Assessment & AI Pre-Check Banner */}
        {capturedUrl && (
          <div className="flex flex-col gap-2">
            <div
              className={`p-3 rounded-xl border text-sm flex items-center justify-between ${
                isBlurryPhoto
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-emerald-50 border-emerald-300 text-emerald-900'
              }`}
            >
              <div className="flex items-center gap-2">
                {isBlurryPhoto ? (
                  <AlertTriangle className="w-4 h-4 text-amber-700 flex-shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 flex-shrink-0" />
                )}
                <div>
                  <p className="font-semibold">
                    {isBlurryPhoto
                      ? `Blurry image detected — will proceed to Manual Verification.`
                      : `Clear Photo (${blurrinessScore} / ${activeThreshold})`}
                  </p>
                  <p className="text-xs opacity-90">
                    {isBlurryPhoto
                      ? `Clarity ${blurrinessScore ?? 0} / ${activeThreshold} — Command Manual Verification enabled.`
                      : 'Clarity OK'}
                  </p>
                </div>
              </div>
              <span
                className={`px-2 py-0.5 rounded text-xs font-mono font-bold uppercase ${
                  isBlurryPhoto ? 'bg-amber-200/80 text-amber-950' : 'bg-emerald-200/80 text-emerald-950'
                }`}
              >
                {isBlurryPhoto ? 'Manual Verification' : 'Clarity OK'}
              </span>
            </div>

            {isAnalyzingAi && (
              <div className="p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/25 text-[#670626] text-xs font-mono font-bold flex items-center gap-2.5">
                <RefreshCw className="w-4 h-4 animate-spin flex-shrink-0" />
                <span>AI Verifying Scene...</span>
              </div>
            )}

            {!isAnalyzingAi && isBlockedNonIncident && (
              <div className="p-3.5 rounded-xl bg-rose-50 border-2 border-[#670626] text-[#670626] text-xs flex flex-col gap-1.5 shadow-sm">
                <div className="flex items-center gap-2 font-mono font-black uppercase">
                  <AlertTriangle className="w-4 h-4 text-[#670626] flex-shrink-0" />
                  <span>This is not an incident — Selfie, groupie, or joke images cannot be submitted.</span>
                </div>
                {(aiPreview?.nonIncidentReason || aiPreview?.situationDescription) && (
                  <p className="font-sans text-xs text-[#5C313E] leading-snug">
                    {aiPreview?.nonIncidentReason || aiPreview?.situationDescription}
                  </p>
                )}
              </div>
            )}

            {!isAnalyzingAi && aiPreview && !isBlockedNonIncident && (
              <div
                className={`p-3 rounded-xl border text-xs font-mono flex flex-col gap-1.5 ${
                  !isBlurryPhoto && !isAiNonIncident
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                    : 'bg-amber-50 border-amber-300 text-amber-950'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {isBlurryPhoto ? (
                      <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                    ) : isAiNonIncident ? (
                      <User className="w-4 h-4 flex-shrink-0" />
                    ) : (
                      <Sparkles className="w-4 h-4 flex-shrink-0" />
                    )}
                    <span className="font-bold truncate">
                      {isBlurryPhoto
                        ? 'Blurry Image · Manual Verification'
                        : !isAiNonIncident
                        ? `AI Verified (${aiPreview.detectedCategory})`
                        : isAiFaceScene
                        ? 'Normal Human Face — Non-Incident'
                        : 'Non-incident · Command Review'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded font-bold uppercase ${resolveSeverityBadgeClasses(
                        isAiNonIncident ? 'Low' : aiPreview.recommendedSeverity
                      )}`}
                    >
                      {normalizeIncidentSeverity(isAiNonIncident ? 'Low' : aiPreview.recommendedSeverity)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white/75 font-bold uppercase">
                      {isAiAutoApproveReady
                        ? 'AI Verified'
                        : isBlurryPhoto
                        ? 'Manual Verification'
                        : aiPreview.aiVerificationStatus || 'Command Review'}
                    </span>
                  </div>
                </div>
                {(aiPreview.visibleLandmarks?.trim() ||
                  aiPreview.roadContext?.trim() ||
                  aiPreview.locationContextUsed?.trim()) && (
                  <div className="pt-2 mt-1 border-t border-current/15 flex flex-col gap-1 text-[11px] font-sans">
                    <div className="flex items-center gap-1.5 font-mono font-bold uppercase text-[10px] opacity-85">
                      <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>AI Surroundings &amp; Location</span>
                    </div>
                    {aiPreview.visibleLandmarks?.trim() && (
                      <p className="leading-snug">
                        <span className="font-mono font-bold">Landmarks: </span>
                        <span>{aiPreview.visibleLandmarks.trim()}</span>
                      </p>
                    )}
                    {aiPreview.roadContext?.trim() && (
                      <p className="leading-snug">
                        <span className="font-mono font-bold">Road / Area: </span>
                        <span>{aiPreview.roadContext.trim()}</span>
                      </p>
                    )}
                    {aiPreview.locationContextUsed?.trim() && (
                      <p className="leading-snug opacity-85 font-mono text-[10px]">
                        <span>Location Context: {aiPreview.locationContextUsed.trim()}</span>
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {!isAnalyzingAi && (
              <div className="p-3 rounded-xl bg-[#F7F1EA] border border-[#670626]/20 flex flex-col gap-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-black uppercase text-[#670626] flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#670626]" />
                    <span>Dispatch Target</span>
                  </span>
                  <span className="text-[11px] font-mono text-[#A83B4D] font-bold">
                    {responderSelectionMode === 'AI_AUTO' ? 'AI Auto-Dispatch' : 'Select Unit(s)'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setResponderSelectionMode('AI_AUTO')}
                    className={`px-3 py-2 rounded-lg border text-left font-mono transition-colors cursor-pointer flex items-center gap-2 ${
                      responderSelectionMode === 'AI_AUTO'
                        ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] font-bold'
                        : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:border-[#670626]'
                    }`}
                  >
                    <Cpu className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="truncate">AI Auto-Dispatch</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setResponderSelectionMode('MANUAL')}
                    className={`px-3 py-2 rounded-lg border text-left font-mono transition-colors cursor-pointer flex items-center gap-2 ${
                      responderSelectionMode === 'MANUAL'
                        ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] font-bold'
                        : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:border-[#670626]'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="truncate">Select Unit(s)</span>
                  </button>
                </div>

                {responderSelectionMode === 'AI_AUTO' ? (
                  <div className="px-3 py-2 rounded-lg bg-[#E9D9D0]/70 border border-[#670626]/15 font-mono text-[#670626] flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#A83B4D] font-bold">AI Tagged Agencies:</span>
                      <span className="font-bold text-right">
                        {selectedResponderAgencies.length > 0
                          ? selectedResponderAgencies
                              .map(
                                (code) =>
                                  RESPONDER_AGENCY_OPTIONS.find((o) => o.code === code)?.label || code
                              )
                              .join(' + ')
                          : aiPreview?.recommendedAgencyUnit || 'Nearest available unit'}
                      </span>
                    </div>
                    {selectedResponderAgencies.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {RESPONDER_AGENCY_OPTIONS.map((opt) => {
                          const isSelected = selectedResponderAgencies.includes(opt.code);
                          const brandColor = AGENCY_BRAND_COLORS[opt.code];
                          return (
                            <button
                              key={opt.code}
                              type="button"
                              onClick={() => toggleResponderAgency(opt.code)}
                              style={
                                isSelected
                                  ? { backgroundColor: brandColor, borderColor: brandColor, color: '#FFFFFF' }
                                  : { borderColor: brandColor }
                              }
                              className={`px-2 py-1 rounded-md border font-mono font-bold text-[11px] transition-all cursor-pointer flex items-center gap-1 ${
                                isSelected ? 'shadow-sm' : 'bg-white text-[#670626] hover:bg-[#E9D9D0]'
                              }`}
                            >
                              {isSelected && <Check className="w-3 h-3" />}
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap gap-2">
                      {RESPONDER_AGENCY_OPTIONS.map((opt) => {
                        const isSelected = selectedResponderAgencies.includes(opt.code);
                        const brandColor = AGENCY_BRAND_COLORS[opt.code];
                        return (
                          <button
                            key={opt.code}
                            type="button"
                            onClick={() => toggleResponderAgency(opt.code)}
                            style={
                              isSelected
                                ? { backgroundColor: brandColor, borderColor: brandColor, color: '#FFFFFF' }
                                : { borderColor: brandColor }
                            }
                            className={`px-2.5 py-1.5 rounded-lg border font-mono font-bold text-xs transition-all cursor-pointer flex items-center gap-1.5 ${
                              isSelected ? 'shadow-sm' : 'bg-white text-[#670626] hover:bg-[#E9D9D0]'
                            }`}
                          >
                            {isSelected && <Check className="w-3 h-3" />}
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {availableDutyUnits.length > 0 && (
                      <div className="flex flex-col gap-1.5 pt-1 border-t border-[#670626]/15">
                        <span className="text-[11px] font-mono font-bold text-[#A83B4D] uppercase">
                          Active Units (Optional)
                        </span>
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                          {(selectedResponderAgencies.length > 0
                            ? availableDutyUnits.filter((u) =>
                                selectedResponderAgencies.some(
                                  (ag) => u.agency.toUpperCase() === ag || (ag === 'FIRE' && u.agency.toUpperCase() === 'BFP')
                                )
                              )
                            : availableDutyUnits
                          ).map((unit) => {
                            const isUnitSelected = selectedResponderUnitIds.includes(unit.id);
                            return (
                              <button
                                key={unit.id}
                                type="button"
                                onClick={() => toggleResponderUnit(unit.id)}
                                className={`px-2 py-1 rounded-md border text-[11px] font-mono font-bold cursor-pointer transition-colors ${
                                  isUnitSelected
                                    ? 'bg-[#670626] text-[#F7F1EA] border-[#670626]'
                                    : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:border-[#670626]'
                                }`}
                              >
                                {unit.unitCode} · {unit.agency}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Hidden Canvas */}
        <canvas ref={canvasRef} className="hidden" />

        {/* Action Controls - Zero Retake & Zero File Upload */}
        <div className="flex items-center justify-between pt-3 border-t border-[#E9D9D0]">
          <Button variant="ghost" size="sm" onClick={handleDiscardAndClose}>
            Cancel
          </Button>

          <div className="flex items-center gap-3">
            {!capturedUrl ? (
              <>
                {isUsingFallback && (
                  <Button
                    variant="outline"
                    size="md"
                    onClick={() => void startCamera()}
                    icon={<RefreshCw className="w-4 h-4" />}
                  >
                    Retry Camera
                  </Button>
                )}
                <Button
                  variant="danger"
                  size="md"
                  disabled={isUsingFallback || !stream}
                  onClick={handleCaptureFrame}
                  icon={<Camera className="w-5 h-5" />}
                >
                  Snap Photo
                </Button>
              </>
            ) : (
              <Button
                variant="success"
                size="md"
                disabled={isAnalyzingAi || !cleanAnalysisUrl || isUsingFallback || isBlockedNonIncident}
                onClick={handleConfirmAndSend}
                icon={<Check className="w-5 h-5" />}
                className={
                  isBlockedNonIncident
                    ? '!bg-[#E9D9D0] !text-[#A83B4D]/60 !border-[#A83B4D]/30 !shadow-none opacity-60 cursor-not-allowed hover:!bg-[#E9D9D0]'
                    : ''
                }
              >
                {isAnalyzingAi ? 'Analyzing...' : 'Accept Evidence'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </DefaultFloatingModalCard>
  );
};

export default CameraCaptureModal;
