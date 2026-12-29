// [Layer: Backend/Services/Interfaces]
// Responsibility: Defines incident triage, unit allocation, verification, and severity escalation service contracts.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;

namespace Backend.Features.Services.Interfaces;

public interface ITriageService
{
    Task<List<IncidentFixtureResponse>> GetActiveFixturesAsync(CancellationToken ct = default);
    Task<(bool Success, string? Error)> VerifyReportAsync(Guid reportId, Guid adminId, VerifyReportRequest request, CancellationToken ct = default);
    Task<(bool Success, string? Error)> AllocateUnitAsync(Guid reportId, Guid adminId, Guid unitId, CancellationToken ct = default);
    Task<(bool Success, string? Error)> AllocateUnitWithHeadcountAsync(Guid reportId, Guid adminId, Guid unitId, int? requestedResponderCount, CancellationToken ct = default) =>
        AllocateUnitAsync(reportId, adminId, unitId, ct);
    Task<(bool Success, string? Error)> AllocateUnitsAsync(Guid reportId, Guid adminId, IReadOnlyList<Guid> unitIds, bool append = true, CancellationToken ct = default);
    Task<(bool Success, string? Error)> AllocateUnitsWithHeadcountAsync(Guid reportId, Guid adminId, IReadOnlyList<Guid> unitIds, bool append = true, IReadOnlyDictionary<Guid, int>? unitResponderCounts = null, CancellationToken ct = default) =>
        AllocateUnitsAsync(reportId, adminId, unitIds, append, ct);
    Task<(bool Success, bool NotFound, string? Error, ModifyDeployResponse? Result)> ModifyDeployAsync(Guid reportId, Guid adminId, ModifyDeployRequest request, CancellationToken ct = default);
    Task<(bool Success, string? Error)> UpdateReportSeverityAsync(Guid reportId, Guid adminId, IncidentSeverity severity, CancellationToken ct = default);
}
