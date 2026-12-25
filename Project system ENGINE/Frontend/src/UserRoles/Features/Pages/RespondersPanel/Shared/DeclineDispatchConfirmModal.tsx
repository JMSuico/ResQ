// [Layer: UserRoles/Features/Pages/RespondersPanel/Shared]
// Responsibility: Shared confirmation modal for declining dispatch orders/requests with mandatory sanitized reason (5..500 chars),
// quick-select reason chips, and wrong-agency mismatch detection with one-click Admin reroute auto-decline.
// Uses ResponderModalCard + ResponderButton with Warm Ivory (#F7F1EA) + Soft Beige (#E9D9D0) + Cherry (#670626) claymorphic styling.
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis, render-derived state (no prop-mirroring useEffect).

import React, { FC, useMemo, useState } from 'react';
import { AlertTriangle, Check, CornerUpLeft, ShieldAlert, XCircle } from 'lucide-react';
import { ResponderModalCard } from './ResponderModalCard';
import { ResponderButton } from './ResponderButton';

export interface DeclineDispatchConfirmPayload {
  declineReason: string;
  isAutoDeclined: boolean;
}

export interface DeclineDispatchConfirmModalProps {
  isOpen: boolean;
  orderTitle: string;
  orderCode?: string;
  targetUnit?: string;
  callerUnit?: string;
  category?: string;
  submitting?: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onConfirm: (payload: DeclineDispatchConfirmPayload) => Promise<void> | void;
}

export interface AgencyApplicabilityEvaluation {
  isWrongAgencyMismatch: boolean;
  recommendedReason: string;
  normalizedCallerUnit: string;
  normalizedTargetUnit: string;
  expectedCategoryAgency: string | null;
}

const MIN_DECLINE_REASON_LENGTH = 5;
const MAX_DECLINE_REASON_LENGTH = 500;

const QUICK_DECLINE_REASON_CHIPS: readonly string[] = [
  'Unit currently engaged',
  'Vehicle/equipment unavailable',
  'Insufficient crew',
  'Not applicable to this agency',
  'Duplicate request',
  'Accidental tap / other'
];

const normalizeAgencyUnit = (rawUnit?: string): string => {
  const cleaned = (rawUnit || '').trim().toUpperCase();
  if (!cleaned || cleaned === 'NONE') return '';

  if (cleaned.includes('FIRE') || cleaned.includes('BFP')) return 'FIRE';
  if (
    cleaned.includes('RHU') ||
    cleaned.includes('MEDIC') ||
    cleaned.includes('HEALTH') ||
    cleaned.includes('EMS')
  ) {
    return 'RHU';
  }
  if (cleaned.includes('PNP') || cleaned.includes('POLICE') || cleaned.includes('SECURITY')) {
    return 'PNP';
  }
  if (cleaned.includes('LDRRMO') || cleaned.includes('ADMIN') || cleaned.includes('COMMAND')) {
    return 'LDRRMO';
  }

  return cleaned;
};

const resolveSingleCategoryAgency = (category?: string): string | null => {
  const normalized = (category || '').trim().toUpperCase();
  if (!normalized) return null;

  if (
    normalized.includes('FIRE') ||
    normalized.includes('ARSON') ||
    normalized.includes('BLAZE')
  ) {
    return 'FIRE';
  }

  if (
    normalized.includes('TRAFFIC') ||
    normalized.includes('ROAD') ||
    normalized.includes('ACCIDENT') ||
    normalized.includes('VEHICULAR') ||
    normalized.includes('COLLISION')
  ) {
    return null;
  }

  if (
    normalized.includes('MEDICAL') ||
    normalized.includes('TRAUMA') ||
    normalized.includes('HEALTH') ||
    normalized.includes('CARDIAC') ||
    normalized.includes('AMBULANCE')
  ) {
    return 'RHU';
  }

  if (
    normalized.includes('CRIME') ||
    normalized.includes('VIOLENCE') ||
    normalized.includes('ROBBERY') ||
    normalized.includes('ASSAULT') ||
    normalized.includes('THEFT') ||
    normalized.includes('SECURITY')
  ) {
    return 'PNP';
  }

  return null;
};

