// [Layer: Utils]
// Responsibility: Deterministic 4-stage incident status progression mapper and color tokens shared across
// Civilian My Reports, Civilian Dashboard, and Civilian Live Map.
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis.

export type NormalizedReportStatus =
  | 'Submitted'
  | 'Verified'
  | 'Dispatched'
  | 'Working Progress'
  | 'Done'
  | 'Rejected';

export type ReportStageIndex = -1 | 0 | 1 | 2 | 3;

export interface ReportStatusProgressionInput {
  status?: string | null;
  verifiedAt?: string | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  allocatedUnitCode?: string | null;
  aiAutoApproved?: boolean | null;
  aiVerificationStatus?: string | null;
  roboflowPrediction?: string | null;
  claudeModelUsed?: string | null;
}

export interface ReportStatusProgression {
  normalizedStatus: NormalizedReportStatus;
  pillLabel: string;
  currentStage: ReportStageIndex;
  stageTitle: string;
  stageSubtext: string;
  badgeClass: string;
  dotClass: string;
  progressBarClass: string;
  progressWidthClass: string;
  progressPercent: number;
  isActiveProcess: boolean;
  isDispatched: boolean;
  isWorkingProgress: boolean;
}

export const REPORT_STAGE_LABELS = [
  'Submitted',
  'Approved (AI / Manual)',
  'Dispatched / Working Progress',
  'Mark as Done'
] as const;

const WORKING_PROGRESS_STATUSES = new Set<string>([
  'RESPONDED',
  'WORKING_PROGRESS',
  'WORKINGPROGRESS',
  'IN_PROGRESS',
  'INPROGRESS'
]);

const DISPATCHED_STATUSES = new Set<string>([
  'ALLOCATED',
  'ENROUTE',
  'EN_ROUTE',
  'ONSCENE',
  'ON_SCENE',
  'DISPATCHED'
]);

const DONE_STATUSES = new Set<string>(['RESOLVED', 'CLOSED']);

export const getReportStatusProgression = (
  report: ReportStatusProgressionInput
): ReportStatusProgression => {
  const raw = (report.status || 'REPORTED')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');

  if (raw === 'REJECTED') {
    return {
      normalizedStatus: 'Rejected',
      pillLabel: 'Rejected',
      currentStage: -1,
      stageTitle: 'Rejected',
      stageSubtext: 'Rejected during verification',
      badgeClass: 'bg-[#670626] text-[#F7F1EA] border-[#670626]',
      dotClass: 'bg-[#F7F1EA]',
      progressBarClass: 'bg-[#670626]',
      progressWidthClass: 'w-full',
      progressPercent: 0,
      isActiveProcess: false,
      isDispatched: false,
      isWorkingProgress: false
    };
  }

  if (
    DONE_STATUSES.has(raw) ||
    Boolean(report.resolvedAt) ||
    Boolean(report.closedAt)
  ) {
    return {
      normalizedStatus: 'Done',
      pillLabel: 'Mark as Done',
      currentStage: 3,
      stageTitle: 'Mark as Done',
      stageSubtext: 'Completed & verified closed',
      badgeClass: 'bg-green-100 text-green-900 border-green-500',
      dotClass: 'bg-[#16A34A]',
      progressBarClass: 'bg-gradient-to-r from-[#16A34A] via-emerald-600 to-[#670626]',
      progressWidthClass: 'w-full',
      progressPercent: 100,
      isActiveProcess: false,
      isDispatched: false,
      isWorkingProgress: false
    };
  }

  if (WORKING_PROGRESS_STATUSES.has(raw)) {
    const isResponded = raw === 'RESPONDED';
    return {
      normalizedStatus: 'Working Progress',
      pillLabel: isResponded ? 'Responded · Working' : 'Working Progress',
      currentStage: 2,
      stageTitle: 'Dispatched / Working Progress',
      stageSubtext: isResponded
        ? 'Responder on site — working in progress'
        : 'Working Progress — active field response',
      badgeClass: 'bg-indigo-100 text-indigo-900 border-indigo-400',
      dotClass: 'bg-[#4F46E5] animate-pulse',
      progressBarClass:
        'bg-gradient-to-r from-[#0284C7] via-indigo-500 to-[#4F46E5] animate-pulse shadow-[0_0_10px_rgba(79,70,229,0.45)]',
      progressWidthClass: 'w-[85%]',
      progressPercent: 85,
      isActiveProcess: true,
      isDispatched: false,
      isWorkingProgress: true
    };
  }

  if (DISPATCHED_STATUSES.has(raw) || Boolean(report.allocatedUnitCode)) {
    return {
      normalizedStatus: 'Dispatched',
      pillLabel: 'Dispatched',
      currentStage: 2,
      stageTitle: 'Dispatched / Working Progress',
      stageSubtext: 'Dispatched — response unit en route',
      badgeClass: 'bg-sky-100 text-sky-900 border-sky-400',
      dotClass: 'bg-[#0284C7] animate-pulse',
      progressBarClass:
        'bg-gradient-to-r from-[#059669] via-sky-500 to-[#0284C7] animate-pulse shadow-[0_0_10px_rgba(2,132,199,0.4)]',
      progressWidthClass: 'w-3/4',
      progressPercent: 75,
      isActiveProcess: true,
      isDispatched: true,
      isWorkingProgress: false
    };
  }

  if (
    raw === 'VERIFIED' ||
    Boolean(report.verifiedAt) ||
    Boolean(report.aiAutoApproved)
  ) {
    const isAiApproved =
      Boolean(report.aiAutoApproved) ||
      report.aiVerificationStatus === 'AI_AUTO_APPROVED';
    return {
      normalizedStatus: 'Verified',
      pillLabel: isAiApproved ? 'AI Auto-Approved' : 'Manual Approved',
      currentStage: 1,
      stageTitle: 'Approved (AI / Manual)',
      stageSubtext: isAiApproved
        ? 'AI Auto-Approved — awaiting unit dispatch'
        : 'Manual Approved — awaiting unit dispatch',
      badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-400',
      dotClass: 'bg-[#059669]',
      progressBarClass: 'bg-gradient-to-r from-[#D97706] via-teal-500 to-[#059669]',
      progressWidthClass: 'w-1/2',
      progressPercent: 50,
      isActiveProcess: true,
      isDispatched: false,
      isWorkingProgress: false
    };
  }

  const hasAiSignals = Boolean(
    report.roboflowPrediction || report.claudeModelUsed
  );
  return {
    normalizedStatus: 'Submitted',
    pillLabel: hasAiSignals ? 'AI Reviewing' : 'Awaiting Triage',
    currentStage: 0,
    stageTitle: 'Submitted',
    stageSubtext: hasAiSignals
      ? 'AI triage & verification in progress'
      : 'Awaiting AI / officer triage',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-400',
    dotClass: 'bg-[#D97706] animate-pulse',
    progressBarClass:
      'bg-gradient-to-r from-[#D97706] via-amber-500 to-amber-400 animate-pulse shadow-[0_0_10px_rgba(217,119,6,0.45)]',
    progressWidthClass: 'w-1/4',
    progressPercent: 25,
    isActiveProcess: true,
    isDispatched: false,
    isWorkingProgress: false
  };
};
