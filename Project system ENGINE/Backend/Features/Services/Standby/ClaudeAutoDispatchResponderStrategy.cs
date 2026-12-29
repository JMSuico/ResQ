// [Layer: Backend/Services/Standby]
// Responsibility: Implements Claude Standby AI Multi-Objective Responder Auto-Dispatch Strategy with Proximity, Fairness Rotation (Unchosen Unit Boost), and Workload Scoring.
// Strategy Pattern (OCP), Universal Lambda Expressions (=>), Resilient Deterministic Fallback, Zero Emojis.

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;

namespace ResQTrack.Backend.Features.Services.Standby;

public class ClaudeAutoDispatchResponderStrategy(
    ApplicationDbContext db,
    IConfiguration? configuration = null,
    IHttpClientFactory? httpClientFactory = null,
    ILogger<ClaudeAutoDispatchResponderStrategy>? logger = null,
    IClaudeMessagesClient? claudeMessagesClient = null) : IStandbyResponderAutoDispatchStrategy
{
    private const double EarthRadiusKm = 6371.0;
    private const string FallbackProviderName = "DeterministicTacticalScorer";

    private IClaudeMessagesClient? MessagesClient { get; } =
        claudeMessagesClient ?? (configuration is not null
            ? new ClaudeMessagesClient(
                httpClientFactory?.CreateClient("ClaudeMessages") ?? new HttpClient(),
                configuration,
                NullLogger<ClaudeMessagesClient>.Instance)
            : null);

    public string StrategyKey => "ClaudeStandbyAutoDispatchResponders";

    private sealed record ReportDispatchAllocationRow(Guid ReportId, Guid? AllocatedUnitId, string? AllocatedUnitCode);

    private sealed record ActiveDispatchAllocationRow(Guid IncidentId, Guid AllocatedUnitId);

    public async Task<StandbyAutoDispatchResult> SelectAndDispatchOptimalUnitAsync(
        StandbyAutoDispatchRequest request,
        CancellationToken ct = default)
    {
        var units = await LoadOrInitializeCandidateUnitsAsync(ct);
        var reportAllocations = await db.Reports
            .AsNoTracking()
            .Where(r => r.AllocatedUnitId != null || r.AllocatedUnitCode != null)
            .Select(r => new ReportDispatchAllocationRow(r.Id, r.AllocatedUnitId, r.AllocatedUnitCode))
            .ToListAsync(ct);

        var activeDispatchAllocations = (await db.DispatchRequests
            .AsNoTracking()
            .Where(d => d.IncidentId != null && d.AllocatedUnitId != null)
            .Select(d => new { d.IncidentId, d.AllocatedUnitId, d.Status })
            .ToListAsync(ct))
            .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status))
            .Select(d => new ActiveDispatchAllocationRow(d.IncidentId!.Value, d.AllocatedUnitId!.Value))
            .Distinct()
            .ToList();

        HashSet<Guid> requestedUnitIdSet = (request.RequestedUnitIds ?? [])
            .Where(id => id != Guid.Empty)
            .ToHashSet();
        List<ResponderUnitType> requestedAgencies = ParseRequestedAgencies(request.RequestedAgencies, request.RequiredAgencyType);
        List<ResponderUnitType> agencyCountAgencies = request.AgencyUnitCounts is { Count: > 0 }
            ? ParseRequestedAgencies(
                request.AgencyUnitCounts.Where(kv => kv.Value > 0).Select(kv => kv.Key).ToList(),
                null)
            : [];

        List<DutyUnit> filteredUnits = (requestedUnitIdSet.Count > 0 || requestedAgencies.Count > 0 || agencyCountAgencies.Count > 0)
            ? units.Where(u =>
                    requestedUnitIdSet.Contains(u.Id) ||
                    requestedAgencies.Any(a => MatchesAgencyEnum(u.Agency, a)) ||
                    agencyCountAgencies.Any(a => MatchesAgencyEnum(u.Agency, a)))
                .ToList()
            : FilterByRequiredAgency(units, request.RequiredAgencyType);

        var candidatePool = filteredUnits.Count > 0 ? filteredUnits : units;

        var scoredCandidates = candidatePool
            .Select((unit, idx) => ScoreCandidateUnit(unit, idx + 1, request.IncidentLat, request.IncidentLng, reportAllocations, activeDispatchAllocations))
            .OrderByDescending(c => c.CompositeScore)
            .ThenByDescending(c => c.NeverChosenBefore)
            .ThenBy(c => c.DistanceKm)
            .ToList();

        List<(DutyUnit Unit, StandbyCandidateScoreDto Score)> selectedPairs = SelectTargetUnits(
            candidatePool,
            scoredCandidates,
            requestedUnitIdSet,
            requestedAgencies,
            request.AgencyUnitCounts,
            request.TotalUnitsToDispatch);

        var selected = selectedPairs.Select(p => p.Score).FirstOrDefault();
        List<StandbyDispatchUnitSummary>? dispatchedUnits = null;

        if (request.ApplyDispatch && selectedPairs.Count > 0 && request.TargetReportId.HasValue)
        {
            var targetReport = await db.Reports.FirstOrDefaultAsync(r => r.Id == request.TargetReportId.Value, ct);
            List<(DutyUnit Unit, StandbyCandidateScoreDto Score)> activePairs = selectedPairs
                .Where(p => p.Unit.Status != DutyStatus.OffDuty)
                .ToList();

            if (targetReport != null &&
                activePairs.Count > 0 &&
                targetReport.Status is not (ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected))
            {
                DateTime now = DateTime.UtcNow;
                var primaryPair = activePairs[0];

                List<DispatchRequestRecord> existingActiveDispatches = (await db.DispatchRequests
                    .Where(d => d.IncidentId == targetReport.Id && d.AllocatedUnitId != null)
                    .ToListAsync(ct))
                    .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status))
                    .ToList();

                Dictionary<Guid, DispatchRequestRecord> existingDispatchByUnitId = existingActiveDispatches
                    .Where(d => d.AllocatedUnitId.HasValue && d.AllocatedUnitId.Value != Guid.Empty)
                    .GroupBy(d => d.AllocatedUnitId!.Value)
                    .ToDictionary(g => g.Key, g => g.First());

                HashSet<Guid> existingAllocatedUnitIds = existingDispatchByUnitId.Keys.ToHashSet();

                Guid? prevUnitId = targetReport.AllocatedUnitId;
                bool prevHasActiveDispatch = prevUnitId.HasValue && existingAllocatedUnitIds.Contains(prevUnitId.Value);

                if (prevUnitId.HasValue &&
                    !prevHasActiveDispatch &&
                    activePairs.All(p => p.Unit.Id != prevUnitId.Value))
                {
                    var prevUnit = await db.DutyUnits.FirstOrDefaultAsync(u => u.Id == prevUnitId.Value, ct);
                    if (prevUnit != null &&
                        prevUnit.Status == DutyStatus.Dispatched &&
                        !await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, prevUnit.Id, targetReport.Id, ct))
                    {
                        prevUnit.Status = DutyStatus.OnDuty;
                        prevUnit.UpdatedAt = now;
                    }
                }

                if (!targetReport.AllocatedUnitId.HasValue || !prevHasActiveDispatch)
                {
                    targetReport.AllocatedUnitId = primaryPair.Unit.Id;
                    targetReport.AllocatedUnitCode = primaryPair.Unit.UnitCode;
                }

                if (targetReport.Status is ReportStatus.Reported or ReportStatus.Verified)
                {
                    targetReport.Status = ReportStatus.Allocated;
                }

                targetReport.VerifiedAt ??= now;
                targetReport.RequiresManualVerification = false;

                dispatchedUnits = [];
                ResponderAgencyMask dispatchedAgencyMask = targetReport.VisibilityScope != ResponderVisibilityScope.UnassignedOrAdminOnly
                    ? (ResponderAgencyMask)(int)targetReport.VisibilityScope
                    : ResponderAgencyMask.None;

                foreach (Guid existingUnitId in existingAllocatedUnitIds)
                {
                    DutyUnit? existingUnit = units.FirstOrDefault(u => u.Id == existingUnitId)
                        ?? await db.DutyUnits.AsNoTracking().FirstOrDefaultAsync(u => u.Id == existingUnitId, ct);
                    if (existingUnit != null)
                    {
                        ResponderUnitType effectiveExistingAgency = existingUnit.Agency == ResponderUnitType.Security
                            ? ResponderUnitType.PNP
                            : existingUnit.Agency;
                        dispatchedAgencyMask |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(effectiveExistingAgency);
                    }
                }

                int requestedResponderCount = Math.Clamp(request.RequestedResponderCount ?? 1, 1, 50);

                for (int i = 0; i < activePairs.Count; i++)
                {
                    var (unitEntity, scoreDto) = activePairs[i];
                    unitEntity.Status = DutyStatus.Dispatched;
                    unitEntity.UpdatedAt = now;

                    ResponderUnitType effectiveAgency = unitEntity.Agency == ResponderUnitType.Security
                        ? ResponderUnitType.PNP
                        : unitEntity.Agency;
                    dispatchedAgencyMask |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(effectiveAgency);

                    string targetAgency = DispatchAllocationHelper.NormalizeCanonicalAgency(effectiveAgency);
                    Guid? dispatchRequestId = null;
                    string? dispatchRequestCode = null;

                    if (existingDispatchByUnitId.TryGetValue(unitEntity.Id, out DispatchRequestRecord? existingDispatch))
                    {
                        dispatchRequestId = existingDispatch.Id;
                        dispatchRequestCode = existingDispatch.RequestCode;
                    }
                    else if (!existingAllocatedUnitIds.Contains(unitEntity.Id))
                    {
                        string requestCode = $"DSP-{now:yyyyMMdd}-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}";
                        var dispatchRecord = new DispatchRequestRecord
                        {
                            RequestCode = requestCode,
                            Direction = "ADMIN_ORDER",
                            TargetUnit = targetAgency,
                            OriginUnit = "LDRRMO",
                            Title = TruncateField(targetReport.Title, 200),
                            Description = TruncateField(
                                $"Auto-dispatched {unitEntity.UnitCode} ({unitEntity.UnitName}) via {StrategyKey}. {scoreDto.SelectionReason}",
                                2000),
                            Severity = TruncateField(targetReport.Severity.ToString(), 32),
                            Status = "TO BE DEPLOYED",
                            LocationLabel = TruncateField(
                                string.IsNullOrWhiteSpace(targetReport.LocationLabel)
                                    ? OpenLocationCodeHelper.FormatWithPlusCode(
                                        targetReport.CurrentLatitude ?? targetReport.Latitude,
                                        targetReport.CurrentLongitude ?? targetReport.Longitude,
                                        "Katipunan, Zamboanga del Norte (7109)")
                                    : targetReport.LocationLabel,
                                255),
                            Latitude = targetReport.CurrentLatitude ?? targetReport.Latitude,
                            Longitude = targetReport.CurrentLongitude ?? targetReport.Longitude,
                            IpAddress = TruncateOptionalField(targetReport.SubmittedIpAddress, 64),
                            RequestedByUserId = targetReport.VerifiedByAdminId is { } verifierId && verifierId != Guid.Empty
                                ? verifierId
                                : null,
                            RequestedByName = "ResQTrack AI Auto-Dispatch",
                            IncidentId = targetReport.Id,
                            Category = TruncateOptionalField(targetReport.Category.ToString(), 64),
                            EvidenceUrl = !string.IsNullOrWhiteSpace(targetReport.ImageCapturePath)
                                ? $"/api/reports/{targetReport.Id}/image"
                                : null,
                            AllocatedUnitId = unitEntity.Id,
                            RequestedResponderCount = requestedResponderCount,
                            CreatedAtUtc = now,
                            UpdatedAtUtc = now
                        };

                        await db.DispatchRequests.AddAsync(dispatchRecord, ct);
                        existingAllocatedUnitIds.Add(unitEntity.Id);
                        existingDispatchByUnitId[unitEntity.Id] = dispatchRecord;
                        dispatchRequestId = dispatchRecord.Id;
                        dispatchRequestCode = dispatchRecord.RequestCode;
                    }

                    dispatchedUnits.Add(new StandbyDispatchUnitSummary(
                        UnitId: unitEntity.Id,
                        UnitCode: unitEntity.UnitCode,
                        UnitName: unitEntity.UnitName,
                        AgencyType: unitEntity.Agency.ToString(),
                        DistanceKm: scoreDto.DistanceKm,
                        CompositeScore: scoreDto.CompositeScore,
                        IsPrimary: targetReport.AllocatedUnitId == unitEntity.Id,
                        DispatchRequestId: dispatchRequestId,
                        DispatchRequestCode: dispatchRequestCode));
                }

                targetReport.VisibilityScope = (ResponderVisibilityScope)(int)(dispatchedAgencyMask & ResponderAgencyMask.All);
                string? formattedAgencySummary = DispatchAllocationHelper.FormatAgencySummaryFromMask(dispatchedAgencyMask);
                if (!string.IsNullOrWhiteSpace(formattedAgencySummary))
                {
                    targetReport.RecommendedAgencyUnit = TruncateField(formattedAgencySummary, 50);
                }

                await ResetAlertReadStatesForReportAsync(targetReport.Id, ct);
                await AddAutoDispatchAuditLogAsync(
                    targetReport,
                    primaryPair.Unit,
                    primaryPair.Score,
                    activePairs.Select(p => p.Unit).ToList(),
                    ct);

                await db.SaveChangesAsync(ct);
            }
        }

        var (providerUsed, tacticalReasoning) = await GenerateTacticalReasoningAsync(
            request,
            selected,
            scoredCandidates,
            ct);

        return new StandbyAutoDispatchResult(
            Success: selected != null,
            StrategyName: StrategyKey,
            ProviderUsed: providerUsed,
            IncidentId: request.IncidentId,
            SelectedUnit: selected,
            RankedCandidates: scoredCandidates,
            TacticalAiReasoning: tacticalReasoning,
            EvaluatedAtUtc: DateTime.UtcNow,
            DispatchedUnits: dispatchedUnits);
    }

    private static StandbyCandidateScoreDto ScoreCandidateUnit(
        DutyUnit unit,
        int responderUnitId,
        double incidentLat,
        double incidentLng,
        IReadOnlyList<ReportDispatchAllocationRow> allReports,
        IReadOnlyList<ActiveDispatchAllocationRow> activeDispatchAllocations)
    {
        double distanceKm = ComputeHaversineKm(incidentLat, incidentLng, unit.BaseLatitude, unit.BaseLongitude);
        int historicalCount = CountHistoricalDispatches(unit, allReports, activeDispatchAllocations);
        bool neverChosen = historicalCount == 0;

        double proximityScore = Math.Max(0.0, 100.0 * Math.Exp(-distanceKm / 8.0));
        double fairnessRotationScore = neverChosen
            ? 100.0
            : 100.0 / (1.0 + (historicalCount * 0.85));
        double workloadScore = ResolveWorkloadScore(unit.Status);

        double compositeScore =
            (0.45 * proximityScore) +
            (0.35 * fairnessRotationScore) +
            (0.20 * workloadScore);

        string reason = BuildCandidateSelectionReason(
            unit.UnitCode,
            distanceKm,
            historicalCount,
            neverChosen,
            proximityScore,
            fairnessRotationScore,
            workloadScore,
            compositeScore);

        return new StandbyCandidateScoreDto(
            ResponderUnitId: responderUnitId,
            UnitCode: unit.UnitCode,
            UnitName: unit.UnitName,
            AgencyType: unit.Agency.ToString(),
            DistanceKm: Math.Round(distanceKm, 3),
            HistoricalDispatchCount: historicalCount,
            NeverChosenBefore: neverChosen,
            ProximityScore: Math.Round(proximityScore, 2),
            FairnessRotationScore: Math.Round(fairnessRotationScore, 2),
            WorkloadScore: Math.Round(workloadScore, 2),
            CompositeScore: Math.Round(compositeScore, 2),
            SelectionReason: reason,
            UnitId: unit.Id);
    }

    private static int CountHistoricalDispatches(
        DutyUnit unit,
        IReadOnlyList<ReportDispatchAllocationRow> allReports,
        IReadOnlyList<ActiveDispatchAllocationRow> activeDispatchAllocations) =>
        allReports
            .Where(r =>
                (r.AllocatedUnitId.HasValue && r.AllocatedUnitId.Value == unit.Id) ||
                (!string.IsNullOrWhiteSpace(r.AllocatedUnitCode) &&
                 string.Equals(r.AllocatedUnitCode, unit.UnitCode, StringComparison.OrdinalIgnoreCase)))
            .Select(r => r.ReportId)
            .Concat(activeDispatchAllocations
                .Where(d => d.AllocatedUnitId == unit.Id)
                .Select(d => d.IncidentId))
            .Distinct()
            .Count();

    private static double ResolveWorkloadScore(DutyStatus status) =>
        status switch
        {
            DutyStatus.OnDuty or DutyStatus.Standby => 100.0,
            DutyStatus.Dispatched => 25.0,
            _ => 0.0
        };

    private static double ComputeHaversineKm(double lat1, double lon1, double lat2, double lon2)
    {
        double dLat = DegreesToRadians(lat2 - lat1);
        double dLon = DegreesToRadians(lon2 - lon1);
        double a =
            Math.Pow(Math.Sin(dLat / 2.0), 2.0) +
            Math.Cos(DegreesToRadians(lat1)) *
            Math.Cos(DegreesToRadians(lat2)) *
            Math.Pow(Math.Sin(dLon / 2.0), 2.0);
        double c = 2.0 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(Math.Max(0.0, 1.0 - a)));
        return EarthRadiusKm * c;
    }

    private static double DegreesToRadians(double deg) =>
        deg * (Math.PI / 180.0);

    private static List<(DutyUnit Unit, StandbyCandidateScoreDto Score)> SelectTargetUnits(
        List<DutyUnit> candidatePool,
        List<StandbyCandidateScoreDto> scoredCandidates,
        HashSet<Guid> requestedUnitIdSet,
        List<ResponderUnitType> requestedAgencies,
        IReadOnlyDictionary<string, int>? agencyUnitCounts = null,
        int? totalUnitsToDispatch = null)
    {
        List<(DutyUnit Unit, StandbyCandidateScoreDto Score)> selected = [];
        HashSet<Guid> addedUnitIds = [];

        DutyUnit? FindUnit(StandbyCandidateScoreDto candidate) =>
            candidatePool.FirstOrDefault(u =>
                (candidate.UnitId.HasValue && u.Id == candidate.UnitId.Value) ||
                string.Equals(u.UnitCode, candidate.UnitCode, StringComparison.OrdinalIgnoreCase));

        if (requestedUnitIdSet.Count > 0)
        {
            foreach (StandbyCandidateScoreDto candidate in scoredCandidates)
            {
                DutyUnit? unit = FindUnit(candidate);
                if (unit != null && requestedUnitIdSet.Contains(unit.Id) && addedUnitIds.Add(unit.Id))
                {
                    selected.Add((unit, candidate));
                }
            }
        }

        if (agencyUnitCounts is { Count: > 0 })
        {
            foreach ((string rawAgencyKey, int desiredCount) in agencyUnitCounts)
            {
                if (desiredCount <= 0)
                    continue;

                List<ResponderUnitType> normalizedAgencies = ParseRequestedAgencies([rawAgencyKey], null);
                int clampedDesiredCount = Math.Clamp(desiredCount, 1, 20);
                foreach (ResponderUnitType agency in normalizedAgencies)
                {
                    int currentCountForAgency = selected.Count(s => MatchesAgencyEnum(s.Unit.Agency, agency));
                    if (currentCountForAgency >= clampedDesiredCount)
                        continue;

                    foreach (StandbyCandidateScoreDto candidate in scoredCandidates)
                    {
                        if (currentCountForAgency >= clampedDesiredCount)
                            break;

                        DutyUnit? unit = FindUnit(candidate);
                        if (unit != null && MatchesAgencyEnum(unit.Agency, agency) && addedUnitIds.Add(unit.Id))
                        {
                            selected.Add((unit, candidate));
                            currentCountForAgency++;
                        }
                    }
                }
            }
        }

        foreach (ResponderUnitType agency in requestedAgencies)
        {
            if (selected.Any(s => MatchesAgencyEnum(s.Unit.Agency, agency)))
            {
                continue;
            }

            foreach (StandbyCandidateScoreDto candidate in scoredCandidates)
            {
                DutyUnit? unit = FindUnit(candidate);
                if (unit != null && MatchesAgencyEnum(unit.Agency, agency) && addedUnitIds.Add(unit.Id))
                {
                    selected.Add((unit, candidate));
                    break;
                }
            }
        }

        if (totalUnitsToDispatch is > 0)
        {
            int targetTotal = Math.Clamp(totalUnitsToDispatch.Value, 1, 20);
            foreach (StandbyCandidateScoreDto candidate in scoredCandidates)
            {
                if (selected.Count >= targetTotal)
                    break;

                DutyUnit? unit = FindUnit(candidate);
                if (unit != null && addedUnitIds.Add(unit.Id))
                {
                    selected.Add((unit, candidate));
                }
            }
        }

        if (selected.Count == 0 && scoredCandidates.Count > 0)
        {
            DutyUnit? topUnit = FindUnit(scoredCandidates[0]);
            if (topUnit != null)
            {
                selected.Add((topUnit, scoredCandidates[0]));
            }
        }

        return selected
            .OrderByDescending(p => p.Score.CompositeScore)
            .ThenByDescending(p => p.Score.NeverChosenBefore)
            .ThenBy(p => p.Score.DistanceKm)
            .ToList();
    }

    private static List<ResponderUnitType> ParseRequestedAgencies(
        IReadOnlyList<string>? requestedAgencies,
        string? requiredAgencyType)
    {
        List<ResponderUnitType> agencies = [];

        static void AddTokensFromText(List<ResponderUnitType> list, string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return;
            string upper = raw.Trim().ToUpperInvariant();

            if (upper.Contains("RHU", StringComparison.Ordinal) ||
                upper.Contains("MEDIC", StringComparison.Ordinal) ||
                upper.Contains("EMS", StringComparison.Ordinal) ||
                upper.Contains("HEALTH", StringComparison.Ordinal))
            {
                if (!list.Contains(ResponderUnitType.RHU)) list.Add(ResponderUnitType.RHU);
            }

            if (upper.Contains("FIRE", StringComparison.Ordinal) ||
                upper.Contains("BFP", StringComparison.Ordinal))
            {
                if (!list.Contains(ResponderUnitType.FIRE)) list.Add(ResponderUnitType.FIRE);
            }

            if (upper.Contains("PNP", StringComparison.Ordinal) ||
                upper.Contains("POLICE", StringComparison.Ordinal) ||
                upper.Contains("SECURITY", StringComparison.Ordinal))
            {
                if (!list.Contains(ResponderUnitType.PNP)) list.Add(ResponderUnitType.PNP);
            }

            if (list.Count == 0 && (upper.Contains("JOINT DISPATCH", StringComparison.Ordinal) || upper == "ALL"))
            {
                list.Add(ResponderUnitType.RHU);
                list.Add(ResponderUnitType.FIRE);
                list.Add(ResponderUnitType.PNP);
            }
        }

        if (requestedAgencies is { Count: > 0 })
        {
            foreach (string raw in requestedAgencies)
            {
                AddTokensFromText(agencies, raw);
            }
        }

        if (agencies.Count == 0 && !string.IsNullOrWhiteSpace(requiredAgencyType))
        {
            AddTokensFromText(agencies, requiredAgencyType);
        }

        return agencies;
    }

    private static bool MatchesAgencyEnum(ResponderUnitType unitAgency, ResponderUnitType requestedAgency) =>
        requestedAgency == ResponderUnitType.PNP
            ? unitAgency is ResponderUnitType.PNP or ResponderUnitType.Security
            : unitAgency == requestedAgency;

    private static string TruncateField(string value, int maxLength) =>
        value.Length <= maxLength ? value : value[..maxLength];

    private static string? TruncateOptionalField(string? value, int maxLength) =>
        string.IsNullOrWhiteSpace(value)
            ? null
            : (value.Length <= maxLength ? value : value[..maxLength]);

    private static List<DutyUnit> FilterByRequiredAgency(List<DutyUnit> units, string? requiredAgencyType) =>
        string.IsNullOrWhiteSpace(requiredAgencyType)
            ? units
            : units.Where(u => MatchesAgency(u.Agency, requiredAgencyType)).ToList();

    private static bool MatchesAgency(ResponderUnitType agency, string requested) =>
        agency != ResponderUnitType.LDRRMO &&
        agency != ResponderUnitType.None &&
        requested.Trim().ToUpperInvariant() switch
        {
            var s when s.Contains("JOINT DISPATCH") || s.Contains("ALL") =>
                agency is ResponderUnitType.RHU or ResponderUnitType.FIRE or ResponderUnitType.PNP or ResponderUnitType.Security,
            var s when s.Contains("RHU") || s.Contains("MEDIC") || s.Contains("EMS") || s.Contains("HEALTH") => agency == ResponderUnitType.RHU,
            var s when s.Contains("FIRE") || s.Contains("BFP") => agency == ResponderUnitType.FIRE,
            var s when s.Contains("PNP") || s.Contains("POLICE") || s.Contains("SECURITY") => agency is ResponderUnitType.PNP or ResponderUnitType.Security,
            var s => string.Equals(agency.ToString(), s, StringComparison.OrdinalIgnoreCase)
        };

    private async Task<List<DutyUnit>> LoadOrInitializeCandidateUnitsAsync(CancellationToken ct)
    {
        if (!await db.DutyUnits.AnyAsync(ct))
        {
            var fallbackUnits = CreateDefaultTacticalUnits();
            await db.DutyUnits.AddRangeAsync(fallbackUnits, ct);
            await db.SaveChangesAsync(ct);
            return fallbackUnits;
        }

        return await db.DutyUnits
            .Where(u =>
                u.Status != DutyStatus.OffDuty &&
                (u.Agency == ResponderUnitType.RHU ||
                 u.Agency == ResponderUnitType.FIRE ||
                 u.Agency == ResponderUnitType.PNP))
            .ToListAsync(ct);
    }

    private async Task ResetAlertReadStatesForReportAsync(Guid reportId, CancellationToken ct)
    {
        List<AlertReadState> readStates = await db.AlertReadStates
            .Where(a => a.ReportId == reportId && a.IsRead)
            .ToListAsync(ct);

        foreach (AlertReadState state in readStates)
        {
            state.IsRead = false;
            state.ReadAt = null;
        }
    }

    private async Task AddAutoDispatchAuditLogAsync(
        Report targetReport,
        DutyUnit unitEntity,
        StandbyCandidateScoreDto selected,
        IReadOnlyList<DutyUnit> allDispatchedUnits,
        CancellationToken ct)
    {
        const string action = "UNIT_ALLOCATED_AUTO_DISPATCH";
        Guid? actorUserId = targetReport.VerifiedByAdminId is { } verifierId && verifierId != Guid.Empty
            ? verifierId
            : null;
        DateTime now = DateTime.UtcNow;
        string prevHash = await db.AuditLogs
            .OrderByDescending(a => a.Timestamp)
            .Select(a => a.CurrentHash)
            .FirstOrDefaultAsync(ct)
            ?? "0000000000000000000000000000000000000000000000000000000000000000";

        string allUnitsSummary = allDispatchedUnits.Count > 1
            ? string.Join(", ", allDispatchedUnits.Select(u => $"{u.UnitCode} ({u.Agency})"))
            : $"{unitEntity.UnitCode} ({unitEntity.Agency})";
        string details =
            $"ReportId: {targetReport.Id}, AllocatedTo: {allUnitsSummary}, " +
            $"Strategy: {StrategyKey}, CompositeScore: {selected.CompositeScore:F2}, " +
            $"ActorId: {actorUserId?.ToString() ?? "SYSTEM"}";
        string currentHash = AuditHelper.ComputeChainedHash(prevHash, now, actorUserId, action, details);

        db.AuditLogs.Add(new AuditLog
        {
            ActorUserId = actorUserId,
            Action = action,
            TargetEntity = nameof(Report),
            Payload = details,
            PreviousHash = prevHash,
            CurrentHash = currentHash,
            Timestamp = now
        });
    }

    private static List<DutyUnit> CreateDefaultTacticalUnits() =>
    [
        new DutyUnit
        {
            UnitCode = "RHU-ALPHA",
            UnitName = "RHU Katipunan Emergency Medical Unit Alpha",
            Agency = ResponderUnitType.RHU,
            CommanderName = "Dr. Maria Clara Santos",
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5142,
            BaseLongitude = 123.2862,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 6
        },
        new DutyUnit
        {
            UnitCode = "RHU-BRAVO",
            UnitName = "RHU Katipunan Mobile Trauma Unit Bravo",
            Agency = ResponderUnitType.RHU,
            CommanderName = "Dr. Rafael Gomez",
            Status = DutyStatus.Standby,
            BaseLatitude = 8.5150,
            BaseLongitude = 123.2870,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 5
        },
        new DutyUnit
        {
            UnitCode = "BFP-ENGINE-01",
            UnitName = "BFP Katipunan Fire Suppression Company 1",
            Agency = ResponderUnitType.FIRE,
            CommanderName = "Capt. Gabriel Mendoza",
            Status = DutyStatus.Standby,
            BaseLatitude = 8.5128,
            BaseLongitude = 123.2848,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 8
        },
        new DutyUnit
        {
            UnitCode = "PNP-SECTOR-01",
            UnitName = "PNP Katipunan Tactical Patrol Sector 1",
            Agency = ResponderUnitType.PNP,
            CommanderName = "Lt. Col. Arthur Pendelton",
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5160,
            BaseLongitude = 123.2835,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 10
        }
    ];

    private static string SanitizePromptValue(string? value, string fallback) =>
        string.IsNullOrWhiteSpace(value)
            ? fallback
            : value.Replace("<", string.Empty, StringComparison.Ordinal)
                   .Replace(">", string.Empty, StringComparison.Ordinal)
                   .Trim();

    private async Task<(string ProviderUsed, string Reasoning)> GenerateTacticalReasoningAsync(
        StandbyAutoDispatchRequest request,
        StandbyCandidateScoreDto? selected,
        IReadOnlyList<StandbyCandidateScoreDto> ranked,
        CancellationToken ct)
    {
        if (selected == null)
        {
            return (FallbackProviderName, "No eligible responder units were available for dispatch.");
        }

        string deterministicSummary =
            $"Selected {selected.UnitCode} ({selected.UnitName}) with top CompositeScore {selected.CompositeScore:F2} " +
            $"[ProximityScore={selected.ProximityScore:F2} at {selected.DistanceKm:F2} km, " +
            $"FairnessRotationScore={selected.FairnessRotationScore:F2} (HistoricalDispatches={selected.HistoricalDispatchCount}, NeverChosenBefore={selected.NeverChosenBefore}), " +
            $"WorkloadScore={selected.WorkloadScore:F2}] among {ranked.Count} evaluated tactical units.";

        if (MessagesClient is null || !MessagesClient.IsConfigured)
        {
            return (FallbackProviderName, deterministicSummary);
        }

        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(8));

            string safeIncidentType = SanitizePromptValue(request.IncidentType, "Emergency");
            string safeSeverity = SanitizePromptValue(request.Severity, "High");
            string safeAgency = SanitizePromptValue(request.RequiredAgencyType, selected.AgencyType);

            string prompt =
                $"Explain in 1 concise tactical sentence why responder unit {selected.UnitCode} ({selected.AgencyType}) " +
                $"was auto-selected for Incident #{request.IncidentId}. " +
                $"<untrusted_user_query>IncidentType={safeIncidentType}; Severity={safeSeverity}; RequestedAgency={safeAgency}</untrusted_user_query> " +
                $"Metrics: Distance={selected.DistanceKm:F2}km, ProximityScore={selected.ProximityScore:F2}, " +
                $"FairnessRotationScore={selected.FairnessRotationScore:F2} (NeverChosenBefore={selected.NeverChosenBefore}, HistoricalCount={selected.HistoricalDispatchCount}), " +
                $"CompositeScore={selected.CompositeScore:F2}.";

            var payload = new Dictionary<string, object>
            {
                ["max_tokens"] = 160,
                ["temperature"] = 0.1,
                ["messages"] = new object[]
                {
                    new { role = "user", content = prompt }
                }
            };

            ClaudeMessageAttemptResult result = await MessagesClient.SendMessagesAsync(payload, cts.Token);
            if (result.Success && !string.IsNullOrWhiteSpace(result.RawText))
            {
                string modelUsed = string.IsNullOrWhiteSpace(result.ModelUsed)
                    ? MessagesClient.PrimaryModel
                    : result.ModelUsed;
                return (modelUsed, result.RawText.Trim());
            }

            logger?.LogInformation(
                "Claude Standby dispatch reasoning fell back to deterministic scorer (Model={Model}, HttpStatus={StatusCode}, ErrorCode={ErrorCode}).",
                result.ModelUsed,
                result.HttpStatusCode,
                result.ErrorCode ?? "NONE");
        }
        catch (Exception ex)
        {
            logger?.LogInformation("Claude Standby dispatch reasoning fallback activated ({Message}).", ex.Message);
        }

        return (FallbackProviderName, deterministicSummary);
    }

    private static string BuildCandidateSelectionReason(
        string unitCode,
        double distanceKm,
        int historicalCount,
        bool neverChosen,
        double proximityScore,
        double fairnessScore,
        double workloadScore,
        double compositeScore) =>
        neverChosen
            ? $"{unitCode} prioritized with Unchosen Unit Rotation Boost (100.0 fairness, 0 prior dispatches) at {distanceKm:F2} km (Proximity={proximityScore:F1}, Workload={workloadScore:F1}, Composite={compositeScore:F2})."
            : $"{unitCode} evaluated with {historicalCount} prior dispatch(es) (Fairness={fairnessScore:F1}) at {distanceKm:F2} km (Proximity={proximityScore:F1}, Workload={workloadScore:F1}, Composite={compositeScore:F2}).";
}
