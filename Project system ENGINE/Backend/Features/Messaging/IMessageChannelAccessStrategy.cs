// [Layer: Backend/Messaging]
// Responsibility: Strategy Pattern (OCP) channel authorization and SignalR fan-out resolution for responder messaging.
// Universal lambda expressions (=>). Zero emojis.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;

namespace Backend.Features.Messaging;

public record MessageChannelResolution(
    bool IsAuthorized,
    MessageChannelType ChannelType,
    string NormalizedChannelKey,
    IReadOnlyList<string> SignalRGroups,
    Guid? RecipientUserId,
    Guid? IncidentId,
    string? DenialReason);

public interface IMessageChannelAccessStrategy
{
    bool CanHandle(string channelKey);
    Task<MessageChannelResolution> ResolveAsync(User caller, string channelKey, AppDbContext db, CancellationToken ct = default);
}

public static class MessageChannelKeyHelper
{
    public const string CommandAllChannelKey = "command:all";

    public static bool IsResponderOrAdmin(User? user) =>
        user is not null && user.Role is UserRole.Responder or UserRole.LDRRMO_Admin;

    public static string NormalizeUnitCode(ResponderUnitType unit) =>
        unit switch
        {
            ResponderUnitType.RHU => "RHU",
            ResponderUnitType.FIRE => "FIRE",
            ResponderUnitType.PNP or ResponderUnitType.Security => "PNP",
            ResponderUnitType.LDRRMO => "LDRRMO",
            _ => string.Empty
        };

    public static string NormalizeOperationalUnitToken(string? rawUnit)
    {
        if (string.IsNullOrWhiteSpace(rawUnit))
            return string.Empty;

        return rawUnit.Trim().ToUpperInvariant() switch
        {
            "RHU" or "MEDIC" or "EMS" => "RHU",
            "FIRE" or "BFP" => "FIRE",
            "PNP" or "POLICE" or "SECURITY" => "PNP",
            _ => string.Empty
        };
    }

    public static string BuildUnitChannelKey(string normalizedUnit) =>
        $"unit:{normalizedUnit.Trim().ToUpperInvariant()}";

    public static string BuildDirectChannelKey(Guid userA, Guid userB)
    {
        string first = userA.ToString("D").ToLowerInvariant();
        string second = userB.ToString("D").ToLowerInvariant();
        return string.CompareOrdinal(first, second) <= 0
            ? $"dm:{first}:{second}"
            : $"dm:{second}:{first}";
    }

    public static string BuildIncidentChannelKey(Guid incidentId) =>
        $"incident:{incidentId:D}";

    public static MessageChannelResolution Denied(MessageChannelType channelType, string channelKey, string reason) =>
        new(
            IsAuthorized: false,
            ChannelType: channelType,
            NormalizedChannelKey: channelKey.Trim(),
            SignalRGroups: [],
            RecipientUserId: null,
            IncidentId: null,
            DenialReason: reason);
}

public sealed class UnitChannelAccessStrategy : IMessageChannelAccessStrategy
{
    public bool CanHandle(string channelKey) =>
        !string.IsNullOrWhiteSpace(channelKey) &&
        channelKey.Trim().StartsWith("unit:", StringComparison.OrdinalIgnoreCase);

    public Task<MessageChannelResolution> ResolveAsync(
        User caller,
        string channelKey,
        AppDbContext db,
        CancellationToken ct = default)
    {
        if (!MessageChannelKeyHelper.IsResponderOrAdmin(caller))
        {
            return Task.FromResult(MessageChannelKeyHelper.Denied(
                MessageChannelType.UnitChannel,
                channelKey,
                "FORBIDDEN_CIVILIAN_MESSAGING"));
        }

        string rawSuffix = channelKey.Trim()["unit:".Length..];
        string targetUnit = MessageChannelKeyHelper.NormalizeOperationalUnitToken(rawSuffix);
        if (string.IsNullOrEmpty(targetUnit))
        {
            return Task.FromResult(MessageChannelKeyHelper.Denied(
                MessageChannelType.UnitChannel,
                channelKey,
                "Unsupported unit channel. Valid operational unit channels are unit:RHU, unit:FIRE, and unit:PNP."));
        }

        string normalizedKey = MessageChannelKeyHelper.BuildUnitChannelKey(targetUnit);
        string callerUnit = MessageChannelKeyHelper.NormalizeUnitCode(caller.Unit);
        bool isAuthorized = caller.Role == UserRole.LDRRMO_Admin ||
            string.Equals(callerUnit, targetUnit, StringComparison.OrdinalIgnoreCase);

        if (!isAuthorized)
        {
            return Task.FromResult(MessageChannelKeyHelper.Denied(
                MessageChannelType.UnitChannel,
                normalizedKey,
                $"Cross-unit channel access denied. Only {targetUnit} personnel and LDRRMO Administrators may access {normalizedKey}."));
        }

        return Task.FromResult(new MessageChannelResolution(
            IsAuthorized: true,
            ChannelType: MessageChannelType.UnitChannel,
            NormalizedChannelKey: normalizedKey,
            SignalRGroups: [normalizedKey, "admin:command"],
            RecipientUserId: null,
            IncidentId: null,
            DenialReason: null));
    }
}

