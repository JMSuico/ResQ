// [Layer: Backend/Services/Interfaces]
// Responsibility: Defines mobile BFF bootstrap aggregation and push-device token lifecycle contracts.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;

namespace Backend.Features.Services.Interfaces;

public interface IMobileService
{
    Task<MobileBootstrapResponse?> GetBootstrapAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        CancellationToken ct = default);

    Task<RegisterMobileDeviceResponse> RegisterDeviceAsync(
        Guid userId,
        RegisterMobileDeviceRequest request,
        CancellationToken ct = default);

    Task<bool> DeactivateDeviceAsync(
        Guid userId,
        string pushToken,
        CancellationToken ct = default);
}
