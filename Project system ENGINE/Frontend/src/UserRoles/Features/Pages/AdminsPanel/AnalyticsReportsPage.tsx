// [Layer: UserRoles/Features/Pages/AdminsPanel]
// AnalyticsReportsPage.tsx -- Executive Analytics, Mathematical Modeling & Intelligence Reports.
// Stitch Official Cherry (#670626) / Warm Ivory (#F7F1EA) / Soft Beige (#E9D9D0) / Muted Cherry (#A83B4D) Clay Design System.
// REMOVING #11: Katipunan, Zamboanga del Norte (7109) CSV export fallback (zero Dipolog).
// Strictly 100% arrow lambdas (=>), ZERO 'any', ZERO emojis.

import React, { useState, useEffect, FC, useMemo } from 'react';
import {
  TrendingUp,
  Download,
  Sparkles,
  Activity,
  FileText,
  CheckCircle2,
  RefreshCw,
  Eye,
  ShieldAlert,
  Users,
  X
} from 'lucide-react';
import {
  ASIA_MANILA_OFFSET_MS,
  getAnalyticsSummary,
  getVolume24h,
  getSeverityBreakdown,
  getAgencyWorkload,
  getHeatmapMatrix,
  parseUtcTimestamp,
  toManilaParts,
  buildAgencyWorkloadFromReports,
  AnalyticsSummaryDto,
  TelemetryDataPoint,
  SeverityBreakdownItem,
  AgencyWorkloadItem
} from '@/Endpoints/analyticsApi';
import { getAllReports, ReportItem } from '@/Endpoints/reportsApi';
import { getDutyRoster, DutyUnit } from '@/Endpoints/responderOpsApi';
import { LinearCurveyChart, BarGraphChart, PieGraphChart, HeatmapChart } from '@/Shared/Charts';
import { Dropdown } from '@/Shared';
import { useValueRefreshAuto } from '@/Hooks';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import { AdminButton } from './Shared/AdminButton';
import { AdminModalCard } from './Shared/AdminModalCard';
import { CLAY_SURFACE, CLAY_WELL } from './Shared/adminCommandHelpers';

export interface ExtendedReportItem extends ReportItem {
  timestamp?: string;
  location?: string;
}

const DEFAULT_SUMMARY: AnalyticsSummaryDto = {
  totalIncidents: 0,
  activeDispatches: 0,
  criticalIncidents: 0,
  resolvedCount: 0,
  totalResponders: 0,
  onDutyResponders: 0,
  registeredCivilians: 0
};

