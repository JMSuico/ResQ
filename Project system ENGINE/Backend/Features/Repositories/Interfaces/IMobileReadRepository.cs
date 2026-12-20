// [Layer: Backend/Repositories/Interfaces]
// Responsibility: Defines lean SQL-projected read queries and device-token persistence for the Mobile BFF.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;

namespace Backend.Features.Repositories.Interfaces;

public interface IMobileReadRepository
{
    Task<int> GetUnreadAlertCountAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        CancellationToken ct = default);

    Task<List<MobileIncidentSummaryDto>> GetMobileIncidentsAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        int limit = 50,
        CancellationToken ct = default);

    Task<List<MobileDispatchSummaryDto>> GetActiveDispatchesForUnitAsync(
        ResponderUnitType unit,
        Guid? activeDutyUnitId,
        int limit = 50,
        CancellationToken ct = default);

    Task<Dictionary<string, string>> GetAllowlistedMobileSettingsAsync(
        CancellationToken ct = default);

    Task<UserDeviceToken> UpsertDeviceTokenAsync(
        Guid userId,
        string pushToken,
        string platform,
        string appVersion,
        CancellationToken ct = default);

    Task<bool> DeactivateDeviceTokenAsync(
        Guid userId,
        string pushToken,
        CancellationToken ct = default);
}
