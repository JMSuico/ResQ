// [Layer: UserRoles/Features/Pages/CiviliansPanel]
// Responsibility: Resident emergency dashboard with 2-column hero layout:
// Left column: Evacuation Safe Zones map with legend and OPEN LIVE MAP CTA to /civilian/live-map.
// Right column: Report Incident card with One-Tap Incident camera trigger, Detailed Report CTA,
// live GPS lock & resolved street address readout, optional personal contact text input, and clean status tracking.
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis, and ZERO tel:/sms: dial links.

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Camera,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldCheck,
  FileText,
  Maximize2,
  Clock
} from 'lucide-react';
import { ApiError } from '@/Endpoints/apiClient';
import { getIncidentFixtures, IncidentFixture } from '@/Endpoints/adminGovernanceApi';
import { SatelliteCommandMap, MapMarker } from '@/Shared/SatelliteCommandMap';
import { resolveAccuratePointerIconKey } from '@/Shared/radarPointerCategories';
import { CameraCaptureModal, CameraCaptureMetadata } from '@/Shared/CameraCaptureModal';
import {
  createReport,
  getMyReports,
  CreateReportPayload,
  ReportItem,
  ResponderVisibilityScope
} from '@/Endpoints/reportsApi';
import { useSession } from '@/Hooks/useSession';
import { useReportEventBus } from '@/Hooks/useReportEventBus';
import { useGpsLocation } from '@/Hooks/useGpsLocation';
import { useValueRefreshAuto } from '@/Hooks/useValueRefreshAuto';
import { useDistressBeacon } from '@/Hooks/useDistressBeacon';
import {
  resolveDisplayLocationLabel,
  resolveStreetAddressSync
} from '@/Libs/Map/addressResolver';
import { parseUtcTimestamp } from '@/Endpoints/analyticsApi';
import { getReportStatusProgression } from '@/Utils/reportStatusProgression';
import { CivilianButton } from './Shared/CivilianButton';

const REFRESH_INTERVAL_MS = 8000;
const SUCCESS_TOAST_TIMEOUT_MS = 9000;
const CONTACT_STORAGE_KEY = 'resqtrack_reporter_contact_number';

const VALID_SEVERITIES = ['Critical', 'High', 'Medium', 'Low'] as const;
type ValidSeverity = (typeof VALID_SEVERITIES)[number];

const resolveValidSeverity = (candidate?: string | null): ValidSeverity => {
  if (!candidate) return 'Critical';
  const lower = candidate.trim().toLowerCase();
  const matched = VALID_SEVERITIES.find((s) => s.toLowerCase() === lower);
  return matched || 'Critical';
};

const ACTIVE_INCIDENT_CATEGORIES = new Set<string>([
  'VehicularAccident',
  'MedicalEmergency',
  'StructuralFire',
  'CrimeOrSecurity'
]);

type ExtendedReportItem = ReportItem & {
  aiAutoApproved?: boolean;
  aiVerificationStatus?: string | null;
};

type CivilianMapMarker = MapMarker & {
  visibilityScope?: ResponderVisibilityScope;
  involvedAgencies?: string[];
  isOwnReport?: boolean;
};

interface CivilianCreateReportPayload extends CreateReportPayload {
  reporterContactNumber?: string;
}

