// [Layer: Backend/Services/Implementations]
// Responsibility: Evaluates role- and status-based authorization policy for editing incident reports using Strategy Pattern and Universal Lambdas (=>).
// Zero emojis.

using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;

namespace Backend.Features.Services.Implementations;

public record ReportEditPolicyDecision(bool Allowed, bool Forbidden, bool Conflict, string? Reason = null);

public interface IReportEditPolicyStrategy
{
    ReportEditPolicyDecision Evaluate(Report report, Guid actorUserId, UserRole actorRole);
}

public sealed class DefaultReportEditPolicyStrategy : IReportEditPolicyStrategy
{
    public ReportEditPolicyDecision Evaluate(Report report, Guid actorUserId, UserRole actorRole) =>
        report is null
            ? throw new ArgumentNullException(nameof(report))
            : report.Status is ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected
                ? new(false, Forbidden: false, Conflict: true, Reason: $"Reports in terminal {report.Status} status cannot be edited.")
                : actorRole switch
                {
                    UserRole.LDRRMO_Admin => new(true, false, false),
                    UserRole.Civilian or UserRole.Responder => report.ReporterId == actorUserId && report.Status == ReportStatus.Reported
                        ? new(true, false, false)
                        : new(
                            false,
                            Forbidden: true,
                            Conflict: false,
                            Reason: report.ReporterId != actorUserId
                                ? "You may only edit your own submitted reports."
                                : "Submitted reports can only be edited by the reporter while still in Reported status."),
                    _ => new(false, Forbidden: true, Conflict: false, Reason: "Unauthorized role for report editing.")
                };
}
