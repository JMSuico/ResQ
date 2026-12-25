// [Layer: Backend/Services/Implementations]
// Responsibility: Publishes real-time tactical events to SignalR TacticalHub groups with resilient failure isolation.
// Universal lambda expressions (=>). Zero emojis.

using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Backend.Features.Api.DTOs;
using Backend.Features.Api.Hubs;
using Backend.Features.Data.Enums;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class SignalRTacticalRealtimePublisher(
    IHubContext<TacticalHub> hubContext,
    ILogger<SignalRTacticalRealtimePublisher>? logger = null) : ITacticalRealtimePublisher
{
    private readonly ILogger<SignalRTacticalRealtimePublisher> _logger =
        logger ?? NullLogger<SignalRTacticalRealtimePublisher>.Instance;

    public Task PublishReportUpdatedAsync(ReportResponse report, CancellationToken ct = default)
    {
        if (report is null)
            return Task.CompletedTask;

        HashSet<string> groups = ["admin:command"];
        if (report.ReporterId != Guid.Empty)
            groups.Add($"user:{report.ReporterId}");

        AddVisibilityUnitGroups(groups, report.VisibilityScope);

        if (report.VisibilityScope == ResponderVisibilityScope.AllResponders &&
            !string.IsNullOrWhiteSpace(report.ReferenceCode) &&
            report.ReferenceCode.StartsWith("BRD-", StringComparison.OrdinalIgnoreCase))
        {
            groups.Add("role:Civilian");
        }

        return SendToGroupsAsync(groups, "ReportUpdated", report, ct);
    }

    public Task PublishBeaconMovedAsync(
        TacticalBeaconMovedEvent beacon,
        ResponderVisibilityScope visibilityScope,
        Guid reporterId,
        CancellationToken ct = default)
    {
        if (beacon is null)
            return Task.CompletedTask;

        HashSet<string> groups = ["admin:command"];
        if (reporterId != Guid.Empty)
            groups.Add($"user:{reporterId}");

        AddVisibilityUnitGroups(groups, visibilityScope);
        return SendToGroupsAsync(groups, "BeaconMoved", beacon, ct);
    }

    public Task PublishDispatchOrderChangedAsync(DispatchRequestResponse dispatch, CancellationToken ct = default)
    {
        if (dispatch is null)
            return Task.CompletedTask;

        HashSet<string> groups = ["admin:command"];
        AddNormalizedUnitGroups(groups, dispatch.TargetUnit);
        AddNormalizedUnitGroups(groups, dispatch.OriginUnit);
        return SendToGroupsAsync(groups, "DispatchOrderChanged", dispatch, ct);
    }

    public Task PublishAlertBroadcastAsync(AlertResponse alert, CancellationToken ct = default)
    {
        if (alert is null)
            return Task.CompletedTask;

        HashSet<string> groups = ["admin:command"];
        bool isWarning = alert.IsNonIncidentWarning ||
            (!string.IsNullOrWhiteSpace(alert.ReferenceCode) &&
             alert.ReferenceCode.StartsWith("WRN-", StringComparison.OrdinalIgnoreCase));

        if (isWarning)
        {
            if (alert.ReporterId is { } warningReporterId && warningReporterId != Guid.Empty)
                groups.Add($"user:{warningReporterId}");
            else if (string.Equals(alert.TargetAudience, "CIVILIAN", StringComparison.OrdinalIgnoreCase))
                groups.Add("role:Civilian");
        }
        else
        {
            bool isBroadcast =
                (!string.IsNullOrWhiteSpace(alert.ReferenceCode) &&
                 alert.ReferenceCode.StartsWith("BRD-", StringComparison.OrdinalIgnoreCase)) ||
                string.IsNullOrWhiteSpace(alert.TargetAudience) ||
                alert.TargetAudience.Contains("ALL", StringComparison.OrdinalIgnoreCase);

            if (isBroadcast || alert.TargetAudience!.Contains("RESPONDER", StringComparison.OrdinalIgnoreCase))
                groups.Add("role:Responder");

            if (isBroadcast || alert.TargetAudience!.Contains("CIVILIAN", StringComparison.OrdinalIgnoreCase))
                groups.Add("role:Civilian");

            if (!isBroadcast && !string.IsNullOrWhiteSpace(alert.TargetUnit))
                AddNormalizedUnitGroups(groups, alert.TargetUnit);

            if (alert.ReporterId is { } reporterId && reporterId != Guid.Empty)
                groups.Add($"user:{reporterId}");
        }

        return SendToGroupsAsync(groups, "AlertBroadcast", alert, ct);
    }

    public Task PublishDutyUnitStatusChangedAsync(DutyUnitResponse unit, CancellationToken ct = default)
    {
        if (unit is null)
            return Task.CompletedTask;

        HashSet<string> groups = ["admin:command"];
        string? normalizedAgency = NormalizeAgencyGroup(unit.Agency);
        if (!string.IsNullOrEmpty(normalizedAgency))
            groups.Add($"unit:{normalizedAgency}");

        return SendToGroupsAsync(groups, "DutyUnitStatusChanged", unit, ct);
    }

    public Task PublishResponderMessageAsync(
        IReadOnlyList<string> targetGroups,
        object messagePayload,
        CancellationToken ct = default)
    {
        if (messagePayload is null || targetGroups is null || targetGroups.Count == 0)
            return Task.CompletedTask;

        HashSet<string> distinctGroups = targetGroups
            .Where(g => !string.IsNullOrWhiteSpace(g))
            .Select(g => g.Trim())
            .ToHashSet(StringComparer.Ordinal);

        return SendToGroupsAsync(distinctGroups, "ResponderMessageReceived", messagePayload, ct);
    }

    private async Task SendToGroupsAsync(
        HashSet<string> groups,
        string eventName,
        object payload,
        CancellationToken ct)
    {
        if (groups.Count == 0)
            return;

        IReadOnlyList<string> targetGroups = groups.ToList();
        try
        {
            await hubContext.Clients.Groups(targetGroups).SendAsync(eventName, payload, ct);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(
                ex,
                "SignalR publish failed for event {EventName} to groups {Groups}.",
                eventName,
                string.Join(", ", targetGroups));
        }
    }

    private static void AddVisibilityUnitGroups(HashSet<string> groups, ResponderVisibilityScope scope)
    {
        if (scope is ResponderVisibilityScope.MedicOnly
            or ResponderVisibilityScope.FireAndMedic
            or ResponderVisibilityScope.PnpAndMedic
            or ResponderVisibilityScope.AllResponders)
        {
            groups.Add("unit:RHU");
        }

        if (scope is ResponderVisibilityScope.FireOnly
            or ResponderVisibilityScope.FireAndMedic
            or ResponderVisibilityScope.FireAndPnp
            or ResponderVisibilityScope.AllResponders)
        {
            groups.Add("unit:FIRE");
        }

        if (scope is ResponderVisibilityScope.PnpOnly
            or ResponderVisibilityScope.PnpAndMedic
            or ResponderVisibilityScope.FireAndPnp
            or ResponderVisibilityScope.AllResponders)
        {
            groups.Add("unit:PNP");
        }
    }

    private static void AddNormalizedUnitGroups(HashSet<string> groups, string? rawUnit)
    {
        if (string.IsNullOrWhiteSpace(rawUnit))
            return;

        string upper = rawUnit.Trim().ToUpperInvariant();
        if (upper is "NONE" or "LDRRMO" or "COMMAND" or "ADMIN")
            return;

        bool matchedKnown = false;
        if (upper.Contains("RHU", StringComparison.Ordinal) ||
            upper.Contains("MEDIC", StringComparison.Ordinal) ||
            upper.Contains("EMS", StringComparison.Ordinal) ||
            upper.Contains("HEALTH", StringComparison.Ordinal))
        {
            groups.Add("unit:RHU");
            matchedKnown = true;
        }

        if (upper.Contains("FIRE", StringComparison.Ordinal) ||
            upper.Contains("BFP", StringComparison.Ordinal))
        {
            groups.Add("unit:FIRE");
            matchedKnown = true;
        }

        if (upper.Contains("PNP", StringComparison.Ordinal) ||
            upper.Contains("POLICE", StringComparison.Ordinal) ||
            upper.Contains("SECURITY", StringComparison.Ordinal))
        {
            groups.Add("unit:PNP");
            matchedKnown = true;
        }

        if (!matchedKnown &&
            !upper.Contains("LDRRMO", StringComparison.Ordinal) &&
            !upper.Contains("NONE", StringComparison.Ordinal))
        {
            groups.Add($"unit:{upper}");
        }
    }

    private static string? NormalizeAgencyGroup(ResponderUnitType agency) =>
        agency switch
        {
            ResponderUnitType.RHU => "RHU",
            ResponderUnitType.FIRE => "FIRE",
            ResponderUnitType.PNP or ResponderUnitType.Security => "PNP",
            _ => null
        };
}
