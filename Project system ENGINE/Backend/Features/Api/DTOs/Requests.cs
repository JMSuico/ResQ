// [Layer: Backend/Api/DTOs]
// Responsibility: Encapsulates incoming HTTP request contracts for authentication, reporting, and triage.
// DO NOT expose internal entity state directly through request parameters.

using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;
using Backend.Features.Data.Enums;
using Backend.Features.Helpers.Infrastructure;

namespace Backend.Features.Api.DTOs;

public record RegisterRequest(
    [Required, EmailAddress] string Email,
    [Required, MinLength(12)] string Password,
    [Required] string FullName,
    string? PhoneNumber = null,
    string? EmployeeOrResidentId = null,
    string? ValidIdType = null,
    UserRole Role = UserRole.Civilian,
    ResponderUnitType Unit = ResponderUnitType.None,
    string? DepartmentOrBarangay = null,
    string? RankOrTitle = null,
    string? IdCaptureDataUrl = null,
    string? IdBackCaptureDataUrl = null,
    string? FaceCaptureDataUrl = null,
    string? Sex = null,
    int? Age = null,
    string? GovernmentIdType = null,
    string? GovernmentIdNumber = null,
    string? FirstName = null,
    string? MiddleName = null,
    string? Surname = null,
    string? Suffix = null,
    [property: JsonConverter(typeof(FlexibleNullableDateTimeJsonConverter))] DateTime? DateOfBirth = null,
    string? Province = null,
    string? CityOrMunicipality = null,
    string? Barangay = null,
    string? StreetOrPurok = null,
    string? Weight = null,
    string? Height = null,
    string? ConsentNoticeVersion = null,
    float[]? BiometricDescriptorVector = null,
    double? OcrConfidenceScore = null,
    string? DocumentVersion = null,
    string? IssuingAgency = null,
    string? DetectedSide = null,
    string? DocumentCheckStatus = null,
    string? OfficialVerificationStatus = null,
    string? FieldProvenanceJson = null,
    string? DisplayName = null,
    string? ConfirmPassword = null,
    bool? ConsentAccepted = null,
    int? MinImageDimension = null,
    string? GeometricSignatureJson = null,
    string? PoseFramesJson = null,
    string? IdVerificationToken = null,
    string? FacialVerificationToken = null
)
{
    public string? GeometricSignatureJson { get; set; } = GeometricSignatureJson;
    public string? PoseFramesJson { get; set; } = PoseFramesJson;
}

public record LoginRequest(
    [Required, EmailAddress] string Email,
    [Required] string Password,
    string? SelectedTabRole = null, // Presentation only, actual role determined by user account
    string? PortalOrigin = null // "Admin" (Port 1996) or "ResponderCivilian" (Port 1997/1998)
);

public record BiometricLoginRequest(
    string? Email = "",
    float[]? LiveDescriptorVector = null,
    string? PortalOrigin = null,
    string? LiveGeometricSignatureJson = null,
    string? LiveDescriptorVectorJson = null,
    double LivenessScore = 0.98,
    string? LiveCaptureBase64 = null,
    string[]? LiveCaptureFramesBase64 = null
)
{
    public string Email { get; set; } = Email ?? string.Empty;
    public float[] LiveDescriptorVector { get; set; } = LiveDescriptorVector ?? [];
    public string? PortalOrigin { get; set; } = PortalOrigin;
    public string? LiveGeometricSignatureJson { get; set; } = LiveGeometricSignatureJson;
    public string? LiveDescriptorVectorJson { get; set; } = LiveDescriptorVectorJson;
    public double LivenessScore { get; set; } = LivenessScore;
    public string? LiveCaptureBase64 { get; set; } = LiveCaptureBase64;
    public string[]? LiveCaptureFramesBase64 { get; set; } = LiveCaptureFramesBase64;
}

public record CreateReportRequest(
    [Required] string Title,
    string? Note,
    IncidentCategory Category,
    IncidentSeverity Severity,
    double Latitude,
    double Longitude,
    double? GpsAccuracyMeters,
    bool? IsHardwareGeolocated,
    bool? IsBlurry,
    bool? RequiresManualVerification,
    string? LocationLabel,
    string? ImageDataUrl,
    string? ReporterContactNumber = null,
    string? RoboflowPrediction = null,
    double? RoboflowConfidence = null,
    bool? RoboflowNeedsReview = null,
    string? ClaudeModelUsed = null,
    string? ClaudeIncidentCategory = null,
    string? ClaudeSituationSummary = null,
    string? ClaudeVisibleHazards = null,
    string? ClaudeUncertaintyNotes = null,
    string? PointerIconType = null,
    List<Guid>? TaggedColleagueIds = null,
    string? RoboflowModelId = null,
    string? CaptureSource = null,
    List<string>? RequestedResponderAgencies = null,
    List<Guid>? RequestedResponderUnitIds = null,
    bool? AutoSelectRespondersWithAi = null,
    ResponderVisibilityScope? VisibilityScope = null,
    Guid? ClientRequestId = null
);

