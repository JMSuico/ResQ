using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Backend.Features.Api.Hubs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Messaging;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;

namespace Backend.Tests;

public class ResponderMessagingTests
{
    private static AppDbContext CreateInMemoryDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQMessagingTests_{Guid.NewGuid():N}")
            .Options);

    private static User BuildUser(Guid id, string email, string fullName, UserRole role, ResponderUnitType unit) =>
        new()
        {
            Id = id,
            Email = email,
            FullName = fullName,
            DisplayName = fullName,
            PasswordHash = "test-hash",
            PasswordSalt = "test-salt",
            Role = role,
            Unit = unit,
            Status = AccountStatus.Verified,
            FaceVerified = true
        };

    private static MessagingService CreateService(AppDbContext db, ITacticalRealtimePublisher? publisher = null) =>
        new(
            db,
            [
                new UnitChannelAccessStrategy(),
                new DirectMessageAccessStrategy(),
                new IncidentThreadAccessStrategy(),
                new CommandAllRespondersAccessStrategy()
            ],
            publisher);

    private static MessagesController CreateController(IMessagingService service, Guid userId, UserRole role, ResponderUnitType unit = ResponderUnitType.None)
    {
        DefaultHttpContext httpContext = new();
        httpContext.Items["UserId"] = userId;
        httpContext.Items["UserRole"] = role;
        httpContext.Items["UserUnit"] = unit;

        return new MessagesController(service)
        {
            ControllerContext = new ControllerContext { HttpContext = httpContext }
        };
    }

    private sealed class CapturingMessagePublisher : ITacticalRealtimePublisher
    {
        public List<(IReadOnlyList<string> Groups, object Payload)> PublishedMessages { get; } = [];

        public Task PublishReportUpdatedAsync(Backend.Features.Api.DTOs.ReportResponse report, CancellationToken ct = default) => Task.CompletedTask;
        public Task PublishBeaconMovedAsync(Backend.Features.Api.DTOs.TacticalBeaconMovedEvent beacon, ResponderVisibilityScope visibilityScope, Guid reporterId, CancellationToken ct = default) => Task.CompletedTask;
        public Task PublishDispatchOrderChangedAsync(Backend.Features.Api.DTOs.DispatchRequestResponse dispatch, CancellationToken ct = default) => Task.CompletedTask;
        public Task PublishAlertBroadcastAsync(Backend.Features.Api.DTOs.AlertResponse alert, CancellationToken ct = default) => Task.CompletedTask;
        public Task PublishDutyUnitStatusChangedAsync(Backend.Features.Api.DTOs.DutyUnitResponse unit, CancellationToken ct = default) => Task.CompletedTask;

        public Task PublishResponderMessageAsync(IReadOnlyList<string> targetGroups, object messagePayload, CancellationToken ct = default)
        {
            PublishedMessages.Add((targetGroups.ToList(), messagePayload));
            return Task.CompletedTask;
        }
    }

    private sealed class RecordingHubContext : IHubContext<TacticalHub>
    {
        public RecordingHubClients RecordingClients { get; } = new();
        public IHubClients Clients => RecordingClients;
        public IGroupManager Groups => throw new NotImplementedException();
    }

    private sealed class RecordingHubClients : IHubClients
    {
        public List<(IReadOnlyList<string> GroupNames, string Method, object?[] Args)> Calls { get; } = [];

        public IClientProxy All => new RecordingClientProxy([], Calls);
        public IClientProxy AllExcept(IReadOnlyList<string> excludedConnectionIds) => new RecordingClientProxy([], Calls);
        public IClientProxy Client(string connectionId) => new RecordingClientProxy([], Calls);
        public IClientProxy Clients(IReadOnlyList<string> connectionIds) => new RecordingClientProxy([], Calls);
        public IClientProxy Group(string groupName) => new RecordingClientProxy([groupName], Calls);
        public IClientProxy GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => new RecordingClientProxy([groupName], Calls);
        public IClientProxy Groups(IReadOnlyList<string> groupNames) => new RecordingClientProxy(groupNames.ToList(), Calls);
        public IClientProxy User(string userId) => new RecordingClientProxy([], Calls);
        public IClientProxy Users(IReadOnlyList<string> userIds) => new RecordingClientProxy([], Calls);
    }

    private sealed class RecordingClientProxy(
        IReadOnlyList<string> groupNames,
        List<(IReadOnlyList<string> GroupNames, string Method, object?[] Args)> calls) : IClientProxy
    {
        public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default)
        {
            calls.Add((groupNames, method, args));
            return Task.CompletedTask;
        }
    }

    [Fact]
    public async Task CivilianCaller_IsRejectedWithUnauthorizedAnd403_OnChannelsReadSendAndMarkRead()
    {
        await using var db = CreateInMemoryDb();
        Guid civilianId = Guid.NewGuid();
        db.Users.Add(BuildUser(civilianId, "civ.msg@resqtrack.gov.ph", "Juan Dela Cruz", UserRole.Civilian, ResponderUnitType.None));
        await db.SaveChangesAsync();

        var service = CreateService(db);

        var channelsEx = await Assert.ThrowsAsync<UnauthorizedAccessException>(() => service.GetChannelsAsync(civilianId));
        Assert.Equal("FORBIDDEN_CIVILIAN_MESSAGING", channelsEx.Message);

        var readEx = await Assert.ThrowsAsync<UnauthorizedAccessException>(() => service.GetMessagesAsync(civilianId, "command:all"));
        Assert.Equal("FORBIDDEN_CIVILIAN_MESSAGING", readEx.Message);

        var sendEx = await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            service.SendMessageAsync(civilianId, new SendResponderMessageRequest("command:all", "Hello responders")));
        Assert.Equal("FORBIDDEN_CIVILIAN_MESSAGING", sendEx.Message);

        var markReadEx = await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            service.MarkChannelReadAsync(civilianId, "command:all"));
        Assert.Equal("FORBIDDEN_CIVILIAN_MESSAGING", markReadEx.Message);

        var controller = CreateController(service, civilianId, UserRole.Civilian);

        var channelsRes = Assert.IsType<ObjectResult>(await controller.GetChannelsAsync(CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, channelsRes.StatusCode);

        var getRes = Assert.IsType<ObjectResult>(await controller.GetMessagesAsync("command:all"));
        Assert.Equal(StatusCodes.Status403Forbidden, getRes.StatusCode);

        var postRes = Assert.IsType<ObjectResult>(await controller.SendMessageAsync(
            new SendResponderMessageRequest("command:all", "Civilian attempt"),
            CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, postRes.StatusCode);

        var readRes = Assert.IsType<ObjectResult>(await controller.MarkChannelReadAsync(
            new MarkChannelReadRequest("command:all"),
            CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, readRes.StatusCode);
    }

    [Fact]
    public async Task UnitChannel_EnforcesCrossUnitIsolation_AndAllowsSameUnitAndAdmin()
    {
        await using var db = CreateInMemoryDb();
        Guid fireId = Guid.NewGuid();
        Guid rhuId = Guid.NewGuid();
        Guid adminId = Guid.NewGuid();

        db.Users.AddRange(
            BuildUser(fireId, "fire1@resqtrack.gov.ph", "FO1 Santos", UserRole.Responder, ResponderUnitType.FIRE),
            BuildUser(rhuId, "rhu1@resqtrack.gov.ph", "Dr. Reyes", UserRole.Responder, ResponderUnitType.RHU),
            BuildUser(adminId, "admin@resqtrack.gov.ph", "LDRRMO Officer", UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO));
        await db.SaveChangesAsync();

        var publisher = new CapturingMessagePublisher();
        var service = CreateService(db, publisher);

        var sent = await service.SendMessageAsync(fireId, new SendResponderMessageRequest("unit:FIRE", "Engine 1 rolling out to Brgy. Uno."));
        Assert.Equal("unit:FIRE", sent.ChannelKey);
        Assert.Equal(MessageChannelType.UnitChannel, sent.ChannelType);

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => service.GetMessagesAsync(rhuId, "unit:FIRE"));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            service.SendMessageAsync(rhuId, new SendResponderMessageRequest("unit:FIRE", "Unauthorized cross-unit note")));

        var adminPage = await service.GetMessagesAsync(adminId, "unit:FIRE");
        Assert.Single(adminPage.Items);
        Assert.Equal(sent.Id, adminPage.Items[0].Id);
    }

    [Fact]
    public async Task DirectMessage_EnforcesParticipantIsolation_AndCanonicalKeyNormalization()
    {
        await using var db = CreateInMemoryDb();
        Guid userA = Guid.NewGuid();
        Guid userB = Guid.NewGuid();
        Guid userC = Guid.NewGuid();
        Guid civilianId = Guid.NewGuid();

        db.Users.AddRange(
            BuildUser(userA, "fire.a@resqtrack.gov.ph", "FO2 Alpha", UserRole.Responder, ResponderUnitType.FIRE),
            BuildUser(userB, "rhu.b@resqtrack.gov.ph", "Nurse Bravo", UserRole.Responder, ResponderUnitType.RHU),
            BuildUser(userC, "pnp.c@resqtrack.gov.ph", "Patrol Charlie", UserRole.Responder, ResponderUnitType.PNP),
            BuildUser(civilianId, "civ.d@resqtrack.gov.ph", "Civilian Delta", UserRole.Civilian, ResponderUnitType.None));
        await db.SaveChangesAsync();

        var service = CreateService(db);
        string reversedKey = $"dm:{userB:D}:{userA:D}";
        string canonicalKey = MessageChannelKeyHelper.BuildDirectChannelKey(userA, userB);

        var sent = await service.SendMessageAsync(userA, new SendResponderMessageRequest(reversedKey, "Meet at Poblacion junction."));
        Assert.Equal(canonicalKey, sent.ChannelKey);
        Assert.Equal(userB, sent.RecipientUserId);

        var recipientPage = await service.GetMessagesAsync(userB, canonicalKey);
        Assert.Single(recipientPage.Items);
        Assert.Equal("Meet at Poblacion junction.", recipientPage.Items[0].Body);

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => service.GetMessagesAsync(userC, canonicalKey));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            service.SendMessageAsync(userC, new SendResponderMessageRequest(canonicalKey, "Third-party eavesdrop attempt")));

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            service.SendMessageAsync(userA, new SendResponderMessageRequest($"dm:{userA:D}:{civilianId:D}", "Cannot DM civilian")));
    }

    [Fact]
    public async Task SendMessageAsync_WithSameClientMessageId_IsIdempotentAndPublishesOnce()
    {
        await using var db = CreateInMemoryDb();
        Guid fireId = Guid.NewGuid();
        db.Users.Add(BuildUser(fireId, "fire.idem@resqtrack.gov.ph", "FO1 Idempotent", UserRole.Responder, ResponderUnitType.FIRE));
        await db.SaveChangesAsync();

        var publisher = new CapturingMessagePublisher();
        var service = CreateService(db, publisher);

        var req = new SendResponderMessageRequest(
            ChannelKey: "unit:FIRE",
            Body: "<b>Hydrant</b> pressure confirmed at <script>alert(1)</script>Sector 3.",
            ClientMessageId: "client-msg-retry-001");

        var first = await service.SendMessageAsync(fireId, req);
        var second = await service.SendMessageAsync(fireId, req);

        Assert.Equal(first.Id, second.Id);
        Assert.Equal("Hydrant pressure confirmed at Sector 3.", first.Body);
        Assert.Equal(1, await db.Set<ResponderMessage>().CountAsync());
        Assert.Single(publisher.PublishedMessages);
    }

    [Fact]
    public async Task UnreadCount_IncrementsOnIncomingMessage_AndResetsToZeroAfterMarkChannelRead()
    {
        await using var db = CreateInMemoryDb();
        Guid fireSenderId = Guid.NewGuid();
        Guid firePeerId = Guid.NewGuid();

        db.Users.AddRange(
            BuildUser(fireSenderId, "fire.sender@resqtrack.gov.ph", "FO1 Sender", UserRole.Responder, ResponderUnitType.FIRE),
            BuildUser(firePeerId, "fire.peer@resqtrack.gov.ph", "FO2 Peer", UserRole.Responder, ResponderUnitType.FIRE));
        await db.SaveChangesAsync();

        var service = CreateService(db);

        await service.SendMessageAsync(fireSenderId, new SendResponderMessageRequest("unit:FIRE", "First tactical update"));
        await service.SendMessageAsync(fireSenderId, new SendResponderMessageRequest("unit:FIRE", "Second tactical update"));

        var senderChannels = await service.GetChannelsAsync(fireSenderId);
        var senderFireChannel = Assert.Single(senderChannels, c => c.ChannelKey == "unit:FIRE");
        Assert.Equal(0, senderFireChannel.UnreadCount);

        var peerChannelsBeforeRead = await service.GetChannelsAsync(firePeerId);
        var peerFireChannelBefore = Assert.Single(peerChannelsBeforeRead, c => c.ChannelKey == "unit:FIRE");
        Assert.Equal(2, peerFireChannelBefore.UnreadCount);

        await service.MarkChannelReadAsync(firePeerId, "unit:FIRE");

        var peerChannelsAfterRead = await service.GetChannelsAsync(firePeerId);
        var peerFireChannelAfter = Assert.Single(peerChannelsAfterRead, c => c.ChannelKey == "unit:FIRE");
        Assert.Equal(0, peerFireChannelAfter.UnreadCount);
    }

    [Fact]
    public async Task SendMessageAsync_PublishesResponderMessageReceivedToExpectedUnitAndAdminGroups()
    {
        await using var db = CreateInMemoryDb();
        Guid fireId = Guid.NewGuid();
        db.Users.Add(BuildUser(fireId, "fire.sig@resqtrack.gov.ph", "FO1 SignalR", UserRole.Responder, ResponderUnitType.FIRE));
        await db.SaveChangesAsync();

        var hubContext = new RecordingHubContext();
        var realtimePublisher = new SignalRTacticalRealtimePublisher(
            hubContext,
            NullLogger<SignalRTacticalRealtimePublisher>.Instance);

        var service = CreateService(db, realtimePublisher);
        var sent = await service.SendMessageAsync(fireId, new SendResponderMessageRequest("unit:FIRE", "Requesting water tanker backup."));

        var call = Assert.Single(hubContext.RecordingClients.Calls);
        Assert.Equal("ResponderMessageReceived", call.Method);
        Assert.Contains("unit:FIRE", call.GroupNames);
        Assert.Contains("admin:command", call.GroupNames);
        Assert.Equal(2, call.GroupNames.Count);
        var payload = Assert.IsType<ResponderMessageResponseDto>(Assert.Single(call.Args));
        Assert.Equal(sent.Id, payload.Id);
    }

    [Fact]
    public async Task IncidentThread_EnforcesVisibilityScope_AcrossResponderAgencies()
    {
        await using var db = CreateInMemoryDb();
        Guid fireId = Guid.NewGuid();
        Guid rhuId = Guid.NewGuid();
        Guid adminId = Guid.NewGuid();
        Guid incidentId = Guid.NewGuid();

        db.Users.AddRange(
            BuildUser(fireId, "fire.inc@resqtrack.gov.ph", "FO1 Blaze", UserRole.Responder, ResponderUnitType.FIRE),
            BuildUser(rhuId, "rhu.inc@resqtrack.gov.ph", "Dr. Medic", UserRole.Responder, ResponderUnitType.RHU),
            BuildUser(adminId, "admin.inc@resqtrack.gov.ph", "LDRRMO Chief", UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO));

        db.Reports.Add(new Report
        {
            Id = incidentId,
            ReferenceCode = "RQ-2026-FIRE01",
            ReporterId = adminId,
            ReporterName = "LDRRMO Chief",
            ReporterRole = UserRole.LDRRMO_Admin,
            Title = "Warehouse structural fire at Brgy. Dos",
            Note = "Active smoke and flames",
            Category = IncidentCategory.StructuralFire,
            Severity = IncidentSeverity.Critical,
            Status = ReportStatus.Verified,
            VisibilityScope = ResponderVisibilityScope.FireOnly,
            Latitude = 8.5147,
            Longitude = 123.2842
        });
        await db.SaveChangesAsync();

        var publisher = new CapturingMessagePublisher();
        var service = CreateService(db, publisher);
        string channelKey = MessageChannelKeyHelper.BuildIncidentChannelKey(incidentId);

        var sent = await service.SendMessageAsync(fireId, new SendResponderMessageRequest(channelKey, "Entry team at north entrance."));
        Assert.Equal(incidentId, sent.IncidentId);
        Assert.Contains("unit:FIRE", publisher.PublishedMessages[0].Groups);
        Assert.Contains("admin:command", publisher.PublishedMessages[0].Groups);

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => service.GetMessagesAsync(rhuId, channelKey));

        var adminMessages = await service.GetMessagesAsync(adminId, channelKey);
        Assert.Single(adminMessages.Items);
    }

    [Fact]
    public async Task AdversarialEdgeCases_RegexMetacharactersUnicodeOversizedBodyAndBoundedUnreadCounts()
    {
        await using var db = CreateInMemoryDb();
        Guid fireId = Guid.NewGuid();
        Guid adminId = Guid.NewGuid();

        db.Users.AddRange(
            BuildUser(fireId, "fire.adv@resqtrack.gov.ph", "FO1 Adv", UserRole.Responder, ResponderUnitType.FIRE),
            BuildUser(adminId, "admin.adv@resqtrack.gov.ph", "Admin Adv", UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO));
        await db.SaveChangesAsync();

        var service = CreateService(db);

        // Oversized > 2000 chars rejected cleanly
        await Assert.ThrowsAsync<ArgumentException>(() =>
            service.SendMessageAsync(fireId, new SendResponderMessageRequest("command:all", new string('A', 2001))));

        // Regex metacharacters + Unicode preserved safely without crashing
        string adversarialBody = "[Sector-2] (route .*+\\b %_ ) Brgy. Población Niño — clear";
        var sent = await service.SendMessageAsync(fireId, new SendResponderMessageRequest("command:all", adversarialBody));
        Assert.Equal(adversarialBody, sent.Body);

        // Admin has no cursor on command:all -> unread == 1 (SQL-aggregated path)
        var beforeRead = await service.GetChannelsAsync(adminId);
        var commandBefore = beforeRead.Single(c => c.ChannelKey == "command:all");
        Assert.Equal(1, commandBefore.UnreadCount);
        Assert.Equal(adversarialBody, commandBefore.LastMessagePreview);

        // Mark read -> cursor exists now -> unread == 0
        await service.MarkChannelReadAsync(adminId, "command:all");
        var afterRead = await service.GetChannelsAsync(adminId);
        Assert.Equal(0, afterRead.Single(c => c.ChannelKey == "command:all").UnreadCount);

        // Second message after cursor -> bounded cursor-window path increments unread to 1
        await service.SendMessageAsync(fireId, new SendResponderMessageRequest("command:all", "Follow-up after cursor."));
        var afterSecond = await service.GetChannelsAsync(adminId);
        var commandAfterSecond = afterSecond.Single(c => c.ChannelKey == "command:all");
        Assert.Equal(1, commandAfterSecond.UnreadCount);
        Assert.Equal("Follow-up after cursor.", commandAfterSecond.LastMessagePreview);
    }

    [Fact]
    public async Task GetMessagesAsync_NormalizesUnspecifiedAndLocalBeforeCursorsToUtc()
    {
        await using var db = CreateInMemoryDb();
        Guid fireId = Guid.NewGuid();
        db.Users.Add(BuildUser(fireId, "fire.cursor@resqtrack.gov.ph", "FO1 Cursor", UserRole.Responder, ResponderUnitType.FIRE));
        await db.SaveChangesAsync();

        var service = CreateService(db);
        var sent = await service.SendMessageAsync(fireId, new SendResponderMessageRequest("command:all", "Cursor check message"));

        var unspecifiedCursor = DateTime.SpecifyKind(sent.CreatedAtUtc.AddMinutes(5), DateTimeKind.Unspecified);
        var unspecifiedPage = await service.GetMessagesAsync(fireId, "command:all", unspecifiedCursor, 50);
        Assert.Single(unspecifiedPage.Items);

        var localCursor = sent.CreatedAtUtc.ToLocalTime().AddMinutes(5);
        var localPage = await service.GetMessagesAsync(fireId, "command:all", localCursor, 50);
        Assert.Single(localPage.Items);
    }

    [Fact]
    public async Task SendMessageAsync_StripsCivilianUnverifiedAndUnknownTaggedUserIds()
    {
        await using var db = CreateInMemoryDb();
        Guid senderId = Guid.NewGuid();
        Guid validPeerId = Guid.NewGuid();
        Guid civilianId = Guid.NewGuid();
        Guid pendingResponderId = Guid.NewGuid();
        Guid unknownId = Guid.NewGuid();

        var pendingUser = BuildUser(pendingResponderId, "pending.fire@resqtrack.gov.ph", "Pending Fire", UserRole.Responder, ResponderUnitType.FIRE);
        pendingUser.Status = AccountStatus.Pending;

        db.Users.AddRange(
            BuildUser(senderId, "fire.tag@resqtrack.gov.ph", "FO1 Tagger", UserRole.Responder, ResponderUnitType.FIRE),
            BuildUser(validPeerId, "rhu.tag@resqtrack.gov.ph", "Medic Peer", UserRole.Responder, ResponderUnitType.RHU),
            BuildUser(civilianId, "civ.tag@resqtrack.gov.ph", "Civilian Bystander", UserRole.Civilian, ResponderUnitType.None),
            pendingUser);
        await db.SaveChangesAsync();

        var service = CreateService(db);
        var sent = await service.SendMessageAsync(senderId, new SendResponderMessageRequest(
            ChannelKey: "command:all",
            Body: "Requesting medical stand-by.",
            TaggedUserIds: [validPeerId, civilianId, pendingResponderId, unknownId]));

        Assert.Single(sent.TaggedUserIds);
        Assert.Equal(validPeerId, sent.TaggedUserIds[0]);
    }

    [Fact]
    public async Task VerifiedOnlyEnforcement_ExcludesAndRejectsPendingAndSuspendedAccounts()
    {
        await using var db = CreateInMemoryDb();
        Guid verifiedId = Guid.NewGuid();
        Guid pendingId = Guid.NewGuid();
        Guid suspendedId = Guid.NewGuid();

        var pendingUser = BuildUser(pendingId, "pending.pnp@resqtrack.gov.ph", "Pending PNP", UserRole.Responder, ResponderUnitType.PNP);
        pendingUser.Status = AccountStatus.Pending;
        var suspendedUser = BuildUser(suspendedId, "suspended.fire@resqtrack.gov.ph", "Suspended Fire", UserRole.Responder, ResponderUnitType.FIRE);
        suspendedUser.Status = AccountStatus.Suspended;

        db.Users.AddRange(
            BuildUser(verifiedId, "verified.rhu@resqtrack.gov.ph", "Verified RHU", UserRole.Responder, ResponderUnitType.RHU),
            pendingUser,
            suspendedUser);
        await db.SaveChangesAsync();

        var service = CreateService(db);

        var verifiedChannels = await service.GetChannelsAsync(verifiedId);
        Assert.DoesNotContain(verifiedChannels, c => c.ParticipantUserId == pendingId || c.ParticipantUserId == suspendedId);

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => service.GetChannelsAsync(pendingId));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => service.GetChannelsAsync(suspendedId));

        string dmToPending = MessageChannelKeyHelper.BuildDirectChannelKey(verifiedId, pendingId);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            service.SendMessageAsync(verifiedId, new SendResponderMessageRequest(dmToPending, "Should fail")));
    }
}