public sealed class DirectMessageAccessStrategy : IMessageChannelAccessStrategy
{
    public bool CanHandle(string channelKey) =>
        !string.IsNullOrWhiteSpace(channelKey) &&
        channelKey.Trim().StartsWith("dm:", StringComparison.OrdinalIgnoreCase);

    public async Task<MessageChannelResolution> ResolveAsync(
        User caller,
        string channelKey,
        AppDbContext db,
        CancellationToken ct = default)
    {
        if (!MessageChannelKeyHelper.IsResponderOrAdmin(caller))
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.Direct,
                channelKey,
                "FORBIDDEN_CIVILIAN_MESSAGING");
        }

        string[] segments = channelKey.Trim().Split(':', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (segments.Length != 3 ||
            !Guid.TryParse(segments[1], out Guid firstId) ||
            !Guid.TryParse(segments[2], out Guid secondId) ||
            firstId == Guid.Empty ||
            secondId == Guid.Empty ||
            firstId == secondId)
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.Direct,
                channelKey,
                "Direct message channel key must follow the canonical dm:{guidA}:{guidB} format with two distinct participants.");
        }

        string normalizedKey = MessageChannelKeyHelper.BuildDirectChannelKey(firstId, secondId);
        if (caller.Id != firstId && caller.Id != secondId)
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.Direct,
                normalizedKey,
                "Direct message channel access is restricted strictly to its two participants.");
        }

        Guid recipientId = caller.Id == firstId ? secondId : firstId;
        User? recipient = await db.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.Id == recipientId, ct);

        if (recipient is null)
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.Direct,
                normalizedKey,
                "Direct message recipient account was not found.");
        }

        if (!MessageChannelKeyHelper.IsResponderOrAdmin(recipient))
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.Direct,
                normalizedKey,
                "FORBIDDEN_CIVILIAN_MESSAGING");
        }

        if (recipient.Status == AccountStatus.Suspended)
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.Direct,
                normalizedKey,
                "Direct message recipient account is suspended.");
        }

        if (recipient.Status != AccountStatus.Verified)
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.Direct,
                normalizedKey,
                "Direct message recipient account is not verified.");
        }

        string firstGroup = $"user:{firstId:D}";
        string secondGroup = $"user:{secondId:D}";
        string[] orderedGroups = string.CompareOrdinal(firstGroup, secondGroup) <= 0
            ? [firstGroup, secondGroup]
            : [secondGroup, firstGroup];

        return new MessageChannelResolution(
            IsAuthorized: true,
            ChannelType: MessageChannelType.Direct,
            NormalizedChannelKey: normalizedKey,
            SignalRGroups: orderedGroups,
            RecipientUserId: recipientId,
            IncidentId: null,
            DenialReason: null);
    }
}

public sealed class IncidentThreadAccessStrategy : IMessageChannelAccessStrategy
{
    public bool CanHandle(string channelKey) =>
        !string.IsNullOrWhiteSpace(channelKey) &&
        channelKey.Trim().StartsWith("incident:", StringComparison.OrdinalIgnoreCase);

