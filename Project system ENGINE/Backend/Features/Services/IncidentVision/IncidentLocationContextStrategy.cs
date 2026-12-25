// [Layer: Backend/Services/IncidentVision]
// Responsibility: Builds a prompt-injection-isolated <location_context> XML block combining GPS coordinates,
// Plus Code, sanitized location label, server-resolved IP classification, and camera FOV mode for wide-angle
// incident scene and surroundings analysis. Strategy Pattern (OCP), Universal Lambda Expressions (=>), Zero Emojis.

using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using Backend.Features.Helpers.Infrastructure;

namespace Backend.Features.Services.IncidentVision;

public sealed record IncidentLocationContextPromptBlock(
    string PromptBlock,
    string SummaryLabel,
    bool HasGps,
    string IpClassification,
    string CameraFovMode
);

public interface IIncidentLocationContextStrategy
{
    IncidentLocationContextPromptBlock BuildLocationContext(
        double? latitude,
        double? longitude,
        double? gpsAccuracyMeters,
        string? plusCode,
        string? locationLabel,
        string? submittedIpAddress,
        string? cameraFovMode);
}

public class DefaultIncidentLocationContextStrategy : IIncidentLocationContextStrategy
{
    public const string FovWideAngle = "WIDE_ANGLE";
    public const string FovStandard = "STANDARD";
    public const string IpLoopback = "LOOPBACK";
    public const string IpPrivateLan = "PRIVATE_LAN";
    public const string IpPublic = "PUBLIC_IP";
    public const string IpUnavailable = "UNAVAILABLE";

    private const int MaxLocationLabelLength = 180;

    private static readonly Regex XmlLikeTagRegex = new(
        @"</?\s*[a-zA-Z_][a-zA-Z0-9_:.-]*[^>]*>",
        RegexOptions.Compiled);

    private static readonly Regex MultiWhitespaceRegex = new(
        @"\s+",
        RegexOptions.Compiled);

