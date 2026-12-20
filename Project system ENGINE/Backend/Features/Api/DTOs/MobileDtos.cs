// [Layer: Backend/Api/DTOs]
// Responsibility: Encapsulates lean mobile app BFF bootstrap, session, incident, dispatch, and push-device contracts.
// Zero emojis.

using System.ComponentModel.DataAnnotations;
using Backend.Features.Data.Enums;

namespace Backend.Features.Api.DTOs;

public record RegisterMobileDeviceRequest(
    [Required, MaxLength(512)] string Token,
    [MaxLength(16)] string Platform = "android",
    [MaxLength(32)] string AppVersion = "1.0.0"
);

public record RegisterMobileDeviceResponse(
    bool Registered,
    string Platform,
    DateTime RegisteredAtUtc
);

public record MobileSessionDto(
    Guid UserId,
    string FullName,
    string Email,
    string EmployeeOrResidentId,
    UserRole Role,
    ResponderUnitType Unit,
    AccountStatus Status,
    bool FaceVerified,
    string? DepartmentOrBarangay,
    string? RankOrTitle,
    string DisplayName = "",
    string IdentityVerificationStatus = "PendingReview",
    string FacialVerificationStatus = "PendingReview",
    string ValidationVerdict = "SUCCESS_LOGIN"
);

public record MobileIncidentSummaryDto(
    Guid Id,
    string ReferenceCode,
    Guid ReporterId,
    string ReporterName,
    string Title,
    string Note,
    IncidentCategory Category,
    IncidentSeverity Severity,
    ReportStatus Status,
    double Latitude,
    double Longitude,
    double? CurrentLatitude,
    double? CurrentLongitude,
    DateTime? LastBeaconAt,
    int BeaconCount,
    string LocationLabel,
    string? ImageUrl,
    string? AllocatedUnitCode,
    DateTime CreatedAt
);

public record MobileDispatchSummaryDto(
    Guid Id,
    string RequestCode,
    string Direction,
    string TargetUnit,
    string OriginUnit,
    string Title,
    string Description,
    string Severity,
    string Status,
    string LocationLabel,
    double Latitude,
    double Longitude,
    string RequestedByName,
    string? RespondedByName,
    Guid? IncidentId,
    string? Category,
    Guid? AllocatedUnitId,
    DateTime CreatedAtUtc,
    DateTime UpdatedAtUtc
);

public record MobileBootstrapResponse(
    MobileSessionDto Session,
    int UnreadAlertCount,
    DutyUnitResponse? ActiveDutyUnit,
    List<MobileIncidentSummaryDto> ActiveReports,
    List<MobileDispatchSummaryDto> ActiveDispatchRequests,
    Dictionary<string, string> Settings,
    DateTime ServerTimestampUtc
);

public record TacticalBeaconMovedEvent(
    Guid ReportId,
    double Latitude,
    double Longitude,
    string LocationLabel,
    DateTime LastBeaconAtUtc,
    int BeaconCount
);
