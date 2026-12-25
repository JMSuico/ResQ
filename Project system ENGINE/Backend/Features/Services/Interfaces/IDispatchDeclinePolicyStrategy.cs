// [Layer: Backend/Services/Interfaces]
// Responsibility: Defines Strategy Pattern contracts for dispatch decline reason validation, sanitization, and agency applicability evaluation.
// Universal lambda expressions (=>). Zero emojis.

namespace Backend.Features.Services.Interfaces;

public record DispatchAgencyApplicabilityResult(
    bool IsApplicable,
    bool IsWrongAgencyMismatch,
    string RecommendedReason,
    string NormalizedCallerUnit,
    string NormalizedTargetUnit);

public interface IDispatchDeclinePolicyStrategy
{
    string ValidateAndSanitizeReason(
        string? rawReason,
        bool isAutoDeclined,
        DispatchAgencyApplicabilityResult applicability);

    DispatchAgencyApplicabilityResult EvaluateApplicability(
        string? callerUnit,
        string? targetUnit,
        string? category);
}