    public IncidentLocationContextPromptBlock BuildLocationContext(
        double? latitude,
        double? longitude,
        double? gpsAccuracyMeters,
        string? plusCode,
        string? locationLabel,
        string? submittedIpAddress,
        string? cameraFovMode)
    {
        bool hasGps = latitude.HasValue &&
                      longitude.HasValue &&
                      OpenLocationCodeHelper.IsValidWgs84Coordinate(latitude.Value, longitude.Value);

        string normalizedFovMode = NormalizeCameraFovMode(cameraFovMode);
        var (ipClassification, canonicalIp) = ClassifyIpAddress(submittedIpAddress);
        string sanitizedLabel = SanitizeLocationLabel(locationLabel);

        string? resolvedFullPlusCode = null;
        string? resolvedMunicipalPlusCode = null;

        if (hasGps)
        {
            resolvedFullPlusCode = OpenLocationCodeHelper.Encode(latitude!.Value, longitude!.Value, 11);
            resolvedMunicipalPlusCode = OpenLocationCodeHelper.Shorten(
                resolvedFullPlusCode,
                OpenLocationCodeHelper.KatipunanReferenceLatitude,
                OpenLocationCodeHelper.KatipunanReferenceLongitude);
        }
        else if (TryNormalizeValidPlusCode(plusCode, out string validProvidedCode))
        {
            resolvedMunicipalPlusCode = validProvidedCode;
            if (OpenLocationCodeHelper.IsFull(validProvidedCode))
            {
                resolvedFullPlusCode = validProvidedCode;
            }
        }

        double? validAccuracy = gpsAccuracyMeters.HasValue &&
                                double.IsFinite(gpsAccuracyMeters.Value) &&
                                gpsAccuracyMeters.Value > 0.0 &&
                                gpsAccuracyMeters.Value <= 100_000.0
            ? Math.Round(gpsAccuracyMeters.Value, 1)
            : null;

        var prompt = new StringBuilder();
        prompt.AppendLine("<location_context>");

        if (hasGps)
        {
            string latText = latitude!.Value.ToString("F6", CultureInfo.InvariantCulture);
            string lngText = longitude!.Value.ToString("F6", CultureInfo.InvariantCulture);
            prompt.AppendLine($"GpsCoordinates: {latText}, {lngText}");

            if (validAccuracy.HasValue)
            {
                prompt.AppendLine($"GpsAccuracyMeters: {validAccuracy.Value.ToString("F1", CultureInfo.InvariantCulture)}");
            }

            if (!string.IsNullOrWhiteSpace(resolvedMunicipalPlusCode))
            {
                string plusLine = !string.IsNullOrWhiteSpace(resolvedFullPlusCode) &&
                                  !string.Equals(resolvedFullPlusCode, resolvedMunicipalPlusCode, StringComparison.Ordinal)
                    ? $"{resolvedMunicipalPlusCode} (Full: {resolvedFullPlusCode})"
                    : resolvedMunicipalPlusCode;
                prompt.AppendLine($"PlusCode: {plusLine}");
            }
        }
        else
        {
            prompt.AppendLine("GpsCoordinates: UNAVAILABLE");
            if (!string.IsNullOrWhiteSpace(resolvedMunicipalPlusCode))
            {
                prompt.AppendLine($"PlusCode: {resolvedMunicipalPlusCode}");
            }
        }

        if (!string.IsNullOrWhiteSpace(sanitizedLabel))
        {
            prompt.AppendLine($"AreaLabel: {sanitizedLabel}");
        }

        prompt.AppendLine($"ClientIpClassification: {ipClassification}");
        if (string.Equals(ipClassification, IpPublic, StringComparison.Ordinal) &&
            !string.IsNullOrWhiteSpace(canonicalIp))
        {
            prompt.AppendLine($"ServerResolvedPublicIp: {canonicalIp}");
        }

        prompt.AppendLine($"CameraFovMode: {normalizedFovMode}");
        prompt.AppendLine(
            string.Equals(normalizedFovMode, FovWideAngle, StringComparison.Ordinal)
                ? "SurroundingsGuidance: Wide-angle capture active. Inspect full-frame surroundings, roadside signage, storefronts, buildings, poles, intersections, road type, and proximity clues relative to the GPS coordinates, Plus Code, and IP network classification to help responders pinpoint the exact scene."
                : "SurroundingsGuidance: Inspect visible background landmarks, road features, signage, and nearby structures relative to the GPS coordinates, Plus Code, and IP network classification to aid responder orientation.");
        prompt.Append("</location_context>");

        string summaryLabel = BuildSummaryLabel(
            hasGps,
            latitude,
            longitude,
            validAccuracy,
            resolvedMunicipalPlusCode,
            sanitizedLabel,
            ipClassification,
            normalizedFovMode);

        return new IncidentLocationContextPromptBlock(
            PromptBlock: prompt.ToString(),
            SummaryLabel: summaryLabel,
            HasGps: hasGps,
            IpClassification: ipClassification,
            CameraFovMode: normalizedFovMode);
    }

    public static string NormalizeCameraFovMode(string? cameraFovMode)
    {
        if (string.IsNullOrWhiteSpace(cameraFovMode))
        {
            return FovStandard;
        }

        string normalized = cameraFovMode.Trim().ToUpperInvariant();
        return normalized is FovWideAngle or "WIDE" or "WIDE-ANGLE" or "WIDE_SCENE" or "4:3" or "ULTRAWIDE" or "ULTRA_WIDE"
            ? FovWideAngle
            : FovStandard;
    }

