// [Layer: Backend/Services/Implementations]
// Responsibility: Implements deterministic dispatch decline reason sanitization, length validation, and agency applicability policy evaluation.
// Strategy Pattern / OCP. Universal lambda expressions (=>). Zero emojis.

using System.Text;
using System.Text.RegularExpressions;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class DispatchDeclinePolicyStrategy : IDispatchDeclinePolicyStrategy
{
    private const int MinReasonLength = 5;
    private const int MaxReasonLength = 500;

    private static readonly Regex MultiWhitespacePattern = new(@"\s+", RegexOptions.Compiled);

    public string ValidateAndSanitizeReason(
        string? rawReason,
        bool isAutoDeclined,
        DispatchAgencyApplicabilityResult applicability)
    {
        string? candidate = isAutoDeclined &&
                            applicability is { IsWrongAgencyMismatch: true } &&
                            string.IsNullOrWhiteSpace(rawReason)
            ? applicability.RecommendedReason
            : rawReason;

        string sanitized = SanitizeReasonText(candidate);

        if (sanitized.Length < MinReasonLength)
            throw new ArgumentException($"A decline reason of at least {MinReasonLength} characters is required.", nameof(rawReason));

        if (sanitized.Length > MaxReasonLength)
            throw new ArgumentException($"Decline reason must not exceed {MaxReasonLength} characters.", nameof(rawReason));

        return sanitized;
    }

    public DispatchAgencyApplicabilityResult EvaluateApplicability(
        string? callerUnit,
        string? targetUnit,
        string? category)
    {
        string normalizedCaller = NormalizeUnit(callerUnit);
        string normalizedTarget = NormalizeUnit(targetUnit);
        string? expectedCategoryAgency = ResolveSingleCategoryAgency(category);
        bool isResponderCaller = normalizedCaller is "FIRE" or "RHU" or "PNP";

        if (isResponderCaller &&
            !string.IsNullOrEmpty(normalizedTarget) &&
            !string.Equals(normalizedTarget, "LDRRMO", StringComparison.Ordinal) &&
            !string.Equals(normalizedCaller, normalizedTarget, StringComparison.Ordinal))
        {
            return new DispatchAgencyApplicabilityResult(
                IsApplicable: false,
                IsWrongAgencyMismatch: true,
                RecommendedReason: $"Not applicable to {normalizedCaller} agency - dispatch targets {normalizedTarget}; reroute to LDRRMO Admin.",
                NormalizedCallerUnit: normalizedCaller,
                NormalizedTargetUnit: normalizedTarget);
        }

        if (isResponderCaller &&
            expectedCategoryAgency is not null &&
            !string.Equals(normalizedCaller, expectedCategoryAgency, StringComparison.Ordinal))
        {
            string cleanCategory = InputSanitizer.Sanitize(category);
            return new DispatchAgencyApplicabilityResult(
                IsApplicable: false,
                IsWrongAgencyMismatch: true,
                RecommendedReason: $"Not applicable to {normalizedCaller} agency - {cleanCategory} requires {expectedCategoryAgency}; reroute to LDRRMO Admin.",
                NormalizedCallerUnit: normalizedCaller,
                NormalizedTargetUnit: normalizedTarget);
        }

        if (expectedCategoryAgency is not null &&
            normalizedTarget is "FIRE" or "RHU" or "PNP" &&
            !string.Equals(normalizedTarget, expectedCategoryAgency, StringComparison.Ordinal))
        {
            string cleanCategory = InputSanitizer.Sanitize(category);
            return new DispatchAgencyApplicabilityResult(
                IsApplicable: false,
                IsWrongAgencyMismatch: true,
                RecommendedReason: $"Not applicable to {normalizedTarget} agency - {cleanCategory} requires {expectedCategoryAgency}; reroute to LDRRMO Admin.",
                NormalizedCallerUnit: normalizedCaller,
                NormalizedTargetUnit: normalizedTarget);
        }

        return new DispatchAgencyApplicabilityResult(
            IsApplicable: true,
            IsWrongAgencyMismatch: false,
            RecommendedReason: string.Empty,
            NormalizedCallerUnit: normalizedCaller,
            NormalizedTargetUnit: normalizedTarget);
    }

    private static string NormalizeUnit(string? rawUnit)
    {
        string sanitized = InputSanitizer.Sanitize(rawUnit).ToUpperInvariant();
        if (string.IsNullOrWhiteSpace(sanitized))
            return string.Empty;

        if (sanitized.Contains("FIRE", StringComparison.Ordinal) ||
            sanitized.Contains("BFP", StringComparison.Ordinal))
            return "FIRE";

        if (sanitized.Contains("RHU", StringComparison.Ordinal) ||
            sanitized.Contains("MEDIC", StringComparison.Ordinal) ||
            sanitized.Contains("HEALTH", StringComparison.Ordinal) ||
            sanitized.Contains("EMS", StringComparison.Ordinal))
            return "RHU";

        if (sanitized.Contains("PNP", StringComparison.Ordinal) ||
            sanitized.Contains("POLICE", StringComparison.Ordinal) ||
            sanitized.Contains("SECURITY", StringComparison.Ordinal))
            return "PNP";

        if (sanitized.Contains("LDRRMO", StringComparison.Ordinal) ||
            sanitized.Contains("ADMIN", StringComparison.Ordinal) ||
            sanitized.Contains("COMMAND", StringComparison.Ordinal))
            return "LDRRMO";

        return sanitized;
    }

    private static string? ResolveSingleCategoryAgency(string? category)
    {
        string normalized = InputSanitizer.Sanitize(category).ToUpperInvariant();
        if (string.IsNullOrWhiteSpace(normalized))
            return null;

        if (normalized.Contains("FIRE", StringComparison.Ordinal) ||
            normalized.Contains("ARSON", StringComparison.Ordinal) ||
            normalized.Contains("BLAZE", StringComparison.Ordinal))
            return "FIRE";

        if (normalized.Contains("TRAFFIC", StringComparison.Ordinal) ||
            normalized.Contains("ROAD", StringComparison.Ordinal) ||
            normalized.Contains("ACCIDENT", StringComparison.Ordinal) ||
            normalized.Contains("VEHICULAR", StringComparison.Ordinal) ||
            normalized.Contains("COLLISION", StringComparison.Ordinal))
            return null;

        if (normalized.Contains("MEDICAL", StringComparison.Ordinal) ||
            normalized.Contains("TRAUMA", StringComparison.Ordinal) ||
            normalized.Contains("HEALTH", StringComparison.Ordinal) ||
            normalized.Contains("CARDIAC", StringComparison.Ordinal) ||
            normalized.Contains("AMBULANCE", StringComparison.Ordinal))
            return "RHU";

        if (normalized.Contains("CRIME", StringComparison.Ordinal) ||
            normalized.Contains("VIOLENCE", StringComparison.Ordinal) ||
            normalized.Contains("ROBBERY", StringComparison.Ordinal) ||
            normalized.Contains("ASSAULT", StringComparison.Ordinal) ||
            normalized.Contains("THEFT", StringComparison.Ordinal) ||
            normalized.Contains("SECURITY", StringComparison.Ordinal))
            return "PNP";

        return null;
    }

    private static string SanitizeReasonText(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
            return string.Empty;

        string htmlCleaned = InputSanitizer.Sanitize(input);
        if (string.IsNullOrWhiteSpace(htmlCleaned))
            return string.Empty;

        var builder = new StringBuilder(htmlCleaned.Length);
        foreach (char ch in htmlCleaned)
        {
            if (ch is '\r' or '\n' or '\t')
                builder.Append(' ');
            else if (!char.IsControl(ch))
                builder.Append(ch);
        }

        return MultiWhitespacePattern.Replace(builder.ToString(), " ").Trim();
    }
}