    public async Task<MessageChannelResolution> ResolveAsync(
        User caller,
        string channelKey,
        AppDbContext db,
        CancellationToken ct = default)
    {
        if (!MessageChannelKeyHelper.IsResponderOrAdmin(caller))
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.IncidentThread,
                channelKey,
                "FORBIDDEN_CIVILIAN_MESSAGING");
        }

        string rawId = channelKey.Trim()["incident:".Length..].Trim();
        if (!Guid.TryParse(rawId, out Guid incidentId) || incidentId == Guid.Empty)
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.IncidentThread,
                channelKey,
                "Incident thread channel key must follow the incident:{incidentGuid} format.");
        }

        string normalizedKey = MessageChannelKeyHelper.BuildIncidentChannelKey(incidentId);
        Report? incident = await db.Reports
            .AsNoTracking()
            .Include(r => r.AllocatedUnit)
            .FirstOrDefaultAsync(r => r.Id == incidentId, ct);

        if (incident is null || ReportRepository.IsWarningRecord(incident.ReferenceCode))
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.IncidentThread,
                normalizedKey,
                "Incident thread not found.");
        }

        var activeDispatches = await db.DispatchRequests
            .AsNoTracking()
            .Where(d => d.IncidentId == incidentId)
            .Select(d => new { d.TargetUnit, d.Status, d.AllocatedUnitId })
            .ToListAsync(ct);

        var activeNonTerminalDispatches = activeDispatches
            .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status))
            .ToList();

        HashSet<ResponderUnitType> dispatchedUnitAgencies = [];
        List<Guid> allocatedUnitIds = activeNonTerminalDispatches
            .Where(d => d.AllocatedUnitId.HasValue && d.AllocatedUnitId.Value != Guid.Empty)
            .Select(d => d.AllocatedUnitId!.Value)
            .Distinct()
            .ToList();

        if (allocatedUnitIds.Count > 0)
        {
            List<ResponderUnitType> agencies = await db.DutyUnits
                .AsNoTracking()
                .Where(u => allocatedUnitIds.Contains(u.Id))
                .Select(u => u.Agency)
                .ToListAsync(ct);

            foreach (ResponderUnitType agency in agencies)
                dispatchedUnitAgencies.Add(agency);
        }

        bool isAuthorized = caller.Role == UserRole.LDRRMO_Admin ||
            ReportRepository.IsVisibleToResponder(incident, caller.Unit) ||
            activeNonTerminalDispatches.Any(d => ReportRepository.MatchesDispatchTargetUnit(d.TargetUnit, caller.Unit)) ||
            dispatchedUnitAgencies.Any(agency => ReportRepository.DoesDutyUnitMatchAgency(agency, caller.Unit));

        if (!isAuthorized)
        {
            return MessageChannelKeyHelper.Denied(
                MessageChannelType.IncidentThread,
                normalizedKey,
                "Incident thread access denied. Your unit does not have visibility to this incident.");
        }

        HashSet<string> groups = ["admin:command"];
        AddVisibilityUnitGroups(groups, ReportRepository.ResolveEffectiveVisibilityScope(incident));

        foreach (var dispatch in activeNonTerminalDispatches)
        {
            ResponderAgencyMask mask = ReportRepository.ParseExplicitAgencyTokens(dispatch.TargetUnit);
            AddAgencyMaskGroups(groups, mask);
        }

        foreach (ResponderUnitType agency in dispatchedUnitAgencies)
        {
            string normalizedAgency = MessageChannelKeyHelper.NormalizeUnitCode(agency);
            if (normalizedAgency is "RHU" or "FIRE" or "PNP")
                groups.Add($"unit:{normalizedAgency}");
        }

        string callerUnit = MessageChannelKeyHelper.NormalizeUnitCode(caller.Unit);
        if (caller.Role == UserRole.Responder && callerUnit is "RHU" or "FIRE" or "PNP")
            groups.Add($"unit:{callerUnit}");

        return new MessageChannelResolution(
            IsAuthorized: true,
            ChannelType: MessageChannelType.IncidentThread,
            NormalizedChannelKey: normalizedKey,
            SignalRGroups: groups.ToList(),
            RecipientUserId: null,
            IncidentId: incidentId,
            DenialReason: null);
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

    private static void AddAgencyMaskGroups(HashSet<string> groups, ResponderAgencyMask mask)
    {
        if (mask.HasFlag(ResponderAgencyMask.Medic))
            groups.Add("unit:RHU");
        if (mask.HasFlag(ResponderAgencyMask.Fire))
            groups.Add("unit:FIRE");
        if (mask.HasFlag(ResponderAgencyMask.Pnp))
            groups.Add("unit:PNP");
    }
}

public sealed class CommandAllRespondersAccessStrategy : IMessageChannelAccessStrategy
{
    public bool CanHandle(string channelKey) =>
        !string.IsNullOrWhiteSpace(channelKey) &&
        string.Equals(channelKey.Trim(), MessageChannelKeyHelper.CommandAllChannelKey, StringComparison.OrdinalIgnoreCase);

    public Task<MessageChannelResolution> ResolveAsync(
        User caller,
        string channelKey,
        AppDbContext db,
        CancellationToken ct = default)
    {
        if (!MessageChannelKeyHelper.IsResponderOrAdmin(caller))
        {
            return Task.FromResult(MessageChannelKeyHelper.Denied(
                MessageChannelType.CommandAll,
                MessageChannelKeyHelper.CommandAllChannelKey,
                "FORBIDDEN_CIVILIAN_MESSAGING"));
        }

        return Task.FromResult(new MessageChannelResolution(
            IsAuthorized: true,
            ChannelType: MessageChannelType.CommandAll,
            NormalizedChannelKey: MessageChannelKeyHelper.CommandAllChannelKey,
            SignalRGroups: ["role:Responder", "admin:command"],
            RecipientUserId: null,
            IncidentId: null,
            DenialReason: null));
    }
}