    public static (string Classification, string? CanonicalIp) ClassifyIpAddress(string? submittedIpAddress)
    {
        if (string.IsNullOrWhiteSpace(submittedIpAddress))
        {
            return (IpUnavailable, null);
        }

        string trimmed = submittedIpAddress.Trim();
        if (trimmed.Length > 64 || !IPAddress.TryParse(trimmed, out IPAddress? parsed))
        {
            return (IpUnavailable, null);
        }

        IPAddress ip = parsed.IsIPv4MappedToIPv6 ? parsed.MapToIPv4() : parsed;
        string canonical = ip.ToString();

        if (IPAddress.IsLoopback(ip))
        {
            return (IpLoopback, canonical);
        }

        if (IsPrivateOrLanAddress(ip))
        {
            return (IpPrivateLan, canonical);
        }

        return (IpPublic, canonical);
    }

    public static string SanitizeLocationLabel(string? locationLabel)
    {
        if (string.IsNullOrWhiteSpace(locationLabel))
        {
            return string.Empty;
        }

        string withoutTags = XmlLikeTagRegex.Replace(locationLabel, " ")
            .Replace("<", string.Empty, StringComparison.Ordinal)
            .Replace(">", string.Empty, StringComparison.Ordinal);

        var buffer = new StringBuilder(withoutTags.Length);
        foreach (char c in withoutTags)
        {
            buffer.Append(char.IsControl(c) ? ' ' : c);
        }

        string collapsed = MultiWhitespaceRegex.Replace(buffer.ToString(), " ").Trim();
        return collapsed.Length <= MaxLocationLabelLength
            ? collapsed
            : collapsed[..MaxLocationLabelLength].TrimEnd();
    }

    private static bool TryNormalizeValidPlusCode(string? rawPlusCode, out string normalized)
    {
        normalized = string.Empty;
        if (string.IsNullOrWhiteSpace(rawPlusCode))
        {
            return false;
        }

        string candidate = rawPlusCode.Trim().ToUpperInvariant();
        if (candidate.Length > 16 || !OpenLocationCodeHelper.IsValid(candidate))
        {
            return false;
        }

        normalized = candidate;
        return true;
    }

    private static bool IsPrivateOrLanAddress(IPAddress ip)
    {
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            byte[] bytes = ip.GetAddressBytes();
            return bytes[0] == 10 ||
                   bytes[0] == 0 ||
                   (bytes[0] == 172 && bytes[1] is >= 16 and <= 31) ||
                   (bytes[0] == 192 && bytes[1] == 168) ||
                   (bytes[0] == 169 && bytes[1] == 254) ||
                   (bytes[0] == 100 && bytes[1] is >= 64 and <= 127);
        }

        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.Equals(IPAddress.IPv6Any))
            {
                return true;
            }

            byte[] bytes = ip.GetAddressBytes();
            return bytes.Length > 0 && (bytes[0] & 0xFE) == 0xFC;
        }

        return false;
    }

    private static string BuildSummaryLabel(
        bool hasGps,
        double? latitude,
        double? longitude,
        double? accuracyMeters,
        string? plusCode,
        string sanitizedLabel,
        string ipClassification,
        string fovMode)
    {
        List<string> parts = [];
        if (hasGps)
        {
            string coords = $"GPS {latitude!.Value.ToString("F4", CultureInfo.InvariantCulture)},{longitude!.Value.ToString("F4", CultureInfo.InvariantCulture)}";
            if (accuracyMeters.HasValue)
            {
                coords += $" (+/-{accuracyMeters.Value.ToString("F0", CultureInfo.InvariantCulture)}m)";
            }
            parts.Add(coords);
        }
        else
        {
            parts.Add("GPS_UNAVAILABLE");
        }

        if (!string.IsNullOrWhiteSpace(plusCode))
        {
            parts.Add($"PlusCode {plusCode}");
        }

        if (!string.IsNullOrWhiteSpace(sanitizedLabel))
        {
            parts.Add(sanitizedLabel.Length > 80 ? sanitizedLabel[..80].TrimEnd() : sanitizedLabel);
        }

        parts.Add($"IP:{ipClassification}");
        parts.Add($"FOV:{fovMode}");

        string joined = string.Join(" | ", parts);
        return joined.Length <= 280 ? joined : joined[..280].TrimEnd();
    }
}