public record SubmitClosureEvidenceRequest(
    [Required] string ImageDataUrl,
    string? Notes = null,
    string? RequestedOutcome = null,
    List<Guid>? TaggedColleagueIds = null,
    bool TriggerAiAutoApprove = true
);

public record ApproveClosureRequest(
    bool UseAi = false,
    ReportStatus TargetStatus = ReportStatus.Resolved,
    string? AdminNote = null
);

public record AnalyzeIncidentImageRequest(
    string ImageDataUrl,
    string? TitleHint = null,
    string? NoteHint = null,
    string? CategoryHint = null,
    string? CaptureSource = null,
    bool? IsBlurry = null,
    double? Latitude = null,
    double? Longitude = null,
    double? GpsAccuracyMeters = null,
    string? PlusCode = null,
    string? LocationLabel = null,
    string? CameraFovMode = null,
    string? SubmittedIpAddress = null
);

public record CivilianNonIncidentWarningRequest(
    Guid? ReportId = null,
    string? Reason = null,
    string? ImageSummary = null
);

public record DistressBeaconRequest(
    double Latitude,
    double Longitude,
    double? GpsAccuracyMeters = null,
    long? Timestamp = null,
    string? LocationLabel = null
);

public record AllocateReportRequest(
    Guid? UnitId = null,
    Guid? ResponderId = null,
    List<Guid>? UnitIds = null,
    bool Append = false,
    Dictionary<Guid, int>? UnitResponderCounts = null,
    int? RequestedResponderCount = null
)
{
    public Guid? ResolveUnitId() => UnitId ?? ResponderId;
}

public record ModifyDeployRequest(
    List<Guid>? KeepUnitIds = null,
    List<Guid>? AddUnitIds = null,
    List<Guid>? CancelUnitIds = null,
    string? Reason = null,
    Dictionary<Guid, int>? UnitResponderCounts = null
);

public record UpdateReportRequest(
    [Required] string Title,
    string? Note = null,
    IncidentCategory? Category = null,
    IncidentSeverity? Severity = null,
    string? LocationLabel = null,
    string? ReporterContactNumber = null,
    string? EditReason = null
);

public record VerifyReportRequest(
    ReportStatus Status,
    string? AdminNote = null,
    IncidentSeverity? Severity = null
);

public record UpdateInvestigationStatusRequest(
    InvestigationStatus InvestigationStatus,
    string? AdminNote = null
);

public record UpdateSeverityRequest(
    IncidentSeverity Severity
);

public record CreateAlertBroadcastRequest(
    [Required] string Title,
    [Required] string Message,
    string? Severity = null,
    string? ExternalLink = null,
    bool? HasImage = false,
    bool? HasVideo = false,
    string? ImageDataUrl = null
);

public record UpdateProfileRequest(
    string? FirstName = null,
    string? MiddleName = null,
    string? Surname = null,
    string? Suffix = null,
    string? FullName = null,
    string? PhoneNumber = null,
    string? Province = null,
    string? CityOrMunicipality = null,
    string? Barangay = null,
    string? StreetOrPurok = null,
    string? EmergencyContactName = null,
    string? EmergencyContactPhone = null,
    string? EmergencyContactRelationship = null,
    string? BloodType = null,
    string? Sex = null,
    DateTime? DateOfBirth = null,
    string? DepartmentOrBarangay = null,
    string? RankOrTitle = null,
    string? EmployeeOrResidentId = null,
    string? GovernmentIdType = null,
    string? GovernmentIdNumber = null,
    string? DisplayName = null,
    string? Allergies = null,
    string? MedicalConditions = null,
    bool? IsOrganDonor = null,
    string? SecondaryContactName = null,
    string? SecondaryContactPhone = null,
    string? AvatarDataUrl = null,
    bool? ClearAvatar = null
);

public record CreateReportEvidenceRequest(
    string? ImageDataUrl = null,
    string? DataUrl = null,
    string? Caption = null,
    string? MediaType = "image"
);

public record SubmitReportFeedbackRequest(
    [Range(1, 5)] int Rating,
    string? Comment = null
);

public record UpdateUserStatusRequest(
    AccountStatus Status
);

public record UpdateUnitStatusRequest(
    DutyStatus Status
);

public record UpdateSettingRequest(
    [Required] string Value
);
