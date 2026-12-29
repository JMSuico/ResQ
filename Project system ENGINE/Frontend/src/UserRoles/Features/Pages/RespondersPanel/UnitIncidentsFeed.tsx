// [Layer: UserRoles/Features/Pages/RespondersPanel]
// Responsibility: Operational Field Dispatches feed allocated to RHU Medic, BFP Fire, and PNP Police.
// Displays dispatch telemetry, accurate radar pointer icons, GPS navigation to Live Map, Mark Responded action,
// PostgreSQL-backed 40-slot evidence gallery with live Add Evidence upload, and ResponderClosureEvidenceModal closure workflow.
// Strictly uses arrow lambda functions (=>), ZERO 'any', ZERO emojis, pure lucide-react icons, and @/Shared + @/Hooks primitives.

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useSession,
  useValueRefreshAuto,
  useDebounce,
  usePagination,
  useReportEventBus
} from '@/Hooks';
import {
  getAgencyReports,
  getReportEvidences,
  uploadReportEvidence,
  ReportEvidenceRecordDto,
  ReportItem,
  ClosureEvidenceSubmissionResult
} from '@/Endpoints/reportsApi';
import {
  DispatchRequestRecord,
  getDispatchRequests,
  respondToAdminDeployOrder,
  updateDispatchRequestStatus
} from '@/Endpoints/responderOpsApi';
import { parseUtcTimestamp } from '@/Endpoints/analyticsApi';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import {
  ImageLightboxModal,
  AuthenticatedImage,
  AuthenticatedVideo,
  SearchBar,
  TableCardToggle,
  useTableCardView,
  DefaultFloatingModalCard,
  Dropdown,
  ResponderClosureEvidenceModal,
  isIncidentVisibleToViewer,
  NON_INCIDENT_POINTER_META,
  resolvePointerCategory,
  resolveIncidentBeaconVisual,
  normalizeIncidentSeverity,
  resolveSeverityBadgeClasses
} from '@/Shared';
import { ResponderButton } from './Shared/ResponderButton';
import {
  DeclineDispatchConfirmModal,
  DeclineDispatchConfirmPayload
} from './Shared/DeclineDispatchConfirmModal';
import { formatGpsCoord, formatRelativeTime } from '@/Libs/Assets/formatters';
import {
  Ambulance,
  Flame,
  Shield,
  AlertTriangle,
  CheckCircle2,
  Clock,
  MapPin,
  Building,
  User,
  Navigation,
  Camera,
  Radio,
  Zap,
  Eye,
  Lock,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  Video,
  Timer,
  Upload,
  Plus,
  Phone,
  Check,
  X
} from 'lucide-react';

export interface EvidenceMediaItem {
  id: string;
  slotIndex: number;
  url: string;
  mediaType: 'image' | 'video';
  caption: string;
  capturedAtFormatted: string;
  capturedAtIso: string;
  uploadedBy: string;
}

type NormalizedAgencyUnit = 'RHU' | 'FIRE' | 'PNP';
type FilterTabMode = 'ALL' | 'CRITICAL' | 'ACTIVE' | 'IN_PROGRESS' | 'RESOLVED';
type SortMode = 'CRITICAL_FIRST' | 'NEWEST_FIRST' | 'OLDEST_FIRST' | 'STATUS_ORDER';

const MAX_EVIDENCE_SLOTS = 40;
const MAX_EVIDENCE_IMAGE_WIDTH = 1280;
const EVIDENCE_JPEG_QUALITY = 0.82;

const compressEvidenceImageFile = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read evidence photo file.'));
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawDataUrl) {
        reject(new Error('Empty image data.'));
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawDataUrl);
      img.onload = () => {
        const scale = img.width > MAX_EVIDENCE_IMAGE_WIDTH ? MAX_EVIDENCE_IMAGE_WIDTH / img.width : 1;
        const targetW = Math.max(1, Math.round(img.width * scale));
        const targetH = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        resolve(canvas.toDataURL('image/jpeg', EVIDENCE_JPEG_QUALITY));
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });

const normalizeAgencyUnit = (rawUnit?: string | null): NormalizedAgencyUnit => {
  const upper = (rawUnit || '').trim().toUpperCase();
  if (upper === 'FIRE' || upper === 'BFP' || upper.includes('FIRE') || upper.includes('BFP')) return 'FIRE';
  if (
    upper === 'PNP' ||
    upper === 'SECURITY' ||
    upper === 'POLICE' ||
    upper.includes('PNP') ||
    upper.includes('SECURITY') ||
    upper.includes('POLICE')
  ) {
    return 'PNP';
  }
  return 'RHU';
};

const isIncidentNonIncident = (inc: ReportItem): boolean =>
  (inc.pointerIconType || '').trim().toLowerCase() === 'non-incident' ||
  (inc.aiVerificationStatus || '').trim().toLowerCase() === 'ai_non_incident_flagged' ||
  resolvePointerCategory({
    category: inc.category,
    title: inc.title,
    description: inc.note,
    pointerIconType: inc.pointerIconType,
    aiVerificationStatus: inc.aiVerificationStatus
  }).code === 'NON_INCIDENT';

const isIncidentClosedOrRejected = (inc: ReportItem): boolean => {
  const lower = (inc.status || '').trim().toLowerCase();
  return (
    lower === 'resolved' ||
    lower === 'closed' ||
    lower === 'completed' ||
    lower === 'rejected' ||
    lower === 'declined' ||
    Boolean(inc.resolvedAt || inc.closedAt)
  );
};

const isInProgressStatus = (status?: string | null): boolean => {
  const lower = (status || '').trim().toLowerCase();
  return (
    lower === 'inprogress' ||
    lower === 'in_progress' ||
    lower === 'working progress' ||
    lower === 'workingprogress'
  );
};

export const formatExactTimestampWithSeconds = (dateInput?: string | Date | null): string => {
  const d = dateInput ? new Date(dateInput) : new Date();
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const year = validDate.getFullYear();
  const month = String(validDate.getMonth() + 1).padStart(2, '0');
  const day = String(validDate.getDate()).padStart(2, '0');
  const rawHours = validDate.getHours();
  const ampm = rawHours >= 12 ? 'PM' : 'AM';
  const hours12 = rawHours % 12 === 0 ? 12 : rawHours % 12;
  const hoursStr = String(hours12).padStart(2, '0');
  const minutesStr = String(validDate.getMinutes()).padStart(2, '0');
  const secondsStr = String(validDate.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hoursStr}:${minutesStr}:${secondsStr} ${ampm}`;
};

const resolveUnitStatusBadge = (inc: ReportItem): {
  bg: string;
  text: string;
  border: string;
  dot: string;
  label: string;
} => {
  const raw = (inc.status || 'Submitted').trim();
  const lower = raw.toLowerCase();

  if (lower === 'rejected' || lower === 'declined') {
    return {
      bg: 'bg-[#670626]',
      text: 'text-[#F7F1EA]',
      border: 'border-[#670626]',
      dot: 'bg-[#FFD9DD]',
      label: 'Rejected'
    };
  }
  if (
    lower === 'resolved' ||
    lower === 'closed' ||
    lower === 'completed' ||
    Boolean(inc.resolvedAt || inc.closedAt)
  ) {
    return {
      bg: 'bg-emerald-100',
      text: 'text-emerald-900',
      border: 'border-emerald-700/35',
      dot: 'bg-emerald-600',
      label: 'Done'
    };
  }
  if (lower === 'inprogress' || lower === 'in_progress' || lower === 'working progress') {
    return {
      bg: 'bg-amber-100',
      text: 'text-amber-900',
      border: 'border-amber-700/35',
      dot: 'bg-amber-600 animate-pulse',
      label: 'Working Progress'
    };
  }
  if (
    lower === 'allocated' ||
    lower === 'dispatched' ||
    lower === 'enroute' ||
    lower === 'onscene' ||
    Boolean(inc.allocatedUnitCode)
  ) {
    return {
      bg: 'bg-[#A83B4D]',
      text: 'text-[#F7F1EA]',
      border: 'border-[#A83B4D]',
      dot: 'bg-[#F7F1EA]',
      label: lower === 'enroute' ? 'En Route' : lower === 'onscene' ? 'On Scene' : 'Dispatched'
    };
  }
  if (lower === 'verified' || lower === 'responded') {
    const isAiApproved =
      Boolean(inc.aiAutoApproved) ||
      String(inc.aiVerificationStatus || '').trim().toLowerCase() === 'autoapproved';
    return {
      bg: 'bg-sky-100',
      text: 'text-sky-900',
      border: 'border-sky-700/35',
      dot: 'bg-sky-600',
      label: lower === 'responded' ? 'Responded' : isAiApproved ? 'AI Auto-Approved' : 'Manual Approved'
    };
  }
  return {
    bg: 'bg-[#E9D9D0]',
    text: 'text-[#670626]',
    border: 'border-[#A83B4D]/45',
    dot: 'bg-[#670626]',
    label: 'Submitted'
  };
};

const mapApiEvidenceToMediaItem = (
  ev: ReportEvidenceRecordDto,
  index: number,
  fallbackId: string
): EvidenceMediaItem => {
  const ts = ev.createdAtUtc || ev.createdAt || new Date().toISOString();
  const resolvedUrl = ev.url || ev.dataUrl || ev.filePath || '';
  const isVideo =
    (ev.mediaType || '').toLowerCase() === 'video' ||
    resolvedUrl.startsWith('data:video/');
  return {
    id: ev.id || `ev-${fallbackId}-${index + 1}`,
    slotIndex: index + 1,
    url: resolvedUrl,
    mediaType: isVideo ? 'video' : 'image',
    caption: ev.caption || `Evidence #${index + 1}`,
    capturedAtFormatted: formatExactTimestampWithSeconds(ts),
    capturedAtIso: ts,
    uploadedBy: ev.uploadedByName || 'Responder'
  };
};

