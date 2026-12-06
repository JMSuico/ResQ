// [Layer: Backend/Services/Implementations]
// Responsibility: Open/Closed Strategy for investigation status classification, metadata resolution, and state transition.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;

namespace Backend.Features.Services.Implementations;

public sealed record InvestigationStatusMetadata(
    InvestigationStatus Status,
    string CategoryGroup,
    string DisplayLabel,
    bool IsTerminalInvestigationState);

public sealed record InvestigationStatusTransitionResult(
    InvestigationStatus PreviousStatus,
    InvestigationStatus NewStatus,
    string CategoryGroup,
    string DisplayLabel,
    bool IsTerminalInvestigationState,
    DateTime UpdatedAtUtc);

public interface IInvestigationStatusTransitionStrategy
{
    bool IsSupported(InvestigationStatus status);
    InvestigationStatusMetadata Describe(InvestigationStatus status);
    InvestigationStatusTransitionResult Apply(Report report, InvestigationStatus targetStatus, DateTime utcNow);
}

public sealed class InvestigationStatusTransitionStrategy : IInvestigationStatusTransitionStrategy
{
    private static readonly IReadOnlyDictionary<InvestigationStatus, InvestigationStatusMetadata> MetadataByStatus =
        new Dictionary<InvestigationStatus, InvestigationStatusMetadata>
        {
            [InvestigationStatus.Unspecified] = new(
                InvestigationStatus.Unspecified,
                "Unassigned",
                "Unspecified",
                false),
            [InvestigationStatus.OngoingInvestigation] = new(
                InvestigationStatus.OngoingInvestigation,
                "Not Finished",
                "Ongoing Investigation",
                false),
            [InvestigationStatus.OpenInvestigation] = new(
                InvestigationStatus.OpenInvestigation,
                "Not Finished",
                "Open Investigation",
                false),
            [InvestigationStatus.PreliminaryInvestigation] = new(
                InvestigationStatus.PreliminaryInvestigation,
                "Not Finished",
                "Preliminary Investigation",
                false),
            [InvestigationStatus.InactiveColdCase] = new(
                InvestigationStatus.InactiveColdCase,
                "Not Finished",
                "Inactive / Cold Case",
                false),
            [InvestigationStatus.ActiveCase] = new(
                InvestigationStatus.ActiveCase,
                "Under Investigation",
                "Active Case",
                false),
            [InvestigationStatus.PendingCase] = new(
                InvestigationStatus.PendingCase,
                "Under Investigation",
                "Pending Case",
                false),
            [InvestigationStatus.ClosedCase] = new(
                InvestigationStatus.ClosedCase,
                "Done",
                "Closed Case",
                true),
            [InvestigationStatus.ResolvedCase] = new(
                InvestigationStatus.ResolvedCase,
                "Done",
                "Resolved Case",
                true),
            [InvestigationStatus.SolvedCleared] = new(
                InvestigationStatus.SolvedCleared,
                "Done",
                "Solved / Cleared",
                true),
            [InvestigationStatus.DismissedArchived] = new(
                InvestigationStatus.DismissedArchived,
                "Done",
                "Dismissed / Archived",
                true)
        };

    public bool IsSupported(InvestigationStatus status) =>
        Enum.IsDefined(status) && MetadataByStatus.ContainsKey(status);

    public InvestigationStatusMetadata Describe(InvestigationStatus status) =>
        MetadataByStatus.TryGetValue(status, out InvestigationStatusMetadata? metadata)
            ? metadata
            : throw new ArgumentOutOfRangeException(nameof(status), status, "Unsupported investigation status.");

    public InvestigationStatusTransitionResult Apply(Report report, InvestigationStatus targetStatus, DateTime utcNow) =>
        ApplyTransition(
            report ?? throw new ArgumentNullException(nameof(report)),
            Describe(targetStatus),
            utcNow);

    private static InvestigationStatusTransitionResult ApplyTransition(
        Report report,
        InvestigationStatusMetadata metadata,
        DateTime utcNow)
    {
        InvestigationStatus previousStatus = report.InvestigationStatus;
        report.InvestigationStatus = metadata.Status;
        report.InvestigationStatusUpdatedAt = utcNow;

        // Intentionally preserve Report.Status so existing SLA/dispatch/closure workflows remain decoupled.
        return new InvestigationStatusTransitionResult(
            previousStatus,
            metadata.Status,
            metadata.CategoryGroup,
            metadata.DisplayLabel,
            metadata.IsTerminalInvestigationState,
            utcNow);
    }
}
