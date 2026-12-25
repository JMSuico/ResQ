// [Layer: Backend/Services/Interfaces]
// Responsibility: Publishes real-time tactical events to connected SignalR mobile and web clients.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;

namespace Backend.Features.Services.Interfaces;

public interface ITacticalRealtimePublisher
{
    Task PublishReportUpdatedAsync(ReportResponse report, CancellationToken ct = default);
    Task PublishBeaconMovedAsync(TacticalBeaconMovedEvent beacon, ResponderVisibilityScope visibilityScope, Guid reporterId, CancellationToken ct = default);
    Task PublishDispatchOrderChangedAsync(DispatchRequestResponse dispatch, CancellationToken ct = default);
    Task PublishAlertBroadcastAsync(AlertResponse alert, CancellationToken ct = default);
    Task PublishDutyUnitStatusChangedAsync(DutyUnitResponse unit, CancellationToken ct = default);
    Task PublishResponderMessageAsync(IReadOnlyList<string> targetGroups, object messagePayload, CancellationToken ct = default) =>
        Task.CompletedTask;
}
