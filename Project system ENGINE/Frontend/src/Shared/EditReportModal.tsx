// [Layer: Shared]
// EditReportModal.tsx -- Floating modal for editing an existing incident report's core telemetry fields.
// Strictly 100% arrow functions (=>), ZERO 'any', and ZERO emojis.

import React, { FC, FormEvent, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Edit3,
  FileText,
  MapPin,
  MessageSquare,
  Phone,
  Save,
  Tag
} from 'lucide-react';
import { DefaultFloatingModalCard } from './DefaultFloatingModalCard';
import { Button } from './Button';
import { ReportItem, UpdateReportPayload, updateReport } from '@/Endpoints/reportsApi';

export interface EditReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  report: ReportItem | null;
  onSaved?: (updatedReport: ReportItem) => void;
}

type EditableReportCategory =
  | 'VehicularAccident'
  | 'MedicalEmergency'
  | 'StructuralFire'
  | 'CrimeOrSecurity';

type EditableReportSeverity = 'Low' | 'Medium' | 'High' | 'Critical';

const CATEGORY_OPTIONS: Array<{ value: EditableReportCategory; label: string }> = [
  { value: 'VehicularAccident', label: 'Vehicular Accident' },
  { value: 'MedicalEmergency', label: 'Medical Emergency' },
  { value: 'StructuralFire', label: 'Structural Fire' },
  { value: 'CrimeOrSecurity', label: 'Crime or Security' }
];

const SEVERITY_OPTIONS: EditableReportSeverity[] = ['Low', 'Medium', 'High', 'Critical'];

const normalizeCategoryForEdit = (raw?: string | null): EditableReportCategory => {
  const normalized = (raw || '').trim().toLowerCase();
  if (normalized === 'vehicularaccident') return 'VehicularAccident';
  if (normalized === 'medicalemergency') return 'MedicalEmergency';
  if (normalized === 'structuralfire') return 'StructuralFire';
  if (normalized === 'crimeorsecurity') return 'CrimeOrSecurity';

  if (
    normalized.includes('fire') ||
    normalized.includes('flame') ||
    normalized.includes('smoke') ||
    normalized.includes('explosion')
  ) {
    return 'StructuralFire';
  }
  if (
    normalized.includes('medic') ||
    normalized.includes('trauma') ||
    normalized.includes('injury') ||
    normalized.includes('injuries') ||
    normalized.includes('hospital') ||
    normalized.includes('aid') ||
    normalized.includes('health')
  ) {
    return 'MedicalEmergency';
  }
  if (
    normalized.includes('crime') ||
    normalized.includes('security') ||
    normalized.includes('blotter') ||
    normalized.includes('carnapping') ||
    normalized.includes('theft') ||
    normalized.includes('homicide') ||
    normalized.includes('rage')
  ) {
    return 'CrimeOrSecurity';
  }
  return 'VehicularAccident';
};

const normalizeSeverityForEdit = (raw?: string | null): EditableReportSeverity => {
  const normalized = (raw || '').trim().toLowerCase();
  if (normalized === 'low' || normalized === 'routine') return 'Low';
  if (normalized === 'high' || normalized === 'severe') return 'High';
  if (normalized === 'critical' || normalized === 'crit') return 'Critical';
  return 'Medium';
};

