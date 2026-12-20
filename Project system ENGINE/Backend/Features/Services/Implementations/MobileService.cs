// [Layer: Backend/Services/Implementations]
// Responsibility: Implements lean mobile BFF bootstrap payload aggregation and push-device token lifecycle via repositories.
// Universal lambda expressions (=>). Zero emojis. Zero direct AppDbContext injection.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class MobileService(
    IMobileReadRepository mobileReadRepo,
    IResponderOpsService responderOpsService,
    IAuthService authService) : IMobileService
{
    public async Task<MobileBootstrapResponse?> GetBootstrapAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        CancellationToken ct = default)
    {
        if (role == UserRole.LDRRMO_Admin)
            throw new UnauthorizedAccessException("Admin accounts must sign in on the LDRRMO Web Command Portal.");

        SessionResponse? session = await authService.GetSessionDetailsAsync(userId, ct);
        if (session is null)
            return null;

        ResponderUnitType effectiveUnit = unit != ResponderUnitType.None ? unit : session.Unit;

        int unreadAlertCount = await mobileReadRepo.GetUnreadAlertCountAsync(userId, role, effectiveUnit, ct);
        Dictionary<string, string> settings = await mobileReadRepo.GetAllowlistedMobileSettingsAsync(ct);

        DutyUnitResponse? activeDutyUnit = null;
        if (role == UserRole.Responder && effectiveUnit != ResponderUnitType.None)
        {
            List<DutyUnitResponse> roster = await responderOpsService.GetRosterAsync(effectiveUnit, ct);
            activeDutyUnit = roster.FirstOrDefault(u => u.Agency == effectiveUnit);
        }

        List<MobileIncidentSummaryDto> activeReports =
            await mobileReadRepo.GetMobileIncidentsAsync(userId, role, effectiveUnit, 50, ct);

        List<MobileDispatchSummaryDto> activeDispatchRequests =
            role == UserRole.Responder && effectiveUnit != ResponderUnitType.None
                ? await mobileReadRepo.GetActiveDispatchesForUnitAsync(effectiveUnit, activeDutyUnit?.Id, 50, ct)
                : [];

        return new MobileBootstrapResponse(
            Session: ProjectMobileSession(session),
            UnreadAlertCount: unreadAlertCount,
            ActiveDutyUnit: activeDutyUnit,
            ActiveReports: activeReports,
            ActiveDispatchRequests: activeDispatchRequests,
            Settings: settings,
            ServerTimestampUtc: DateTime.UtcNow);
    }

    public async Task<RegisterMobileDeviceResponse> RegisterDeviceAsync(
        Guid userId,
        RegisterMobileDeviceRequest request,
        CancellationToken ct = default)
    {
        string pushToken = Truncate(request.Token?.Trim() ?? string.Empty, 512);
        if (string.IsNullOrWhiteSpace(pushToken))
            throw new ArgumentException("Push token is required.", nameof(request));

        string platform = string.IsNullOrWhiteSpace(request.Platform)
            ? "android"
            : Truncate(request.Platform.Trim().ToLowerInvariant(), 16);
        string appVersion = string.IsNullOrWhiteSpace(request.AppVersion)
            ? "1.0.0"
            : Truncate(request.AppVersion.Trim(), 32);

        UserDeviceToken saved = await mobileReadRepo.UpsertDeviceTokenAsync(userId, pushToken, platform, appVersion, ct);
        return new RegisterMobileDeviceResponse(true, saved.Platform, saved.RegisteredAtUtc);
    }

    public Task<bool> DeactivateDeviceAsync(
        Guid userId,
        string pushToken,
        CancellationToken ct = default) =>
        string.IsNullOrWhiteSpace(pushToken)
            ? Task.FromResult(false)
            : mobileReadRepo.DeactivateDeviceTokenAsync(userId, pushToken.Trim(), ct);

    private static MobileSessionDto ProjectMobileSession(SessionResponse session) =>
        new(
            UserId: session.UserId,
            FullName: session.FullName,
            Email: session.Email,
            EmployeeOrResidentId: session.EmployeeOrResidentId,
            Role: session.Role,
            Unit: session.Unit,
            Status: session.Status,
            FaceVerified: session.FaceVerified,
            DepartmentOrBarangay: session.DepartmentOrBarangay,
            RankOrTitle: session.RankOrTitle,
            DisplayName: session.DisplayName,
            IdentityVerificationStatus: session.IdentityVerificationStatus,
            FacialVerificationStatus: session.FacialVerificationStatus,
            ValidationVerdict: session.ValidationVerdict);

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;
}