export const evaluateDispatchAgencyApplicability = (
  callerUnit?: string,
  targetUnit?: string,
  category?: string
): AgencyApplicabilityEvaluation => {
  const normalizedCaller = normalizeAgencyUnit(callerUnit);
  const normalizedTarget = normalizeAgencyUnit(targetUnit);
  const expectedCategoryAgency = resolveSingleCategoryAgency(category);
  const isResponderCaller =
    normalizedCaller === 'FIRE' || normalizedCaller === 'RHU' || normalizedCaller === 'PNP';

  if (
    isResponderCaller &&
    normalizedTarget &&
    normalizedTarget !== 'LDRRMO' &&
    normalizedCaller !== normalizedTarget
  ) {
    return {
      isWrongAgencyMismatch: true,
      recommendedReason: `Not applicable to ${normalizedCaller} agency - dispatch targets ${normalizedTarget}; reroute to LDRRMO Admin.`,
      normalizedCallerUnit: normalizedCaller,
      normalizedTargetUnit: normalizedTarget,
      expectedCategoryAgency
    };
  }

  if (
    isResponderCaller &&
    expectedCategoryAgency !== null &&
    normalizedCaller !== expectedCategoryAgency
  ) {
    const cleanCategory = (category || '').trim() || 'This incident';
    return {
      isWrongAgencyMismatch: true,
      recommendedReason: `Not applicable to ${normalizedCaller} agency - ${cleanCategory} requires ${expectedCategoryAgency}; reroute to LDRRMO Admin.`,
      normalizedCallerUnit: normalizedCaller,
      normalizedTargetUnit: normalizedTarget,
      expectedCategoryAgency
    };
  }

  if (
    expectedCategoryAgency !== null &&
    (normalizedTarget === 'FIRE' || normalizedTarget === 'RHU' || normalizedTarget === 'PNP') &&
    normalizedTarget !== expectedCategoryAgency
  ) {
    const cleanCategory = (category || '').trim() || 'This incident';
    return {
      isWrongAgencyMismatch: true,
      recommendedReason: `Not applicable to ${normalizedTarget} agency - ${cleanCategory} requires ${expectedCategoryAgency}; reroute to LDRRMO Admin.`,
      normalizedCallerUnit: normalizedCaller,
      normalizedTargetUnit: normalizedTarget,
      expectedCategoryAgency
    };
  }

  return {
    isWrongAgencyMismatch: false,
    recommendedReason: '',
    normalizedCallerUnit: normalizedCaller,
    normalizedTargetUnit: normalizedTarget,
    expectedCategoryAgency
  };
};

const normalizeReasonForSubmission = (raw: string): string =>
  raw.replace(/\s+/g, ' ').trim();

