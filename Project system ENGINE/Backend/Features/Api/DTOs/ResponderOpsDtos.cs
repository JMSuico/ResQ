// [Layer: Backend/Api/DTOs]
// Responsibility: Encapsulates incoming requests and responses for responder operational telemetry, roster, and blotter.
// DO NOT expose raw internal database entities across these contracts.

using System.ComponentModel.DataAnnotations;
using Backend.Features.Data.Enums;

namespace Backend.Features.Api.DTOs;

public record UpdateDutyStatusRequest(
    [Required] DutyStatus Status,
    Guid? UnitId = null,
    string? UnitCode = null
);

public record CreateBlotterRequest(
    Guid? ReportId,
    [Required(ErrorMessage = "Incident classification is required."), MaxLength(150)] string IncidentClassification,
    [Required(ErrorMessage = "Complainant name is required."), MaxLength(120)] string ComplainantName,
    [MaxLength(50)] string? ComplainantContact,
    [MaxLength(250)] string? ComplainantAddress,
    [MaxLength(120)] string? SuspectName,
    [MaxLength(500)] string? SuspectDescription,
    [MaxLength(250)] string? Witnesses,
    [Required(ErrorMessage = "Narrative statement is required."), MaxLength(4000)] string NarrativeStatement,
    [Required(ErrorMessage = "Incident location is required."), MaxLength(250)] string IncidentLocation,
    DateTime? IncidentDateTime,
    [MaxLength(120)] string? InvestigatingOfficerName,
    [MaxLength(50)] string? InvestigatingOfficerBadge,
    [MaxLength(100)] string? Station,
    bool IsSuspectEscaping = false
);

public record BlotterResponse(
    Guid Id,
    string BlotterNumber,
    Guid? ReportId,
    string IncidentClassification,
    string ComplainantName,
    string? ComplainantContact,
    string? ComplainantAddress,
    string? SuspectName,
    string? SuspectDescription,
    string? Witnesses,
    string NarrativeStatement,
    string IncidentLocation,
    DateTime IncidentDateTime,
    string InvestigatingOfficerName,
    string InvestigatingOfficerBadge,
    string Station,
    string CryptographicSeal,
    DateTime CreatedAt,
    bool IsSuspectEscaping = false
);

public record HydrantResponse(
    Guid Id,
    string FixtureCode,
    string Title,
    string Description,
    double Latitude,
    double Longitude,
    int FlowRateGpm,
    string FlowClass,
    bool IsActive
);
