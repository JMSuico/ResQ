// [Layer: Backend/Messaging]
// Responsibility: Implements responder-to-responder messaging channels, cursor pagination, idempotent delivery, unread cursor tracking, and SignalR broadcasting.
// Universal lambda expressions (=>). Zero emojis. Zero pollution of the Reports table.

using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Messaging;

public interface IMessagingService
{
    Task<IReadOnlyList<MessageChannelSummaryDto>> GetChannelsAsync(Guid callerId, CancellationToken ct = default);
    Task<MessagePageResponseDto> GetMessagesAsync(Guid callerId, string channelKey, DateTime? beforeUtc = null, int limit = 50, CancellationToken ct = default);
    Task<ResponderMessageResponseDto> SendMessageAsync(Guid callerId, SendResponderMessageRequest request, CancellationToken ct = default);
    Task MarkChannelReadAsync(Guid callerId, string channelKey, CancellationToken ct = default);
}

public sealed class MessagingService(
    AppDbContext db,
    IEnumerable<IMessageChannelAccessStrategy>? channelStrategies = null,
    ITacticalRealtimePublisher? realtimePublisher = null,
    IReportRepository? reportRepository = null) : IMessagingService
{
    private const int DefaultPageLimit = 50;
    private const int MinPageLimit = 1;
    private const int MaxPageLimit = 100;
    private const int MaxBodyLength = 2000;
    private const int MaxClientMessageIdLength = 80;
    private const int MaxTaggedUsers = 20;
    private const int MaxTaggedJsonLength = 1000;
    private const int MaxPreviewLength = 100;
    private const int MaxUnreadWindowScan = 2000;

    private readonly IReportRepository _reportRepository = reportRepository ?? new ReportRepository(db);

    private readonly IReadOnlyList<IMessageChannelAccessStrategy> _strategies =
        channelStrategies?.ToList() is { Count: > 0 } configured
            ? configured
            : [
                new UnitChannelAccessStrategy(),
                new DirectMessageAccessStrategy(),
                new IncidentThreadAccessStrategy(),
                new CommandAllRespondersAccessStrategy()
              ];

    public async Task<IReadOnlyList<MessageChannelSummaryDto>> GetChannelsAsync(Guid callerId, CancellationToken ct = default)
    {
        User caller = await LoadAuthorizedCallerAsync(callerId, ct);

        Dictionary<string, ChannelDescriptor> descriptors = new(StringComparer.OrdinalIgnoreCase);

        descriptors[MessageChannelKeyHelper.CommandAllChannelKey] = new ChannelDescriptor(
            ChannelKey: MessageChannelKeyHelper.CommandAllChannelKey,
            ChannelType: MessageChannelType.CommandAll,
            Title: "Command All Responders",
            Subtitle: "Inter-agency tactical coordination (RHU, FIRE, PNP, LDRRMO)",
            ParticipantUserId: null,
            IncidentId: null,
            SortGroup: 0);

        if (caller.Role == UserRole.LDRRMO_Admin)
        {
            AddUnitChannelDescriptor(descriptors, "RHU");
            AddUnitChannelDescriptor(descriptors, "FIRE");
            AddUnitChannelDescriptor(descriptors, "PNP");
        }
        else
        {
            string normalizedUnit = MessageChannelKeyHelper.NormalizeUnitCode(caller.Unit);
            if (normalizedUnit is "RHU" or "FIRE" or "PNP")
                AddUnitChannelDescriptor(descriptors, normalizedUnit);
        }

        List<ColleagueChannelProjection> colleagues = await db.Users
            .AsNoTracking()
            .Where(u =>
                u.Id != caller.Id &&
                u.Status == AccountStatus.Verified &&
                (u.Role == UserRole.Responder || u.Role == UserRole.LDRRMO_Admin))
            .OrderBy(u => u.Role)
            .ThenBy(u => u.FullName)
            .Take(100)
            .Select(u => new ColleagueChannelProjection(u.Id, u.Role, u.Unit, u.DisplayName, u.FullName, u.Email, u.EmployeeOrResidentId))
            .ToListAsync(ct);

        Dictionary<Guid, ColleagueChannelProjection> colleagueLookup = colleagues.ToDictionary(u => u.Id);

        var existingDmPairs = await db.Set<ResponderMessage>()
            .AsNoTracking()
            .Where(m => m.ChannelType == MessageChannelType.Direct &&
                        (m.SenderId == caller.Id || m.RecipientUserId == caller.Id))
            .Select(m => new { m.SenderId, m.RecipientUserId })
            .Distinct()
            .Take(200)
            .ToListAsync(ct);

        List<Guid> existingDmPartnerIds = existingDmPairs
            .Select(p => p.SenderId == caller.Id ? p.RecipientUserId : (Guid?)p.SenderId)
            .Where(id => id.HasValue && id.Value != Guid.Empty && id.Value != caller.Id)
            .Select(id => id!.Value)
            .Distinct()
            .ToList();

        List<Guid> missingPartnerIds = existingDmPartnerIds
            .Where(id => !colleagueLookup.ContainsKey(id))
            .ToList();

        if (missingPartnerIds.Count > 0)
        {
            List<ColleagueChannelProjection> extraPartners = await db.Users
                .AsNoTracking()
                .Where(u => missingPartnerIds.Contains(u.Id) &&
                            u.Status == AccountStatus.Verified &&
                            (u.Role == UserRole.Responder || u.Role == UserRole.LDRRMO_Admin))
                .Select(u => new ColleagueChannelProjection(u.Id, u.Role, u.Unit, u.DisplayName, u.FullName, u.Email, u.EmployeeOrResidentId))
                .Take(100)
                .ToListAsync(ct);

            foreach (ColleagueChannelProjection partner in extraPartners)
                colleagueLookup[partner.Id] = partner;
        }

        Dictionary<string, int> titleBadgeCounts = colleagueLookup.Values
            .Where(c => !string.IsNullOrWhiteSpace(c.EmployeeOrResidentId))
            .GroupBy(c => $"{ResolveProjectionDisplayName(c).ToLowerInvariant()}|{c.EmployeeOrResidentId.Trim().ToLowerInvariant()}")
            .ToDictionary(g => g.Key, g => g.Count());

        foreach (ColleagueChannelProjection colleague in colleagueLookup.Values)
        {
            string dmKey = MessageChannelKeyHelper.BuildDirectChannelKey(caller.Id, colleague.Id);
            string displayTitle = ResolveProjectionDisplayName(colleague);
            string unitLabel = colleague.Role == UserRole.LDRRMO_Admin
                ? "LDRRMO Command"
                : $"{ResolveResponderUnitLabel(colleague.Unit)} Responder";
            bool hasDuplicateBadge = !string.IsNullOrWhiteSpace(colleague.EmployeeOrResidentId) &&
                titleBadgeCounts.TryGetValue(
                    $"{displayTitle.ToLowerInvariant()}|{colleague.EmployeeOrResidentId.Trim().ToLowerInvariant()}",
                    out int badgeCount) &&
                badgeCount > 1;

            descriptors[dmKey] = new ChannelDescriptor(
                ChannelKey: dmKey,
                ChannelType: MessageChannelType.Direct,
                Title: displayTitle,
                Subtitle: FormatDirectChannelSubtitle(unitLabel, colleague, hasDuplicateBadge),
                ParticipantUserId: colleague.Id,
                IncidentId: null,
                SortGroup: 3);
        }

        List<IncidentChannelProjection> visibleIncidents = await LoadRecentVisibleIncidentsAsync(caller, ct);
        foreach (IncidentChannelProjection incident in visibleIncidents)
        {
            string incidentKey = MessageChannelKeyHelper.BuildIncidentChannelKey(incident.Id);
            string title = string.IsNullOrWhiteSpace(incident.ReferenceCode)
                ? incident.Title
                : $"{incident.ReferenceCode} - {incident.Title}";

            descriptors[incidentKey] = new ChannelDescriptor(
                ChannelKey: incidentKey,
                ChannelType: MessageChannelType.IncidentThread,
                Title: title,
                Subtitle: $"{incident.Category} | {incident.Status}",
                ParticipantUserId: null,
                IncidentId: incident.Id,
                SortGroup: 2);
        }

        List<string> candidateKeys = descriptors.Keys.ToList();
        Dictionary<string, DateTime> readCursors = await db.Set<ResponderMessageReadCursor>()
            .AsNoTracking()
            .Where(c => c.UserId == caller.Id && candidateKeys.Contains(c.ChannelKey))
            .ToDictionaryAsync(c => c.ChannelKey, c => c.LastReadAtUtc, StringComparer.OrdinalIgnoreCase, ct);

        // Phase 1 (SQL-aggregated metadata): latest timestamp per channel with zero message bodies hydrated.
        var latestTimestamps = await db.Set<ResponderMessage>()
            .AsNoTracking()
            .Where(m => candidateKeys.Contains(m.ChannelKey))
            .GroupBy(m => m.ChannelKey)
            .Select(g => new { ChannelKey = g.Key, LatestAtUtc = g.Max(x => x.CreatedAtUtc) })
            .ToListAsync(ct);

        Dictionary<string, DateTime> latestByChannel = latestTimestamps.ToDictionary(
            x => x.ChannelKey,
            x => x.LatestAtUtc,
            StringComparer.OrdinalIgnoreCase);

        Dictionary<string, string> latestBodyByChannel = new(StringComparer.OrdinalIgnoreCase);
        Dictionary<string, int> unreadCountByChannel = new(StringComparer.OrdinalIgnoreCase);

        if (latestByChannel.Count > 0)
        {
            List<string> activeChannelKeys = latestByChannel.Keys.ToList();
            List<DateTime> latestTimestampValues = latestByChannel.Values.Distinct().ToList();

            // Phase 2 (Selective Hydration): fetch only the single latest message preview per active channel.
            var latestBodyCandidates = await db.Set<ResponderMessage>()
                .AsNoTracking()
                .Where(m => activeChannelKeys.Contains(m.ChannelKey) &&
                            latestTimestampValues.Contains(m.CreatedAtUtc))
                .OrderByDescending(m => m.CreatedAtUtc)
                .ThenByDescending(m => m.Id)
                .Select(m => new { m.ChannelKey, m.Body, m.CreatedAtUtc })
                .Take(Math.Max(activeChannelKeys.Count * 2, 50))
                .ToListAsync(ct);

            foreach (var candidate in latestBodyCandidates)
            {
                if (!latestBodyByChannel.ContainsKey(candidate.ChannelKey) &&
                    latestByChannel.TryGetValue(candidate.ChannelKey, out DateTime expectedLatest) &&
                    candidate.CreatedAtUtc == expectedLatest)
                {
                    latestBodyByChannel[candidate.ChannelKey] = candidate.Body;
                }
            }

            // Phase 3 (Bounded Unread Counts without loading message bodies):
            List<string> channelsWithoutCursor = activeChannelKeys
                .Where(key => !readCursors.ContainsKey(key))
                .ToList();

            if (channelsWithoutCursor.Count > 0)
            {
                var sqlUnreadCounts = await db.Set<ResponderMessage>()
                    .AsNoTracking()
                    .Where(m => channelsWithoutCursor.Contains(m.ChannelKey) && m.SenderId != caller.Id)
                    .GroupBy(m => m.ChannelKey)
                    .Select(g => new { ChannelKey = g.Key, Count = g.Count() })
                    .ToListAsync(ct);

                foreach (var entry in sqlUnreadCounts)
                    unreadCountByChannel[entry.ChannelKey] = entry.Count;
            }

            List<string> channelsWithCursor = activeChannelKeys
                .Where(key => readCursors.ContainsKey(key))
                .ToList();

            if (channelsWithCursor.Count > 0)
            {
                DateTime oldestCursorUtc = channelsWithCursor.Min(key => readCursors[key]);
                var recentUnreadTimestamps = await db.Set<ResponderMessage>()
                    .AsNoTracking()
                    .Where(m => channelsWithCursor.Contains(m.ChannelKey) &&
                                m.SenderId != caller.Id &&
                                m.CreatedAtUtc > oldestCursorUtc)
                    .OrderByDescending(m => m.CreatedAtUtc)
                    .Select(m => new { m.ChannelKey, m.CreatedAtUtc })
                    .Take(MaxUnreadWindowScan)
                    .ToListAsync(ct);

                foreach (var row in recentUnreadTimestamps)
                {
                    if (readCursors.TryGetValue(row.ChannelKey, out DateTime cursorUtc) &&
                        row.CreatedAtUtc > cursorUtc)
                    {
                        unreadCountByChannel[row.ChannelKey] =
                            unreadCountByChannel.TryGetValue(row.ChannelKey, out int current) ? current + 1 : 1;
                    }
                }
            }
        }

        List<MessageChannelSummaryDto> summaries = descriptors.Values
            .Select(desc =>
            {
                if (!latestByChannel.TryGetValue(desc.ChannelKey, out DateTime latestAtUtc))
                {
                    return new MessageChannelSummaryDto(
                        ChannelKey: desc.ChannelKey,
                        ChannelType: desc.ChannelType,
                        Title: desc.Title,
                        Subtitle: desc.Subtitle,
                        UnreadCount: 0,
                        LastMessagePreview: null,
                        LastMessageAtUtc: null,
                        ParticipantUserId: desc.ParticipantUserId,
                        IncidentId: desc.IncidentId);
                }

                int unreadCount = unreadCountByChannel.TryGetValue(desc.ChannelKey, out int count) ? count : 0;
                string? preview = latestBodyByChannel.TryGetValue(desc.ChannelKey, out string? latestBody)
                    ? BuildPreview(latestBody)
                    : null;

                return new MessageChannelSummaryDto(
                    ChannelKey: desc.ChannelKey,
                    ChannelType: desc.ChannelType,
                    Title: desc.Title,
                    Subtitle: desc.Subtitle,
                    UnreadCount: unreadCount,
                    LastMessagePreview: preview,
                    LastMessageAtUtc: latestAtUtc,
                    ParticipantUserId: desc.ParticipantUserId,
                    IncidentId: desc.IncidentId);
            })
            .OrderBy(s => descriptors[s.ChannelKey].SortGroup)
            .ThenByDescending(s => s.LastMessageAtUtc ?? DateTime.MinValue)
            .ThenBy(s => s.Title, StringComparer.OrdinalIgnoreCase)
            .ThenBy(s => s.Subtitle, StringComparer.OrdinalIgnoreCase)
            .ToList();

        return summaries;
    }

    public async Task<MessagePageResponseDto> GetMessagesAsync(
        Guid callerId,
        string channelKey,
        DateTime? beforeUtc = null,
        int limit = DefaultPageLimit,
        CancellationToken ct = default)
    {
        User caller = await LoadAuthorizedCallerAsync(callerId, ct);
        MessageChannelResolution resolution = await ResolveAuthorizedChannelAsync(caller, channelKey, ct);
        int safeLimit = Math.Clamp(limit <= 0 ? DefaultPageLimit : limit, MinPageLimit, MaxPageLimit);

        IQueryable<ResponderMessage> query = db.Set<ResponderMessage>()
            .AsNoTracking()
            .Where(m => m.ChannelKey == resolution.NormalizedChannelKey);

        if (beforeUtc.HasValue)
        {
            DateTime normalizedBeforeUtc = NormalizeToUtc(beforeUtc.Value);
            query = query.Where(m => m.CreatedAtUtc < normalizedBeforeUtc);
        }

        List<ResponderMessage> fetched = await query
            .OrderByDescending(m => m.CreatedAtUtc)
            .ThenByDescending(m => m.Id)
            .Take(safeLimit + 1)
            .ToListAsync(ct);

        bool hasMore = fetched.Count > safeLimit;
        List<ResponderMessage> pageRows = hasMore
            ? fetched.Take(safeLimit).ToList()
            : fetched;

        DateTime? nextBeforeUtc = hasMore && pageRows.Count > 0
            ? pageRows.Min(m => m.CreatedAtUtc)
            : null;

        pageRows.Reverse();
        List<ResponderMessageResponseDto> items = pageRows.Select(MapToDto).ToList();

        return new MessagePageResponseDto(
            ChannelKey: resolution.NormalizedChannelKey,
            Items: items,
            HasMore: hasMore,
            NextBeforeUtc: nextBeforeUtc);
    }

    public async Task<ResponderMessageResponseDto> SendMessageAsync(
        Guid callerId,
        SendResponderMessageRequest request,
        CancellationToken ct = default)
    {
        User caller = await LoadAuthorizedCallerAsync(callerId, ct);
        if (request is null)
            throw new ArgumentException("Message payload is required.");

        MessageChannelResolution resolution = await ResolveAuthorizedChannelAsync(caller, request.ChannelKey, ct);
        string sanitizedBody = SanitizeMessageBody(request.Body);

        if (sanitizedBody.Length == 0)
            throw new ArgumentException("Message body is required.");

        if (sanitizedBody.Length > MaxBodyLength)
            throw new ArgumentException($"Message body cannot exceed {MaxBodyLength} characters.");

        string? normalizedClientMessageId = NormalizeClientMessageId(request.ClientMessageId);
        if (normalizedClientMessageId is not null)
        {
            ResponderMessage? existing = await db.Set<ResponderMessage>()
                .AsNoTracking()
                .FirstOrDefaultAsync(
                    m => m.SenderId == caller.Id && m.ClientMessageId == normalizedClientMessageId,
                    ct);

            if (existing is not null)
                return MapToDto(existing);
        }

        Guid? safeReplyToId = null;
        if (request.ReplyToMessageId is { } replyId && replyId != Guid.Empty)
        {
            bool replyExistsInChannel = await db.Set<ResponderMessage>()
                .AsNoTracking()
                .AnyAsync(m => m.Id == replyId && m.ChannelKey == resolution.NormalizedChannelKey, ct);

            if (replyExistsInChannel)
                safeReplyToId = replyId;
        }

        List<Guid> validatedTaggedUserIds = [];
        if (request.TaggedUserIds is { Count: > 0 })
        {
            List<Guid> candidateTagIds = request.TaggedUserIds
                .Where(id => id != Guid.Empty)
                .Distinct()
                .Take(MaxTaggedUsers)
                .ToList();

            if (candidateTagIds.Count > 0)
            {
                validatedTaggedUserIds = await db.Users
                    .AsNoTracking()
                    .Where(u =>
                        candidateTagIds.Contains(u.Id) &&
                        u.Status == AccountStatus.Verified &&
                        (u.Role == UserRole.Responder || u.Role == UserRole.LDRRMO_Admin))
                    .Select(u => u.Id)
                    .ToListAsync(ct);
            }
        }

        string? taggedUserIdsJson = SerializeTaggedUserIds(validatedTaggedUserIds);
        DateTime nowUtc = DateTime.UtcNow;

        ResponderMessage message = new()
        {
            Id = Guid.NewGuid(),
            ChannelType = resolution.ChannelType,
            ChannelKey = resolution.NormalizedChannelKey,
            SenderId = caller.Id,
            SenderName = Truncate(ResolveDisplayName(caller), 120),
            SenderUnit = caller.Role == UserRole.LDRRMO_Admin
                ? "LDRRMO"
                : MessageChannelKeyHelper.NormalizeUnitCode(caller.Unit),
            RecipientUserId = resolution.RecipientUserId,
            IncidentId = resolution.IncidentId,
            Body = sanitizedBody,
            ReplyToMessageId = safeReplyToId,
            TaggedUserIdsJson = taggedUserIdsJson,
            CreatedAtUtc = nowUtc,
            ClientMessageId = normalizedClientMessageId
        };

        db.Set<ResponderMessage>().Add(message);
        await UpsertReadCursorCoreAsync(caller.Id, resolution.NormalizedChannelKey, nowUtc, ct);
        await db.SaveChangesAsync(ct);

        ResponderMessageResponseDto dto = MapToDto(message);
        if (realtimePublisher is not null)
            await realtimePublisher.PublishResponderMessageAsync(resolution.SignalRGroups, dto, ct);

        return dto;
    }

    public async Task MarkChannelReadAsync(Guid callerId, string channelKey, CancellationToken ct = default)
    {
        User caller = await LoadAuthorizedCallerAsync(callerId, ct);
        MessageChannelResolution resolution = await ResolveAuthorizedChannelAsync(caller, channelKey, ct);

        DateTime? latestMessageAtUtc = await db.Set<ResponderMessage>()
            .AsNoTracking()
            .Where(m => m.ChannelKey == resolution.NormalizedChannelKey)
            .MaxAsync(m => (DateTime?)m.CreatedAtUtc, ct);

        DateTime nowUtc = DateTime.UtcNow;
        DateTime cursorUtc = latestMessageAtUtc.HasValue && latestMessageAtUtc.Value > nowUtc
            ? latestMessageAtUtc.Value
            : nowUtc;

        await UpsertReadCursorCoreAsync(caller.Id, resolution.NormalizedChannelKey, cursorUtc, ct);
        await db.SaveChangesAsync(ct);
    }

    private async Task<User> LoadAuthorizedCallerAsync(Guid callerId, CancellationToken ct)
    {
        if (callerId == Guid.Empty)
            throw new UnauthorizedAccessException("FORBIDDEN_CIVILIAN_MESSAGING");

        User? caller = await db.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.Id == callerId, ct);

        if (caller is null)
            throw new UnauthorizedAccessException("Caller account not found or inactive.");

        if (!MessageChannelKeyHelper.IsResponderOrAdmin(caller))
            throw new UnauthorizedAccessException("FORBIDDEN_CIVILIAN_MESSAGING");

        if (caller.Status == AccountStatus.Suspended)
            throw new UnauthorizedAccessException("Account has been suspended by LDRRMO Administration.");

        if (caller.Status != AccountStatus.Verified)
            throw new UnauthorizedAccessException("Responder messaging is restricted to verified Responders and LDRRMO Administrators.");

        return caller;
    }

    private async Task<MessageChannelResolution> ResolveAuthorizedChannelAsync(
        User caller,
        string channelKey,
        CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(channelKey))
            throw new ArgumentException("Channel key is required.");

        IMessageChannelAccessStrategy? strategy = _strategies.FirstOrDefault(s => s.CanHandle(channelKey));
        if (strategy is null)
            throw new ArgumentException($"Unsupported messaging channel key '{channelKey}'.");

        MessageChannelResolution resolution = await strategy.ResolveAsync(caller, channelKey, db, ct);
        if (!resolution.IsAuthorized)
            throw new UnauthorizedAccessException(resolution.DenialReason ?? "Access denied to messaging channel.");

        return resolution;
    }

    private async Task<List<IncidentChannelProjection>> LoadRecentVisibleIncidentsAsync(User caller, CancellationToken ct)
    {
        if (caller.Role == UserRole.LDRRMO_Admin)
        {
            List<IncidentChannelProjection> adminCandidates = await db.Reports
                .AsNoTracking()
                .OrderByDescending(r => r.CreatedAt)
                .Take(60)
                .Select(r => new IncidentChannelProjection(r.Id, r.ReferenceCode, r.Title, r.Category, r.Status))
                .ToListAsync(ct);

            return adminCandidates
                .Where(r => !ReportRepository.IsWarningRecord(r.ReferenceCode))
                .Take(25)
                .ToList();
        }

        List<Report> visible = await _reportRepository.GetVisibleToResponderAsync(caller.Unit, ct);
        return visible
            .Take(25)
            .Select(r => new IncidentChannelProjection(r.Id, r.ReferenceCode, r.Title, r.Category, r.Status))
            .ToList();
    }

    private async Task UpsertReadCursorCoreAsync(Guid userId, string normalizedChannelKey, DateTime readAtUtc, CancellationToken ct)
    {
        ResponderMessageReadCursor? existing = await db.Set<ResponderMessageReadCursor>()
            .FirstOrDefaultAsync(c => c.UserId == userId && c.ChannelKey == normalizedChannelKey, ct);

        if (existing is null)
        {
            db.Set<ResponderMessageReadCursor>().Add(new ResponderMessageReadCursor
            {
                UserId = userId,
                ChannelKey = normalizedChannelKey,
                LastReadAtUtc = readAtUtc
            });
            return;
        }

        if (readAtUtc > existing.LastReadAtUtc)
            existing.LastReadAtUtc = readAtUtc;
    }

    private static void AddUnitChannelDescriptor(Dictionary<string, ChannelDescriptor> descriptors, string unitCode)
    {
        string key = MessageChannelKeyHelper.BuildUnitChannelKey(unitCode);
        (string title, string subtitle) = unitCode switch
        {
            "RHU" => ("RHU Medical Unit", "Rural Health Unit & EMS field coordination"),
            "FIRE" => ("BFP Fire Unit", "Bureau of Fire Protection tactical channel"),
            "PNP" => ("PNP Police Unit", "Philippine National Police patrol & security channel"),
            _ => ($"{unitCode} Unit Channel", $"{unitCode} operational coordination")
        };

        descriptors[key] = new ChannelDescriptor(
            ChannelKey: key,
            ChannelType: MessageChannelType.UnitChannel,
            Title: title,
            Subtitle: subtitle,
            ParticipantUserId: null,
            IncidentId: null,
            SortGroup: 1);
    }

    private static string ResolveDisplayName(User user) =>
        !string.IsNullOrWhiteSpace(user.EffectiveDisplayName)
            ? user.EffectiveDisplayName.Trim()
            : (!string.IsNullOrWhiteSpace(user.Email) ? user.Email.Trim() : "Responder");

    private static string ResolveProjectionDisplayName(ColleagueChannelProjection colleague) =>
        !string.IsNullOrWhiteSpace(colleague.DisplayName)
            ? colleague.DisplayName.Trim()
            : (!string.IsNullOrWhiteSpace(colleague.FullName)
                ? colleague.FullName.Trim()
                : (!string.IsNullOrWhiteSpace(colleague.Email) ? colleague.Email.Trim() : "Responder"));

    private static string ResolveResponderUnitLabel(ResponderUnitType unit) =>
        MessageChannelKeyHelper.NormalizeUnitCode(unit) is { Length: > 0 } code
            ? code
            : "Field";

    private static string FormatDirectChannelSubtitle(
        string unitLabel,
        ColleagueChannelProjection colleague,
        bool disambiguateWithEmail)
    {
        string badge = colleague.EmployeeOrResidentId?.Trim() ?? string.Empty;
        string email = colleague.Email?.Trim() ?? string.Empty;

        if (badge.Length > 0)
        {
            return disambiguateWithEmail && email.Length > 0 && !string.Equals(badge, email, StringComparison.OrdinalIgnoreCase)
                ? $"{unitLabel} · {badge} · {email}"
                : $"{unitLabel} · {badge}";
        }

        return email.Length > 0
            ? $"{unitLabel} · {email}"
            : unitLabel;
    }

    private static string SanitizeMessageBody(string? rawBody)
    {
        if (string.IsNullOrWhiteSpace(rawBody))
            return string.Empty;

        string stripped = InputSanitizer.Sanitize(rawBody);
        StringBuilder builder = new(stripped.Length);
        foreach (char ch in stripped)
        {
            if (!char.IsControl(ch) || ch is '\n' or '\r' or '\t')
                builder.Append(ch);
        }

        return builder.ToString().Trim();
    }

    private static string? NormalizeClientMessageId(string? rawClientMessageId)
    {
        if (string.IsNullOrWhiteSpace(rawClientMessageId))
            return null;

        string trimmed = rawClientMessageId.Trim();
        return trimmed.Length <= MaxClientMessageIdLength
            ? trimmed
            : trimmed[..MaxClientMessageIdLength];
    }

    private static string? SerializeTaggedUserIds(IReadOnlyList<Guid>? taggedUserIds)
    {
        if (taggedUserIds is null || taggedUserIds.Count == 0)
            return null;

        List<Guid> normalized = taggedUserIds
            .Where(id => id != Guid.Empty)
            .Distinct()
            .Take(MaxTaggedUsers)
            .ToList();

        if (normalized.Count == 0)
            return null;

        string json = JsonSerializer.Serialize(normalized);
        return json.Length <= MaxTaggedJsonLength ? json : null;
    }

    private static IReadOnlyList<Guid> DeserializeTaggedUserIds(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return [];

        try
        {
            return JsonSerializer.Deserialize<List<Guid>>(json) ?? [];
        }
        catch
        {
            return [];
        }
    }

    private static DateTime NormalizeToUtc(DateTime value) =>
        value.Kind switch
        {
            DateTimeKind.Utc => value,
            DateTimeKind.Local => value.ToUniversalTime(),
            _ => DateTime.SpecifyKind(value, DateTimeKind.Utc)
        };

    private static string BuildPreview(string body) =>
        body.Length <= MaxPreviewLength
            ? body
            : $"{body[..(MaxPreviewLength - 3)]}...";

    private static string Truncate(string value, int maxLength) =>
        value.Length <= maxLength ? value : value[..maxLength];

    private static ResponderMessageResponseDto MapToDto(ResponderMessage entity) =>
        new(
            Id: entity.Id,
            ChannelType: entity.ChannelType,
            ChannelKey: entity.ChannelKey,
            SenderId: entity.SenderId,
            SenderName: entity.SenderName,
            SenderUnit: entity.SenderUnit,
            RecipientUserId: entity.RecipientUserId,
            IncidentId: entity.IncidentId,
            Body: entity.Body,
            ReplyToMessageId: entity.ReplyToMessageId,
            TaggedUserIds: DeserializeTaggedUserIds(entity.TaggedUserIdsJson),
            CreatedAtUtc: entity.CreatedAtUtc,
            ClientMessageId: entity.ClientMessageId);

    private sealed record ChannelDescriptor(
        string ChannelKey,
        MessageChannelType ChannelType,
        string Title,
        string Subtitle,
        Guid? ParticipantUserId,
        Guid? IncidentId,
        int SortGroup);

    private sealed record ColleagueChannelProjection(
        Guid Id,
        UserRole Role,
        ResponderUnitType Unit,
        string DisplayName,
        string FullName,
        string Email,
        string EmployeeOrResidentId);

    private sealed record IncidentChannelProjection(
        Guid Id,
        string ReferenceCode,
        string Title,
        IncidentCategory Category,
        ReportStatus Status);
}