const IncidentPointerBadge: React.FC<{
  incident: ReportItem;
}> = ({ incident }) => {
  const isNonIncidentHint =
    (incident.pointerIconType || '').trim().toLowerCase() === 'non-incident';
  const meta = isNonIncidentHint
    ? NON_INCIDENT_POINTER_META
    : resolvePointerCategory({
        category: incident.category,
        title: incident.title,
        description: incident.note,
        severity: incident.severity,
        pointerIconType: incident.pointerIconType,
        id: incident.id
      });
  const beacon = resolveIncidentBeaconVisual(
    {
      category: incident.category,
      title: incident.title,
      description: incident.note,
      severity: incident.severity,
      pointerIconType: incident.pointerIconType
    },
    meta,
    false
  );
  const isNonIncident = meta.code === 'NON_INCIDENT' || isNonIncidentHint;
  const CategoryIcon = meta.icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg font-mono text-xs font-bold ${
        isNonIncident
          ? 'bg-slate-100 border border-slate-300 text-slate-700'
          : 'bg-[#F7F1EA] border border-[#670626]/20 text-[#670626]'
      }`}
      title={beacon.ariaLabel}
    >
      <span
        className="w-5 h-5 rounded-full flex items-center justify-center text-white flex-shrink-0 border border-[#F7F1EA] shadow-sm"
        style={{ backgroundColor: isNonIncident ? NON_INCIDENT_POINTER_META.color : beacon.bgColor }}
      >
        {isNonIncident ? (
          <User className="w-3 h-3" aria-label={beacon.ariaLabel} />
        ) : (
          <CategoryIcon className="w-3 h-3" aria-label={beacon.ariaLabel} />
        )}
      </span>
      <span className="truncate">
        {isNonIncident ? NON_INCIDENT_POINTER_META.shortLabel : beacon.kindLabel}
      </span>
    </span>
  );
};

const renderReadonlyRespondedBadge = (inc: ReportItem, compact = false): React.ReactNode => {
  const statusLower = (inc.status || '').trim().toLowerCase();
  const isRespondedOrDone =
    statusLower === 'responded' ||
    statusLower === 'resolved' ||
    statusLower === 'closed' ||
    statusLower === 'completed' ||
    Boolean(inc.resolvedAt || inc.closedAt);
  const isRejected = statusLower === 'rejected' || statusLower === 'declined';
  const isWorkingProgress = isInProgressStatus(inc.status);

  const badgeClasses = isRespondedOrDone
    ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
    : isRejected
    ? 'bg-rose-100 text-rose-900 border-rose-700/35'
    : isWorkingProgress
    ? 'bg-amber-100 text-amber-900 border-amber-700/35'
    : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/25';

  const label = isRespondedOrDone
    ? 'Responded'
    : isRejected
    ? 'Rejected'
    : isWorkingProgress
    ? 'In Progress'
    : 'Pending';

  return (
    <span
      aria-readonly="true"
      className={`inline-flex items-center gap-1.5 rounded-xl font-mono font-black border select-none cursor-default ${
        compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs'
      } ${badgeClasses}`}
      title={
        isRespondedOrDone
          ? 'Read-only status: Responded'
          : `Read-only dispatch status: ${label}`
      }
    >
      <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
};

export const UnitIncidentsFeed: React.FC = () => {
  const { session } = useSession();
  const navigate = useNavigate();

  const rawUnit =
    session?.unit && session.unit !== 'None'
      ? session.unit
      : (typeof window !== 'undefined' ? sessionStorage.getItem('resqtrack_unit') : null) || 'RHU';
  const activeAgencyUnit = normalizeAgencyUnit(rawUnit);

  const [incidents, setIncidents] = useState<ReportItem[]>([]);
  const [dispatchRequests, setDispatchRequests] = useState<DispatchRequestRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [filterMode, setFilterMode] = useState<FilterTabMode>('ALL');
  const [sortMode, setSortMode] = useState<SortMode>('CRITICAL_FIRST');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const debouncedSearch = useDebounce(searchQuery, 250);
  const { viewMode, setViewMode } = useTableCardView('card');

  const [actionSuccessToast, setActionSuccessToast] = useState<string | null>(null);
  const [selectedDetailIncident, setSelectedDetailIncident] = useState<ReportItem | null>(null);
  const [closureTargetIncident, setClosureTargetIncident] = useState<ReportItem | null>(null);
  const [respondingRequestId, setRespondingRequestId] = useState<string | null>(null);
  const [declineTargetRecord, setDeclineTargetRecord] = useState<DispatchRequestRecord | null>(null);
  const [isDecliningOrder, setIsDecliningOrder] = useState<boolean>(false);
  const [declineError, setDeclineError] = useState<string | null>(null);

  const [evidenceModalIncident, setEvidenceModalIncident] = useState<ReportItem | null>(null);
  const [evidenceMap, setEvidenceMap] = useState<Record<string, EvidenceMediaItem[]>>({});
  const [selectedEvidenceSlot, setSelectedEvidenceSlot] = useState<number>(0);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);
  const [lightboxTitle, setLightboxTitle] = useState<string>('Field Incident Photographic Evidence');

  const [pendingEvidenceDataUrl, setPendingEvidenceDataUrl] = useState<string>('');
  const [pendingEvidenceCaption, setPendingEvidenceCaption] = useState<string>('');
  const [isCompressingUpload, setIsCompressingUpload] = useState<boolean>(false);
  const [isUploadingEvidence, setIsUploadingEvidence] = useState<boolean>(false);
  const galleryFileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setActionSuccessToast(msg);
    window.setTimeout(() => setActionSuccessToast(null), 3500);
  }, []);

  const refreshEvidencesForIncident = useCallback(async (inc: ReportItem) => {
    try {
      const apiEvidences = await getReportEvidences(inc.id);
      const list: EvidenceMediaItem[] = Array.isArray(apiEvidences)
        ? apiEvidences
            .map((ev, idx) => mapApiEvidenceToMediaItem(ev, idx, inc.id))
            .filter((item) => Boolean(item.url))
        : [];
      if (inc.imageUrl && !list.some((item) => item.url === inc.imageUrl)) {
        list.unshift({
          id: `ev-primary-${inc.id}`,
          slotIndex: 1,
          url: inc.imageUrl,
          mediaType: 'image',
          caption: `${inc.referenceCode} — Initial Field Capture`,
          capturedAtFormatted: formatExactTimestampWithSeconds(inc.createdAt),
          capturedAtIso: inc.createdAt || new Date().toISOString(),
          uploadedBy: inc.reporterName || 'Reporter'
        });
      }
      const reindexed = list.map((item, idx) => ({ ...item, slotIndex: idx + 1 }));
      setEvidenceMap((prev) => ({ ...prev, [inc.id]: reindexed }));
    } catch {
      if (inc.imageUrl) {
        setEvidenceMap((prev) => ({
          ...prev,
          [inc.id]: [
            {
              id: `ev-primary-${inc.id}`,
              slotIndex: 1,
              url: inc.imageUrl || '',
              mediaType: 'image',
              caption: `${inc.referenceCode} — Initial Field Capture`,
              capturedAtFormatted: formatExactTimestampWithSeconds(inc.createdAt),
              capturedAtIso: inc.createdAt || new Date().toISOString(),
              uploadedBy: inc.reporterName || 'Reporter'
            }
          ]
        }));
      }
    }
  }, []);

  const loadIncidents = useCallback(async () => {
    try {
      const [data, requestsData] = await Promise.all([
        getAgencyReports(activeAgencyUnit),
        getDispatchRequests().catch(() => [] as DispatchRequestRecord[])
      ]);
      const reportList = Array.isArray(data) ? data : [];
      setIncidents(reportList);
      setDispatchRequests(Array.isArray(requestsData) ? requestsData : []);
      await Promise.all(reportList.slice(0, 20).map((inc) => refreshEvidencesForIncident(inc)));
    } catch (err) {
      console.error('Failed to load agency incident dispatches:', err);
      setIncidents([]);
    } finally {
      setLoading(false);
    }
  }, [activeAgencyUnit, refreshEvidencesForIncident]);

  useValueRefreshAuto(loadIncidents, {
    intervalMs: 6000,
    enabled: true
  });

  useEffect(() => {
    void loadIncidents();
  }, [loadIncidents]);

  useReportEventBus(() => {
    void loadIncidents();
  });

  const findActiveDeployRequest = useCallback(
    (inc: ReportItem): DispatchRequestRecord | null => {
      const candidates = dispatchRequests.filter((req) => {
        if (req.status !== 'DEPLOY' && req.status !== 'TO BE DEPLOYED') return false;
        const idMatch = Boolean(req.incidentId) && req.incidentId === inc.id;
        const codeMatch =
          Boolean(req.incidentCode) &&
          Boolean(inc.referenceCode) &&
          req.incidentCode.toLowerCase() === inc.referenceCode.toLowerCase();
        return idMatch || codeMatch;
      });
      if (candidates.length === 0) return null;
      const unitExact = candidates.find((req) => {
        const rawTarget = req.targetUnit || req.originUnit || '';
        return rawTarget ? normalizeAgencyUnit(rawTarget) === activeAgencyUnit : false;
      });
      return unitExact || candidates[0];
    },
    [dispatchRequests, activeAgencyUnit]
  );

  const handleAcceptDeployOrder = async (
    inc: ReportItem,
    req: DispatchRequestRecord,
    e?: React.MouseEvent
  ) => {
    e?.stopPropagation();
    setRespondingRequestId(req.id);
    try {
      const updated = await respondToAdminDeployOrder(req.id, 'ACCEPT');
      if (updated) {
        showToast(`Accepted ${inc.referenceCode} -> DEPLOY.`);
        await loadIncidents();
      } else {
        showToast('Failed to accept deploy order.');
      }
    } catch {
      showToast('Failed to accept deploy order.');
    } finally {
      setRespondingRequestId(null);
    }
  };

  const openDeclineModal = (req: DispatchRequestRecord, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setDeclineError(null);
    setDeclineTargetRecord(req);
  };

  const handleConfirmDeclineOrder = async ({
    declineReason,
    isAutoDeclined
  }: DeclineDispatchConfirmPayload): Promise<void> => {
    if (!declineTargetRecord) return;
    setIsDecliningOrder(true);
    setDeclineError(null);
    try {
      const updated = await respondToAdminDeployOrder(
        declineTargetRecord.id,
        'DECLINE',
        declineReason,
        isAutoDeclined
      );
      if (updated) {
        await loadIncidents();
        showToast(
          isAutoDeclined
            ? `Auto-declined ${updated.incidentCode} for Admin rerouting.`
            : `Declined ${updated.incidentCode}.`
        );
        setDeclineTargetRecord(null);
      } else {
        const msg = 'Order decline failed.';
        setDeclineError(msg);
        showToast(msg);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Order decline failed.';
      setDeclineError(msg);
      showToast(msg);
    } finally {
      setIsDecliningOrder(false);
    }
  };

  const renderDispatchOrderActions = (
    inc: ReportItem,
    activeDeployReq: DispatchRequestRecord | null,
    size: 'xs' | 'sm',
    compactBadge: boolean = false
  ): React.ReactNode => {
    if (!activeDeployReq) {
      return renderReadonlyRespondedBadge(inc, compactBadge);
    }
    if (activeDeployReq.status === 'TO BE DEPLOYED') {
      return (
        <>
          <ResponderButton
            type="button"
            variant="action-green"
            size={size}
            isLoading={respondingRequestId === activeDeployReq.id}
            onClick={(e) => void handleAcceptDeployOrder(inc, activeDeployReq, e)}
            icon={<Check className={size === 'xs' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />}
          >
            Accept
          </ResponderButton>
          <ResponderButton
            type="button"
            variant="danger"
            size={size}
            onClick={(e) => openDeclineModal(activeDeployReq, e)}
            icon={<X className={size === 'xs' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />}
          >
            Decline
          </ResponderButton>
        </>
      );
    }
    return (
      <ResponderButton
        type="button"
        variant="action-green"
        size={size}
        isLoading={respondingRequestId === activeDeployReq.id}
        onClick={(e) => void handleMarkResponded(inc, activeDeployReq, e)}
        icon={<CheckCircle2 className={size === 'xs' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />}
      >
        Mark Responded
      </ResponderButton>
    );
  };

  const handleMarkResponded = async (
    inc: ReportItem,
    req: DispatchRequestRecord,
    e?: React.MouseEvent
  ) => {
    e?.stopPropagation();
    setRespondingRequestId(req.id);
    try {
      const updated = await updateDispatchRequestStatus(
        req.id,
        'RESPONDED',
        'Responder unit confirmed on-scene response.'
      );
      if (updated) {
        showToast(`Marked ${inc.referenceCode} as Responded.`);
        await loadIncidents();
      } else {
        showToast('Failed to mark incident as Responded.');
      }
    } catch {
      showToast('Failed to mark incident as Responded.');
    } finally {
      setRespondingRequestId(null);
    }
  };

  const handleGalleryFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsCompressingUpload(true);
    try {
      const compressed = await compressEvidenceImageFile(file);
      setPendingEvidenceDataUrl(compressed);
    } catch {
      showToast('Unable to read selected photo.');
    } finally {
      setIsCompressingUpload(false);
    }
  };

  const handleUploadGalleryEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evidenceModalIncident) return;
    if (!pendingEvidenceDataUrl) {
      showToast('Choose an evidence photo first.');
      return;
    }
    setIsUploadingEvidence(true);
    try {
      const nextSlot = (evidenceMap[evidenceModalIncident.id]?.length || 0) + 1;
      await uploadReportEvidence(
        evidenceModalIncident.id,
        pendingEvidenceDataUrl,
        pendingEvidenceCaption.trim() ||
          `${activeAgencyUnit} Field Evidence #${nextSlot} (${evidenceModalIncident.referenceCode})`
      );
      setPendingEvidenceDataUrl('');
      setPendingEvidenceCaption('');
      if (galleryFileInputRef.current) {
        galleryFileInputRef.current.value = '';
      }
      await refreshEvidencesForIncident(evidenceModalIncident);
      setSelectedEvidenceSlot(Math.max(0, nextSlot - 1));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              type: 'EVIDENCE_UPLOADED',
              id: evidenceModalIncident.id,
              reportId: evidenceModalIncident.id
            }
          })
        );
      }
      showToast(`Uploaded evidence #${nextSlot} for ${evidenceModalIncident.referenceCode}.`);
    } catch {
      showToast('Failed to upload evidence photo.');
    } finally {
      setIsUploadingEvidence(false);
    }
  };

  const agencyBadge = useMemo(() => {
    switch (activeAgencyUnit) {
      case 'FIRE':
        return {
          label: 'BFP Fire Protection',
          pageTitle: 'Dispatches',
          code: 'BFP-FIRE',
          badgeClass: 'bg-orange-100 text-orange-900 border-orange-700/35',
          icon: Flame,
          accent: 'border-l-orange-600'
        };
      case 'PNP':
        return {
          label: 'PNP Dispatch',
          pageTitle: 'Dispatches',
          code: 'PNP-POL',
          badgeClass: 'bg-blue-100 text-[#1D4ED8] border-blue-700/35',
          icon: Shield,
          accent: 'border-l-blue-700'
        };
      case 'RHU':
      default:
        return {
          label: 'RHU EMS',
          pageTitle: 'Dispatches',
          code: 'RHU-EMS',
          badgeClass: 'bg-sky-100 text-sky-900 border-sky-700/35',
          icon: Ambulance,
          accent: 'border-l-sky-600'
        };
    }
  }, [activeAgencyUnit]);

  const getEffectiveStatus = useCallback((inc: ReportItem): string => inc.status, []);

  const scopedIncidents = useMemo(
    () =>
      incidents.filter((inc) =>
        isIncidentVisibleToViewer(
          {
            id: inc.id,
            visibilityScope: inc.visibilityScope,
            involvedAgencies: inc.involvedAgencies,
            recommendedAgency: inc.recommendedAgencyUnit,
            category: inc.category,
            title: inc.title,
            description: inc.note,
            allocatedUnitCode: inc.allocatedUnitCode,
            dispatchedUnits: inc.dispatchedUnits
          },
          activeAgencyUnit
        )
      ),
    [incidents, activeAgencyUnit]
  );

  const allCount = scopedIncidents.length;

  const criticalCount = useMemo(
    () =>
      scopedIncidents.filter((i) => {
        const sev = normalizeIncidentSeverity(i.severity);
        return sev === 'Critical' || sev === 'High';
      }).length,
    [scopedIncidents]
  );

  const activeCount = useMemo(
    () =>
      scopedIncidents.filter((i) => {
        const st = getEffectiveStatus(i);
        return (
          st === 'Submitted' ||
          st === 'Reported' ||
          st === 'Verified' ||
          st === 'Allocated' ||
          st === 'Dispatched' ||
          st === 'EnRoute' ||
          st === 'OnScene' ||
          st === 'Responded' ||
          isInProgressStatus(st)
        );
      }).length,
    [scopedIncidents, getEffectiveStatus]
  );

  const inProgressCount = useMemo(
    () => scopedIncidents.filter((i) => isInProgressStatus(getEffectiveStatus(i))).length,
    [scopedIncidents, getEffectiveStatus]
  );

  const resolvedCount = useMemo(
    () =>
      scopedIncidents.filter((i) => {
        const st = getEffectiveStatus(i);
        return st === 'Resolved' || st === 'Closed' || Boolean(i.resolvedAt || i.closedAt);
      }).length,
    [scopedIncidents, getEffectiveStatus]
  );

  const filteredAndSortedIncidents = useMemo(() => {
    const filtered = scopedIncidents.filter((inc) => {
      const effectiveStatus = getEffectiveStatus(inc);

      const normalizedSev = normalizeIncidentSeverity(inc.severity);
      if (filterMode === 'CRITICAL' && normalizedSev !== 'Critical' && normalizedSev !== 'High') {
        return false;
      }
      if (
        filterMode === 'ACTIVE' &&
        effectiveStatus !== 'Submitted' &&
        effectiveStatus !== 'Reported' &&
        effectiveStatus !== 'Verified' &&
        effectiveStatus !== 'Allocated' &&
        effectiveStatus !== 'Dispatched' &&
        effectiveStatus !== 'EnRoute' &&
        effectiveStatus !== 'OnScene' &&
        effectiveStatus !== 'Responded' &&
        !isInProgressStatus(effectiveStatus)
      ) {
        return false;
      }
      if (filterMode === 'IN_PROGRESS' && !isInProgressStatus(effectiveStatus)) {
        return false;
      }
      if (
        filterMode === 'RESOLVED' &&
        effectiveStatus !== 'Resolved' &&
        effectiveStatus !== 'Closed' &&
        !inc.resolvedAt &&
        !inc.closedAt
      ) {
        return false;
      }

      if (debouncedSearch.trim()) {
        const q = debouncedSearch.toLowerCase();
        const refMatch = inc.referenceCode?.toLowerCase().includes(q);
        const titleMatch = inc.title?.toLowerCase().includes(q);
        const locMatch = inc.locationLabel?.toLowerCase().includes(q);
        const reporterMatch = inc.reporterName?.toLowerCase().includes(q);
        const contactMatch = inc.reporterContactNumber?.toLowerCase().includes(q);
        const catMatch = inc.category?.toLowerCase().includes(q);
        if (!refMatch && !titleMatch && !locMatch && !reporterMatch && !contactMatch && !catMatch) {
          return false;
        }
      }

      return true;
    });

    const severityRank: Record<string, number> = {
      Critical: 4,
      High: 3,
      Medium: 2,
      Low: 1
    };

    const statusRank: Record<string, number> = {
      Allocated: 1,
      EnRoute: 2,
      OnScene: 3,
      Responded: 4,
      Resolved: 5,
      Closed: 6
    };

    return [...filtered].sort((a, b) => {
      if (sortMode === 'CRITICAL_FIRST') {
        const diff =
          (severityRank[normalizeIncidentSeverity(b.severity)] || 0) -
          (severityRank[normalizeIncidentSeverity(a.severity)] || 0);
        if (diff !== 0) return diff;
        return (
          (parseUtcTimestamp(b.createdAt)?.getTime() ?? new Date(b.createdAt).getTime()) -
          (parseUtcTimestamp(a.createdAt)?.getTime() ?? new Date(a.createdAt).getTime())
        );
      }
      if (sortMode === 'NEWEST_FIRST') {
        return (
          (parseUtcTimestamp(b.createdAt)?.getTime() ?? new Date(b.createdAt).getTime()) -
          (parseUtcTimestamp(a.createdAt)?.getTime() ?? new Date(a.createdAt).getTime())
        );
      }
      if (sortMode === 'OLDEST_FIRST') {
        return (
          (parseUtcTimestamp(a.createdAt)?.getTime() ?? new Date(a.createdAt).getTime()) -
          (parseUtcTimestamp(b.createdAt)?.getTime() ?? new Date(b.createdAt).getTime())
        );
      }
      if (sortMode === 'STATUS_ORDER') {
        const stA = statusRank[getEffectiveStatus(a)] || 99;
        const stB = statusRank[getEffectiveStatus(b)] || 99;
        return stA - stB;
      }
      return 0;
    });
  }, [scopedIncidents, filterMode, debouncedSearch, sortMode, getEffectiveStatus]);

  const {
    currentPage,
    pageSize,
    totalPages,
    totalItems,
    paginatedItems,
    startIndex,
    endIndex,
    canNextPage,
    canPrevPage,
    nextPage,
    prevPage,
    setPageSize,
    pageSizeOptions
  } = usePagination(filteredAndSortedIncidents, {
    initialPage: 1,
    initialPageSize: 10,
    pageSizeOptions: [10, 25, 50, 100]
  });

  const copyCoordinates = (lat: number, lng: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const text = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    navigator.clipboard?.writeText(text);
    showToast(`Coordinates copied: ${text}`);
  };

  const handleNavigateGpsToTraumaBoard = (inc: ReportItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('resqtrack:map-focus', {
          detail: {
            expandMap: true,
            focusIncidentId: inc.id,
            latitude: inc.latitude,
            longitude: inc.longitude
          }
        })
      );
    }

    showToast(`Opening map for ${inc.referenceCode}`);
    navigate(`/responder?expandMap=true&focusIncidentId=${encodeURIComponent(inc.id)}`);
  };

  const openEvidenceModal = async (inc: ReportItem, e?: React.MouseEvent, triggerPicker = false) => {
    e?.stopPropagation();
    setEvidenceModalIncident(inc);
    setSelectedEvidenceSlot(0);
    setPendingEvidenceDataUrl('');
    setPendingEvidenceCaption('');
    await refreshEvidencesForIncident(inc);
    if (triggerPicker) {
      window.setTimeout(() => {
        galleryFileInputRef.current?.click();
      }, 150);
    }
  };

  const currentModalEvidences = evidenceModalIncident
    ? evidenceMap[evidenceModalIncident.id] || []
    : [];
  const activeEvidenceItem = currentModalEvidences[selectedEvidenceSlot] || null;

  return (
    <div className="flex flex-col gap-6 text-[#2B010E] select-none pb-8 w-full">
      {actionSuccessToast && (
        <div className="clay-surface fixed top-5 right-5 z-50 px-4 py-3 rounded-xl bg-[#F7F1EA] border-2 border-[#670626] text-[#670626] font-mono text-sm font-bold shadow-2xl flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-[#670626] animate-ping" />
          <span>{actionSuccessToast}</span>
        </div>
      )}

      {/* Header, KPI Telemetry & Filter Controls */}
      <div className="clay-surface p-5 bg-[#F7F1EA] border border-[#670626]/15 rounded-2xl shadow-[0_14px_34px_rgba(74,4,26,0.22)]">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span
                className={`px-3 py-1 rounded-lg text-xs font-mono font-bold border tracking-wide inline-flex items-center gap-1.5 ${agencyBadge.badgeClass}`}
              >
                <agencyBadge.icon className="w-4 h-4" />
                <span>{agencyBadge.label}</span>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-[#E9D9D0] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626]">
                Active Field Operations
              </span>
            </div>
            <h1 className="text-2xl md:text-3xl font-black text-[#670626] tracking-tight">
              {agencyBadge.pageTitle}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 font-mono text-sm">
            <div className="px-4 py-2 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col items-center">
              <span className="text-xs text-[#A83B4D] font-bold">Total</span>
              <span className="text-xl font-black text-[#670626]">{allCount}</span>
            </div>
            <div className="px-4 py-2 rounded-xl bg-rose-100 border border-rose-700/25 flex flex-col items-center">
              <span className="text-xs text-rose-800 font-bold">Critical</span>
              <span className="text-xl font-black text-rose-900">{criticalCount}</span>
            </div>
            <div className="px-4 py-2 rounded-xl bg-amber-100 border border-amber-700/25 flex flex-col items-center">
              <span className="text-xs text-amber-800 font-bold">Active</span>
              <span className="text-xl font-black text-amber-900">{activeCount}</span>
            </div>
            <div className="px-4 py-2 rounded-xl bg-emerald-100 border border-emerald-700/25 flex flex-col items-center">
              <span className="text-xs text-emerald-800 font-bold">Done</span>
              <span className="text-xl font-black text-emerald-900">{resolvedCount}</span>
            </div>
          </div>
        </div>

        {/* Filter Tabs, SearchBar, Sort & TableCardToggle */}
        <div className="mt-4 pt-4 border-t border-[#670626]/15 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 font-mono text-sm">
            <button
              type="button"
              onClick={() => setFilterMode('ALL')}
              className={`px-3.5 py-2 rounded-xl border font-bold transition-all cursor-pointer ${
                filterMode === 'ALL'
                  ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] shadow-sm'
                  : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:border-[#670626]/50'
              }`}
            >
              All ({allCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('CRITICAL')}
              className={`px-3.5 py-2 rounded-xl border font-bold transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                filterMode === 'CRITICAL'
                  ? 'bg-[#991B1B] text-white border-[#991B1B] shadow-sm'
                  : 'bg-[#E9D9D0] text-[#991B1B] border-[#670626]/20 hover:border-[#991B1B]/50'
              }`}
            >
              <AlertTriangle className="w-4 h-4" />
              <span>Critical ({criticalCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('ACTIVE')}
              className={`px-3.5 py-2 rounded-xl border font-bold transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                filterMode === 'ACTIVE'
                  ? 'bg-amber-700 text-white border-amber-700 shadow-sm'
                  : 'bg-[#E9D9D0] text-amber-900 border-[#670626]/20 hover:border-amber-700/50'
              }`}
            >
              <Zap className="w-4 h-4" />
              <span>Active ({activeCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('IN_PROGRESS')}
              className={`px-3.5 py-2 rounded-xl border font-bold transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                filterMode === 'IN_PROGRESS'
                  ? 'bg-[#A83B4D] text-[#F7F1EA] border-[#A83B4D] shadow-sm'
                  : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:border-[#A83B4D]'
              }`}
            >
              <Timer className="w-4 h-4" />
              <span>Working Progress ({inProgressCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('RESOLVED')}
              className={`px-3.5 py-2 rounded-xl border font-bold transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                filterMode === 'RESOLVED'
                  ? 'bg-emerald-700 text-white border-emerald-700 shadow-sm'
                  : 'bg-[#E9D9D0] text-emerald-900 border-[#670626]/20 hover:border-emerald-700/50'
              }`}
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Done ({resolvedCount})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full xl:w-auto">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search ref, location..."
              className="w-full sm:w-60"
            />

            <div className="flex items-center gap-1.5 bg-[#FFFBF7] border border-[#D8C1B5] rounded-xl px-3 py-2 text-sm font-mono">
              <ArrowUpDown className="w-4 h-4 text-[#A83B4D] flex-shrink-0" />
              <select
                id="unit-incidents-sort-mode"
                name="sortMode"
                aria-label="Sort Dispatches"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                className="bg-transparent text-[#670626] font-bold focus:outline-none cursor-pointer"
              >
                <option value="CRITICAL_FIRST">Sort: Severity</option>
                <option value="NEWEST_FIRST">Sort: Newest</option>
                <option value="OLDEST_FIRST">Sort: Oldest</option>
                <option value="STATUS_ORDER">Sort: Status</option>
              </select>
            </div>

            <TableCardToggle viewMode={viewMode} onChange={setViewMode} />
          </div>
        </div>
      </div>

      {/* LOADING OR EMPTY STATE */}
      {loading ? (
        <div className="clay-surface p-12 text-center text-[#670626] font-mono text-base font-bold animate-pulse bg-[#F7F1EA] border border-[#670626]/15 rounded-2xl">
          Loading dispatches...
        </div>
      ) : paginatedItems.length === 0 ? (
        <div className="clay-surface p-12 text-center bg-[#F7F1EA] border border-[#670626]/15 rounded-2xl">
          <Radio className="w-9 h-9 mx-auto mb-2.5 text-[#A83B4D]" />
          <h3 className="text-lg font-black text-[#670626] font-mono">No dispatches.</h3>
        </div>
      ) : viewMode === 'card' ? (
        <div className="flex flex-col gap-4">
          {paginatedItems.map((inc) => {
            const effectiveStatus = getEffectiveStatus(inc);
            const isResponded = effectiveStatus === 'Responded';
            const incEvidences = evidenceMap[inc.id] || [];
            const resolvedStreet = resolveDisplayLocationLabel(
              inc.locationLabel,
              inc.latitude,
              inc.longitude
            );

            const normalizedSeverity = normalizeIncidentSeverity(inc.severity);
            const isCritical = normalizedSeverity === 'Critical';
            const isHigh = normalizedSeverity === 'High';

            const severityBadge = (
              <span
                className={`px-3 py-0.5 rounded-lg text-xs font-mono tracking-wide inline-flex items-center gap-1.5 ${
                  isCritical ? 'font-black' : isHigh ? 'font-extrabold' : 'font-bold'
                } ${resolveSeverityBadgeClasses(inc.severity)}`}
              >
                {isCritical && <span className="w-2 h-2 rounded-full bg-[#670626] animate-ping" />}
                {isHigh && <AlertTriangle className="w-3.5 h-3.5 text-orange-700" />}
                <span>{normalizedSeverity}</span>
              </span>
            );

            const statusConfig = resolveUnitStatusBadge(inc);

            const cardBorder = isResponded
              ? 'border-l-4 border-l-[#10B981] border-emerald-700/30'
              : isCritical
              ? 'border-l-4 border-l-[#991B1B] border-[#670626]/20'
              : 'border-l-4 border-l-[#670626] border-[#670626]/15';

            const previewThumb = incEvidences[0]?.url || inc.imageUrl || null;

            return (
              <div
                key={inc.id}
                onClick={() => setSelectedDetailIncident(inc)}
                className={`clay-surface p-5 border bg-[#F7F1EA] rounded-2xl shadow-[0_14px_34px_rgba(74,4,26,0.2)] hover:-translate-y-0.5 transition-all duration-200 flex flex-col xl:flex-row items-start xl:items-center justify-between gap-5 cursor-pointer hover:border-[#670626]/50 ${cardBorder}`}
              >
                <div className="flex flex-col sm:flex-row items-start gap-4 w-full xl:w-auto">
                  <div
                    className="relative flex-shrink-0"
                    onClick={(e) => void openEvidenceModal(inc, e)}
                  >
                    {previewThumb ? (
                      <div className="relative group">
                        <AuthenticatedImage
                          src={previewThumb}
                          cacheKey={inc.id}
                          alt={inc.title}
                          className="w-24 h-24 sm:w-28 sm:h-28 rounded-xl object-cover border border-[#670626]/20 group-hover:border-[#670626] transition-colors"
                        />
                        <div className="absolute inset-0 bg-[#4A041A]/60 group-hover:bg-[#4A041A]/45 rounded-xl flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-xs font-mono font-bold text-[#F7F1EA]">
                          <Eye className="w-4 h-4 mb-0.5" />
                          <span>{incEvidences.length}/40</span>
                        </div>
                        {inc.isHardwareGeolocated && (
                          <span className="absolute bottom-1 right-1 px-2 py-0.5 rounded-md bg-[#F7F1EA]/95 border border-emerald-700/40 text-xs font-mono text-emerald-800 font-bold inline-flex items-center gap-1">
                            <Lock className="w-3 h-3" />
                            <span>GPS</span>
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 hover:border-[#670626] flex flex-col items-center justify-center text-[#670626] transition-colors">
                        <Camera className="w-6 h-6 mb-1 text-[#A83B4D]" />
                        <span className="text-xs font-mono text-[#670626] font-bold">
                          {incEvidences.length}/40
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <span className="font-mono text-sm font-black text-[#670626] bg-[#E9D9D0] px-2.5 py-0.5 rounded-lg border border-[#670626]/20">
                        {inc.referenceCode}
                      </span>

                      <span
                        className={`px-2.5 py-0.5 rounded-lg text-xs font-mono font-bold border tracking-wide inline-flex items-center gap-1 ${agencyBadge.badgeClass}`}
                      >
                        <agencyBadge.icon className="w-3.5 h-3.5" />
                        <span>{activeAgencyUnit}</span>
                      </span>

                      <IncidentPointerBadge incident={inc} />

                      {severityBadge}

                      <span
                        className={`px-2.5 py-0.5 rounded-lg text-xs font-mono font-bold border tracking-wide flex items-center gap-1.5 ${statusConfig.bg} ${statusConfig.text} ${statusConfig.border}`}
                      >
                        <span className={`w-2 h-2 rounded-full ${statusConfig.dot}`} />
                        <span>{statusConfig.label}</span>
                      </span>
                    </div>

                    <h2 className="text-lg sm:text-xl font-black text-[#2B010E] tracking-wide">
                      {inc.title}
                    </h2>

                    <p className="text-sm text-[#5C313E] mt-1 max-w-2xl font-sans line-clamp-2">
                      {inc.note || 'No notes.'}
                    </p>

                    {(inc.closureApprovalMode || inc.closureSummary) && (
                      <div className="mt-2.5 p-2.5 rounded-xl bg-emerald-50 border border-emerald-700/25 text-xs font-mono text-emerald-950 flex flex-col gap-1 max-w-2xl">
                        {inc.closureApprovalMode && (
                          <span className="font-black uppercase text-emerald-800">
                            Closure Mode: {inc.closureApprovalMode}
                          </span>
                        )}
                        {inc.closureSummary && (
                          <p className="font-sans text-xs text-emerald-900 line-clamp-2">
                            {inc.closureSummary}
                          </p>
                        )}
                      </div>
                    )}

                    {Array.isArray(inc.taggedColleagues) && inc.taggedColleagues.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5 max-w-2xl">
                        {inc.taggedColleagues.map((col) => (
                          <span
                            key={col.userId}
                            className="px-2 py-0.5 rounded-md bg-[#E9D9D0] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626]"
                          >
                            @{col.fullName} ({col.unit})
                          </span>
                        ))}
                      </div>
                    )}

                    {(inc.claudeSituationSummary || inc.claudeVisibleHazards) && (
                      <div className="mt-2.5 p-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-xs font-mono text-[#670626] flex flex-col gap-1 max-w-2xl">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-black">AI Scene</span>
                          <IncidentPointerBadge incident={inc} />
                        </div>
                        <p className="text-[#5C313E] font-sans text-xs line-clamp-2">
                          {inc.claudeVisibleHazards || inc.claudeSituationSummary}
                        </p>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-y-1.5 gap-x-4 mt-3 text-xs font-mono text-[#5C313E] pt-2.5 border-t border-[#670626]/12">
                      <div className="flex items-center gap-1.5 text-[#670626] font-bold">
                        <MapPin className="w-4 h-4 text-[#A83B4D]" />
                        <span
                          onClick={(e) => copyCoordinates(inc.latitude, inc.longitude, e)}
                          className="hover:underline cursor-pointer tracking-wider"
                          title="Click to copy GPS coordinates"
                        >
                          {formatGpsCoord(inc.latitude, inc.longitude)}
                        </span>
                      </div>

                      <span className="text-[#2B010E] truncate max-w-xs inline-flex items-center gap-1.5" title={resolvedStreet}>
                        <Building className="w-3.5 h-3.5 text-[#A83B4D]" />
                        <span>{resolvedStreet}</span>
                      </span>

                      <span className="inline-flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-[#A83B4D]" />
                        <span>{inc.reporterName || 'Civilian'}</span>
                      </span>

                      {inc.reporterContactNumber?.trim() && (
                        <a
                          href={`tel:${inc.reporterContactNumber.trim().replace(/\s+/g, '')}`}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1.5 text-[#670626] font-bold hover:underline"
                        >
                          <Phone className="w-3.5 h-3.5 text-[#A83B4D]" />
                          <span>Contact No.: {inc.reporterContactNumber.trim()}</span>
                        </a>
                      )}

                      <span
                        className="text-[#7A4E59] inline-flex items-center gap-1.5"
                        title={formatExactTimestampWithSeconds(inc.createdAt)}
                      >
                        <Clock className="w-3.5 h-3.5 text-[#A83B4D]" />
                        <span>{formatRelativeTime(inc.createdAt)}</span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right: Operational Dispatch Controls */}
                <div
                  className="flex flex-wrap items-center gap-2 w-full xl:w-auto justify-end pt-3 xl:pt-0 border-t xl:border-t-0 border-[#670626]/12"
                  onClick={(e) => e.stopPropagation()}
                >
                  {(() => {
                    const activeDeployReq = findActiveDeployRequest(inc);
                    const closedOrRejected = isIncidentClosedOrRejected(inc);
                    const nonIncident = isIncidentNonIncident(inc);
                    const canOperate = !closedOrRejected && !nonIncident;
                    return (
                      <>
                        <ResponderButton
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={(e) => handleNavigateGpsToTraumaBoard(inc, e)}
                          icon={<Navigation className="w-4 h-4" />}
                          title="Open Live Map focused on this dispatch"
                        >
                          Navigate
                        </ResponderButton>

                        {renderDispatchOrderActions(inc, activeDeployReq, 'sm')}

                        {canOperate && incEvidences.length < MAX_EVIDENCE_SLOTS && (
                          <ResponderButton
                            type="button"
                            variant="primary"
                            size="sm"
                            onClick={(e) => void openEvidenceModal(inc, e, true)}
                            icon={<Upload className="w-4 h-4" />}
                          >
                            Add Evidence
                          </ResponderButton>
                        )}

                        <ResponderButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={(e) => void openEvidenceModal(inc, e)}
                          icon={<Camera className="w-4 h-4" />}
                          title="Open evidence gallery"
                        >
                          Evidence ({incEvidences.length}/40)
                        </ResponderButton>

                        {canOperate && (
                          <ResponderButton
                            type="button"
                            variant="action-green"
                            size="sm"
                            onClick={() => setClosureTargetIncident(inc)}
                            icon={<CheckCircle2 className="w-4 h-4" />}
                          >
                            Close / Evidence
                          </ResponderButton>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="clay-surface overflow-x-auto rounded-2xl border border-[#670626]/15 bg-[#F7F1EA] shadow-[0_14px_34px_rgba(74,4,26,0.22)]">
          <table className="w-full text-left text-sm font-mono">
            <thead className="bg-[#E9D9D0] text-[#670626] text-xs uppercase border-b border-[#670626]/15">
              <tr>
                <th className="p-4">Ref</th>
                <th className="p-4">Severity</th>
                <th className="p-4">Incident</th>
                <th className="p-4">Location</th>
                <th className="p-4">Evidence</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#670626]/12 bg-[#F7F1EA]">
              {paginatedItems.map((inc) => {
                const statusBadge = resolveUnitStatusBadge(inc);
                const incEvidences = evidenceMap[inc.id] || [];
                const resolvedStreet = resolveDisplayLocationLabel(
                  inc.locationLabel,
                  inc.latitude,
                  inc.longitude
                );

                return (
                  <tr
                    key={inc.id}
                    onClick={() => setSelectedDetailIncident(inc)}
                    className="hover:bg-[#E9D9D0]/45 transition-colors cursor-pointer"
                  >
                    <td className="p-4 text-[#670626] font-black whitespace-nowrap">
                      {inc.referenceCode}
                    </td>
                    <td className="p-4 whitespace-nowrap">
                      <span
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold ${resolveSeverityBadgeClasses(
                          inc.severity
                        )}`}
                      >
                        {normalizeIncidentSeverity(inc.severity)}
                      </span>
                    </td>
                    <td className="p-4 text-[#2B010E] font-sans font-bold">
                      <div className="flex flex-col gap-1">
                        <span>{inc.title}</span>
                        <div className="flex flex-wrap items-center gap-2">
                          <IncidentPointerBadge incident={inc} />
                          {inc.reporterContactNumber?.trim() && (
                            <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[#670626]">
                              <Phone className="w-3 h-3 text-[#A83B4D]" />
                              <span>Contact No.: {inc.reporterContactNumber.trim()}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="p-4 text-[#5C313E] truncate max-w-[200px] text-xs" title={resolvedStreet}>
                      {resolvedStreet}
                    </td>
                    <td className="p-4 whitespace-nowrap text-xs">
                      <span className="text-[#670626] font-bold">{incEvidences.length}/40</span>
                    </td>
                    <td className="p-4 whitespace-nowrap">
                      <span
                        className={`px-2.5 py-1 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 ${statusBadge.bg} ${statusBadge.text} ${statusBadge.border}`}
                      >
                        <span className={`w-2 h-2 rounded-full ${statusBadge.dot}`} />
                        <span>{statusBadge.label}</span>
                      </span>
                    </td>
                    <td
                      className="p-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {(() => {
                          const activeDeployReq = findActiveDeployRequest(inc);
                          const closedOrRejected = isIncidentClosedOrRejected(inc);
                          const nonIncident = isIncidentNonIncident(inc);
                          const canOperate = !closedOrRejected && !nonIncident;
                          return (
                            <>
                              <ResponderButton
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={(e) => handleNavigateGpsToTraumaBoard(inc, e)}
                                icon={<Navigation className="w-3.5 h-3.5" />}
                              >
                                Navigate
                              </ResponderButton>

                              {renderDispatchOrderActions(inc, activeDeployReq, 'xs', true)}

                              {canOperate && incEvidences.length < MAX_EVIDENCE_SLOTS && (
                                <ResponderButton
                                  type="button"
                                  variant="primary"
                                  size="xs"
                                  onClick={(e) => void openEvidenceModal(inc, e, true)}
                                  icon={<Upload className="w-3.5 h-3.5" />}
                                >
                                  Add Evidence
                                </ResponderButton>
                              )}

                              <ResponderButton
                                type="button"
                                variant="secondary"
                                size="xs"
                                onClick={(e) => void openEvidenceModal(inc, e)}
                                icon={<Camera className="w-3.5 h-3.5" />}
                              >
                                Evidence
                              </ResponderButton>

                              {canOperate && (
                                <ResponderButton
                                  type="button"
                                  variant="action-green"
                                  size="xs"
                                  onClick={() => setClosureTargetIncident(inc)}
                                  icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                                >
                                  Close / Evidence
                                </ResponderButton>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Global Pagination Bar */}
      <div className="clay-surface flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-[#F7F1EA] border border-[#670626]/15 text-sm font-mono text-[#5C313E] shadow-[0_10px_28px_rgba(74,4,26,0.18)]">
        <div className="flex items-center gap-3">
          <span>
            <strong className="text-[#2B010E]">
              {totalItems === 0 ? 0 : startIndex + 1}-{endIndex}
            </strong>{' '}
            of <strong className="text-[#670626]">{totalItems}</strong>
          </span>
          <div className="flex items-center gap-1.5">
            <span>Rows:</span>
            <Dropdown
              variant="pagination"
              value={String(pageSize)}
              options={pageSizeOptions.map((sz) => ({ value: String(sz), label: `${sz} / page` }))}
              onChange={(val) => setPageSize(Number(val))}
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!canPrevPage}
            onClick={prevPage}
            className="px-3 py-1.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-bold hover:border-[#670626] disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Prev</span>
          </button>
          <span className="px-3.5 py-1.5 rounded-xl bg-[#670626] text-[#F7F1EA] font-bold">
            {currentPage} / {totalPages}
          </span>
          <button
            type="button"
            disabled={!canNextPage}
            onClick={nextPage}
            className="px-3 py-1.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-bold hover:border-[#670626] disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
          >
            <span>Next</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Read-Only Incident Details Modal */}
      {selectedDetailIncident && (() => {
        const detailBadge = resolveUnitStatusBadge(selectedDetailIncident);
        const detailStatusLower = (selectedDetailIncident.status || '').trim().toLowerCase();
        const detailIsClosedOrResolved =
          detailStatusLower === 'resolved' ||
          detailStatusLower === 'closed' ||
          detailStatusLower === 'completed' ||
          Boolean(selectedDetailIncident.resolvedAt || selectedDetailIncident.closedAt);
        const detailStreet = resolveDisplayLocationLabel(
          selectedDetailIncident.locationLabel,
          selectedDetailIncident.latitude,
          selectedDetailIncident.longitude
        );

        return (
          <DefaultFloatingModalCard
            isOpen={selectedDetailIncident !== null}
            onClose={() => setSelectedDetailIncident(null)}
            title={`${selectedDetailIncident.referenceCode} — Dispatch`}
            subtitle={detailStreet}
            size="2xl"
            footer={
              <div className="flex flex-wrap items-center justify-between w-full gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <ResponderButton
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleNavigateGpsToTraumaBoard(selectedDetailIncident)}
                    icon={<Navigation className="w-4 h-4" />}
                  >
                    Navigate
                  </ResponderButton>

                  {(() => {
                    const activeDeployReq = findActiveDeployRequest(selectedDetailIncident);
                    return renderDispatchOrderActions(selectedDetailIncident, activeDeployReq, 'sm');
                  })()}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!detailIsClosedOrResolved &&
                    !isIncidentClosedOrRejected(selectedDetailIncident) &&
                    !isIncidentNonIncident(selectedDetailIncident) &&
                    (evidenceMap[selectedDetailIncident.id] || []).length < MAX_EVIDENCE_SLOTS && (
                      <ResponderButton
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          const target = selectedDetailIncident;
                          setSelectedDetailIncident(null);
                          void openEvidenceModal(target, undefined, true);
                        }}
                        icon={<Upload className="w-4 h-4" />}
                      >
                        Add Evidence
                      </ResponderButton>
                    )}

                  <ResponderButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const target = selectedDetailIncident;
                      setSelectedDetailIncident(null);
                      void openEvidenceModal(target);
                    }}
                    icon={<Camera className="w-4 h-4" />}
                  >
                    Evidence ({(evidenceMap[selectedDetailIncident.id] || []).length}/40)
                  </ResponderButton>

                  {!detailIsClosedOrResolved &&
                    !isIncidentClosedOrRejected(selectedDetailIncident) &&
                    !isIncidentNonIncident(selectedDetailIncident) && (
                      <ResponderButton
                        type="button"
                        variant="action-green"
                        size="sm"
                        onClick={() => {
                          const target = selectedDetailIncident;
                          setSelectedDetailIncident(null);
                          setClosureTargetIncident(target);
                        }}
                        icon={<CheckCircle2 className="w-4 h-4" />}
                      >
                        Close / Evidence
                      </ResponderButton>
                    )}
                </div>
              </div>
            }
          >
            <div className="space-y-4 text-sm font-mono text-[#2B010E]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                <div>
                  <span className="text-xs text-[#A83B4D] font-bold block">Reference</span>
                  <span className="text-base font-black text-[#670626]">
                    {selectedDetailIncident.referenceCode}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-[#A83B4D] font-bold block">Severity &amp; Pointer</span>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`px-2.5 py-0.5 rounded-lg text-xs font-black uppercase ${resolveSeverityBadgeClasses(
                        selectedDetailIncident.severity
                      )}`}
                    >
                      {normalizeIncidentSeverity(selectedDetailIncident.severity)}
                    </span>
                    <IncidentPointerBadge incident={selectedDetailIncident} />
                  </div>
                </div>
                <div>
                  <span className="text-xs text-[#A83B4D] font-bold block">Status</span>
                  <span className="text-base font-black text-emerald-800">
                    {detailBadge.label}
                  </span>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 space-y-2">
                <div className="text-[#670626] text-xs font-bold">
                  {selectedDetailIncident.title}
                </div>
                <p className="text-base font-sans font-semibold text-[#2B010E]">{selectedDetailIncident.note}</p>
                <div className="flex flex-wrap items-center gap-4 pt-2 text-xs text-[#5C313E]">
                  <span>
                    Reported:{' '}
                    <strong className="text-[#670626]">
                      {formatExactTimestampWithSeconds(selectedDetailIncident.createdAt)}
                    </strong>
                  </span>
                  <span>
                    GPS:{' '}
                    <strong className="text-emerald-800">
                      {formatGpsCoord(selectedDetailIncident.latitude, selectedDetailIncident.longitude)}
                    </strong>
                  </span>
                  <span>
                    Reporter: <strong className="text-[#2B010E]">{selectedDetailIncident.reporterName}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5 min-w-0 break-words">
                    <Phone className="w-3.5 h-3.5 text-[#A83B4D] flex-shrink-0" />
                    <span>
                      Contact No.:{' '}
                      {selectedDetailIncident.reporterContactNumber?.trim() ? (
                        <a
                          href={`tel:${selectedDetailIncident.reporterContactNumber.trim().replace(/\s+/g, '')}`}
                          className="font-bold text-[#670626] hover:underline"
                        >
                          {selectedDetailIncident.reporterContactNumber.trim()}
                        </a>
                      ) : (
                        <strong className="text-[#7A4E59]">Not provided</strong>
                      )}
                    </span>
                  </span>
                </div>
              </div>

              {activeAgencyUnit === 'PNP' &&
                Array.isArray(selectedDetailIncident.policeBlotters) &&
                selectedDetailIncident.policeBlotters.length > 0 && (
                  <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 space-y-2.5 text-xs font-mono text-[#2B010E]">
                    <div className="flex items-center gap-1.5 font-black uppercase text-[#670626]">
                      <Shield className="w-4 h-4 text-[#A83B4D]" />
                      <span>PNP Police Blotter Records ({selectedDetailIncident.policeBlotters.length})</span>
                    </div>
                    <div className="space-y-2">
                      {selectedDetailIncident.policeBlotters.map((blotter) => (
                        <div
                          key={blotter.id}
                          className="p-3 rounded-lg bg-[#F7F1EA] border border-[#670626]/15 space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-black text-[#670626]">{blotter.blotterNumber}</span>
                            {blotter.isSuspectEscaping && (
                              <span className="px-2 py-0.5 rounded-full bg-rose-700 text-white font-black uppercase text-[10px]">
                                Suspect Escaping
                              </span>
                            )}
                          </div>
                          <div className="font-sans font-bold text-[#3B1722]">
                            {blotter.incidentClassification}
                          </div>
                          <div className="text-[#5B2A35]">
                            Suspect: <strong>{blotter.suspectName || 'Unidentified'}</strong>
                          </div>
                          <p className="font-sans text-xs text-[#2B010E] leading-relaxed">
                            {blotter.narrativeStatement}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {(selectedDetailIncident.closureApprovalMode || selectedDetailIncident.closureSummary) && (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-700/25 space-y-1.5 text-xs font-mono text-emerald-950">
                  {selectedDetailIncident.closureApprovalMode && (
                    <div className="font-black uppercase text-emerald-800">
                      Closure Approval Mode: {selectedDetailIncident.closureApprovalMode}
                    </div>
                  )}
                  {selectedDetailIncident.closureSummary && (
                    <p className="font-sans text-sm text-emerald-900">
                      {selectedDetailIncident.closureSummary}
                    </p>
                  )}
                </div>
              )}

              {Array.isArray(selectedDetailIncident.taggedColleagues) &&
                selectedDetailIncident.taggedColleagues.length > 0 && (
                  <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 space-y-2">
                    <span className="text-xs font-bold uppercase text-[#A83B4D] block">
                      Tagged Unit Colleagues
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedDetailIncident.taggedColleagues.map((col) => (
                        <span
                          key={col.userId}
                          className="px-2.5 py-1 rounded-lg bg-[#F7F1EA] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626]"
                        >
                          @{col.fullName} · {col.unit} ({col.rankOrTitle})
                        </span>
                      ))}
                    </div>
                  </div>
                )}

              {(selectedDetailIncident.claudeSituationSummary ||
                selectedDetailIncident.claudeVisibleHazards) && (
                <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/20 space-y-2 text-xs font-mono text-[#670626]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black uppercase">AI Scene</span>
                    <IncidentPointerBadge incident={selectedDetailIncident} />
                  </div>
                  {selectedDetailIncident.claudeSituationSummary && (
                    <p className="font-sans text-[#2B010E]">
                      <strong className="font-mono text-[#A83B4D] uppercase">Situation: </strong>
                      {selectedDetailIncident.claudeSituationSummary}
                    </p>
                  )}
                  {selectedDetailIncident.claudeVisibleHazards && (
                    <p className="font-sans text-[#2B010E]">
                      <strong className="font-mono text-[#A83B4D] uppercase">Hazards: </strong>
                      {selectedDetailIncident.claudeVisibleHazards}
                    </p>
                  )}
                </div>
              )}

              {(detailIsClosedOrResolved || isInProgressStatus(selectedDetailIncident.status)) && (
                <div className="p-4 rounded-xl bg-emerald-100 border-2 border-emerald-700/35 flex items-center justify-between gap-3">
                  <div className="text-sm font-black text-emerald-900 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    <span>
                      {detailIsClosedOrResolved
                        ? 'Done · Removed from map'
                        : 'Working Progress'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </DefaultFloatingModalCard>
        );
      })()}

      {/* Operational 40-Slot Timestamped Evidence Gallery Modal */}
      {evidenceModalIncident && (() => {
        const canUploadToGallery =
          !isIncidentClosedOrRejected(evidenceModalIncident) &&
          !isIncidentNonIncident(evidenceModalIncident) &&
          currentModalEvidences.length < MAX_EVIDENCE_SLOTS;

        return (
          <DefaultFloatingModalCard
            isOpen={evidenceModalIncident !== null}
            onClose={() => {
              setEvidenceModalIncident(null);
              setPendingEvidenceDataUrl('');
              setPendingEvidenceCaption('');
            }}
            title={`Evidence — ${evidenceModalIncident.referenceCode}`}
            subtitle={`${currentModalEvidences.length} / ${MAX_EVIDENCE_SLOTS} items · ${
              canUploadToGallery ? 'Active Evidence Gallery' : 'Archived Gallery'
            }`}
            size="4xl"
            footer={
              <div className="flex flex-wrap items-center justify-between w-full gap-2">
                <div className="text-sm font-mono text-[#5C313E]">
                  <strong className="text-[#670626]">
                    {currentModalEvidences.length} / {MAX_EVIDENCE_SLOTS}
                  </strong>{' '}
                  · {canUploadToGallery ? 'Live Upload Enabled' : 'Gallery Locked'}
                </div>
                <div className="flex items-center gap-2">
                  {canUploadToGallery && (
                    <ResponderButton
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => galleryFileInputRef.current?.click()}
                      icon={<Plus className="w-4 h-4" />}
                    >
                      Add Evidence
                    </ResponderButton>
                  )}
                  <ResponderButton
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEvidenceModalIncident(null);
                      setPendingEvidenceDataUrl('');
                      setPendingEvidenceCaption('');
                    }}
                  >
                    Close
                  </ResponderButton>
                </div>
              </div>
            }
          >
            <div className="flex flex-col gap-4">
              {canUploadToGallery && (
                <form
                  onSubmit={(e) => void handleUploadGalleryEvidence(e)}
                  className="p-4 rounded-xl bg-[#F7F1EA] border border-[#670626]/20 flex flex-col gap-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-mono font-black uppercase text-[#670626] inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5 text-[#A83B4D]" />
                      <span>Add Field Evidence Photo</span>
                    </span>
                    <span className="text-xs font-mono text-[#5C313E]">
                      Slot #{currentModalEvidences.length + 1} of {MAX_EVIDENCE_SLOTS}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
                    <div className="md:col-span-5">
                      <input
                        id="unit-incidents-evidence-file"
                        name="evidenceFile"
                        aria-label="Field evidence photo file"
                        ref={galleryFileInputRef}
                        type="file"
                        accept="image/*"
                        onChange={(e) => void handleGalleryFileSelect(e)}
                        className="w-full bg-[#E9D9D0] border border-[#670626]/20 rounded-xl px-3 py-2 text-xs font-mono text-[#2B010E] file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:bg-[#670626] file:text-[#F7F1EA] file:font-bold cursor-pointer"
                      />
                    </div>
                    <div className="md:col-span-4">
                      <input
                        id="unit-incidents-evidence-caption"
                        name="evidenceCaption"
                        aria-label="Field evidence caption"
                        type="text"
                        value={pendingEvidenceCaption}
                        onChange={(e) => setPendingEvidenceCaption(e.target.value)}
                        placeholder="Caption (optional)..."
                        className="w-full bg-[#E9D9D0] border border-[#670626]/20 rounded-xl px-3 py-2 text-xs font-mono text-[#2B010E] placeholder-[#A83B4D]/75 focus:outline-none focus:border-[#670626]"
                      />
                    </div>
                    <div className="md:col-span-3 flex justify-end">
                      <ResponderButton
                        type="submit"
                        variant="action-green"
                        size="sm"
                        fullWidth
                        isLoading={isUploadingEvidence}
                        disabled={!pendingEvidenceDataUrl || isCompressingUpload}
                        icon={<Upload className="w-4 h-4" />}
                      >
                        {isCompressingUpload ? 'Compressing...' : 'Upload Photo'}
                      </ResponderButton>
                    </div>
                  </div>
                  {pendingEvidenceDataUrl && (
                    <div className="flex items-center gap-3 pt-1">
                      <img
                        src={pendingEvidenceDataUrl}
                        alt="Pending evidence preview"
                        className="w-16 h-16 rounded-lg object-cover border border-[#670626]/30"
                      />
                      <span className="text-xs font-mono text-emerald-800 font-bold">
                        Photo ready for upload to Slot #{currentModalEvidences.length + 1}.
                      </span>
                    </div>
                  )}
                </form>
              )}

              {activeEvidenceItem ? (
                <div className="p-4 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#670626]/15 pb-2.5">
                    <div className="flex items-center gap-2">
                      <span className="px-3 py-0.5 rounded-lg bg-[#670626] text-[#F7F1EA] font-mono text-sm font-black">
                        #{activeEvidenceItem.slotIndex}/{MAX_EVIDENCE_SLOTS}
                      </span>
                      <span className="text-sm font-mono font-bold text-[#2B010E]">
                        {activeEvidenceItem.caption}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="px-3 py-1 rounded-lg bg-emerald-100 border border-emerald-700/30 text-emerald-900 font-mono text-xs font-black inline-flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-emerald-700" />
                        <span>{activeEvidenceItem.capturedAtFormatted}</span>
                      </span>
                      {activeEvidenceItem.mediaType === 'image' && (
                        <button
                          type="button"
                          onClick={() => {
                            setLightboxTitle(
                              `${evidenceModalIncident.referenceCode} · #${activeEvidenceItem.slotIndex}/40 (${activeEvidenceItem.capturedAtFormatted})`
                            );
                            setLightboxImageUrl(activeEvidenceItem.url);
                          }}
                          className="px-3 py-1 rounded-lg bg-[#F7F1EA] hover:bg-white text-[#670626] border border-[#670626]/25 font-mono text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Zoom</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="w-full max-h-[340px] flex items-center justify-center overflow-hidden rounded-xl bg-[#4A041A]/10 border border-[#670626]/15 p-2">
                    {activeEvidenceItem.mediaType === 'video' ? (
                      <AuthenticatedVideo
                        src={activeEvidenceItem.url}
                        controls
                        className="max-h-[320px] rounded object-contain"
                      />
                    ) : (
                      <AuthenticatedImage
                        src={activeEvidenceItem.url}
                        alt={activeEvidenceItem.caption}
                        onClick={() => {
                          setLightboxTitle(
                            `${evidenceModalIncident.referenceCode} · #${activeEvidenceItem.slotIndex}/40 (${activeEvidenceItem.capturedAtFormatted})`
                          );
                          setLightboxImageUrl(activeEvidenceItem.url);
                        }}
                        className="max-h-[320px] rounded object-contain cursor-pointer"
                      />
                    )}
                  </div>
                </div>
              ) : (
                <div className="p-8 rounded-xl bg-[#E9D9D0] border border-[#670626]/15 text-center font-mono text-sm text-[#5C313E]">
                  No evidence attached.
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-2 font-mono text-sm">
                  <span className="text-[#670626] font-bold">
                    Evidence Slots (1–40)
                  </span>
                </div>
                <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-2 max-h-60 overflow-y-auto p-2.5 rounded-xl bg-[#E9D9D0] border border-[#670626]/15">
                  {Array.from({ length: MAX_EVIDENCE_SLOTS }).map((_, idx) => {
                    const item = currentModalEvidences[idx];
                    const isCurrent = idx === selectedEvidenceSlot && Boolean(item);

                    if (!item) {
                      return canUploadToGallery ? (
                        <button
                          key={`slot-${idx + 1}`}
                          type="button"
                          onClick={() => galleryFileInputRef.current?.click()}
                          className="relative h-20 rounded-xl border border-dashed border-[#670626]/30 bg-[#F7F1EA]/70 hover:bg-[#F7F1EA] hover:border-[#670626] text-[#670626] font-mono text-xs flex flex-col items-center justify-center cursor-pointer transition-colors"
                          title={`Add evidence to Slot #${idx + 1}`}
                        >
                          <Plus className="w-3.5 h-3.5 text-[#A83B4D]" />
                          <span className="font-bold">#{idx + 1}</span>
                        </button>
                      ) : (
                        <div
                          key={`slot-${idx + 1}`}
                          aria-readonly="true"
                          className="relative h-20 rounded-xl border border-[#670626]/15 bg-[#F7F1EA]/55 text-[#7A4E59] font-mono text-xs flex flex-col items-center justify-center select-none cursor-default"
                          title={`Empty Slot #${idx + 1}`}
                        >
                          <span className="font-bold">#{idx + 1}</span>
                          <span className="text-[10px] opacity-80">Empty</span>
                        </div>
                      );
                    }

                    return (
                      <button
                        key={`slot-${idx + 1}`}
                        type="button"
                        onClick={() => setSelectedEvidenceSlot(idx)}
                        className={`relative h-20 rounded-xl border font-mono text-xs flex flex-col items-center justify-center overflow-hidden transition-all cursor-pointer ${
                          isCurrent
                            ? 'border-2 border-[#670626] ring-2 ring-[#A83B4D]/35 bg-[#F7F1EA]'
                            : 'border-emerald-700/45 bg-[#F7F1EA] hover:border-[#670626]'
                        }`}
                        title={`#${idx + 1}: ${item.capturedAtFormatted}`}
                      >
                        {item.mediaType === 'video' ? (
                          <Video className="w-4 h-4 text-[#670626] mb-0.5" />
                        ) : (
                          <AuthenticatedImage
                            src={item.url}
                            alt={`Slot ${idx + 1}`}
                            className="absolute inset-0 w-full h-full object-cover opacity-75"
                          />
                        )}
                        <span className="relative z-10 px-1.5 py-0.5 rounded bg-[#670626] text-[#F7F1EA] font-black text-xs">
                          #{idx + 1}
                        </span>
                        <span className="relative z-10 px-1 bg-[#F7F1EA]/90 text-xs text-[#2B010E] font-bold truncate max-w-full">
                          {item.capturedAtFormatted.split(' ').slice(1).join(' ')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </DefaultFloatingModalCard>
        );
      })()}

      {/* Responder Closure Evidence Modal */}
      <ResponderClosureEvidenceModal
        isOpen={closureTargetIncident !== null}
        onClose={() => setClosureTargetIncident(null)}
        incident={closureTargetIncident}
        responderUnit={activeAgencyUnit}
        onSubmitted={(result: ClosureEvidenceSubmissionResult) => {
          showToast(
            result.message ||
              `Updated ${closureTargetIncident?.referenceCode || 'incident'} (${result.reportStatus})`
          );
          setClosureTargetIncident(null);
          void loadIncidents();
        }}
      />

      {/* High-Resolution Zoom Lightbox Modal */}
      <ImageLightboxModal
        isOpen={lightboxImageUrl !== null}
        onClose={() => setLightboxImageUrl(null)}
        imageUrl={lightboxImageUrl}
        title={lightboxTitle}
      />

      {/* Decline Dispatch Confirmation Modal */}
      <DeclineDispatchConfirmModal
        isOpen={Boolean(declineTargetRecord)}
        orderTitle={declineTargetRecord?.incidentTitle || ''}
        orderCode={declineTargetRecord?.incidentCode}
        targetUnit={declineTargetRecord?.targetUnit || declineTargetRecord?.responderId}
        callerUnit={activeAgencyUnit}
        category={declineTargetRecord?.category}
        submitting={isDecliningOrder}
        errorMessage={declineError}
        onCancel={() => {
          setDeclineTargetRecord(null);
          setDeclineError(null);
        }}
        onConfirm={handleConfirmDeclineOrder}
      />
    </div>
  );
};

export default UnitIncidentsFeed;
