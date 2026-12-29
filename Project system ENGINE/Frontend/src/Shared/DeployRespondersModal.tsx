// [Layer: Shared]
// DeployRespondersModal.tsx -- Tactical Multi-Agency Responder Deployment & Workload Optimization Modal.
// Provides both Automatic Intelligent Dispatch and Manual Override Deployment for Katipunan C2 Admin.
// Integrates Multi-Factor Dispatch Balancing Algorithm (MF-DBA):
// Combines physical GPS proximity, dynamic travel ETA, agency specialization, and fair-sharing workload rotation
// to penalize over-selected units and prioritize fresh units that have not been chosen yet.
// Strictly 100% arrow functions (=>), ZERO 'any', and ZERO emojis.

import React, { FC, useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Send,
  Zap,
  Sparkles,
  MapPin,
  Shield,
  Flame,
  HeartPulse,
  Activity,
  CheckCircle2,
  AlertCircle,
  Sliders,
  SlidersHorizontal,
  Check,
  Trash2,
  Loader2,
  Lock,
  Users,
  Minus,
  Plus
} from 'lucide-react';
import { DefaultFloatingModalCard } from './DefaultFloatingModalCard';
import { Button } from './Button';
import {
  isTerminalDispatchStatus,
  isActiveDispatchRecord,
  isFieldResponderAgencyCode,
  normalizeIncidentId,
  normalizeDispatchedAgency,
  summarizeDispatchedAgencies
} from './dispatchStateHelpers';
import { ApiError } from '@/Endpoints/apiClient';
import {
  calculateHaversineDistanceKm,
  calculateDynamicEtaMinutes,
  isValidGeoCoords
} from '@/Libs/Map/mapAccuracy';
import { resolveDisplayLocationLabel } from '@/Libs/Map/addressResolver';
import {
  DutyUnit,
  getDutyRoster,
  getDispatchRequests,
  createMedicDispatchRequest,
  updateUnitDutyStatus,
  updateDispatchRequestStatus,
  DispatchRequestRecord
} from '@/Endpoints/responderOpsApi';
import {
  DispatchedUnitSummary,
  getReportDispatchedUnits,
  modifyReportDeploy,
  allocateReportUnits
} from '@/Endpoints/reportsApi';
import { IncidentPinData } from './SatelliteCommandMap';

export interface DeployRespondersModalProps {
  isOpen: boolean;
  onClose: () => void;
  incident: IncidentPinData | null;
  rosterProp?: DutyUnit[];
  mode?: 'deploy' | 'modify';
  onDeploySuccess?: (unit: DutyUnit, incident: IncidentPinData) => void;
  onModifySuccess?: (incident: IncidentPinData, remainingCount: number) => void;
}

export interface EvaluatedResponderUnit extends DutyUnit {
  distanceKm: number;
  etaMinutes: number;
  dispatchCount: number;
  isUnassignedEver: boolean;
  proximityScore: number;
  workloadScore: number;
  readinessScore: number;
  agencyMatchScore: number;
  compositeScore: number;
  recommendationTag: 'OPTIMAL_BALANCED' | 'CLOSEST_BUT_FATIGUED' | 'FRESH_UNCHOSEN' | 'STANDARD_AVAILABLE';
  tagLabel: string;
}

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clampResponderCount = (value: number): number =>
  Math.min(50, Math.max(1, Math.floor(Number.isFinite(value) ? value : 1)));

const isUnitOffDuty = (unit: Pick<DutyUnit, 'status'>): boolean =>
  (unit.status || '').trim().toLowerCase() === 'offduty';

// Agency match score: 100 for primary field responder agency, 60-80 for cross-agency support (RHU / FIRE / PNP only)
const computeAgencyMatchScore = (category: string | undefined, agency: string | undefined): number => {
  const normCat = (category || '').toLowerCase();
  const normAg = (agency || '').toUpperCase();

  if (
    normCat.includes('vehicular') ||
    normCat.includes('accident') ||
    normCat.includes('crash') ||
    normCat.includes('collision') ||
    normCat.includes('traffic')
  ) {
    if (normAg === 'RHU' || normAg === 'PNP') return 100;
    if (normAg === 'FIRE' || normAg === 'BFP') return 80;
    return 60;
  }
  if (normCat.includes('trauma') || normCat.includes('medic') || normCat.includes('cardiac') || normCat.includes('health') || normCat.includes('injury')) {
    return normAg === 'RHU' ? 100 : 60;
  }
  if (normCat.includes('fire') || normCat.includes('explosion') || normCat.includes('smoke') || normCat.includes('flame') || normCat.includes('hazard')) {
    return normAg === 'FIRE' || normAg === 'BFP' ? 100 : 60;
  }
  if (normCat.includes('crime') || normCat.includes('blotter') || normCat.includes('police') || normCat.includes('security') || normCat.includes('assault') || normCat.includes('theft')) {
    return normAg === 'PNP' || normAg === 'SECURITY' ? 100 : 60;
  }
  if (normCat.includes('rescue') || normCat.includes('flood') || normCat.includes('disaster') || normCat.includes('typhoon') || normCat.includes('evac')) {
    return normAg === 'BFP' || normAg === 'FIRE' ? 100 : 75;
  }
  return 75;
};

// Workload score: gives 100 to units with 0 dispatches, progressively penalizes frequently chosen units
const computeWorkloadScore = (dispatchCount: number): number => {
  if (dispatchCount === 0) return 100; // Fresh, completely unassigned unit
  if (dispatchCount === 1) return 75;  // Normal load
  if (dispatchCount === 2) return 50;  // Moderate load
  if (dispatchCount === 3) return 30;  // High load
  return Math.max(10, 20 - (dispatchCount - 4) * 5); // Fatigue alert
};

// Readiness score: on-duty units ready at station have top score
const computeReadinessScore = (status: string | undefined): number => {
  const s = (status || '').toLowerCase();
  if (s === 'onduty') return 100;
  if (s === 'standby') return 80;
  if (s === 'dispatched') return 35; // Already active on scene
  return 10;
};