export const EditReportModal: FC<EditReportModalProps> = ({
  isOpen,
  onClose,
  report,
  onSaved
}) => {
  const [title, setTitle] = useState<string>('');
  const [category, setCategory] = useState<EditableReportCategory>('VehicularAccident');
  const [severity, setSeverity] = useState<EditableReportSeverity>('Medium');
  const [locationLabel, setLocationLabel] = useState<string>('');
  const [reporterContactNumber, setReporterContactNumber] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [editReason, setEditReason] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !report) return;
    setTitle(report.title || '');
    setCategory(normalizeCategoryForEdit(report.category));
    setSeverity(normalizeSeverityForEdit(report.severity));
    setLocationLabel(report.locationLabel || '');
    setReporterContactNumber(report.reporterContactNumber || '');
    setNote(report.note || '');
    setEditReason('');
    setIsSaving(false);
    setErrorBanner(null);
  }, [isOpen, report]);

  if (!isOpen || !report) return null;

  const trimmedTitle = title.trim();
  const isTitleValid = trimmedTitle.length >= 3;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSaving) return;

    if (!isTitleValid) {
      setErrorBanner('Report title is required and must be at least 3 characters.');
      return;
    }

    setIsSaving(true);
    setErrorBanner(null);

    const payload: UpdateReportPayload = {
      title: trimmedTitle,
      category,
      severity,
      locationLabel: locationLabel.trim(),
      reporterContactNumber: reporterContactNumber.trim(),
      note: note.trim(),
      ...(editReason.trim() ? { editReason: editReason.trim() } : {})
    };

    try {
      const res = await updateReport(report.id, payload);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: res.report.id,
              report: res.report
            }
          })
        );
      }
      onSaved?.(res.report);
      onClose();
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to save incident report changes.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const subtitleText = report.referenceCode
    ? `Reference ${report.referenceCode}`
    : report.title || 'Update Incident Record';

  return (
    <DefaultFloatingModalCard
      isOpen={isOpen}
      onClose={onClose}
      title="Edit Incident Report"
      subtitle={subtitleText}
      maxWidth="2xl"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClose}
            disabled={isSaving}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="edit-report-form"
            variant="primary"
            size="sm"
            isLoading={isSaving}
            disabled={!isTitleValid || isSaving}
            icon={<Save className="w-4 h-4" />}
          >
            {isSaving ? 'Saving Changes...' : 'Save Changes'}
          </Button>
        </>
      }
    >
      <form id="edit-report-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {errorBanner && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-[#991B1B] text-xs sm:text-sm flex items-center gap-2.5 font-medium"
          >
            <AlertCircle className="w-4 h-4 text-[#991B1B] shrink-0" />
            <span>{errorBanner}</span>
          </div>
        )}

        <div className="p-3 rounded-xl bg-[#E9D9D0]/55 border border-[#E9D9D0] flex items-center justify-between gap-3 text-xs font-mono text-[#5C313E]">
          <span className="inline-flex items-center gap-1.5 font-bold text-[#670626]">
            <Edit3 className="w-3.5 h-3.5" />
            <span>Editing Report Record</span>
          </span>
          <span className="truncate">
            {report.referenceCode || report.id}
            {typeof report.editCount === 'number' && report.editCount > 0
              ? ` · ${report.editCount} prior edit${report.editCount === 1 ? '' : 's'}`
              : ''}
          </span>
        </div>

        {/* Title */}
        <div className="space-y-1.5">
          <label
            htmlFor="edit-report-title"
            className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#670626]"
          >
            <FileText className="w-3.5 h-3.5 text-[#A83B4D]" />
            <span>Incident Title</span>
            <span className="text-[#A83B4D]" aria-hidden="true">*</span>
          </label>
          <input
            id="edit-report-title"
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (errorBanner) setErrorBanner(null);
            }}
            required
            minLength={3}
            aria-required="true"
            aria-invalid={title.length > 0 && !isTitleValid}
            placeholder="Brief, clear incident headline (min. 3 characters)"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFFBF7] border border-[#E9D9D0] focus:border-[#A83B4D] focus:outline-none focus:ring-2 focus:ring-[#A83B4D]/30 text-sm text-[#3B1722] placeholder-[#7A4E59]/60 transition-colors"
          />
          {title.length > 0 && !isTitleValid && (
            <p className="text-xs text-[#991B1B] font-medium">
              Title must contain at least 3 characters.
            </p>
          )}
        </div>

        {/* Category & Severity */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label
              htmlFor="edit-report-category"
              className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#670626]"
            >
              <Tag className="w-3.5 h-3.5 text-[#A83B4D]" />
              <span>Category</span>
            </label>
            <select
              id="edit-report-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as EditableReportCategory)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFFBF7] border border-[#E9D9D0] focus:border-[#A83B4D] focus:outline-none focus:ring-2 focus:ring-[#A83B4D]/30 text-sm text-[#3B1722] transition-colors cursor-pointer"
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="edit-report-severity"
              className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#670626]"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-[#A83B4D]" />
              <span>Severity</span>
            </label>
            <select
              id="edit-report-severity"
              value={severity}
              onChange={(e) => setSeverity(e.target.value as EditableReportSeverity)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFFBF7] border border-[#E9D9D0] focus:border-[#A83B4D] focus:outline-none focus:ring-2 focus:ring-[#A83B4D]/30 text-sm text-[#3B1722] transition-colors cursor-pointer"
            >
              {SEVERITY_OPTIONS.map((sev) => (
                <option key={sev} value={sev}>
                  {sev}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Location & Reporter Contact Number */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label
              htmlFor="edit-report-location"
              className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#670626]"
            >
              <MapPin className="w-3.5 h-3.5 text-[#A83B4D]" />
              <span>Location Label</span>
            </label>
            <input
              id="edit-report-location"
              type="text"
              value={locationLabel}
              onChange={(e) => setLocationLabel(e.target.value)}
              placeholder="Barangay, street, or landmark"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFFBF7] border border-[#E9D9D0] focus:border-[#A83B4D] focus:outline-none focus:ring-2 focus:ring-[#A83B4D]/30 text-sm text-[#3B1722] placeholder-[#7A4E59]/60 transition-colors"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="edit-report-contact"
              className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#670626]"
            >
              <Phone className="w-3.5 h-3.5 text-[#A83B4D]" />
              <span>Reporter Contact Number</span>
            </label>
            <input
              id="edit-report-contact"
              type="tel"
              value={reporterContactNumber}
              onChange={(e) => setReporterContactNumber(e.target.value)}
              placeholder="e.g. 09XX XXX XXXX"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFFBF7] border border-[#E9D9D0] focus:border-[#A83B4D] focus:outline-none focus:ring-2 focus:ring-[#A83B4D]/30 text-sm text-[#3B1722] placeholder-[#7A4E59]/60 transition-colors"
            />
          </div>
        </div>

        {/* Note / Situation Details */}
        <div className="space-y-1.5">
          <label
            htmlFor="edit-report-note"
            className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#670626]"
          >
            <MessageSquare className="w-3.5 h-3.5 text-[#A83B4D]" />
            <span>Incident Notes</span>
          </label>
          <textarea
            id="edit-report-note"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Describe casualties, hazards, vehicle count, or situational details..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFFBF7] border border-[#E9D9D0] focus:border-[#A83B4D] focus:outline-none focus:ring-2 focus:ring-[#A83B4D]/30 text-sm text-[#3B1722] placeholder-[#7A4E59]/60 transition-colors resize-y"
          />
        </div>

        {/* Edit Reason */}
        <div className="space-y-1.5">
          <label
            htmlFor="edit-report-reason"
            className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#670626]"
          >
            <Edit3 className="w-3.5 h-3.5 text-[#A83B4D]" />
            <span>Reason for Edit</span>
          </label>
          <input
            id="edit-report-reason"
            type="text"
            value={editReason}
            onChange={(e) => setEditReason(e.target.value)}
            placeholder="Optional audit note (e.g. Corrected barangay landmark or severity)"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFFBF7] border border-[#E9D9D0] focus:border-[#A83B4D] focus:outline-none focus:ring-2 focus:ring-[#A83B4D]/30 text-sm text-[#3B1722] placeholder-[#7A4E59]/60 transition-colors"
          />
        </div>
      </form>
    </DefaultFloatingModalCard>
  );
};

export default EditReportModal;