const DeclineDispatchConfirmModalBody: FC<DeclineDispatchConfirmModalProps> = ({
  isOpen,
  orderTitle,
  orderCode,
  targetUnit,
  callerUnit,
  category,
  submitting = false,
  errorMessage = null,
  onCancel,
  onConfirm
}) => {
  const applicability = useMemo(
    () => evaluateDispatchAgencyApplicability(callerUnit, targetUnit, category),
    [callerUnit, targetUnit, category]
  );

  const [reasonDraft, setReasonDraft] = useState<string>(() =>
    applicability.isWrongAgencyMismatch ? applicability.recommendedReason : ''
  );
  const [hasInteracted, setHasInteracted] = useState<boolean>(false);

  const normalizedReason = normalizeReasonForSubmission(reasonDraft);
  const charCount = normalizedReason.length;
  const isTooShort = charCount < MIN_DECLINE_REASON_LENGTH;
  const isTooLong = charCount > MAX_DECLINE_REASON_LENGTH;
  const isValidReason = !isTooShort && !isTooLong;

  const isTargetUnitMismatchForResponder =
    applicability.isWrongAgencyMismatch &&
    Boolean(applicability.normalizedCallerUnit) &&
    applicability.normalizedCallerUnit !== 'LDRRMO' &&
    Boolean(applicability.normalizedTargetUnit) &&
    applicability.normalizedTargetUnit !== 'LDRRMO' &&
    applicability.normalizedCallerUnit !== applicability.normalizedTargetUnit;

  const handleClose = (): void => {
    if (submitting) return;
    onCancel();
  };

  const handleSelectChip = (chip: string): void => {
    setHasInteracted(true);
    if (chip === 'Not applicable to this agency' && applicability.recommendedReason) {
      setReasonDraft(applicability.recommendedReason.slice(0, MAX_DECLINE_REASON_LENGTH));
      return;
    }
    setReasonDraft(chip);
  };

  const handleManualConfirm = (): void => {
    setHasInteracted(true);
    if (!isValidReason || submitting) return;
    void onConfirm({
      declineReason: normalizedReason,
      isAutoDeclined: isTargetUnitMismatchForResponder
    });
  };

  const handleAutoDeclineReroute = (): void => {
    if (submitting) return;
    const autoReason =
      applicability.recommendedReason ||
      'Not applicable to this agency — reroute to LDRRMO Admin.';
    void onConfirm({
      declineReason: autoReason.slice(0, MAX_DECLINE_REASON_LENGTH),
      isAutoDeclined: true
    });
  };

  const modalSubtitle = [
    orderCode ? `Order ${orderCode}` : null,
    targetUnit ? `Target: ${targetUnit}` : null,
    category ? `Category: ${category}` : null
  ]
    .filter(Boolean)
    .join(' • ');

  return (
    <ResponderModalCard
      isOpen={isOpen}
      onClose={handleClose}
      title="Confirm Dispatch Decline"
      subtitle={modalSubtitle || orderTitle}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2.5 w-full">
          <ResponderButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={submitting}
            onClick={handleClose}
          >
            Cancel
          </ResponderButton>
          <ResponderButton
            type="button"
            variant="danger"
            size="sm"
            isLoading={submitting}
            disabled={!isValidReason || submitting}
            icon={<XCircle className="w-4 h-4" />}
            onClick={handleManualConfirm}
          >
            Confirm Decline
          </ResponderButton>
        </div>
      }
    >
      <div className="space-y-4 text-sm text-[#2B010E]">
        {/* Target Order Summary */}
        <div className="clay-well bg-[#E9D9D0] border border-[#670626]/20 rounded-xl p-3.5 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#A83B4D] flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-[#670626]" />
              Target Dispatch Order
            </span>
            {orderCode && (
              <span className="px-2 py-0.5 rounded-md bg-[#F7F1EA] border border-[#670626]/20 text-xs font-mono font-bold text-[#670626]">
                {orderCode}
              </span>
            )}
          </div>
          <p className="font-bold text-[#2B010E] text-sm">{orderTitle || 'Dispatch Order'}</p>
          <p className="text-xs text-[#5B2A35]">
            Declining releases this assignment and logs your reason in the tamper-evident command audit trail.
          </p>
        </div>

        {/* Wrong-Agency Mismatch Banner + One-Click Auto-Decline Reroute */}
        {applicability.isWrongAgencyMismatch && (
          <div
            role="alert"
            className="rounded-xl bg-amber-50 border-2 border-amber-700/40 p-3.5 space-y-2.5 text-amber-950"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <p className="text-xs font-mono font-black uppercase tracking-wider text-amber-900">
                  Not applicable to this agency — will notify Admin for rerouting
                </p>
                <p className="text-xs text-amber-900/90 leading-relaxed">
                  {applicability.recommendedReason}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-amber-700/20">
              <span className="text-[11px] font-mono font-semibold text-amber-900/80">
                One-click auto-decline flags this order for immediate LDRRMO reassignment.
              </span>
              <ResponderButton
                type="button"
                variant="warning"
                size="xs"
                isLoading={submitting}
                disabled={submitting}
                icon={<CornerUpLeft className="w-3.5 h-3.5" />}
                onClick={handleAutoDeclineReroute}
              >
                Auto-Decline &amp; Reroute
              </ResponderButton>
            </div>
          </div>
        )}

        {/* Quick-Select Reason Chips */}
        <div className="space-y-2">
          <span className="block text-xs font-mono font-bold uppercase tracking-wider text-[#670626]">
            Quick-Select Reason
          </span>
          <div className="flex flex-wrap gap-2">
            {QUICK_DECLINE_REASON_CHIPS.map((chip) => {
              const isSelected =
                normalizedReason.toLowerCase() === chip.toLowerCase() ||
                (chip === 'Not applicable to this agency' &&
                  applicability.recommendedReason !== '' &&
                  normalizedReason === normalizeReasonForSubmission(applicability.recommendedReason));

              return (
                <button
                  key={chip}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleSelectChip(chip)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border disabled:opacity-50 ${
                    isSelected
                      ? 'bg-[#670626] text-[#F7F1EA] border-[#4A041A] shadow-sm'
                      : 'bg-[#E9D9D0] text-[#670626] border-[#670626]/20 hover:bg-[#DFC9BE]'
                  }`}
                >
                  {isSelected && <Check className="w-3 h-3" />}
                  <span>{chip}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Required Decline Reason Textarea */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="decline-dispatch-reason-input"
              className="block text-xs font-mono font-bold uppercase tracking-wider text-[#670626]"
            >
              Decline Reason *
            </label>
            <span
              className={`text-xs font-mono font-bold tabular-nums ${
                isTooLong
                  ? 'text-rose-700'
                  : isTooShort
                  ? 'text-[#A83B4D]'
                  : 'text-emerald-800'
              }`}
            >
              {charCount} / {MAX_DECLINE_REASON_LENGTH}
            </span>
          </div>
          <textarea
            id="decline-dispatch-reason-input"
            rows={4}
            maxLength={MAX_DECLINE_REASON_LENGTH}
            disabled={submitting}
            value={reasonDraft}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
              setHasInteracted(true);
              setReasonDraft(e.target.value);
            }}
            placeholder="State why your unit cannot accept this dispatch (minimum 5 characters)..."
            className="w-full bg-[#E9D9D0] border border-[#670626]/25 rounded-xl px-3.5 py-2.5 text-sm text-[#2B010E] placeholder-[#A83B4D]/75 focus:outline-none focus:border-[#670626] focus:ring-2 focus:ring-[#670626]/20 disabled:opacity-60"
          />
          {isTooShort && (
            <p className="text-xs font-mono font-semibold text-[#A83B4D]">
              {hasInteracted
                ? `At least ${MIN_DECLINE_REASON_LENGTH} characters are required before declining (${MIN_DECLINE_REASON_LENGTH - charCount} more needed).`
                : `Required: ${MIN_DECLINE_REASON_LENGTH}–${MAX_DECLINE_REASON_LENGTH} characters (select a quick reason above or enter details).`}
            </p>
          )}
        </div>

        {/* API / Validation Error Banner */}
        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl bg-rose-50 border border-rose-700/40 px-3.5 py-2.5 text-xs font-mono font-bold text-rose-900 flex items-center gap-2"
          >
            <XCircle className="w-4 h-4 text-rose-700 flex-shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>
    </ResponderModalCard>
  );
};

export const DeclineDispatchConfirmModal: FC<DeclineDispatchConfirmModalProps> = (props) => {
  if (!props.isOpen) return null;
  const contextKey = `${props.orderCode ?? ''}|${props.orderTitle}|${props.targetUnit ?? ''}|${props.callerUnit ?? ''}|${props.category ?? ''}`;
  return <DeclineDispatchConfirmModalBody key={contextKey} {...props} />;
};

export default DeclineDispatchConfirmModal;