export const DeployRespondersModal: FC<DeployRespondersModalProps> = ({
  isOpen,
  onClose,
  incident,
  rosterProp,
  mode,
  onDeploySuccess,
  onModifySuccess
}) => {
  const [dutyRoster, setDutyRoster] = useState<DutyUnit[]>(() =>
    (rosterProp || []).filter((unit) => isFieldResponderAgencyCode(unit.agency))
  );
  const [dispatchHistory, setDispatchHistory] = useState<DispatchRequestRecord[]>([]);
  const [fetchedDispatchedUnits, setFetchedDispatchedUnits] = useState<DispatchedUnitSummary[]>([]);
  const [hasFetchedDispatchedUnits, setHasFetchedDispatchedUnits] = useState<boolean>(false);
  const [locallyCancelledKeys, setLocallyCancelledKeys] = useState<string[]>([]);
  const [selectedUnitIds, setSelectedUnitIds] = useState<string[]>([]);
  const [unitResponderCounts, setUnitResponderCounts] = useState<Record<string, number>>({});
  const [updatingCountUnitId, setUpdatingCountUnitId] = useState<string | null>(null);
  const [cancellingUnitId, setCancellingUnitId] = useState<string | null>(null);
  const [sortStrategy, setSortStrategy] = useState<'BALANCED' | 'PROXIMITY' | 'FRESH'>('BALANCED');
  const [agencyFilter, setAgencyFilter] = useState<string>('ALL');
  const [searchQuery] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const hasInitializedSelectionRef = useRef<boolean>(false);
  const editedResponderCountUnitIdsRef = useRef<Set<string>>(new Set());
  const closeTimerRef = useRef<number | null>(null);
  const rosterPropRef = useRef<DutyUnit[] | undefined>(rosterProp);
  rosterPropRef.current = rosterProp;
  const incidentRef = useRef<IncidentPinData | null>(incident);
  incidentRef.current = incident;

  const cleanIncidentId = useMemo(() => normalizeIncidentId(incident?.id), [incident?.id]);

  // Dedicated roster sync: updates field responder units WITHOUT resetting selection, cancellations, or banners
  useEffect(() => {
    if (rosterProp && rosterProp.length > 0) {
      setDutyRoster(rosterProp.filter((unit) => isFieldResponderAgencyCode(unit.agency)));
    }
  }, [rosterProp]);

  // Reset modal session state and hydrate PostgreSQL telemetry ONLY when modal opens/closes or incident changes
  useEffect(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setIsSubmitting(false);

    if (!isOpen) return;

    let isMounted = true;
    const currentIncident = incidentRef.current;
    const currentRosterProp = rosterPropRef.current;

    hasInitializedSelectionRef.current = false;
    editedResponderCountUnitIdsRef.current.clear();
    setSelectedUnitIds([]);
    setUnitResponderCounts({});
    setUpdatingCountUnitId(null);
    setCancellingUnitId(null);
    setSuccessBanner(null);
    setErrorBanner(null);
    setLocallyCancelledKeys([]);
    setHasFetchedDispatchedUnits(false);
    setFetchedDispatchedUnits(currentIncident?.dispatchedUnits || []);

    if (currentRosterProp && currentRosterProp.length > 0) {
      setDutyRoster(currentRosterProp.filter((unit) => isFieldResponderAgencyCode(unit.agency)));
    } else {
      getDutyRoster()
        .then((units) => {
          if (isMounted) {
            const fieldUnits = Array.isArray(units)
              ? units.filter((unit) => isFieldResponderAgencyCode(unit.agency))
              : [];
            setDutyRoster(fieldUnits);
          }
        })
        .catch((err: unknown) => {
          if (isMounted) {
            setDutyRoster([]);
            setErrorBanner(err instanceof Error ? err.message : 'Failed to load responder duty roster.');
          }
        });
    }

    getDispatchRequests()
      .then((records) => {
        if (isMounted) setDispatchHistory(Array.isArray(records) ? records : []);
      })
      .catch((err: unknown) => {
        if (isMounted) {
          setDispatchHistory([]);
          setErrorBanner((prev) => prev || (err instanceof Error ? err.message : 'Failed to load dispatch telemetry.'));
        }
      });

    if (cleanIncidentId && !currentIncident?.isFixture) {
      getReportDispatchedUnits(cleanIncidentId)
        .then((units) => {
          if (isMounted) {
            setFetchedDispatchedUnits(Array.isArray(units) ? units : []);
            setHasFetchedDispatchedUnits(true);
          }
        })
        .catch(() => {
          if (isMounted) {
            setHasFetchedDispatchedUnits(false);
          }
        });
    }

    return () => {
      isMounted = false;
    };
  }, [isOpen, cleanIncidentId]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  const dispatchCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    dispatchHistory.forEach((req) => {
      const candidateKeys = new Set<string>();
      const primaryKey = (req.allocatedUnitId || req.responderId || '').trim();
      if (primaryKey) candidateKeys.add(primaryKey.toUpperCase());
      if (req.responderId && req.responderId.trim()) {
        candidateKeys.add(req.responderId.trim().toUpperCase());
      }
      if (req.targetUnit && req.targetUnit.trim()) {
        candidateKeys.add(req.targetUnit.trim().toUpperCase());
      }
      if (candidateKeys.size === 0) return;

      const matchedUnit = dutyRoster.find(
        (u) =>
          candidateKeys.has(u.id.trim().toUpperCase()) ||
          Boolean(u.unitCode && candidateKeys.has(u.unitCode.trim().toUpperCase()))
      );
      if (matchedUnit) {
        const idKey = matchedUnit.id.trim().toUpperCase();
        map[idKey] = (map[idKey] || 0) + 1;
      } else {
        const fallbackKey = (req.allocatedUnitId || req.responderId || req.targetUnit || '').trim().toUpperCase();
        if (fallbackKey) {
          map[fallbackKey] = (map[fallbackKey] || 0) + 1;
        }
      }
    });
    return map;
  }, [dispatchHistory, dutyRoster]);

  // Evaluate and score each candidate unit against incident target
  const evaluatedUnits: EvaluatedResponderUnit[] = useMemo(() => {
    if (!incident) {
      return [];
    }

    const incLat = Number(incident.lat);
    const incLng = Number(incident.lng);
    if (Number.isNaN(incLat) || Number.isNaN(incLng)) {
      return [];
    }

    // 1. Initial distance and metric calculations (strictly RHU / FIRE / PNP field responders only)
    const preEvaluated = dutyRoster
      .filter((unit) => isFieldResponderAgencyCode(unit.agency))
      .map((unit) => {
      const rawLat = unit.baseLatitude ?? (unit as unknown as { lat?: number }).lat;
      const rawLng = unit.baseLongitude ?? (unit as unknown as { lng?: number }).lng;
      const uLat = typeof rawLat === 'number' && !Number.isNaN(rawLat) ? rawLat : 8.5140;
      const uLng = typeof rawLng === 'number' && !Number.isNaN(rawLng) ? rawLng : 123.2830;
      const resolvedUnitName =
        unit.unitName || (unit as unknown as { name?: string }).name || unit.unitCode || `Unit ${unit.id}`;
      const resolvedUnitCode = unit.unitCode || resolvedUnitName;
      const dist = calculateHaversineDistanceKm(incLat, incLng, uLat, uLng);
      const eta = calculateDynamicEtaMinutes(dist);
      const count =
        dispatchCountMap[unit.id.trim().toUpperCase()] ??
        (resolvedUnitCode ? dispatchCountMap[resolvedUnitCode.trim().toUpperCase()] || 0 : 0);

      const proximityScore = Math.max(0, Math.round(100 - (dist / 10) * 100));
      const workloadScore = computeWorkloadScore(count);
      const readinessScore = computeReadinessScore(unit.status);
      const agencyMatchScore = computeAgencyMatchScore(incident.category || incident.type, unit.agency);

      // Multi-Factor Dispatch Balancing Composite Score
      // 35% Proximity + 30% Workload Rotation + 20% Readiness + 15% Agency Specialization
      const compositeScore = Math.round(
        0.35 * proximityScore +
        0.30 * workloadScore +
        0.20 * readinessScore +
        0.15 * agencyMatchScore
      );

      return {
        ...unit,
        unitName: resolvedUnitName,
        unitCode: resolvedUnitCode,
        baseLatitude: uLat,
        baseLongitude: uLng,
        distanceKm: Number(dist.toFixed(2)),
        etaMinutes: eta,
        dispatchCount: count,
        isUnassignedEver: count === 0,
        proximityScore,
        workloadScore,
        readinessScore,
        agencyMatchScore,
        compositeScore,
        recommendationTag: 'STANDARD_AVAILABLE' as const,
        tagLabel: 'Available'
      };
    });

    if (preEvaluated.length === 0) return [];

    // Find closest distance and highest score among non-OffDuty units
    const activeCandidates = preEvaluated.filter((u) => !isUnitOffDuty(u));
    const minDistance =
      activeCandidates.length > 0 ? Math.min(...activeCandidates.map((u) => u.distanceKm)) : Infinity;
    const maxScore =
      activeCandidates.length > 0 ? Math.max(...activeCandidates.map((u) => u.compositeScore)) : -1;

    return preEvaluated.map((u) => {
      let tag: EvaluatedResponderUnit['recommendationTag'] = 'STANDARD_AVAILABLE';
      let label = 'Available';

      if (isUnitOffDuty(u)) {
        tag = 'STANDARD_AVAILABLE';
        label = 'Off Duty';
      } else if (u.compositeScore === maxScore) {
        tag = 'OPTIMAL_BALANCED';
        label = 'Optimal';
      } else if (u.distanceKm === minDistance && u.dispatchCount >= 2) {
        tag = 'CLOSEST_BUT_FATIGUED';
        label = 'High Load';
      } else if (u.isUnassignedEver) {
        tag = 'FRESH_UNCHOSEN';
        label = 'Fresh';
      }

      return {
        ...u,
        recommendationTag: tag,
        tagLabel: label
      };
    });
  }, [dutyRoster, incident, dispatchCountMap]);

  const deployedUnits: DispatchedUnitSummary[] = useMemo(() => {
    if (!incident) return [];
    const cancelledSet = new Set(locallyCancelledKeys.map((k) => k.trim().toUpperCase()));
    const isLocallyCancelled = (unitId?: string | null, unitCode?: string | null): boolean =>
      Boolean(
        (unitId && cancelledSet.has(unitId.trim().toUpperCase())) ||
          (unitCode && cancelledSet.has(unitCode.trim().toUpperCase()))
      );

    const byKey = new Map<string, DispatchedUnitSummary>();
    const seedList = hasFetchedDispatchedUnits ? fetchedDispatchedUnits : incident.dispatchedUnits || [];

    seedList.forEach((item) => {
      if (isTerminalDispatchStatus(item.dispatchStatus)) return;
      if (isLocallyCancelled(item.unitId, item.unitCode)) return;
      const key = (item.unitId || item.unitCode || '').trim().toUpperCase();
      if (!key) return;
      byKey.set(key, {
        ...item,
        agency: normalizeDispatchedAgency(item.agency, item.unitCode)
      });
    });

    dispatchHistory.forEach((req) => {
      const reqIncId = normalizeIncidentId(req.incidentId);
      const reqCodeId = normalizeIncidentId(req.incidentCode);
      if (reqIncId !== cleanIncidentId && reqCodeId !== cleanIncidentId) return;
      if (!isActiveDispatchRecord(req)) return;

      const matchedUnit = dutyRoster.find(
        (u) =>
          (req.allocatedUnitId && u.id === req.allocatedUnitId) ||
          (req.responderId && u.id === req.responderId) ||
          (req.targetUnit &&
            (u.unitCode || '').trim().toUpperCase() === req.targetUnit.trim().toUpperCase())
      );

      const resolvedUnitId = matchedUnit?.id || req.allocatedUnitId || req.responderId || req.targetUnit || req.id;
      const resolvedUnitCode = matchedUnit?.unitCode || req.targetUnit || req.responderName || resolvedUnitId;
      if (isLocallyCancelled(resolvedUnitId, resolvedUnitCode)) return;

      const keyById = resolvedUnitId.trim().toUpperCase();
      const keyByCode = resolvedUnitCode.trim().toUpperCase();
      if (byKey.has(keyById) || byKey.has(keyByCode)) return;

      byKey.set(keyById, {
        unitId: resolvedUnitId,
        unitCode: resolvedUnitCode,
        unitName: matchedUnit?.unitName || req.responderName || resolvedUnitCode,
        agency: normalizeDispatchedAgency(matchedUnit?.agency, resolvedUnitCode),
        unitStatus: matchedUnit?.status || 'Dispatched',
        dispatchRequestId: req.id,
        dispatchRequestCode: req.incidentCode,
        dispatchStatus: req.status,
        isPrimary: byKey.size === 0,
        dispatchedAtUtc: req.requestedAt
      });
    });

    if (byKey.size === 0 && (incident.allocatedUnitId || incident.allocatedUnitCode)) {
      if (!isLocallyCancelled(incident.allocatedUnitId, incident.allocatedUnitCode)) {
        const matchedUnit = dutyRoster.find(
          (u) =>
            (incident.allocatedUnitId && u.id === incident.allocatedUnitId) ||
            (incident.allocatedUnitCode &&
              (u.unitCode || '').trim().toUpperCase() === incident.allocatedUnitCode.trim().toUpperCase())
        );
        const fallbackId = matchedUnit?.id || incident.allocatedUnitId || incident.allocatedUnitCode || '';
        const fallbackCode = matchedUnit?.unitCode || incident.allocatedUnitCode || fallbackId;
        if (fallbackId) {
          byKey.set(fallbackId.trim().toUpperCase(), {
            unitId: fallbackId,
            unitCode: fallbackCode,
            unitName: matchedUnit?.unitName || fallbackCode,
            agency: normalizeDispatchedAgency(matchedUnit?.agency || incident.recommendedAgency, fallbackCode),
            unitStatus: matchedUnit?.status || 'Dispatched',
            dispatchStatus: 'DEPLOY',
            isPrimary: true
          });
        }
      }
    }

    return Array.from(byKey.values());
  }, [
    incident,
    cleanIncidentId,
    hasFetchedDispatchedUnits,
    fetchedDispatchedUnits,
    dispatchHistory,
    dutyRoster,
    locallyCancelledKeys
  ]);

  const deployedUnitIdSet = useMemo(
    () => new Set(deployedUnits.map((u) => u.unitId.trim().toUpperCase())),
    [deployedUnits]
  );

  const deployedUnitCodeSet = useMemo(
    () => new Set(deployedUnits.map((u) => (u.unitCode || '').trim().toUpperCase()).filter(Boolean)),
    [deployedUnits]
  );

  const isUnitAlreadyDeployed = useCallback(
    (unit: Pick<DutyUnit, 'id' | 'unitCode'>): boolean =>
      deployedUnitIdSet.has(unit.id.trim().toUpperCase()) ||
      Boolean(unit.unitCode && deployedUnitCodeSet.has(unit.unitCode.trim().toUpperCase())),
    [deployedUnitIdSet, deployedUnitCodeSet]
  );

  const deployedAgencyBreakdown = useMemo(
    () => summarizeDispatchedAgencies(deployedUnits),
    [deployedUnits]
  );

  const isModifyMode = mode === 'modify' || deployedUnits.length > 0;

  // Determine the overall optimal available unit recommended by the AI engine (excluding deployed and OffDuty units)
  const optimalUnit = useMemo(() => {
    const available = evaluatedUnits.filter(
      (u) => !isUnitAlreadyDeployed(u) && !isUnitOffDuty(u)
    );
    if (available.length === 0) return null;
    const sorted = [...available].sort((a, b) => b.compositeScore - a.compositeScore);
    return sorted[0];
  }, [evaluatedUnits, isUnitAlreadyDeployed]);

  // Initialize selection once per modal open: pre-select optimal unit for fresh deploys, empty for modify mode
  useEffect(() => {
    if (!isOpen || hasInitializedSelectionRef.current) return;
    if (isModifyMode) {
      setSelectedUnitIds([]);
      hasInitializedSelectionRef.current = true;
      return;
    }
    if (optimalUnit) {
      setSelectedUnitIds([optimalUnit.id]);
      hasInitializedSelectionRef.current = true;
    }
  }, [isOpen, isModifyMode, optimalUnit]);

  const toggleSelectUnit = (unitId: string) => {
    const unit = evaluatedUnits.find((u) => u.id === unitId);
    if (unit && (isUnitAlreadyDeployed(unit) || isUnitOffDuty(unit))) return;
    setSelectedUnitIds((prev) =>
      prev.includes(unitId) ? prev.filter((id) => id !== unitId) : [...prev, unitId]
    );
  };

  // Sync responder counts for already-deployed units and selectable roster units
  useEffect(() => {
    if (!isOpen) return;
    setUnitResponderCounts((prev) => {
      let changed = false;
      const next: Record<string, number> = { ...prev };

      deployedUnits.forEach((u) => {
        if (!editedResponderCountUnitIdsRef.current.has(u.unitId)) {
          const desired = clampResponderCount(u.requestedResponderCount ?? 1);
          if (next[u.unitId] !== desired) {
            next[u.unitId] = desired;
            changed = true;
          }
        }
      });

      evaluatedUnits.forEach((u) => {
        if (next[u.id] === undefined) {
          next[u.id] = clampResponderCount(u.activePersonnelCount || 1);
          changed = true;
        }
      });

      return changed ? next : prev;
    });
  }, [isOpen, deployedUnits, evaluatedUnits]);

  const setResponderCountForUnit = (unitId: string, value: number) => {
    const clamped = clampResponderCount(value);
    editedResponderCountUnitIdsRef.current.add(unitId);
    setUnitResponderCounts((prev) => ({
      ...prev,
      [unitId]: clamped
    }));
  };

  const selectedUnitsEvaluated = useMemo(
    () =>
      evaluatedUnits.filter(
        (u) => selectedUnitIds.includes(u.id) && !isUnitAlreadyDeployed(u) && !isUnitOffDuty(u)
      ),
    [evaluatedUnits, selectedUnitIds, isUnitAlreadyDeployed]
  );

  const selectedRespondersTotal = useMemo(
    () =>
      selectedUnitsEvaluated.reduce(
        (sum, u) => sum + clampResponderCount(unitResponderCounts[u.id] ?? u.activePersonnelCount ?? 1),
        0
      ),
    [selectedUnitsEvaluated, unitResponderCounts]
  );

  const deployedRespondersTotal = useMemo(
    () =>
      deployedUnits.reduce(
        (sum, u) => sum + clampResponderCount(unitResponderCounts[u.unitId] ?? u.requestedResponderCount ?? 1),
        0
      ),
    [deployedUnits, unitResponderCounts]
  );

  const totalRequestedResponders = deployedRespondersTotal + selectedRespondersTotal;

  // Filter and sort evaluated units based on active UI controls
  const filteredAndSortedUnits = useMemo(() => {
    let list = [...evaluatedUnits];

    // Agency filter (RHU / FIRE / PNP only)
    if (agencyFilter !== 'ALL') {
      const targetAgency = agencyFilter.toUpperCase();
      list = list.filter(
        (u) => normalizeDispatchedAgency(u.agency, u.unitCode) === targetAgency
      );
    }

    // Search query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (u) =>
          (u.unitName || '').toLowerCase().includes(q) ||
          (u.unitCode || '').toLowerCase().includes(q) ||
          (u.commanderName && u.commanderName.toLowerCase().includes(q))
      );
    }

    // Sort strategy
    if (sortStrategy === 'BALANCED') {
      list.sort((a, b) => b.compositeScore - a.compositeScore);
    } else if (sortStrategy === 'PROXIMITY') {
      list.sort((a, b) => a.distanceKm - b.distanceKm);
    } else if (sortStrategy === 'FRESH') {
      list.sort((a, b) => {
        if (a.dispatchCount !== b.dispatchCount) {
          return a.dispatchCount - b.dispatchCount;
        }
        return b.compositeScore - a.compositeScore;
      });
    }

    return list;
  }, [evaluatedUnits, agencyFilter, searchQuery, sortStrategy]);

  // Summary analytics stats
  const totalEvaluated = evaluatedUnits.length;
  const unassignedCount = evaluatedUnits.filter((u) => u.isUnassignedEver).length;
  const highWorkloadCount = evaluatedUnits.filter((u) => u.dispatchCount >= 2).length;

  const resolvedIncidentLocation = useMemo(() => {
    if (!incident) return 'Katipunan Municipal Sector';
    const incLat = Number(incident.lat);
    const incLng = Number(incident.lng);
    if (isValidGeoCoords(incLat, incLng)) {
      return resolveDisplayLocationLabel(incident.place || incident.locationLabel, incLat, incLng);
    }
    return incident.place || incident.locationLabel || 'Katipunan Municipal Sector';
  }, [incident]);

  const incTitle = incident
    ? (incident.title || incident.type || resolvedIncidentLocation || 'Incident')
    : 'Incident';

  // Update requested responder count on an already-deployed unit
  const handleUpdateDeployedUnitCount = async (unit: DispatchedUnitSummary) => {
    if (!incident || updatingCountUnitId || cancellingUnitId || isSubmitting) return;
    const targetId = cleanIncidentId || incident.id;
    const nextCount = clampResponderCount(
      unitResponderCounts[unit.unitId] ?? unit.requestedResponderCount ?? 1
    );

    setUpdatingCountUnitId(unit.unitId);
    setSuccessBanner(null);
    setErrorBanner(null);

    try {
      const modRes = await modifyReportDeploy(targetId, {
        unitResponderCounts: { [unit.unitId]: nextCount }
      });
      const nextActive = (modRes.activeDispatchedUnits || []).filter(
        (u) => !isTerminalDispatchStatus(u.dispatchStatus)
      );
      const updatedUnitsList =
        nextActive.length > 0
          ? nextActive
          : deployedUnits.map((u) =>
              u.unitId === unit.unitId ? { ...u, requestedResponderCount: nextCount } : u
            );

      setFetchedDispatchedUnits(updatedUnitsList);
      setHasFetchedDispatchedUnits(true);
      editedResponderCountUnitIdsRef.current.delete(unit.unitId);

      const updatedIncident: IncidentPinData = {
        ...incident,
        status: modRes.report?.status || incident.status,
        allocatedUnitId: modRes.report?.allocatedUnitId ?? incident.allocatedUnitId,
        allocatedUnitCode: modRes.report?.allocatedUnitCode ?? incident.allocatedUnitCode,
        dispatchedUnits: updatedUnitsList
      };

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: targetId,
              reportId: targetId,
              incidentId: targetId,
              referenceCode: targetId,
              type: 'MODIFY_DEPLOY',
              unitId: unit.unitId,
              unitCode: unit.unitCode,
              unitResponderCounts: { [unit.unitId]: nextCount },
              activeDispatchedUnits: updatedUnitsList,
              remainingCount: updatedUnitsList.length
            }
          })
        );
      }

      onModifySuccess?.(updatedIncident, updatedUnitsList.length);
      setSuccessBanner(`Updated ${unit.unitCode} requested responders to ${nextCount}.`);
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : `Failed to update responder count for ${unit.unitCode}.`
      );
    } finally {
      setUpdatingCountUnitId(null);
    }
  };

  // Cancel a specific currently deployed responder unit
  const handleCancelDeployedUnit = async (unit: DispatchedUnitSummary) => {
    if (!incident || cancellingUnitId || updatingCountUnitId || isSubmitting) return;
    setCancellingUnitId(unit.unitId);
    setSuccessBanner(null);
    setErrorBanner(null);

    const cancelReason = 'Responder cancelled by LDRRMO Admin via Modify Deploy.';
    const targetId = cleanIncidentId || incident.id;

    try {
      let remainingActive: DispatchedUnitSummary[] = [];
      let updatedReportStatus = incident.status;
      let nextAllocatedUnitId: string | null | undefined = incident.allocatedUnitId;
      let nextAllocatedUnitCode: string | null | undefined = incident.allocatedUnitCode;

      const isValidUnitGuid = GUID_REGEX.test(unit.unitId);

      if (!isValidUnitGuid) {
        const matchedReqId =
          unit.dispatchRequestId ||
          dispatchHistory.find((rec) => {
            const sameInc =
              normalizeIncidentId(rec.incidentId) === targetId ||
              normalizeIncidentId(rec.incidentCode) === targetId;
            const sameUnit =
              rec.allocatedUnitId === unit.unitId ||
              rec.responderId === unit.unitId ||
              (unit.unitCode &&
                (rec.targetUnit || '').trim().toUpperCase() === unit.unitCode.trim().toUpperCase());
            return sameInc && sameUnit && isActiveDispatchRecord(rec);
          })?.id;

        if (!matchedReqId) {
          throw new Error(`Unable to cancel legacy unit ${unit.unitCode}: missing dispatch request reference.`);
        }

        await updateDispatchRequestStatus(matchedReqId, 'DECLINED', cancelReason);
        remainingActive = deployedUnits.filter(
          (u) => u.unitId.trim().toUpperCase() !== unit.unitId.trim().toUpperCase()
        );
        nextAllocatedUnitId = remainingActive[0]?.unitId ?? null;
        nextAllocatedUnitCode = remainingActive[0]?.unitCode ?? null;
      } else {
        try {
          const modRes = await modifyReportDeploy(targetId, {
            cancelUnitIds: [unit.unitId],
            reason: cancelReason
          });
          remainingActive = (modRes.activeDispatchedUnits || []).filter(
            (u) => !isTerminalDispatchStatus(u.dispatchStatus)
          );
          if (modRes.report) {
            updatedReportStatus = modRes.report.status;
            nextAllocatedUnitId = modRes.report.allocatedUnitId ?? null;
            nextAllocatedUnitCode = modRes.report.allocatedUnitCode ?? null;
          } else {
            nextAllocatedUnitId = remainingActive[0]?.unitId ?? null;
            nextAllocatedUnitCode = remainingActive[0]?.unitCode ?? null;
          }
        } catch (modErr: unknown) {
          const modErrMsg = modErr instanceof Error ? modErr.message : '';
          const isNotFound =
            (modErr instanceof ApiError && modErr.status === 404) ||
            /\b404\b|not found/i.test(modErrMsg);
          if (isNotFound && unit.dispatchRequestId) {
            await updateDispatchRequestStatus(unit.dispatchRequestId, 'DECLINED', cancelReason);
            await updateUnitDutyStatus(unit.unitId, 'OnDuty').catch(() => undefined);
            remainingActive = deployedUnits.filter(
              (u) => u.unitId.trim().toUpperCase() !== unit.unitId.trim().toUpperCase()
            );
            nextAllocatedUnitId = remainingActive[0]?.unitId ?? null;
            nextAllocatedUnitCode = remainingActive[0]?.unitCode ?? null;
          } else {
            throw modErr;
          }
        }
      }

      setFetchedDispatchedUnits(remainingActive);
      setHasFetchedDispatchedUnits(true);
      setLocallyCancelledKeys((prev) => [
        ...prev,
        unit.unitId,
        ...(unit.unitCode ? [unit.unitCode] : [])
      ]);
      setDispatchHistory((prev) =>
        prev.map((rec) => {
          const sameIncident =
            normalizeIncidentId(rec.incidentId) === targetId ||
            normalizeIncidentId(rec.incidentCode) === targetId;
          const sameUnit =
            rec.allocatedUnitId === unit.unitId ||
            rec.responderId === unit.unitId ||
            (unit.unitCode &&
              (rec.targetUnit || '').trim().toUpperCase() === unit.unitCode.trim().toUpperCase()) ||
            (unit.dispatchRequestId && rec.id === unit.dispatchRequestId);
          return sameIncident && sameUnit ? { ...rec, status: 'DECLINED' } : rec;
        })
      );

      const updatedIncident: IncidentPinData = {
        ...incident,
        status:
          remainingActive.length > 0
            ? updatedReportStatus
            : updatedReportStatus === 'Allocated' || updatedReportStatus === 'Dispatched'
            ? 'Verified'
            : updatedReportStatus,
        allocatedUnitId: nextAllocatedUnitId,
        allocatedUnitCode: nextAllocatedUnitCode,
        dispatchedUnits: remainingActive
      };

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: targetId,
              reportId: targetId,
              incidentId: targetId,
              referenceCode: targetId,
              type: 'MODIFY_DEPLOY',
              cancelledUnitId: unit.unitId,
              cancelledUnitCode: unit.unitCode,
              activeDispatchedUnits: remainingActive,
              remainingCount: remainingActive.length
            }
          })
        );
      }

      onModifySuccess?.(updatedIncident, remainingActive.length);
      setSuccessBanner(
        `Cancelled ${unit.unitCode}. ${remainingActive.length} deployed unit(s) remaining.`
      );
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : `Failed to cancel ${unit.unitCode}.`);
    } finally {
      setCancellingUnitId(null);
    }
  };

  // Execute deployment of one or multiple selected responder units
  const handleConfirmDeploy = async (targetUnitsOverride?: EvaluatedResponderUnit[]) => {
    const unitsToDeploy =
      targetUnitsOverride && targetUnitsOverride.length > 0
        ? targetUnitsOverride.filter((u) => !isUnitAlreadyDeployed(u) && !isUnitOffDuty(u))
        : evaluatedUnits.filter(
            (u) => selectedUnitIds.includes(u.id) && !isUnitAlreadyDeployed(u) && !isUnitOffDuty(u)
          );

    if (unitsToDeploy.length === 0 || !incident) return;

    const targetId = cleanIncidentId || incident.id;
    const unitIds = unitsToDeploy.map((u) => u.id);
    const validSelectedIds = unitIds.filter((id) => GUID_REGEX.test(id));
    const isModifyAction = mode === 'modify' || deployedUnits.length > 0;
    const selectedCountsMap: Record<string, number> = {};
    unitsToDeploy.forEach((u) => {
      selectedCountsMap[u.id] = clampResponderCount(
        unitResponderCounts[u.id] ?? u.activePersonnelCount ?? 1
      );
    });

    setIsSubmitting(true);
    setSuccessBanner(null);
    setErrorBanner(null);

    try {
      let finalDispatchedUnits: DispatchedUnitSummary[] = [];
      let nextAllocatedUnitId: string | null = unitsToDeploy[0].id;
      let nextAllocatedUnitCode: string | null = unitsToDeploy[0].unitCode;
      let nextStatus = 'Allocated';

      if (isModifyAction) {
        if (validSelectedIds.length === 0) {
          throw new Error('Selected responder unit IDs are invalid and cannot be dispatched.');
        }
        try {
          const modRes = await modifyReportDeploy(targetId, {
            addUnitIds: validSelectedIds,
            unitResponderCounts: selectedCountsMap
          });
          finalDispatchedUnits = (modRes.activeDispatchedUnits || []).filter(
            (u) => !isTerminalDispatchStatus(u.dispatchStatus)
          );
          if (modRes.report) {
            nextStatus = modRes.report.status || nextStatus;
            nextAllocatedUnitId = modRes.report.allocatedUnitId ?? nextAllocatedUnitId;
            nextAllocatedUnitCode = modRes.report.allocatedUnitCode ?? nextAllocatedUnitCode;
          }
        } catch (modErr: unknown) {
          const modErrMsg = modErr instanceof Error ? modErr.message : '';
          const isNotFound =
            (modErr instanceof ApiError && modErr.status === 404) ||
            /\b404\b|not found/i.test(modErrMsg);
          if (!isNotFound) {
            throw modErr;
          }
          await allocateReportUnits(targetId, validSelectedIds, true, selectedCountsMap);
          const refreshed = await getReportDispatchedUnits(targetId).catch(() => [] as DispatchedUnitSummary[]);
          finalDispatchedUnits = refreshed.filter((u) => !isTerminalDispatchStatus(u.dispatchStatus));
        }
      } else {
        try {
          await allocateReportUnits(
            targetId,
            validSelectedIds.length > 0 ? validSelectedIds : unitIds,
            true,
            selectedCountsMap
          );
          const refreshed = await getReportDispatchedUnits(targetId).catch(() => [] as DispatchedUnitSummary[]);
          finalDispatchedUnits = refreshed.filter((u) => !isTerminalDispatchStatus(u.dispatchStatus));
        } catch (allocErr: unknown) {
          const msg = allocErr instanceof Error ? allocErr.message : '';
          if ((allocErr instanceof ApiError && allocErr.status === 404) || /\b404\b|not found/i.test(msg)) {
            const incLat = Number(incident.lat);
            const incLng = Number(incident.lng);
            const safeLat = Number.isNaN(incLat) ? 8.51145 : incLat;
            const safeLng = Number.isNaN(incLng) ? 123.28261 : incLng;

            const createdRecords = await Promise.all(
              unitsToDeploy.map((unitToDeploy) => {
                const resolvedTargetUnit = unitToDeploy.unitCode || unitToDeploy.agency || unitToDeploy.id;
                return createMedicDispatchRequest({
                  incidentId: targetId,
                  incidentCode: targetId,
                  incidentTitle: incTitle,
                  category: incident.category || 'General',
                  severity: incident.severity || 'Medium',
                  location: isValidGeoCoords(incLat, incLng)
                    ? resolveDisplayLocationLabel(incident.place || incident.locationLabel, incLat, incLng)
                    : incident.place || 'Katipunan Sector',
                  coordinates: `${safeLat.toFixed(4)}° N, ${safeLng.toFixed(4)}° E`,
                  latitude: safeLat,
                  longitude: safeLng,
                  ipAddress: incident.ipAddress,
                  evidenceUrl: incident.evidenceUrl,
                  responderId: unitToDeploy.id,
                  allocatedUnitId: unitToDeploy.id,
                  targetUnit: resolvedTargetUnit,
                  originUnit: 'LDRRMO',
                  responderName: `${unitToDeploy.unitName} (${resolvedTargetUnit})`,
                  direction: 'ADMIN_ORDER',
                  status: 'TO BE DEPLOYED',
                  notes: `Dispatched via C2 (${unitToDeploy.compositeScore}%, ${unitToDeploy.distanceKm} km).`,
                  requestedResponderCount: selectedCountsMap[unitToDeploy.id]
                });
              })
            );
            setDispatchHistory((prev) => [...createdRecords, ...prev]);
          } else {
            throw allocErr;
          }
        }
      }

      if (finalDispatchedUnits.length === 0) {
        const mergedMap = new Map<string, DispatchedUnitSummary>();
        deployedUnits.forEach((u) => mergedMap.set(u.unitId.trim().toUpperCase(), u));
        unitsToDeploy.forEach((u) => {
          mergedMap.set(u.id.trim().toUpperCase(), {
            unitId: u.id,
            unitCode: u.unitCode,
            unitName: u.unitName,
            agency: normalizeDispatchedAgency(u.agency, u.unitCode),
            unitStatus: 'Dispatched',
            dispatchStatus: 'TO BE DEPLOYED',
            isPrimary: mergedMap.size === 0,
            requestedResponderCount: selectedCountsMap[u.id]
          });
        });
        finalDispatchedUnits = Array.from(mergedMap.values());
      }

      setFetchedDispatchedUnits(finalDispatchedUnits);
      setHasFetchedDispatchedUnits(true);
      setSelectedUnitIds([]);

      const latestDispatchRows = await getDispatchRequests().catch(() => null);
      if (Array.isArray(latestDispatchRows)) {
        setDispatchHistory(latestDispatchRows);
      }

      const updatedIncident: IncidentPinData = {
        ...incident,
        status: nextStatus,
        allocatedUnitId: nextAllocatedUnitId || finalDispatchedUnits[0]?.unitId || unitsToDeploy[0].id,
        allocatedUnitCode: nextAllocatedUnitCode || finalDispatchedUnits[0]?.unitCode || unitsToDeploy[0].unitCode,
        dispatchedUnits: finalDispatchedUnits
      };

      // Dispatch global window event for real-time reactivity across C2 deck
      if (typeof window !== 'undefined') {
        const unitCodesJoined = unitsToDeploy.map((u) => u.unitCode).join(', ');
        window.dispatchEvent(
          new CustomEvent('resqtrack:report', {
            detail: {
              id: targetId,
              reportId: targetId,
              referenceCode: targetId,
              title: incident.title || 'Responder Dispatched',
              category: incident.category,
              targetUnit: unitCodesJoined,
              notificationType: 'REQUEST DISPATCH DEPLOY',
              type: isModifyMode ? 'MODIFY_DEPLOY' : 'ADMIN_APPROVED_DEPLOY',
              incidentId: targetId,
              unitId: unitsToDeploy[0].id,
              unitIds,
              unitCode: unitCodesJoined,
              unitResponderCounts: selectedCountsMap,
              activeDispatchedUnits: finalDispatchedUnits
            }
          })
        );
      }

      const deployedCodes = unitsToDeploy.map((u) => u.unitCode).join(', ');
      setSuccessBanner(`${deployedCodes} -> ${incTitle} (${unitsToDeploy.length} unit${unitsToDeploy.length > 1 ? 's' : ''})`);

      if (isModifyAction) {
        onModifySuccess?.(updatedIncident, finalDispatchedUnits.length);
      } else {
        setIsSubmitting(false);
        onDeploySuccess?.(unitsToDeploy[0], updatedIncident);
        onModifySuccess?.(updatedIncident, finalDispatchedUnits.length);
      }

      // Auto-close modal after brief confirmation with synchronized submission state
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setIsSubmitting(false);
        setSuccessBanner(null);
        onClose();
      }, 1200);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to deploy responder unit(s).');
      setIsSubmitting(false);
    }
  };

  const handleAutoDeployOptimal = () => {
    if (optimalUnit && !isUnitOffDuty(optimalUnit)) {
      void handleConfirmDeploy([optimalUnit]);
    }
  };

  if (!isOpen || !incident) return null;

  return (
    <DefaultFloatingModalCard
      isOpen={isOpen}
      onClose={onClose}
      title={isModifyMode ? 'Modify Deploy / Manage Responders' : 'Deploy Responders'}
      subtitle={incTitle}
      maxWidth="4xl"
      className="p-1"
    >
      <div className="space-y-4">
        {/* Error Banner */}
        {errorBanner && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 text-[#991B1B] text-sm flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-[#991B1B] shrink-0" />
            <span className="font-mono font-semibold">{errorBanner}</span>
          </div>
        )}

        {/* Success Banner */}
        {successBanner && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border-2 border-emerald-400 text-emerald-900 text-sm flex items-center gap-3 animate-pulse">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
            <div className="font-mono">
              <strong className="text-emerald-950 block font-bold">DEPLOYED:</strong>
              <span>{successBanner}</span>
            </div>
          </div>
        )}

        {/* 1. Target Incident Telemetry Bar */}
        <div className="p-3.5 rounded-xl bg-[#E9D9D0]/65 border border-[#D8C1B5] flex flex-col md:flex-row md:items-center justify-between gap-3 text-sm font-mono">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#670626]/12 border border-[#A83B4D]/40 flex items-center justify-center shrink-0">
              <MapPin className="w-5 h-5 text-[#670626]" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-[#3B1722] text-base">{incTitle}</span>
                <span
                  className={`text-xs px-2 py-0.5 rounded font-bold uppercase ${
                    (incident.severity || '').toLowerCase() === 'critical'
                      ? 'bg-rose-100 text-[#991B1B] border border-rose-300'
                      : 'bg-amber-100 text-amber-900 border border-amber-300'
                  }`}
                >
                  {incident.severity || 'Medium'}
                </span>
              </div>
              <span className="text-[#7A4E59] text-xs flex items-center gap-1.5 mt-0.5">
                <span>{resolvedIncidentLocation}</span>
                <span>•</span>
                <span className="text-[#670626] font-bold">{Number(incident.lat).toFixed(4)}° N, {Number(incident.lng).toFixed(4)}° E</span>
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2.5 py-1 rounded-lg bg-[#F7F1EA] border border-[#D4B8AA] text-[#5C313E] text-xs">
              Category: <strong className="text-[#670626]">{incident.category || incident.type || 'Emergency'}</strong>
            </span>
          </div>
        </div>

        {/* 2. Dispatch Strategy Analytics Strip */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {/* Card A: Fleet Workload Balance Index */}
          <div className="p-3 rounded-xl bg-[#E9D9D0]/60 border border-[#D8C1B5] flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#F7F1EA] border border-[#D4B8AA] flex items-center justify-center text-[#670626] shrink-0">
              <Activity className="w-4 h-4" />
            </div>
            <div className="flex flex-col text-sm font-mono">
              <span className="text-xs text-[#7A4E59] uppercase font-bold">Fleet Workload</span>
              <span className="font-extrabold text-[#3B1722] text-sm mt-0.5">
                <span className="text-emerald-700 font-bold">{unassignedCount} Fresh</span>
                {highWorkloadCount > 0 && <span className="text-amber-800 ml-1.5">({highWorkloadCount} High Load)</span>}
              </span>
            </div>
          </div>

          {/* Card B: AI Optimal Recommendation */}
          <div className="p-3 rounded-xl bg-emerald-50/90 border border-emerald-300 flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-emerald-100 border border-emerald-300 flex items-center justify-center text-emerald-700 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="flex flex-col text-sm font-mono min-w-0">
              <span className="text-xs text-emerald-800 uppercase font-bold">AI Recommendation</span>
              <span className="font-extrabold text-[#3B1722] text-sm truncate mt-0.5">
                {optimalUnit ? (
                  <>
                    <strong className="text-emerald-800 font-bold">{optimalUnit.unitCode}</strong>
                    <span className="text-[#5C313E] ml-1.5">({optimalUnit.compositeScore}% · {optimalUnit.distanceKm} km)</span>
                  </>
                ) : (
                  'Evaluating...'
                )}
              </span>
            </div>
          </div>
        </div>

        {/* Section 1: Currently Deployed Units (shown when >= 1 active unit is deployed) */}
        {deployedUnits.length > 0 && (
          <div className="p-3.5 rounded-xl bg-emerald-50/85 border border-emerald-300 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-emerald-800" />
                <span className="font-mono font-extrabold text-xs uppercase tracking-wider text-emerald-950">
                  Currently Deployed Units ({deployedUnits.length})
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {deployedAgencyBreakdown.map((item) => (
                  <span
                    key={item.agency}
                    className="px-2 py-0.5 rounded-md bg-white border border-emerald-300 text-emerald-900 font-mono font-extrabold text-xs"
                  >
                    {item.count} {item.agency}
                  </span>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {deployedUnits.map((unit) => {
                const isCancelling = cancellingUnitId === unit.unitId;
                const isUpdatingCount = updatingCountUnitId === unit.unitId;
                const currentCount = clampResponderCount(
                  unitResponderCounts[unit.unitId] ?? unit.requestedResponderCount ?? 1
                );
                const savedCount = clampResponderCount(unit.requestedResponderCount ?? 1);
                const controlsDisabled =
                  Boolean(cancellingUnitId) || Boolean(updatingCountUnitId) || isSubmitting;

                return (
                  <div
                    key={unit.unitId}
                    className="p-2.5 rounded-xl bg-[#FFFBF7] border border-emerald-300/90 flex flex-col gap-2 shadow-sm"
                  >
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${
                            unit.agency === 'RHU'
                              ? 'bg-sky-100 border-sky-300 text-sky-700'
                              : unit.agency === 'FIRE' || unit.agency === 'BFP'
                              ? 'bg-orange-100 border-orange-300 text-orange-700'
                              : 'bg-blue-100 border-blue-300 text-blue-700'
                          }`}
                        >
                          {unit.agency === 'RHU' ? (
                            <HeartPulse className="w-4 h-4" />
                          ) : unit.agency === 'FIRE' || unit.agency === 'BFP' ? (
                            <Flame className="w-4 h-4" />
                          ) : (
                            <Shield className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-xs text-[#3B1722] truncate">
                              {unit.unitName}
                            </span>
                            <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#F7F1EA] border border-[#D4B8AA] text-[#670626] font-bold">
                              {unit.unitCode}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5 text-[11px] font-mono">
                            <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-900 font-bold">
                              {unit.agency}
                            </span>
                            <span className="text-[#7A4E59] font-semibold">
                              {unit.dispatchStatus || 'DEPLOY'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleCancelDeployedUnit(unit)}
                        disabled={controlsDisabled}
                        className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#991B1B] border border-rose-300 font-mono font-bold text-xs flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        title={`Cancel ${unit.unitCode} deployment`}
                      >
                        {isCancelling ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        <span>{isCancelling ? 'Cancelling...' : 'Cancel Unit'}</span>
                      </button>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center justify-between gap-2 pt-1.5 border-t border-emerald-200/80"
                    >
                      <span className="text-[11px] font-mono font-bold text-[#5C313E]">
                        Responders Requested
                      </span>
                      <div className="flex items-center gap-1.5">
                        <div className="inline-flex items-center rounded-lg border border-[#D4B8AA] bg-[#F7F1EA] overflow-hidden">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setResponderCountForUnit(unit.unitId, currentCount - 1);
                            }}
                            disabled={controlsDisabled || currentCount <= 1}
                            aria-label={`Decrease responders for ${unit.unitCode}`}
                            className="px-2 py-1 text-[#670626] hover:bg-[#E9D9D0] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={50}
                            value={currentCount}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              e.stopPropagation();
                              const parsed = Number.parseInt(e.target.value, 10);
                              if (!Number.isNaN(parsed)) {
                                setResponderCountForUnit(unit.unitId, parsed);
                              }
                            }}
                            onBlur={(e) => {
                              const parsed = Number.parseInt(e.target.value, 10);
                              setResponderCountForUnit(
                                unit.unitId,
                                Number.isNaN(parsed) ? 1 : parsed
                              );
                            }}
                            disabled={controlsDisabled}
                            aria-label={`Responder count for ${unit.unitCode}`}
                            className="w-10 text-center font-mono text-xs font-bold text-[#3B1722] bg-transparent focus:outline-none py-0.5 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setResponderCountForUnit(unit.unitId, currentCount + 1);
                            }}
                            disabled={controlsDisabled || currentCount >= 50}
                            aria-label={`Increase responders for ${unit.unitCode}`}
                            className="px-2 py-1 text-[#670626] hover:bg-[#E9D9D0] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleUpdateDeployedUnitCount(unit);
                          }}
                          disabled={controlsDisabled}
                          title={`Save responder count (${currentCount}) for ${unit.unitCode}`}
                          className={`px-2.5 py-1 rounded-lg font-mono font-bold text-[11px] border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1 ${
                            currentCount !== savedCount
                              ? 'bg-[#670626] hover:bg-[#7D0A30] text-[#F7F1EA] border-[#670626]'
                              : 'bg-[#E9D9D0] hover:bg-[#DFC9BE] text-[#670626] border-[#D4B8AA]'
                          }`}
                        >
                          {isUpdatingCount && <Loader2 className="w-3 h-3 animate-spin" />}
                          <span>
                            {isUpdatingCount
                              ? 'Saving...'
                              : currentCount !== savedCount
                              ? `Save ${currentCount}`
                              : 'Update'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Section 2: Strategy Controls Bar + Available Units Multi-Select */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5 text-xs font-mono font-extrabold uppercase tracking-wider text-[#670626]">
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>
              {deployedUnits.length > 0
                ? 'Add Responders (Multi-Select)'
                : 'Available Units to Deploy (Multi-Select)'}
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2.5 py-0.5 rounded-full bg-[#670626] text-[#F7F1EA] font-mono font-bold text-xs inline-flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              <span>
                Total Responders: {totalRequestedResponders}
                {deployedUnits.length > 0 && selectedRespondersTotal > 0
                  ? ` (${deployedRespondersTotal} deployed + ${selectedRespondersTotal} selected)`
                  : ''}
              </span>
            </span>
            <span className="text-xs font-mono font-bold text-[#7A4E59]">
              {selectedUnitIds.length} selected
            </span>
          </div>
        </div>

        {/* 3. Strategy Controls Bar: Sort Mode + Agency Filter */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-[#E9D9D0]/60 border border-[#D8C1B5] text-sm">
          {/* Strategy Sort Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
            <span className="text-[#7A4E59] font-mono text-xs mr-1 flex items-center gap-1 font-bold">
              <Sliders className="w-3.5 h-3.5" />
              <span>Sort:</span>
            </span>
            <button
              type="button"
              onClick={() => setSortStrategy('BALANCED')}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all whitespace-nowrap cursor-pointer ${
                sortStrategy === 'BALANCED'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-[#F7F1EA] text-[#5C313E] hover:text-[#670626] border border-[#D4B8AA]'
              }`}
            >
              Smart Balanced
            </button>
            <button
              type="button"
              onClick={() => setSortStrategy('FRESH')}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all whitespace-nowrap cursor-pointer ${
                sortStrategy === 'FRESH'
                  ? 'bg-[#A83B4D] text-white shadow-sm'
                  : 'bg-[#F7F1EA] text-[#5C313E] hover:text-[#670626] border border-[#D4B8AA]'
              }`}
            >
              Fresh First
            </button>
            <button
              type="button"
              onClick={() => setSortStrategy('PROXIMITY')}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all whitespace-nowrap cursor-pointer ${
                sortStrategy === 'PROXIMITY'
                  ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                  : 'bg-[#F7F1EA] text-[#5C313E] hover:text-[#670626] border border-[#D4B8AA]'
              }`}
            >
              Closest
            </button>
          </div>

          {/* Agency Filter Pills (Field Responder Agencies Only: RHU, FIRE, PNP) */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {(['ALL', 'RHU', 'FIRE', 'PNP'] as const).map((ag) => (
              <button
                key={ag}
                type="button"
                onClick={() => setAgencyFilter(ag)}
                className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all cursor-pointer ${
                  agencyFilter === ag
                    ? 'bg-[#670626] text-[#F7F1EA]'
                    : 'bg-[#F7F1EA] text-[#5C313E] hover:text-[#670626] border border-[#D4B8AA]'
                }`}
              >
                {ag === 'ALL' ? 'All Units' : ag}
              </button>
            ))}
          </div>
        </div>

        {/* 4. Evaluated Responder Units Selection Cards List */}
        <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
          {filteredAndSortedUnits.length === 0 ? (
            <div className="p-8 text-center text-[#7A4E59] font-mono text-sm bg-[#E9D9D0]/45 rounded-xl border border-[#D8C1B5]">
              No matching units.
            </div>
          ) : (
            filteredAndSortedUnits.map((u) => {
              const isAlreadyDeployed = isUnitAlreadyDeployed(u);
              const isOffDuty = isUnitOffDuty(u);
              const isUnavailable = isAlreadyDeployed || isOffDuty;
              const isSelected = !isUnavailable && selectedUnitIds.includes(u.id);
              const isOptimal = !isUnavailable && optimalUnit?.id === u.id;
              const hasFatigueWarning = !isOffDuty && u.recommendationTag === 'CLOSEST_BUT_FATIGUED';

              return (
                <div
                  key={u.id}
                  onClick={() => {
                    if (!isUnavailable) {
                      toggleSelectUnit(u.id);
                    }
                  }}
                  aria-disabled={isUnavailable}
                  className={`p-3.5 rounded-xl border transition-all flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                    isAlreadyDeployed
                      ? 'bg-emerald-50/55 border-emerald-300/80 opacity-80 cursor-not-allowed'
                      : isOffDuty
                      ? 'bg-slate-100/80 border-slate-300 opacity-65 cursor-not-allowed'
                      : isSelected
                      ? 'bg-[#FFFBF7] border-emerald-600 shadow-[0_6px_18px_-4px_rgba(5,150,105,0.25)] ring-1 ring-emerald-500/40 cursor-pointer'
                      : isOptimal
                      ? 'bg-emerald-50/70 border-emerald-400 hover:border-emerald-600 cursor-pointer'
                      : 'bg-[#E9D9D0]/50 border-[#D8C1B5] hover:border-[#A83B4D] hover:bg-[#E9D9D0]/75 cursor-pointer'
                  }`}
                >
                  {/* Left: Agency Icon + Unit Info */}
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                        isOffDuty
                          ? 'bg-slate-200 border-slate-300 text-slate-500'
                          : u.agency === 'RHU'
                          ? 'bg-sky-100 border-sky-300 text-sky-700'
                          : u.agency === 'FIRE' || u.agency === 'BFP'
                          ? 'bg-orange-100 border-orange-300 text-orange-700'
                          : 'bg-blue-100 border-blue-300 text-blue-700'
                      }`}
                    >
                      {u.agency === 'RHU' ? (
                        <HeartPulse className="w-5 h-5" />
                      ) : u.agency === 'FIRE' || u.agency === 'BFP' ? (
                        <Flame className="w-5 h-5" />
                      ) : (
                        <Shield className="w-5 h-5" />
                      )}
                    </div>

                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-bold text-[#3B1722] text-sm">{u.unitName}</h4>
                        <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-[#F7F1EA] border border-[#D4B8AA] text-[#670626] font-bold">
                          {u.unitCode}
                        </span>
                        {isAlreadyDeployed ? (
                          <span className="text-xs font-mono font-extrabold px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300 inline-flex items-center gap-1">
                            <Lock className="w-3 h-3" />
                            <span>Deployed</span>
                          </span>
                        ) : isOffDuty ? (
                          <span className="text-xs font-mono font-extrabold px-2 py-0.5 rounded bg-slate-200 text-slate-700 border border-slate-300 inline-flex items-center gap-1">
                            <Lock className="w-3 h-3" />
                            <span>Off Duty — Unavailable</span>
                          </span>
                        ) : (
                          <span
                            className={`text-xs font-mono font-extrabold px-2 py-0.5 rounded ${
                              u.recommendationTag === 'OPTIMAL_BALANCED'
                                ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                                : hasFatigueWarning
                                ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                : u.recommendationTag === 'FRESH_UNCHOSEN'
                                ? 'bg-[#F3E4E7] text-[#670626] border border-[#A83B4D]/40'
                                : 'bg-[#F7F1EA] text-[#5C313E] border border-[#D4B8AA]'
                            }`}
                          >
                            {u.tagLabel}
                          </span>
                        )}
                      </div>

                      <div className="text-xs font-mono text-[#7A4E59] flex items-center gap-2 mt-1 flex-wrap">
                        <span>Commander: <strong className="text-[#3B1722]">{u.commanderName || 'Officer on Duty'}</strong></span>
                        <span>•</span>
                        <span>
                          Status:{' '}
                          <strong className={isOffDuty ? 'text-slate-600' : 'text-emerald-800'}>
                            {u.status || 'OnDuty'}
                          </strong>
                        </span>
                        <span>•</span>
                        <span className="text-[#670626] font-bold">{u.distanceKm} km</span>
                      </div>
                    </div>
                  </div>

                  {/* Right: Metrics + Workload + Score + Responder Count Stepper + Multi-Select Checkbox */}
                  <div className="flex items-center gap-3 sm:gap-4 shrink-0 justify-between md:justify-end flex-wrap">
                    {/* Distance & ETA */}
                    <div className="flex flex-col text-right font-mono text-sm">
                      <span className="font-extrabold text-[#3B1722]">{u.distanceKm} km</span>
                      <span className="text-xs text-[#A83B4D] font-bold">~{u.etaMinutes}m ETA</span>
                    </div>

                    {/* Workload Metric */}
                    <div className="flex flex-col text-right font-mono text-sm">
                      <span
                        className={`font-bold ${
                          u.isUnassignedEver
                            ? 'text-emerald-700'
                            : u.dispatchCount === 1
                            ? 'text-[#670626]'
                            : 'text-amber-800'
                        }`}
                      >
                        {u.isUnassignedEver ? '0 Dispatches' : `${u.dispatchCount} Dispatches`}
                      </span>
                      <span className="text-xs text-[#7A4E59]">
                        {u.isUnassignedEver ? 'Fresh' : u.dispatchCount >= 2 ? 'High Load' : 'Normal'}
                      </span>
                    </div>

                    {/* Match Score Badge */}
                    <div className="flex flex-col items-end w-16">
                      <span className="font-mono font-black text-sm text-emerald-700">{u.compositeScore}%</span>
                      <div className="w-full bg-[#D8C1B5] h-1.5 rounded-full overflow-hidden mt-1">
                        <div
                          className="bg-emerald-600 h-full rounded-full transition-all"
                          style={{ width: `${u.compositeScore}%` }}
                        />
                      </div>
                    </div>

                    {/* Numeric Responder Count Stepper */}
                    {!isUnavailable && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="flex flex-col items-center gap-0.5"
                      >
                        <span className="text-[10px] font-mono font-bold uppercase text-[#7A4E59]">
                          Responders
                        </span>
                        <div className="inline-flex items-center rounded-lg border border-[#D4B8AA] bg-[#FFFBF7] overflow-hidden">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const currentVal = clampResponderCount(
                                unitResponderCounts[u.id] ?? u.activePersonnelCount ?? 1
                              );
                              setResponderCountForUnit(u.id, currentVal - 1);
                            }}
                            disabled={
                              clampResponderCount(
                                unitResponderCounts[u.id] ?? u.activePersonnelCount ?? 1
                              ) <= 1
                            }
                            aria-label={`Decrease responders for ${u.unitCode}`}
                            className="px-1.5 py-1 text-[#670626] hover:bg-[#E9D9D0] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={50}
                            value={clampResponderCount(
                              unitResponderCounts[u.id] ?? u.activePersonnelCount ?? 1
                            )}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              e.stopPropagation();
                              const parsed = Number.parseInt(e.target.value, 10);
                              if (!Number.isNaN(parsed)) {
                                setResponderCountForUnit(u.id, parsed);
                              }
                            }}
                            onBlur={(e) => {
                              const parsed = Number.parseInt(e.target.value, 10);
                              setResponderCountForUnit(
                                u.id,
                                Number.isNaN(parsed) ? 1 : parsed
                              );
                            }}
                            aria-label={`Responder count for ${u.unitCode}`}
                            className="w-9 text-center font-mono text-xs font-bold text-[#3B1722] bg-transparent focus:outline-none py-0.5 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const currentVal = clampResponderCount(
                                unitResponderCounts[u.id] ?? u.activePersonnelCount ?? 1
                              );
                              setResponderCountForUnit(u.id, currentVal + 1);
                            }}
                            disabled={
                              clampResponderCount(
                                unitResponderCounts[u.id] ?? u.activePersonnelCount ?? 1
                              ) >= 50
                            }
                            aria-label={`Increase responders for ${u.unitCode}`}
                            className="px-1.5 py-1 text-[#670626] hover:bg-[#E9D9D0] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Multi-Select Checkbox */}
                    <button
                      type="button"
                      disabled={isUnavailable}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!isUnavailable) {
                          toggleSelectUnit(u.id);
                        }
                      }}
                      aria-label={
                        isAlreadyDeployed
                          ? `${u.unitCode} already deployed`
                          : isOffDuty
                          ? `${u.unitCode} off duty unavailable`
                          : `Select ${u.unitCode}`
                      }
                      aria-checked={isSelected || isAlreadyDeployed}
                      role="checkbox"
                      className={`w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all ${
                        isAlreadyDeployed
                          ? 'border-emerald-500 bg-emerald-200 cursor-not-allowed'
                          : isOffDuty
                          ? 'border-slate-300 bg-slate-200 cursor-not-allowed'
                          : isSelected
                          ? 'border-emerald-600 bg-emerald-600 cursor-pointer'
                          : 'border-[#A83B4D]/50 bg-[#FFFBF7] cursor-pointer'
                      }`}
                    >
                      {(isSelected || isAlreadyDeployed) && (
                        <Check
                          className={`w-3 h-3 stroke-[3] ${
                            isAlreadyDeployed ? 'text-emerald-900' : 'text-white'
                          }`}
                        />
                      )}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 5. Footer Action Deck */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[#E9D9D0] text-sm font-mono">
          <div className="text-[#5C313E]">
            {optimalUnit && (
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-emerald-700" />
                <span>Recommended: <strong className="text-[#3B1722]">{optimalUnit.unitCode}</strong></span>
                <span className="text-emerald-700 font-bold">({optimalUnit.compositeScore}%)</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={isSubmitting || Boolean(cancellingUnitId) || Boolean(updatingCountUnitId)}
            >
              {isModifyMode ? 'Close' : 'Cancel'}
            </Button>

            {/* Automatic Deploy Optimal Button */}
            {optimalUnit && (
              <Button
                variant="action-green"
                size="sm"
                onClick={handleAutoDeployOptimal}
                disabled={isSubmitting || Boolean(cancellingUnitId) || Boolean(updatingCountUnitId)}
                className="font-mono font-bold flex items-center gap-1.5"
              >
                <Zap className="w-3.5 h-3.5 text-white" />
                <span>AUTO-DEPLOY</span>
              </Button>
            )}

            {/* Manual Multi-Select Deploy / Add Responders Button */}
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleConfirmDeploy()}
              disabled={
                selectedUnitIds.length === 0 ||
                isSubmitting ||
                Boolean(cancellingUnitId) ||
                Boolean(updatingCountUnitId)
              }
              className="font-mono font-bold flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5 text-[#F7F1EA]" />
              <span>
                {isSubmitting
                  ? deployedUnits.length > 0
                    ? 'Updating Deploy...'
                    : 'Deploying...'
                  : deployedUnits.length > 0 || isModifyMode
                  ? `Add Responders (${selectedUnitIds.length})`
                  : `Deploy Selected (${selectedUnitIds.length})`}
              </span>
            </Button>
          </div>
        </div>
      </div>
    </DefaultFloatingModalCard>
  );
};