export const AnalyticsReportsPage: FC = () => {
  const [summary, setSummary] = useState<AnalyticsSummaryDto>(DEFAULT_SUMMARY);
  const [volumeData, setVolumeData] = useState<TelemetryDataPoint[]>([]);
  const [severityData, setSeverityData] = useState<SeverityBreakdownItem[]>([]);
  const [agencyData, setAgencyData] = useState<AgencyWorkloadItem[]>([]);
  const [heatmapMatrix, setHeatmapMatrix] = useState<number[][]>([]);
  const [reports, setReports] = useState<ExtendedReportItem[]>([]);
  const [roster, setRoster] = useState<DutyUnit[]>([]);

  const [selectedHorizon, setSelectedHorizon] = useState<string>('30d');
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [exportNotice, setExportNotice] = useState<string>('');
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const loadData = async (): Promise<void> => {
    try {
      setIsRefreshing(true);
      const [sum, vol, sev, age, heat, reps, units] = await Promise.all([
        getAnalyticsSummary(),
        getVolume24h(),
        getSeverityBreakdown(),
        getAgencyWorkload(),
        getHeatmapMatrix(),
        getAllReports().catch(() => [] as ExtendedReportItem[]),
        getDutyRoster().catch(() => [] as DutyUnit[])
      ]);

      const effectiveSummary = sum || DEFAULT_SUMMARY;
      const effectiveReports = Array.isArray(reps) ? (reps as ExtendedReportItem[]) : [];

      setSummary(effectiveSummary);
      setVolumeData(Array.isArray(vol) ? vol : []);
      setSeverityData(Array.isArray(sev) ? sev : []);
      setAgencyData(Array.isArray(age) ? age : []);
      setHeatmapMatrix(heat?.matrix && heat.matrix.length > 0 ? heat.matrix : []);
      setReports(effectiveReports);
      setRoster(Array.isArray(units) ? units : []);
    } catch (err) {
      console.error('[AnalyticsReportsPage] Error syncing analytics:', err);
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  useValueRefreshAuto(loadData, { intervalMs: 10000 });

  const filterReportsByHorizon = (items: ExtendedReportItem[], horizon: string): ExtendedReportItem[] => {
    const nowMs = Date.now();
    const nowPht = new Date(nowMs + ASIA_MANILA_OFFSET_MS);

    return items.filter((r) => {
      const ts = r.createdAt || r.timestamp;
      const dUtc = parseUtcTimestamp(ts);
      if (!dUtc) return true;
      const dPht = new Date(dUtc.getTime() + ASIA_MANILA_OFFSET_MS);

      if (horizon === '7d') return nowMs - dUtc.getTime() <= 7 * 24 * 60 * 60 * 1000;
      if (horizon === '30d') return nowMs - dUtc.getTime() <= 30 * 24 * 60 * 60 * 1000;
      if (horizon === 'quarter') return nowMs - dUtc.getTime() <= 90 * 24 * 60 * 60 * 1000;
      if (horizon === 'annual') return dPht.getUTCFullYear() === nowPht.getUTCFullYear();
      return true;
    });
  };

  const validReports = useMemo(() => {
    const all = Array.isArray(reports) ? reports.filter(Boolean) : [];
    return filterReportsByHorizon(all, selectedHorizon);
  }, [reports, selectedHorizon]);

  const computedVolumeData = useMemo(() => {
    const buckets: Record<string, number> = {
      '00:00': 0,
      '04:00': 0,
      '08:00': 0,
      '12:00': 0,
      '16:00': 0,
      '20:00': 0
    };

    validReports.forEach((r) => {
      const parts = toManilaParts(r.createdAt || r.timestamp);
      if (!parts) return;
      const hour = parts.hour;
      if (hour < 4) buckets['00:00'] += 1;
      else if (hour < 8) buckets['04:00'] += 1;
      else if (hour < 12) buckets['08:00'] += 1;
      else if (hour < 16) buckets['12:00'] += 1;
      else if (hour < 20) buckets['16:00'] += 1;
      else buckets['20:00'] += 1;
    });

    const entries = Object.entries(buckets).map(([label, value]) => ({ label, value }));
    if (validReports.length === 0) return entries;
    return entries.some((e) => e.value > 0) ? entries : volumeData;
  }, [validReports, volumeData]);

  const computedHeatmapMatrix = useMemo(() => {
    const grid = Array.from({ length: 7 }, () => Array(6).fill(0));
    let anyCount = 0;
    validReports.forEach((r) => {
      const parts = toManilaParts(r.createdAt || r.timestamp);
      if (!parts) return;
      const hIdx = Math.min(5, Math.max(0, Math.floor(parts.hour / 4)));
      grid[parts.dayIndex][hIdx] += 1;
      anyCount += 1;
    });
    if (validReports.length === 0) return grid;
    return anyCount > 0 ? grid : heatmapMatrix;
  }, [validReports, heatmapMatrix]);

  const computedSeverityData = useMemo(() => {
    if (validReports.length === 0) {
      return [
        { label: 'Low', value: 0, color: '#10b981' },
        { label: 'Medium', value: 0, color: '#f59e0b' },
        { label: 'High', value: 0, color: '#ea580c' },
        { label: 'Critical', value: 0, color: '#670626' }
      ];
    }

    const low = validReports.filter((r) => (r.severity || '').toLowerCase() === 'low').length;
    const med = validReports.filter((r) => (r.severity || '').toLowerCase() === 'medium').length;
    const high = validReports.filter((r) => (r.severity || '').toLowerCase() === 'high').length;
    const crit = validReports.filter((r) => {
      const s = (r.severity || '').toLowerCase();
      return s === 'critical' || s === 'severe';
    }).length;

    if (low === 0 && med === 0 && high === 0 && crit === 0 && severityData.length > 0) {
      return severityData;
    }

    return [
      { label: 'Low', value: low, color: '#10b981' },
      { label: 'Medium', value: med, color: '#f59e0b' },
      { label: 'High', value: high, color: '#ea580c' },
      { label: 'Critical', value: crit, color: '#670626' }
    ];
  }, [validReports, severityData]);

  const computedAgencyData = useMemo(() => {
    const built = buildAgencyWorkloadFromReports(validReports);
    if (validReports.length === 0) {
      return built.map((item) => ({
        label: item.label,
        value: 0,
        color: item.color
      }));
    }
    const hasValues = built.some((b) => b.value > 0);
    if (!hasValues && agencyData.length > 0) {
      return agencyData;
    }
    return built.map((item) => ({
      label: item.label,
      value: item.value,
      color: item.color
    }));
  }, [validReports, agencyData]);

  const tivaVelocity = useMemo(() => {
    if (validReports.length === 0) return '0.00';
    const totalScore = validReports.reduce((acc, r) => {
      const w = r?.severity === 'Critical' ? 4 : r?.severity === 'High' ? 3 : r?.severity === 'Medium' ? 2 : 1;
      return acc + w;
    }, 0);
    return (totalScore / validReports.length).toFixed(2);
  }, [validReports]);

  const sharpnessPercent = useMemo(() => {
    if (validReports.length === 0) return '0.0%';
    const sharpCount = validReports.filter((r) => r && !r.isBlurry).length;
    return `${((sharpCount / validReports.length) * 100).toFixed(1)}%`;
  }, [validReports]);

  const blurryReportsCount = useMemo(
    () => validReports.filter((r) => r && r.isBlurry).length,
    [validReports]
  );

  const fleetCounts = useMemo(() => {
    const totalUnits = roster.length;
    const dispatchedUnits = roster.filter((u) => u.status === 'Dispatched').length;
    const onDutyUnits = roster.filter((u) => u.status === 'OnDuty' || u.status === 'Dispatched').length;
    const ratio = totalUnits > 0 ? `${((dispatchedUnits / totalUnits) * 100).toFixed(1)}%` : '0.0%';
    return { totalUnits, dispatchedUnits, onDutyUnits, ratio };
  }, [roster]);

  const activeReportsCount = useMemo(
    () => Math.max(0, (summary?.totalIncidents ?? 0) - (summary?.resolvedCount ?? 0)),
    [summary]
  );

  const analysisItems = useMemo(
    () => [
      {
        title: 'Triage Ingestion Velocity',
        status: `${summary?.totalIncidents ?? 0} reports · ${summary?.criticalIncidents ?? 0} Critical · Index ${tivaVelocity}`,
        description: 'Weighted report density across Katipunan sectors.'
      },
      {
        title: 'Capture Sharpness Verification',
        status:
          validReports.length > 0
            ? `${sharpnessPercent} sharp · ${blurryReportsCount} blurry`
            : '0.0% sharp · 0 reports',
        description: 'Filters blurred or spoofed frames.'
      },
      {
        title: 'Dispatch Allocation Ratio',
        status:
          fleetCounts.totalUnits > 0
            ? `${fleetCounts.ratio} (${fleetCounts.dispatchedUnits}/${fleetCounts.totalUnits} fleet units)`
            : '0.0% allocated',
        description: 'Dispatched fleet units vs total registered units.'
      }
    ],
    [summary, tivaVelocity, sharpnessPercent, blurryReportsCount, validReports.length, fleetCounts]
  );

  const progressItems = useMemo(() => {
    const totalReports = validReports.length;
    const gpsCount = validReports.filter((r) => r && r.isHardwareGeolocated).length;
    const gpsRate = totalReports > 0 ? Math.min(100, Math.round((gpsCount / totalReports) * 100)) : 0;

    const verifiedCount = validReports.filter(
      (r) =>
        r &&
        (Boolean(r.verifiedAt) ||
          (r.status || '').toLowerCase() === 'verified' ||
          (r.status || '').toLowerCase() === 'resolved')
    ).length;
    const verificationRate = totalReports > 0 ? Math.min(100, Math.round((verifiedCount / totalReports) * 100)) : 0;

    const aiScreenedCount = validReports.filter(
      (r) => r && Boolean(r.roboflowPrediction || r.claudeSituationSummary || r.aiVerificationStatus)
    ).length;
    const aiCoverageRate = totalReports > 0 ? Math.min(100, Math.round((aiScreenedCount / totalReports) * 100)) : 0;

    const totalIncs = summary?.totalIncidents ?? 0;
    const resolvedIncs = summary?.resolvedCount ?? 0;
    const resolutionRate = totalIncs > 0 ? Math.min(100, Math.round((resolvedIncs / totalIncs) * 100)) : 0;

    return [
      {
        milestone: 'GPS Telemetry Coverage',
        progress: gpsRate,
        date: totalReports > 0 ? `${gpsCount}/${totalReports} geolocated` : '0 reports'
      },
      {
        milestone: 'Incident Verification Rate',
        progress: verificationRate,
        date: totalReports > 0 ? `${verifiedCount}/${totalReports} verified` : '0 reports'
      },
      {
        milestone: 'AI Vision Triage Coverage',
        progress: aiCoverageRate,
        date: totalReports > 0 ? `${aiScreenedCount}/${totalReports} screened` : '0 reports'
      },
      {
        milestone: 'Case Resolution Progress',
        progress: resolutionRate,
        date: totalIncs > 0 ? `${resolvedIncs}/${totalIncs} resolved` : '0 incidents'
      }
    ];
  }, [validReports, summary]);

  const sanitizeCsvCell = (raw: unknown): string => {
    const str = String(raw ?? '');
    const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    const escaped = formulaSafe.replace(/"/g, '""');
    return `"${escaped}"`;
  };

  const handleExportCSV = (): void => {
    const headers = 'ID,ReferenceCode,Title,Category,Severity,Status,Location,CreatedAt,VerifiedAt\n';
    const rows = validReports
      .map((r, i) => {
        const lat = Number(r?.currentLatitude ?? r?.latitude);
        const lng = Number(r?.currentLongitude ?? r?.longitude);
        const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
        const locationText = hasCoords
          ? resolveDisplayLocationLabel(r?.locationLabel || r?.location, lat, lng)
          : r?.locationLabel || r?.location || 'Katipunan, Zamboanga del Norte';
        return [
          r?.id || i + 1,
          r?.referenceCode || '',
          r?.title || 'Incident',
          r?.category || 'General',
          r?.severity || 'Medium',
          r?.status || 'Active',
          locationText,
          r?.createdAt || '',
          r?.verifiedAt || ''
        ]
          .map(sanitizeCsvCell)
          .join(',');
      })
      .join('\n');

    const blob = new Blob([headers + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `ResQTrack_Analytics_Report_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setExportNotice('Successfully generated Excel/CSV analytics data package.');
    setTimeout(() => setExportNotice(''), 4000);
  };

  const handleExportPDF = (): void => {
    window.print();
    setExportNotice('Triggered system print/PDF export dialog.');
    setTimeout(() => setExportNotice(''), 4000);
  };

  return (
    <div className="flex flex-col gap-6 w-full pb-10">
      {/* Header Bar */}
      <div className={`${CLAY_SURFACE} p-5 flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#A83B4D]">
            LDRRMO Command / Analytics & Reports
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-[#670626] tracking-tight mt-0.5 flex items-center gap-2.5">
            <Activity className="w-6 h-6 text-[#A83B4D] animate-pulse" />
            Analytics & Reports
          </h1>
          <p className="text-sm text-[#A83B4D] font-mono mt-0.5">
            Metrics &amp; response curves · Katipunan, ZN
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Dropdown
            value={selectedHorizon}
            onChange={(val) => setSelectedHorizon(val as string)}
            options={[
              { value: '7d', label: 'Past 7 Days' },
              { value: '30d', label: 'Past 30 Days' },
              { value: 'quarter', label: 'Quarterly' },
              { value: 'annual', label: `Annual ${new Date().getFullYear()}` }
            ]}
            className="min-w-[150px]"
          />

          <AdminButton
            variant="outline"
            size="sm"
            onClick={() => void loadData()}
            disabled={isRefreshing}
            icon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />}
          >
            Sync
          </AdminButton>

          <AdminButton
            variant="outline"
            size="sm"
            onClick={() => setIsModalOpen(true)}
            icon={<Eye className="w-3.5 h-3.5" />}
          >
            Details
          </AdminButton>

          <AdminButton
            variant="primary"
            size="sm"
            onClick={handleExportCSV}
            icon={<Download className="w-3.5 h-3.5" />}
          >
            Export CSV
          </AdminButton>

          <AdminButton
            variant="outline"
            size="sm"
            onClick={handleExportPDF}
            icon={<FileText className="w-3.5 h-3.5" />}
          >
            Print PDF
          </AdminButton>
        </div>
      </div>

      {exportNotice && (
        <div className={`${CLAY_SURFACE} p-3.5 text-sm font-mono font-bold flex items-center justify-between border-2 border-[#670626]`}>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#670626]" />
            <span>{exportNotice}</span>
          </div>
          <button type="button" onClick={() => setExportNotice('')} className="text-[#670626] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Metrics Overview */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-[#670626] flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Total Ingested Reports</p>
            <FileText className="w-4 h-4 text-[#670626]" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{summary.totalIncidents}</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">Live DB Registry</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-sky-700 flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Active On-Duty Units</p>
            <Users className="w-4 h-4 text-sky-700" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">
            {fleetCounts.totalUnits > 0 ? `${fleetCounts.onDutyUnits} / ${fleetCounts.totalUnits}` : `${summary.onDutyResponders} / ${summary.totalResponders}`}
          </h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">{summary.totalResponders} Responder Personnel</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-amber-600 flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Critical Priority Queue</p>
            <ShieldAlert className="w-4 h-4 text-amber-700" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{summary.criticalIncidents}</h3>
          <span className="text-xs text-[#A83B4D] font-mono mt-0.5">Immediate Action</span>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-4 border-l-4 border-l-emerald-700 flex flex-col justify-between`}>
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono uppercase text-[#A83B4D] font-bold">Dispatched Fleet Ratio</p>
            <TrendingUp className="w-4 h-4 text-emerald-700" />
          </div>
          <h3 className="text-2xl sm:text-3xl font-black text-[#670626] mt-1.5">{fleetCounts.ratio}</h3>
          <span className="text-xs text-emerald-800 font-mono font-bold mt-0.5">{fleetCounts.dispatchedUnits} Fleet Units Dispatched</span>
        </div>
      </div>

      {/* Primary Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className={`tactical-card ${CLAY_SURFACE} p-5`}>
          <LinearCurveyChart data={computedVolumeData} color="#A83B4D" title={`Incident Velocity (${selectedHorizon.toUpperCase()} · PHT)`} />
        </div>
        <div className={`tactical-card ${CLAY_SURFACE} p-5`}>
          <BarGraphChart data={computedSeverityData} title="Incident Severity Distribution" />
        </div>
        <div className={`tactical-card ${CLAY_SURFACE} p-5`}>
          <PieGraphChart data={computedAgencyData} title="Agency Dispatched Workload" />
        </div>
      </div>

      {/* Heatmap */}
      <div className={`tactical-card ${CLAY_SURFACE} p-5`}>
        <HeatmapChart
          matrix={computedHeatmapMatrix}
          title={`Weekly Incident Density (${selectedHorizon.toUpperCase()} · PHT)`}
        />
      </div>

      {/* Operational Metrics & Milestones */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className={`tactical-card ${CLAY_SURFACE} p-5`}>
          <h3 className="text-base font-black text-[#670626] uppercase tracking-wider mb-3.5 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#A83B4D]" />
            Operational Metrics
          </h3>
          <div className="space-y-3">
            {analysisItems.map((item, idx) => (
              <div key={idx} className={`${CLAY_WELL} p-4 space-y-1.5`}>
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-[#670626]">{item.title}</h4>
                  <span className="text-xs font-mono px-2.5 py-0.5 rounded-md bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold">
                    {item.status}
                  </span>
                </div>
                <p className="text-xs text-[#A83B4D]">{item.description}</p>
              </div>
            ))}
          </div>
        </div>

        <div className={`tactical-card ${CLAY_SURFACE} p-5`}>
          <h3 className="text-base font-black text-[#670626] uppercase tracking-wider mb-3.5 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
            Milestones
          </h3>
          <div className="space-y-4">
            {progressItems.map((p, idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-bold text-[#670626]">{p.milestone}</span>
                  <span className="font-mono text-[#A83B4D] font-bold">{p.progress}%</span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-[#E9D9D0] overflow-hidden border border-[#670626]/15">
                  <div
                    className="h-full bg-gradient-to-r from-[#670626] to-[#A83B4D] rounded-full transition-all duration-500"
                    style={{ width: `${p.progress}%` }}
                  />
                </div>
                <div className="flex justify-end text-xs font-mono text-[#A83B4D]">
                  <span>{p.date}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Analytics Drill-Down Modal */}
      {isModalOpen && (
        <AdminModalCard
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          title="Operational Details"
          subtitle="Telemetry & capture quality"
          className="max-w-3xl"
        >
          <div className="space-y-4 text-sm text-[#670626]">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
              <div className={`${CLAY_WELL} p-3.5 text-center`}>
                <p className="text-xs text-[#A83B4D] uppercase font-mono">Sharp Captures</p>
                <h4 className="text-xl font-black text-[#670626] mt-1">{sharpnessPercent}</h4>
              </div>
              <div className={`${CLAY_WELL} p-3.5 text-center`}>
                <p className="text-xs text-[#A83B4D] uppercase font-mono">Active Reports</p>
                <h4 className="text-xl font-black text-[#670626] mt-1">{activeReportsCount}</h4>
              </div>
              <div className={`${CLAY_WELL} p-3.5 text-center`}>
                <p className="text-xs text-[#A83B4D] uppercase font-mono">Duty Roster</p>
                <h4 className="text-xl font-black text-[#670626] mt-1">
                  {summary.onDutyResponders} / {summary.totalResponders}
                </h4>
              </div>
              <div className={`${CLAY_WELL} p-3.5 text-center`}>
                <p className="text-xs text-[#A83B4D] uppercase font-mono">Critical Queue</p>
                <h4 className="text-xl font-black text-[#670626] mt-1">{summary.criticalIncidents}</h4>
              </div>
            </div>

            <div className={`${CLAY_WELL} p-4 space-y-1.5`}>
              <h5 className="font-bold text-[#670626] text-xs uppercase font-mono">Summary</h5>
              <p className="leading-relaxed text-[#670626] text-sm">
                {sharpnessPercent} of captured reports meet sharpness standards across {summary.totalIncidents} total incidents, with {summary.onDutyResponders} of {summary.totalResponders} responders on duty.
              </p>
            </div>
          </div>
        </AdminModalCard>
      )}
    </div>
  );
};

export default AnalyticsReportsPage;