const getStoredContactNumber = (): string => {
  try {
    return localStorage.getItem(CONTACT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
};

const resolveActiveCategory = (candidate?: string | null): string => {
  if (candidate && ACTIVE_INCIDENT_CATEGORIES.has(candidate)) {
    return candidate;
  }
  const lower = (candidate || '').toLowerCase();
  if (
    lower.includes('road rage') ||
    lower.includes('altercation') ||
    lower.includes('confrontation') ||
    lower.includes('crime') ||
    lower.includes('security') ||
    lower.includes('police')
  ) {
    return 'CrimeOrSecurity';
  }
  if (lower.includes('fire') || lower.includes('flame')) return 'StructuralFire';
  if (lower.includes('medical') || lower.includes('injury') || lower.includes('trauma')) return 'MedicalEmergency';
  return 'VehicularAccident';
};

const isWarningRecord = (r?: { referenceCode?: string | null } | null): boolean =>
  Boolean(r?.referenceCode?.toUpperCase().startsWith('WRN-'));

const isTerminalOrWarningReport = (r: ExtendedReportItem): boolean => {
  const st = (r.status || '').trim().toLowerCase();
  return (
    st === 'resolved' ||
    st === 'closed' ||
    st === 'rejected' ||
    st === 'completed' ||
    st === 'responded' ||
    Boolean(r.closedAt) ||
    Boolean(r.resolvedAt) ||
    isWarningRecord(r)
  );
};

export const CivilianDashboard: React.FC = () => {
  const navigate = useNavigate();
  const { session } = useSession();
  const { coords, isHardwareGeolocated, error: gpsError, resolvedAddress, refreshGps, refreshLocation } =
    useGpsLocation();

  const [fixtures, setFixtures] = useState<IncidentFixture[]>([]);
  const [myReports, setMyReports] = useState<ExtendedReportItem[]>([]);
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [reportSuccess, setReportSuccess] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportErrorIs401, setReportErrorIs401] = useState<boolean>(false);
  const [gpsWarning, setGpsWarning] = useState<string | null>(null);
  const [reporterContactNumber, setReporterContactNumber] = useState<string>(() => getStoredContactNumber());
  const [includeContactCheck, setIncludeContactCheck] = useState<boolean>(() => Boolean(getStoredContactNumber()));
  const [isResyncingGps, setIsResyncingGps] = useState<boolean>(false);

  const { dispatchReportEvent } = useReportEventBus();

  const currentStreetAddress = useMemo(
    () => resolveDisplayLocationLabel(resolvedAddress, coords.latitude, coords.longitude),
    [resolvedAddress, coords.latitude, coords.longitude]
  );

  const loadData = useCallback(async () => {
    try {
      const [f, myRepList] = await Promise.all([
        getIncidentFixtures().catch(() => []),
        getMyReports().catch(() => [])
      ]);

      setFixtures(Array.isArray(f) ? f : []);

      const safeMine = Array.isArray(myRepList) ? (myRepList as ExtendedReportItem[]) : [];

      try {
        const storedDistressId = localStorage.getItem('resqtrack_active_distress_incident_id');
        if (storedDistressId) {
          const matchedReport = safeMine.find((r) => r && r.id === storedDistressId);
          if (!matchedReport || isTerminalOrWarningReport(matchedReport)) {
            localStorage.removeItem('resqtrack_active_distress_incident_id');
          }
        }
      } catch {
        // Storage guard
      }

      const filteredMine = safeMine.filter((r) => {
        if (!r || !r.id) return false;
        if (isWarningRecord(r)) return false;
        if (session?.userId && r.reporterId) {
          return r.reporterId === session.userId;
        }
        return true;
      });
      filteredMine.sort((a, b) => {
        const rawA = a.createdAt || a.submittedAt;
        const rawB = b.createdAt || b.submittedAt;
        const ta = parseUtcTimestamp(rawA)?.getTime() ?? new Date(rawA || 0).getTime();
        const tb = parseUtcTimestamp(rawB)?.getTime() ?? new Date(rawB || 0).getTime();
        return tb - ta;
      });
      setMyReports(filteredMine);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to refresh civilian dashboard feeds.';
      console.error('Error refreshing civilian dashboard feeds:', err);
      setReportError(msg);
      setFixtures([]);
    }
  }, [session?.userId]);

  useValueRefreshAuto(loadData, {
    intervalMs: REFRESH_INTERVAL_MS,
    enabled: true
  });

  useEffect(() => {
    loadData();
  }, [loadData]);

  useReportEventBus(() => {
    loadData();
  });

  useEffect(() => {
    try {
      const stored = localStorage.getItem('resqtrack_active_distress_incident_id');
      if (!stored) return;
      const matched = myReports.find((r) => r.id === stored);
      if (matched && isTerminalOrWarningReport(matched)) {
        localStorage.removeItem('resqtrack_active_distress_incident_id');
      }
    } catch {
      // Storage guard
    }
  }, [myReports]);

  const activeDistressIncidentId = useMemo(() => {
    try {
      const stored = localStorage.getItem('resqtrack_active_distress_incident_id');
      if (stored) {
        const matched = myReports.find((r) => r.id === stored);
        if (matched && !isTerminalOrWarningReport(matched)) {
          return stored;
        }
      }
    } catch {
      // Storage guard
    }
    const activeOne = myReports.find((r) => !isTerminalOrWarningReport(r));
    return activeOne?.id || null;
  }, [myReports]);

  useDistressBeacon({
    activeIncidentId: activeDistressIncidentId,
    intervalMs: 60000
  });

  const handleContactChange = (val: string) => {
    setReporterContactNumber(val);
    try {
      localStorage.setItem(CONTACT_STORAGE_KEY, val);
    } catch {
      // Storage guard
    }
  };

  const handleResyncGps = () => {
    setIsResyncingGps(true);
    setGpsWarning(null);
    refreshLocation();
    refreshGps();
    setTimeout(() => setIsResyncingGps(false), 1000);
  };

  const handleQuickIncidentTrigger = () => {
    setReportError(null);
    setReportErrorIs401(false);
    if (!isHardwareGeolocated && coords.isFallback) {
      refreshLocation();
      setGpsWarning(
        gpsError || 'Fallback GPS active — flagged for review.'
      );
    } else {
      setGpsWarning(null);
    }
    setIsCameraOpen(true);
  };

  const handleQuickReport = async (dataUrl: string, meta?: CameraCaptureMetadata) => {
    setReportError(null);
    setReportErrorIs401(false);
    try {
      const trimmedContact = includeContactCheck ? reporterContactNumber.trim() : '';
      const aiPreview = meta?.aiPreview;
      const isAiNonIncident = Boolean(
        aiPreview &&
          (aiPreview.isGenuineIncident === false ||
            aiPreview.detectedCategory === 'NonIncident' ||
            aiPreview.pointerIconType === 'non-incident')
      );
      const isGenuine = Boolean(aiPreview) && !isAiNonIncident;
      const hasHardwareMetaCoords = Boolean(
        meta?.isHardwareGeolocated &&
          typeof meta.latitude === 'number' &&
          Number.isFinite(meta.latitude) &&
          typeof meta.longitude === 'number' &&
          Number.isFinite(meta.longitude)
      );
      const submitLat = hasHardwareMetaCoords && meta ? meta.latitude : coords.latitude;
      const submitLng = hasHardwareMetaCoords && meta ? meta.longitude : coords.longitude;
      const submitAccuracy =
        hasHardwareMetaCoords && meta && Number.isFinite(meta.accuracyMeters)
          ? meta.accuracyMeters
          : coords.accuracy;
      const submitIsHardwareGeolocated = hasHardwareMetaCoords || (isHardwareGeolocated && !coords.isFallback);
      const isFallbackGps = !submitIsHardwareGeolocated;
      const submitStreetAddress = resolveDisplayLocationLabel(resolvedAddress, submitLat, submitLng);
      const resolvedCategory = resolveActiveCategory(
        isGenuine ? aiPreview?.detectedCategory : 'VehicularAccident'
      );
      const resolvedTitle = isGenuine
        ? 'Incident Reported via One-Tap Incident'
        : 'Non-Incident Scene — One-Tap';
      const resolvedNote = `One-Tap Camera. ${submitStreetAddress}. GPS ±${Math.round(submitAccuracy)}m.`;
      const payload: CivilianCreateReportPayload = {
        title: resolvedTitle,
        note: resolvedNote,
        category: resolvedCategory,
        severity: isGenuine ? resolveValidSeverity(aiPreview?.recommendedSeverity) : 'Low',
        latitude: submitLat,
        longitude: submitLng,
        gpsAccuracyMeters: submitAccuracy,
        isHardwareGeolocated: submitIsHardwareGeolocated,
        isBlurry: meta?.isBlurry ?? false,
        requiresManualVerification: isFallbackGps || (meta?.requiresManualVerification ?? false),
        locationLabel: submitStreetAddress,
        imageDataUrl: meta?.analysisImageDataUrl || dataUrl,
        captureSource: meta?.captureSource || 'LIVE_CAMERA',
        reporterContactNumber: trimmedContact || undefined,
        roboflowModelId: aiPreview?.roboflowModelId ?? null,
        roboflowPrediction: aiPreview?.roboflowPrediction ?? null,
        roboflowConfidence:
          typeof aiPreview?.roboflowConfidence === 'number' ? aiPreview.roboflowConfidence : null,
        roboflowNeedsReview: aiPreview?.roboflowNeedsReview ?? false,
        claudeModelUsed: aiPreview?.claudeModelUsed ?? null,
        claudeIncidentCategory: isGenuine
          ? (aiPreview?.detectedCategory ?? null)
          : 'NonIncident',
        claudeSituationSummary: aiPreview?.situationDescription ?? null,
        claudeVisibleHazards: aiPreview?.visibleHazards ?? null,
        claudeUncertaintyNotes: aiPreview?.uncertaintyNotes ?? null,
        pointerIconType: isGenuine
          ? resolveAccuratePointerIconKey({
              category: resolvedCategory,
              title: aiPreview?.detectedCategory || resolvedTitle,
              description: aiPreview?.situationDescription || resolvedNote,
              pointerIconType: aiPreview?.pointerIconType
            })
          : 'non-incident'
      };

      const res = await createReport(payload);
      const reportItem = res.report as ExtendedReportItem;
      dispatchReportEvent(reportItem);

      const isWarningResult =
        isWarningRecord(reportItem) || (reportItem.status || '').trim().toLowerCase() === 'rejected';

      if (isWarningResult) {
        setReportError(
          reportItem.closureSummary ||
            'Warning: Selfie, groupie, or joke images are not allowed for emergency dispatch.'
        );
        return;
      }

      try {
        const existing = JSON.parse(localStorage.getItem('resqtrack_submitted_report_ids') || '[]') as string[];
        if (!existing.includes(reportItem.id)) {
          existing.unshift(reportItem.id);
        }
        localStorage.setItem('resqtrack_submitted_report_ids', JSON.stringify(existing));
        localStorage.setItem('resqtrack_active_distress_incident_id', reportItem.id);
        if (reportItem.reporterId) {
          localStorage.setItem('resqtrack_reporter_id', reportItem.reporterId);
        }
      } catch {
        // Storage access safeguard
      }

      setMyReports((prev) => [reportItem, ...prev]);
      const isVerified = reportItem.status === 'Verified' || Boolean(reportItem.aiAutoApproved);
      setReportSuccess(
        `Report #${reportItem.referenceCode} logged (${isVerified ? 'AI Auto-Approved' : 'AI Verification & Approval'}).`
      );
      setTimeout(() => setReportSuccess(null), SUCCESS_TOAST_TIMEOUT_MS);
    } catch (err: unknown) {
      const isUnauthorized =
        (err instanceof ApiError && err.status === 401) ||
        (err instanceof Error &&
          (err.message.toLowerCase().includes('401') ||
            err.message.toLowerCase().includes('unauthorized') ||
            err.message.toLowerCase().includes('session expired')));
      const msg = isUnauthorized
        ? 'Session expired (401). Sign in again.'
        : err instanceof Error
        ? err.message
        : 'Failed to submit report.';
      setReportErrorIs401(isUnauthorized);
      setReportError(msg);
      console.error('Failed to submit incident report:', err);
    }
  };

  const markers: CivilianMapMarker[] = useMemo(
    () => [
      {
        id: 'citizen-gps',
        lat: coords.latitude,
        lng: coords.longitude,
        title: 'Your Current Position',
        locationLabel: currentStreetAddress,
        type: 'gps' as const
      },
      ...myReports
        .filter((r) => !isWarningRecord(r))
        .map((r) => {
        const lat = Number(r.currentLatitude ?? r.latitude);
        const lng = Number(r.currentLongitude ?? r.longitude);
        const resolvedStreet = resolveDisplayLocationLabel(r.locationLabel, lat, lng);
        return {
          id: `my-report-${r.id}`,
          lat,
          lng,
          title: `Your Report: ${r.title}`,
          status: r.status || 'Reported',
          type: 'incident' as const,
          category: r.category,
          pointerIconType: r.pointerIconType ?? undefined,
          severity: r.severity,
          agency: r.recommendedAgencyUnit || undefined,
          visibilityScope: r.visibilityScope,
          involvedAgencies: r.involvedAgencies,
          isOwnReport: true,
          locationLabel: resolvedStreet,
          description: r.note || resolvedStreet,
          reportedAt: r.createdAt || r.submittedAt || undefined,
          verifiedAt: r.verifiedAt,
          resolvedAt: r.resolvedAt,
          closedAt: r.closedAt,
          aiVerificationStatus: r.aiVerificationStatus,
          closureSummary: r.closureSummary,
          closureApprovalMode: r.closureApprovalMode,
          isBlurry: Boolean(r.isBlurry),
          requiresManualVerification: r.requiresManualVerification,
          evidenceUrl: r.hasImage ? (r.imageUrl || `/api/reports/${r.id}/image`) : undefined,
          gpsAccuracyMeters: r.gpsAccuracyMeters ?? undefined,
          allocatedUnitCode: r.allocatedUnitCode,
          allocatedUnitId: r.allocatedUnitId
        };
      })
    ],
    [coords.latitude, coords.longitude, currentStreetAddress, myReports]
  );

  const latestReport = myReports[0] || null;
  const latestStatus = latestReport ? getReportStatusProgression(latestReport) : null;

  return (
    <div className="flex flex-col gap-6 w-full pb-12">
      {/* Page Title Bar on Deep Cherry Canvas */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-[#F7F1EA]/20 pb-4">
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#E9D9D0]">
            Resident Portal
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-[#F7F1EA] tracking-tight mt-0.5">
            Civilian Safety Command
          </h1>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono text-[#E9D9D0] bg-[#4A041A]/80 border border-[#F7F1EA]/20 px-3.5 py-2 rounded-xl">
          <span
            className={`w-2.5 h-2.5 rounded-full ${
              isHardwareGeolocated ? 'bg-emerald-400 animate-pulse' : 'bg-[#A83B4D]'
            }`}
          />
          <span>{isHardwareGeolocated ? 'GPS Active' : coords.isFallback ? 'Fallback GPS' : 'Locating GPS'}</span>
        </div>
      </div>

      {/* Submission / Feed Error Alert */}
      {reportError && (
        <div
          role="alert"
          className="clay-surface p-4 rounded-2xl bg-[#F7F1EA] border-2 border-[#670626] text-[#670626] text-sm font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[0_12px_28px_rgba(74,4,26,0.28)]"
        >
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-[#670626] flex-shrink-0" />
            <span>{reportError}</span>
          </div>
          <div className="flex items-center gap-3 self-end sm:self-auto">
            {reportErrorIs401 && (
              <Link
                to="/login"
                className="px-3 py-1.5 rounded-lg bg-[#670626] text-[#F7F1EA] text-xs font-mono font-bold uppercase whitespace-nowrap"
              >
                Sign In Again
              </Link>
            )}
            <button
              type="button"
              onClick={() => {
                setReportError(null);
                setReportErrorIs401(false);
              }}
              className="text-xs font-mono font-bold text-[#A83B4D] hover:text-[#670626] underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Post-Submit Confirmation Toast */}
      {reportSuccess && (
        <div className="clay-surface p-4 rounded-2xl bg-[#F7F1EA] border border-[#670626]/25 text-[#670626] text-sm font-medium flex items-center justify-between gap-3 shadow-[0_12px_28px_rgba(74,4,26,0.28)]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 flex items-center justify-center flex-shrink-0">
              <CheckCircle2 className="w-5 h-5 text-[#670626]" />
            </div>
            <div className="flex flex-col">
              <span className="font-black text-[#670626]">Incident Submitted</span>
              <span className="text-xs font-mono text-[#A83B4D] mt-0.5">{reportSuccess}</span>
            </div>
          </div>
          <Link
            to="/civilian/my-reports"
            className="text-xs font-mono font-bold text-[#670626] underline whitespace-nowrap"
          >
            My Reports
          </Link>
        </div>
      )}

      {/* 2-Column Tactical Hero Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* LEFT COLUMN: EVACUATION SAFE ZONES MAP */}
        <section
          aria-label="Evacuation Safe Zones Map"
          className="lg:col-span-7 clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 shadow-[0_16px_38px_rgba(74,4,26,0.28),inset_0_1px_0_rgba(255,255,255,0.85)] flex flex-col justify-between gap-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#670626]/15 pb-3.5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 flex items-center justify-center flex-shrink-0">
                <Navigation className="w-5 h-5 text-[#670626]" />
              </div>
              <div>
                <h2 className="text-lg font-black text-[#670626] leading-tight">
                  Evacuation Safe Zones
                </h2>
                <p className="text-xs font-mono text-[#A83B4D] mt-0.5">
                  {fixtures.length} Safe Zones in Katipunan
                </p>
              </div>
            </div>

            <CivilianButton
              type="button"
              variant="primary"
              size="sm"
              onClick={() => navigate('/civilian/live-map')}
              icon={<Maximize2 className="w-4 h-4" />}
              className="whitespace-nowrap tracking-wide text-xs font-mono uppercase"
            >
              OPEN LIVE MAP
            </CivilianButton>
          </div>

          {/* Safe Zone Legend */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 text-xs font-mono text-[#670626]">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#F7F1EA]/80 border border-[#670626]/15 font-bold whitespace-nowrap">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 border border-white shrink-0" />
              <span>Your Position</span>
            </span>
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#F7F1EA]/80 border border-[#670626]/15 font-bold whitespace-nowrap">
              <span className="w-2.5 h-2.5 rounded-full bg-sky-600 border border-white shrink-0" />
              <span>Safe Zones ({fixtures.length})</span>
            </span>
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#F7F1EA]/80 border border-[#670626]/15 font-bold whitespace-nowrap">
              <span className="w-2.5 h-2.5 rounded-full bg-[#670626] border border-white shrink-0" />
              <span>My Reports ({myReports.length})</span>
            </span>
          </div>

          {/* Embedded Satellite Evacuation Map */}
          <div className="h-[320px] sm:h-[380px] lg:h-[430px] w-full rounded-xl overflow-hidden border border-[#670626]/20 bg-[#E9D9D0] relative">
            <SatelliteCommandMap
              markers={markers}
              centerLat={coords.latitude}
              centerLng={coords.longitude}
              roleFilter="Civilian"
              isMinimap={true}
              onExpandMap={() => navigate('/civilian/live-map')}
              className="h-full w-full"
            />
          </div>
        </section>

        {/* RIGHT COLUMN: REPORT INCIDENT CARD + CLEAN STATUS TRACKING */}
        <section
          aria-label="Report Incident"
          className="lg:col-span-5 clay-surface p-5 sm:p-6 rounded-2xl bg-[#F7F1EA] text-[#670626] border border-[#670626]/15 shadow-[0_16px_38px_rgba(74,4,26,0.28),inset_0_1px_0_rgba(255,255,255,0.85)] flex flex-col justify-between gap-5"
        >
          <div className="flex flex-col gap-4">
            <div className="border-b border-[#670626]/15 pb-3.5">
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#A83B4D]">
                Emergency Dispatch
              </span>
              <h2 className="text-2xl font-black text-[#670626] tracking-tight mt-0.5">
                Report Incident
              </h2>
            </div>

            {/* GPS Lock Readout Well */}
            <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-mono font-bold text-[#670626]">
                  <MapPin className="w-4 h-4 text-[#A83B4D] flex-shrink-0" />
                  <span>GPS Lock</span>
                </div>
                <button
                  type="button"
                  onClick={handleResyncGps}
                  className="text-xs font-mono font-bold text-[#670626] hover:text-[#4A041A] underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isResyncingGps ? 'animate-spin' : ''}`} />
                  <span>Re-sync</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                <span className="font-black text-[#670626]">
                  {coords.latitude.toFixed(5)}, {coords.longitude.toFixed(5)}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold">
                  ±{Math.round(coords.accuracy)}m
                </span>
              </div>
              <div className="text-xs font-medium text-[#670626]/90 truncate">
                {currentStreetAddress}
              </div>
            </div>

            {gpsWarning && (
              <div className="p-3 rounded-xl bg-[#670626] text-[#F7F1EA] text-xs font-medium">
                {gpsWarning}
              </div>
            )}

            {/* Personal Contact Optional Check & Stored Text Input (NO tel: links) */}
            <div className="p-3.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2.5">
              <label htmlFor="civilian-include-contact-check" className="flex items-center gap-2 text-xs font-mono font-bold text-[#670626] cursor-pointer">
                <input
                  id="civilian-include-contact-check"
                  name="includeContactCheck"
                  type="checkbox"
                  checked={includeContactCheck}
                  onChange={(e) => setIncludeContactCheck(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#670626] cursor-pointer"
                />
                <span>Contact Number (Optional)</span>
              </label>

              {includeContactCheck && (
                <input
                  id="civilian-reporter-contact-number"
                  name="reporterContactNumber"
                  type="text"
                  aria-label="Contact Number (Optional)"
                  value={reporterContactNumber}
                  onChange={(e) => handleContactChange(e.target.value)}
                  placeholder="e.g. 0917 123 4567"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7F1EA] border border-[#670626]/25 text-sm font-mono text-[#670626] placeholder-[#A83B4D]/60 focus:outline-none focus:border-[#670626]"
                />
              )}
            </div>

            {/* One-Tap Incident Primary CTA */}
            <button
              type="button"
              onClick={handleQuickIncidentTrigger}
              className="w-full min-h-[72px] px-6 py-4 rounded-2xl bg-[#670626] hover:bg-[#4A041A] active:scale-[0.99] text-[#F7F1EA] shadow-[0_12px_28px_rgba(74,4,26,0.38)] border border-[#A83B4D]/50 transition-all flex items-center justify-center gap-4 cursor-pointer"
              aria-label="One-Tap Incident Camera Trigger"
            >
              <div className="w-11 h-11 rounded-xl bg-[#F7F1EA]/15 border border-[#F7F1EA]/25 flex items-center justify-center flex-shrink-0">
                <Camera className="w-6 h-6 text-[#F7F1EA]" />
              </div>
              <div className="flex flex-col text-left">
                <span className="font-black text-lg tracking-wide leading-none">
                  One-Tap Incident
                </span>
                <span className="text-xs font-mono text-[#E9D9D0] mt-1">
                  Live camera &amp; 1-BPM beacon
                </span>
              </div>
            </button>

            {/* Detailed Report Secondary CTA */}
            <Link
              to="/civilian/report"
              className="w-full py-3 px-4 rounded-xl bg-[#E9D9D0] hover:bg-[#670626] text-[#670626] hover:text-[#F7F1EA] border border-[#670626]/25 text-sm font-bold transition-all flex items-center justify-center gap-2 min-h-[46px]"
            >
              <FileText className="w-4 h-4" />
              <span>Detailed Report</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>

          {/* Clean Status Tracking Panel */}
          <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#670626] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#A83B4D]" />
                <span>Report Status</span>
              </span>
              <Link
                to="/civilian/my-reports"
                className="text-xs font-mono font-bold text-[#670626] hover:text-[#4A041A] underline inline-flex items-center gap-1"
              >
                <span>My Reports ({myReports.length})</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {latestReport && latestStatus ? (
              <Link
                to="/civilian/my-reports"
                className="p-3 rounded-xl bg-[#F7F1EA] border border-[#670626]/20 hover:border-[#670626] transition-colors flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-black text-[#A83B4D]">
                    #{latestReport.referenceCode}
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border inline-flex items-center gap-1.5 ${latestStatus.badgeClass}`}
                  >
                    <span className={`w-2 h-2 rounded-full ${latestStatus.dotClass}`} />
                    <span>{latestStatus.pillLabel}</span>
                  </span>
                </div>
                <span className="text-sm font-bold text-[#670626] truncate">
                  {latestReport.title}
                </span>
              </Link>
            ) : (
              <div className="p-3 rounded-xl bg-[#F7F1EA] border border-[#670626]/15 flex items-center gap-2.5 text-xs text-[#A83B4D]">
                <ShieldCheck className="w-4 h-4 text-[#670626] flex-shrink-0" />
                <span>No reports yet.</span>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 1-Tap Incident Camera Modal */}
      <CameraCaptureModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCapture={handleQuickReport}
        title="Report Incident Camera"
        instructionText="Take a live scene photo."
        externalCoords={coords}
      />
    </div>
  );
};

export default CivilianDashboard;
