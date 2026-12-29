// [Layer: Backend/Services/Interfaces]
// Responsibility: Defines inter-agency dispatch request persistence and status transition contracts.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;

namespace Backend.Features.Services.Interfaces;

public interface IDispatchRequestService
{
    Task<List<DispatchRequestResponse>> GetAllAsync(CancellationToken ct = default);
    async Task<List<DispatchRequestResponse>> GetVisibleForCallerAsync(
        UserRole callerRole,
        string? callerUnit,
        CancellationToken ct = default) =>
        await GetAllAsync(ct);
    async Task<DispatchRequestResponse?> GetByIdOrCodeAsync(string idOrCode, CancellationToken ct = default)
    {
        string trimmed = (idOrCode ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(trimmed))
            return null;

        List<DispatchRequestResponse> all = await GetAllAsync(ct);
        return all.FirstOrDefault(d =>
            d.Id.ToString().Equals(trimmed, StringComparison.OrdinalIgnoreCase) ||
            d.RequestCode.Equals(trimmed, StringComparison.OrdinalIgnoreCase));
    }
    Task<DispatchRequestResponse> CreateAsync(CreateDispatchRequest request, Guid? actorUserId, string? actorName, string? ipAddress, CancellationToken ct = default);
    Task<(bool Success, string? Error, bool NotFound, DispatchRequestResponse? Record)> UpdateStatusAsync(string idOrCode, UpdateDispatchStatusRequest request, Guid? actorUserId, string? actorName, CancellationToken ct = default);
}
