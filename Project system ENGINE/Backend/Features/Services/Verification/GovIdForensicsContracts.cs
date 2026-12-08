// [Layer: Backend/Services/Verification]
// Responsibility: Shared Government ID forensic authenticity, side-slot, ID-type, and Face-to-Gov-ID portrait matching strategies via IClaudeMessagesClient.
// Invariant: C# .NET 10, nullable reference types, universal lambda expressions (=>), zero dummy PII fallbacks, zero emojis.

using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Backend.Features.Api.DTOs;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;
using Backend.Features.Services.Vision;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Backend.Features.Services.Verification;

public sealed record GovIdAuthenticityInput(
    byte[]? FrontBytes,
    string FrontMimeType,
    byte[]? BackBytes,
    string? BackMimeType,
    string SelectedIdType,
    string? PreferredModel = null,
    bool RequireDualSideVerification = true);

public sealed record GovIdForensicsResult(
    bool Success,
    bool IsGenuineId,
    string AuthenticityVerdict,
    string? AuthenticityReason,
    string? DetectedIdType,
    string? DetectedIdLabel,
    bool MatchesSelectedIdType,
    string? FrontSlotDetectedSide,
    string? BackSlotDetectedSide,
    bool AreSidesIdentical,
    string? ImagePairSha256,
    bool RequiresPendingManualReview,
    string? ErrorCode,
    string? ErrorMessage,
    string ProviderUsed,
    string? ModelUsed,
    double Confidence,
    string RawJson,
    AiOcrFieldsDto? Fields,
    string? RawText,
    List<string> Warnings,
    RoboflowWorkflowDetectionResult? RoboflowDetection = null);

public sealed record FaceToGovIdMatchInput(
    byte[]? FrontIdBytes,
    string FrontIdMimeType,
    byte[]? LiveFacialBytes,
    string LiveFacialMimeType,
    string? IdVerificationToken,
    string? PoseFramesJson,
    string? GeometricSignatureJson,
    int BlurVariance,
    double LivenessConfidence,
    string? PreferredModel = null);

public sealed record FaceToGovIdMatchResult(
    bool Success,
    bool IsLiveHuman,
    bool IsFaceMatchedToId,
    double FaceToIdSimilarity,
    bool IsAutoApproveEligible,
    bool RequiresPendingManualReview,
    string? FacialVerificationToken,
    string? ErrorCode,
    string? ErrorMessage,
    string ProviderUsed,
    string? ModelUsed,
    double AuthenticityConfidence,
    string GeometryVerdict,
    List<string> Diagnostics,
    RoboflowWorkflowDetectionResult? RoboflowFaceDetection = null);

public interface IGovIdAuthenticityEvaluator
{
    Task<GovIdForensicsResult> EvaluateAsync(
        GovIdAuthenticityInput input,
        CancellationToken ct = default);
}

public interface IFaceToGovIdMatchStrategy
{
    Task<FaceToGovIdMatchResult> EvaluateMatchAsync(
        FaceToGovIdMatchInput input,
        CancellationToken ct = default);
}

public class SharedGovIdForensicsEvaluator(
    IConfiguration configuration,
    IClaudeMessagesClient? claudeClient = null,
    ILogger<SharedGovIdForensicsEvaluator>? logger = null,
    IRoboflowWorkflowStrategy? roboflowWorkflowStrategy = null) : IGovIdAuthenticityEvaluator
{
    private readonly IClaudeMessagesClient _claudeClient =
        claudeClient ?? new ClaudeMessagesClient(null, configuration, NullLogger<ClaudeMessagesClient>.Instance);

    private readonly ILogger<SharedGovIdForensicsEvaluator> _logger =
        logger ?? NullLogger<SharedGovIdForensicsEvaluator>.Instance;

    private readonly IRoboflowWorkflowStrategy _roboflowWorkflowStrategy =
        roboflowWorkflowStrategy ?? new RoboflowServerlessWorkflowStrategy(null, configuration);

    internal static readonly string[] CoreIdFields =
    [
        "FullName",
        "FirstName",
        "MiddleName",
        "Surname",
        "Suffix",
        "IdNumber",
        "LicenseNumber",
        "DateOfBirth",
        "Age",
        "ExpirationDate",
        "Address",
        "Barangay",
        "Street",
        "CityOrMunicipality",
        "Province",
        "Sex",
        "Weight",
        "Height",
        "PhoneNumber",
        "RawText"
    ];

    private const int MaxAnthropicBase64Length = 5_242_880;
    private const int PrimaryMaxTokens = 1280;
    private const int TruncationRetryMaxTokens = 1536;

    private static readonly IReadOnlyDictionary<string, string[]> FieldAliases =
        new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            ["FirstName"] = ["GivenName", "GivenNames"],
            ["MiddleName"] = ["MiddleInitial"],
            ["Surname"] = ["LastName", "FamilyName"],
            ["DateOfBirth"] = ["Dob", "BirthDate"],
            ["ExpirationDate"] = ["ValidUntil", "ExpiryDate"],
            ["Street"] = ["StreetOrPurok", "StreetPurok"],
            ["CityOrMunicipality"] = ["City", "Municipality"],
            ["Barangay"] = ["Brgy"],
            ["LicenseNumber"] = ["DocumentNumber"],
            ["IdNumber"] = ["SerialNumber", "PRN", "PostalReferenceNumber", "PCN", "CRN"],
            ["PhoneNumber"] = ["Phone", "MobileNumber"]
        };

    private static readonly HashSet<string> SentinelEmptyTokens = new(StringComparer.OrdinalIgnoreCase)
    {
        "null",
        "nil",
        "none",
        "n/a",
        "na",
        "not available",
        "not visible",
        "unreadable",
        "illegible",
        "unknown",
        "-",
        "--",
        "---",
        "?",
        "yyyy-mm-dd",
        "male|female",
        "<null>",
        "<string>",
        "<string|null>",
        "<string or null>",
        "string or null"
    };

    public async Task<GovIdForensicsResult> EvaluateAsync(
        GovIdAuthenticityInput input,
        CancellationToken ct = default)
    {
        string pairSha = ComputeImagePairSha256(input.FrontBytes, input.BackBytes);

        if (input.FrontBytes is null || input.FrontBytes.Length == 0)
        {
            return BuildFailureResult(
                errorCode: "MISSING_FRONT_IMAGE",
                errorMessage: "Front Government ID image is required before running OCR.",
                authenticityVerdict: "UNREADABLE_OR_BLANK",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: false,
                providerUsed: "DeterministicForensicPreFlight",
                modelUsed: null);
        }

        if (input.BackBytes is { Length: > 0 } && input.FrontBytes.AsSpan().SequenceEqual(input.BackBytes))
        {
            return BuildFailureResult(
                errorCode: "DUPLICATE_FRONT_BACK_IMAGE",
                errorMessage: "Invalid Government ID: The Back ID upload is identical to your Front ID image. Please upload the actual reverse side of your Government ID card.",
                authenticityVerdict: "DUPLICATE_FRONT_BACK_IMAGE",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: true,
                imagePairSha256: pairSha,
                requiresPendingManualReview: false,
                providerUsed: "DeterministicForensicPreFlight",
                modelUsed: null,
                authenticityReason: "Front and Back Government ID uploads contain identical image bytes.");
        }

        if (input.RequireDualSideVerification && (input.BackBytes is null || input.BackBytes.Length == 0))
        {
            return BuildFailureResult(
                errorCode: "MISSING_BACK_IMAGE",
                errorMessage: "Back Government ID image is required for dual-side verification.",
                authenticityVerdict: "UNREADABLE_OR_BLANK",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: false,
                providerUsed: "DeterministicForensicPreFlight",
                modelUsed: null);
        }

        if (!_claudeClient.IsConfigured)
        {
            return BuildFailureResult(
                errorCode: "PROVIDER_UNAVAILABLE",
                errorMessage: "Claude Vision verification service is not configured; proceed with pending manual review.",
                authenticityVerdict: "PROVIDER_UNAVAILABLE",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: true,
                providerUsed: _claudeClient.PrimaryModel,
                modelUsed: _claudeClient.PrimaryModel);
        }

        RoboflowWorkflowDetectionResult? rfDetection = null;
        if (_roboflowWorkflowStrategy.IsPhilippineIdWorkflowConfigured)
        {
            try
            {
                rfDetection = await _roboflowWorkflowStrategy.DetectPhilippineIdAsync(
                    new RoboflowWorkflowImageInput(input.FrontBytes, input.FrontMimeType, input.SelectedIdType),
                    ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Roboflow Philippine ID workflow detection failed; continuing with Claude trained dataset priors.");
            }
        }

        string pretrainedDatasetContext = _roboflowWorkflowStrategy.GetPretrainedDatasetPromptContext(
            "PHILIPPINE_ID_DETECTION",
            input.SelectedIdType,
            rfDetection);

        string frontBase64 = Convert.ToBase64String(input.FrontBytes);
        if (frontBase64.Length > MaxAnthropicBase64Length)
        {
            return BuildFailureResult(
                errorCode: "IMAGE_TOO_LARGE",
                errorMessage: "Front Government ID image exceeds the 5 MB AI Vision base64 payload limit. Please upload a smaller or compressed JPEG/PNG photo.",
                authenticityVerdict: "IMAGE_TOO_LARGE",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: false,
                providerUsed: "DeterministicForensicPreFlight",
                modelUsed: null,
                roboflowDetection: rfDetection);
        }

        bool hasBackBytes = input.BackBytes is { Length: > 0 };
        string? backBase64 = hasBackBytes ? Convert.ToBase64String(input.BackBytes!) : null;
        if (backBase64 is not null && backBase64.Length > MaxAnthropicBase64Length)
        {
            return BuildFailureResult(
                errorCode: "IMAGE_TOO_LARGE",
                errorMessage: "Back Government ID image exceeds the 5 MB AI Vision base64 payload limit. Please upload a smaller or compressed JPEG/PNG photo.",
                authenticityVerdict: "IMAGE_TOO_LARGE",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: false,
                providerUsed: "DeterministicForensicPreFlight",
                modelUsed: null,
                roboflowDetection: rfDetection);
        }

        var contentBlocks = new List<object>
        {
            new
            {
                type = "image",
                source = new
                {
                    type = "base64",
                    media_type = NormalizeClaudeMime(input.FrontMimeType),
                    data = frontBase64
                }
            }
        };

        if (hasBackBytes)
        {
            contentBlocks.Add(new
            {
                type = "image",
                source = new
                {
                    type = "base64",
                    media_type = NormalizeClaudeMime(input.BackMimeType ?? "image/jpeg"),
                    data = backBase64!
                }
            });
        }

        contentBlocks.Add(new
        {
            type = "text",
            text = hasBackBytes
                ? "Image 1 is the Front ID slot and Image 2 is the Back ID slot. Inspect both for authenticity, side placement, ID category match against the selected hint, and transcribe ONLY text literally visible in the pixels."
                : "Inspect Image 1 for authenticity, side placement, ID category match against the selected hint, and transcribe ONLY text literally visible in the pixels."
        });

        var payloadWithoutModel = new Dictionary<string, object>
        {
            ["max_tokens"] = PrimaryMaxTokens,
            ["temperature"] = 0.0,
            ["system"] = new object[]
            {
                new
                {
                    type = "text",
                    text = BuildForensicSystemPrompt(input.SelectedIdType, hasBackBytes, pretrainedDatasetContext),
                    cache_control = new { type = "ephemeral" }
                }
            },
            ["messages"] = new object[]
            {
                new
                {
                    role = "user",
                    content = contentBlocks.ToArray()
                }
            }
        };

        ClaudeMessageAttemptResult attempt;
        try
        {
            attempt = await _claudeClient.SendMessagesAsync(payloadWithoutModel, ct, input.PreferredModel);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning("Claude forensics invocation failed ({Message}); flagging pending manual review.", ex.Message);
            return BuildFailureResult(
                errorCode: "PROVIDER_UNAVAILABLE",
                errorMessage: "Claude Vision verification service is temporarily unavailable; proceed with pending manual review.",
                authenticityVerdict: "PROVIDER_UNAVAILABLE",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: true,
                providerUsed: _claudeClient.PrimaryModel,
                modelUsed: _claudeClient.PrimaryModel,
                roboflowDetection: rfDetection);
        }

        if (!attempt.Success)
        {
            _logger.LogWarning(
                "Claude forensics attempt returned failure ErrorCode={ErrorCode}, Status={StatusCode}, Model={Model}.",
                attempt.ErrorCode,
                attempt.HttpStatusCode,
                attempt.ModelUsed);

            return BuildClaudeHttpFailureResult(attempt, pairSha, rfDetection);
        }

        if (LooksLikeTruncatedJson(attempt.RawText))
        {
            var retryPayload = new Dictionary<string, object>(payloadWithoutModel)
            {
                ["max_tokens"] = TruncationRetryMaxTokens
            };
            try
            {
                ClaudeMessageAttemptResult retryAttempt = await _claudeClient.SendMessagesAsync(retryPayload, ct, input.PreferredModel);
                if (retryAttempt.Success && !string.IsNullOrWhiteSpace(retryAttempt.RawText))
                {
                    attempt = retryAttempt;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogDebug(ex, "Claude forensics truncation retry failed; continuing with initial response.");
            }
        }

        GovIdForensicsResult parsed = ParseForensicOcrResponse(
            rawText: attempt.RawText ?? string.Empty,
            provider: attempt.ModelUsed,
            selectedIdType: input.SelectedIdType,
            hasBackBytes: hasBackBytes,
            imagePairSha256: pairSha);

        RoboflowWorkflowDetectionResult? effectiveDetection =
            rfDetection is { Success: true, Predictions.Count: > 0 }
                ? rfDetection
                : TrySynthesizeClaudeDatasetDetection(parsed, rfDetection, attempt.RawText, input.SelectedIdType);

        return parsed with
        {
            RoboflowDetection = effectiveDetection
        };
    }

    private static bool LooksLikeTruncatedJson(string? rawText)
    {
        if (string.IsNullOrWhiteSpace(rawText))
        {
            return false;
        }

        string clean = CleanJsonFences(rawText);
        return clean.Contains('{', StringComparison.Ordinal) && !TryIsValidJsonObject(clean);
    }

    private static GovIdForensicsResult BuildClaudeHttpFailureResult(
        ClaudeMessageAttemptResult attempt,
        string pairSha,
        RoboflowWorkflowDetectionResult? rfDetection)
    {
        string msg = attempt.ErrorMessage ?? string.Empty;
        string msgLower = msg.ToLowerInvariant();
        string codeUpper = (attempt.ErrorCode ?? string.Empty).Trim().ToUpperInvariant();

        bool isBillingOrAccountError =
            codeUpper is "CLAUDE_API_KEY_MISSING" or "INSUFFICIENT_CREDITS" or "BILLING_ERROR" or "PROVIDER_UNAVAILABLE" ||
            msgLower.Contains("credit", StringComparison.Ordinal) ||
            msgLower.Contains("balance", StringComparison.Ordinal) ||
            msgLower.Contains("billing", StringComparison.Ordinal) ||
            msgLower.Contains("payment", StringComparison.Ordinal) ||
            msgLower.Contains("purchase", StringComparison.Ordinal) ||
            msgLower.Contains("upgrade", StringComparison.Ordinal) ||
            msgLower.Contains("quota", StringComparison.Ordinal) ||
            msgLower.Contains("rate_limit", StringComparison.Ordinal) ||
            msgLower.Contains("rate limit", StringComparison.Ordinal) ||
            msgLower.Contains("api key", StringComparison.Ordinal) ||
            msgLower.Contains("authentication", StringComparison.Ordinal) ||
            msgLower.Contains("permission", StringComparison.Ordinal) ||
            msgLower.Contains("overload", StringComparison.Ordinal);

        if (isBillingOrAccountError || attempt.HttpStatusCode is 0 or 401 or 402 or 403 or 404 or 429 or >= 500)
        {
            string providerMsg = isBillingOrAccountError && attempt.HttpStatusCode == 400
                ? "Claude Vision verification service is temporarily unavailable due to provider billing or quota limits; proceed with pending manual review."
                : (string.IsNullOrWhiteSpace(msg)
                    ? "Claude Vision verification service is unavailable; proceed with pending manual review."
                    : msg);

            return BuildFailureResult(
                errorCode: "PROVIDER_UNAVAILABLE",
                errorMessage: providerMsg,
                authenticityVerdict: "PROVIDER_UNAVAILABLE",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: true,
                providerUsed: attempt.ModelUsed,
                modelUsed: attempt.ModelUsed,
                roboflowDetection: rfDetection);
        }

        bool isSizeError =
            attempt.HttpStatusCode == 413 ||
            msgLower.Contains("5 mb", StringComparison.Ordinal) ||
            msgLower.Contains("5mb", StringComparison.Ordinal) ||
            msgLower.Contains("exceeds", StringComparison.Ordinal) ||
            msgLower.Contains("too large", StringComparison.Ordinal) ||
            msgLower.Contains("maximum", StringComparison.Ordinal) ||
            msgLower.Contains("max_size", StringComparison.Ordinal);

        if (isSizeError)
        {
            return BuildFailureResult(
                errorCode: "IMAGE_TOO_LARGE",
                errorMessage: "The uploaded Government ID image exceeds the 5 MB AI Vision payload limit. Please upload a smaller or compressed JPEG/PNG image.",
                authenticityVerdict: "IMAGE_TOO_LARGE",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: pairSha,
                requiresPendingManualReview: false,
                providerUsed: attempt.ModelUsed,
                modelUsed: attempt.ModelUsed,
                roboflowDetection: rfDetection);
        }

        bool isClientPayloadError = attempt.HttpStatusCode is 400 or 415 or 422;
        string resolvedClientCode = string.IsNullOrWhiteSpace(attempt.ErrorCode) ||
                                    string.Equals(attempt.ErrorCode, "REQUEST_FAILED", StringComparison.OrdinalIgnoreCase)
            ? "UNREADABLE_OR_BLANK_IMAGE"
            : attempt.ErrorCode!;

        return BuildFailureResult(
            errorCode: isClientPayloadError ? resolvedClientCode : "PROVIDER_UNAVAILABLE",
            errorMessage: string.IsNullOrWhiteSpace(msg)
                ? (isClientPayloadError
                    ? "The uploaded Government ID image payload could not be decoded cleanly by AI Vision. Upload a crisp JPEG or PNG image."
                    : "Claude Vision verification service is unavailable; proceed with pending manual review.")
                : msg,
            authenticityVerdict: isClientPayloadError ? "UNREADABLE_OR_BLANK" : "PROVIDER_UNAVAILABLE",
            detectedIdType: null,
            detectedIdLabel: null,
            matchesSelectedIdType: true,
            frontSlotSide: null,
            backSlotSide: null,
            areSidesIdentical: false,
            imagePairSha256: pairSha,
            requiresPendingManualReview: !isClientPayloadError,
            providerUsed: attempt.ModelUsed,
            modelUsed: attempt.ModelUsed,
            roboflowDetection: rfDetection);
    }

    internal static string BuildForensicSystemPrompt(
        string? selectedIdType,
        bool hasBackBytes = false,
        string? pretrainedDatasetContext = null) =>
        "Strict forensic verifier and OCR transcriber for Philippine Government IDs. " +
        (string.IsNullOrWhiteSpace(selectedIdType)
            ? string.Empty
            : $"Selected category: {selectedIdType} ({FormatIdTypeLabel(selectedIdType)}). ") +
        (string.IsNullOrWhiteSpace(pretrainedDatasetContext)
            ? string.Empty
            : $"{pretrainedDatasetContext.Trim()} ") +
        "MANDATORY RULES:\n" +
        "1. Authenticity: Verify a genuine physical Philippine Government ID. " +
        "Set isGenuineId=false and authenticityVerdict=\"SPECIMEN\" or \"FAKE_OR_AI_GENERATED\" if watermarks (SPECIMEN, SAMPLE, VOID, TEMPLATE), AI artifacts, synthetic overlays, or screen-replay moire appear. " +
        "Set isGenuineId=false and authenticityVerdict=\"NON_ID_DOCUMENT\" for a selfie, receipt, plain note, landscape, or non-ID document.\n" +
        "2. Side orientation: Image 1 MUST be FRONT (frontSlotDetectedSide: \"FRONT\"|\"BACK\"|\"UNKNOWN\"). " +
        (hasBackBytes ? "Image 2 MUST be BACK (backSlotDetectedSide: \"FRONT\"|\"BACK\"|\"UNKNOWN\"). " : string.Empty) +
        "Set areSidesIdentical=true if both slots depict the same image.\n" +
        "3. Category & Bounding Box: Set detectedIdType to canonical key (drivers, philsys, passport, prc, umid, postal, voters, senior_citizen, pwd, sss, tin, philhealth, pagibig, gsis, owwa, solo_parent, barangay, fire, police, rhu, unknown) and detectedIdLabel. Optionally include \"bbox\":{\"x\":500,\"y\":500,\"width\":840,\"height\":540} in 0..1000 image scale locating the Front ID card. Set matchesSelectedIdType=false if the ID differs from the selected category.\n" +
        "4. Visible-only OCR: Transcribe ONLY characters literally visible in pixels. Set any unseen, absent, cropped, or illegible field to null. NEVER guess, compute, or fabricate names, dates, sexes, weights, heights, addresses, phone numbers, or ID numbers. For comma-separated Philippine Government ID / LTO Driver's License addresses (Street/Purok, Barangay, City/Municipality, Province, ZIP), transcribe Street, Barangay, CityOrMunicipality, Province, and Address accurately from visible pixels—never guess or substitute a default municipality (e.g., distinguish ROXAS, MANUKAN, KATIPUNAN, DIPOLOG carefully).\n" +
        "5. Blank/unreadable: If blank, solid color, too blurry, or lacking readable ID text, set unreadable=true and errorCode=\"UNREADABLE_OR_BLANK_IMAGE\".\n" +
        "6. Output ONLY one minified single-line JSON object (no newlines, no pretty indentation, no markdown fences, no prose; keep authenticityReason concise <= 12 words; use flat scalar strings/numbers inside \"fields\" and omit any key in \"fields\" whose value is unseen or null):\n" +
        "{\"unreadable\":false,\"isGenuineId\":true,\"authenticityVerdict\":\"GENUINE_PHYSICAL_ID\",\"authenticityReason\":null," +
        "\"detectedIdType\":\"<canonical key>\",\"detectedIdLabel\":\"<human label>\",\"matchesSelectedIdType\":true," +
        "\"frontSlotDetectedSide\":\"FRONT\",\"backSlotDetectedSide\":\"BACK\",\"areSidesIdentical\":false," +
        "\"bbox\":{\"x\":500,\"y\":500,\"width\":840,\"height\":540}," +
        "\"errorCode\":null,\"confidence\":0.95,\"IdType\":\"<visible ID type code>\"," +
        "\"fields\":{\"IdNumber\":\"...\",\"LicenseNumber\":\"...\",\"FirstName\":\"...\",\"MiddleName\":\"...\"," +
        "\"Surname\":\"...\",\"Suffix\":\"...\",\"FullName\":\"...\",\"DateOfBirth\":\"YYYY-MM-DD\"," +
        "\"ExpirationDate\":\"YYYY-MM-DD\",\"Sex\":\"Male|Female\",\"Street\":\"...\",\"Barangay\":\"...\"," +
        "\"CityOrMunicipality\":\"...\",\"Province\":\"...\",\"Address\":\"...\",\"Weight\":\"...\",\"Height\":\"...\",\"PhoneNumber\":\"...\"}}";

    private static RoboflowWorkflowDetectionResult? TrySynthesizeClaudeDatasetDetection(
        GovIdForensicsResult parsed,
        RoboflowWorkflowDetectionResult? existingRf,
        string? rawClaudeText,
        string? selectedIdType)
    {
        if (!parsed.Success || string.IsNullOrWhiteSpace(rawClaudeText))
        {
            return existingRf;
        }

        string cleanJson = CleanJsonFences(rawClaudeText);
        try
        {
            using var doc = JsonDocument.Parse(cleanJson);
            JsonElement root = doc.RootElement;
            if (!TryGetPropertyCaseInsensitive(root, "bbox", out JsonElement bboxEl) ||
                bboxEl.ValueKind != JsonValueKind.Object)
            {
                return existingRf;
            }

            if (!TryReadDoubleProp(bboxEl, "x", out double x) ||
                !TryReadDoubleProp(bboxEl, "y", out double y) ||
                !TryReadDoubleProp(bboxEl, "width", out double w) ||
                !TryReadDoubleProp(bboxEl, "height", out double h) ||
                w <= 0 || h <= 0)
            {
                return existingRf;
            }

            // Normalize 0..1 boxes into 0..1000 space to align with SVG overlay rendering
            if (x <= 1.0 && y <= 1.0 && w <= 1.0 && h <= 1.0)
            {
                x *= 1000.0;
                y *= 1000.0;
                w *= 1000.0;
                h *= 1000.0;
            }

            string rawClass = parsed.DetectedIdType ?? selectedIdType ?? "unknown";
            string canonical = RoboflowPretrainedDatasets.CanonicalizePhilippineIdClass(rawClass);
            string displayClass = string.Equals(canonical, "drivers", StringComparison.OrdinalIgnoreCase)
                ? "driver"
                : canonical;

            var pred = new RoboflowBoundingBox(
                X: Math.Clamp(Math.Round(x, 2), 0, 1000),
                Y: Math.Clamp(Math.Round(y, 2), 0, 1000),
                Width: Math.Clamp(Math.Round(w, 2), 10, 1000),
                Height: Math.Clamp(Math.Round(h, 2), 10, 1000),
                ClassName: displayClass,
                Confidence: Math.Clamp(parsed.Confidence, 0.0, 1.0),
                ImageWidth: 1000,
                ImageHeight: 1000);

            return new RoboflowWorkflowDetectionResult(
                Success: true,
                RanOnline: true,
                CacheHit: false,
                CacheTtlSeconds: RoboflowPretrainedDatasets.WorkflowCacheTtlSeconds,
                TaskType: "PHILIPPINE_ID_DETECTION",
                DatasetSlug: RoboflowPretrainedDatasets.PhilippineIdsDatasetSlug,
                RequestedClasses: RoboflowPretrainedDatasets.DefaultPhilippineIdClasses,
                TopClass: pred.ClassName,
                TopConfidence: pred.Confidence,
                CanonicalIdType: string.IsNullOrWhiteSpace(canonical) ? parsed.DetectedIdType : canonical,
                AuthTransport: existingRf?.AuthTransport ?? "CLAUDE_EPHEMERAL_DATASET_VISION",
                TransportMode: "CLAUDE_EPHEMERAL_DATASET_VISION",
                Predictions: [pred],
                ErrorCode: null,
                ErrorMessage: null,
                RawJson: existingRf?.RawJson ?? cleanJson);
        }
        catch (JsonException)
        {
            return existingRf;
        }
    }

    private static bool TryReadDoubleProp(JsonElement obj, string key, out double val)
    {
        val = 0.0;
        return TryGetPropertyCaseInsensitive(obj, key, out JsonElement prop) &&
               prop.ValueKind == JsonValueKind.Number &&
               prop.TryGetDouble(out val) &&
               double.IsFinite(val);
    }

    internal static GovIdForensicsResult ParseForensicOcrResponse(
        string rawText,
        string provider,
        string? selectedIdType,
        bool hasBackBytes,
        string imagePairSha256)
    {
        if (string.IsNullOrWhiteSpace(rawText))
        {
            return BuildFailureResult(
                errorCode: "UNREADABLE_OR_BLANK_IMAGE",
                errorMessage: "AI vision OCR returned an empty response.",
                authenticityVerdict: "UNREADABLE_OR_BLANK",
                detectedIdType: null,
                detectedIdLabel: null,
                matchesSelectedIdType: true,
                frontSlotSide: null,
                backSlotSide: null,
                areSidesIdentical: false,
                imagePairSha256: imagePairSha256,
                requiresPendingManualReview: false,
                providerUsed: provider,
                modelUsed: provider);
        }

        string cleanJson = CleanJsonFences(rawText);

        try
        {
            using var doc = JsonDocument.Parse(cleanJson);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return BuildFailureResult(
                    "UNREADABLE_OR_BLANK_IMAGE",
                    "AI response was not a JSON object.",
                    "UNREADABLE_OR_BLANK",
                    null,
                    null,
                    true,
                    null,
                    null,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider);
            }

            bool? unreadable = TryReadOptionalBool(root, "unreadable");
            bool? explicitSuccess = TryReadOptionalBool(root, "success");
            string? reportedErrorCode = TryReadOptionalString(root, "errorCode");
            string? reportedErrorMessage = TryReadOptionalString(root, "errorMessage");
            bool? explicitIsGenuineId = TryReadOptionalBool(root, "isGenuineId");
            string? authenticityVerdict = TryReadOptionalString(root, "authenticityVerdict");
            string? authenticityReason = TryReadOptionalString(root, "authenticityReason");
            string? rawDetectedIdType = TryReadOptionalString(root, "detectedIdType") ?? TryReadOptionalString(root, "IdType");
            string? detectedIdType = CanonicalizeDetectedIdType(rawDetectedIdType);
            string? detectedIdLabel = TryReadOptionalString(root, "detectedIdLabel");
            bool? explicitMatchesSelectedType = TryReadOptionalBool(root, "matchesSelectedIdType");
            string? frontSlotSide = NormalizeSlotSide(TryReadOptionalString(root, "frontSlotDetectedSide"));
            string? backSlotSide = NormalizeSlotSide(TryReadOptionalString(root, "backSlotDetectedSide"));
            bool areSidesIdentical = TryReadOptionalBool(root, "areSidesIdentical") ?? false;

            if (areSidesIdentical || string.Equals(reportedErrorCode, "DUPLICATE_FRONT_BACK_IMAGE", StringComparison.OrdinalIgnoreCase))
            {
                return BuildFailureResult(
                    "DUPLICATE_FRONT_BACK_IMAGE",
                    reportedErrorMessage ?? "Invalid Government ID: The Back ID upload is identical to your Front ID image. Please upload the actual reverse side of your Government ID card.",
                    authenticityVerdict ?? "DUPLICATE_FRONT_BACK_IMAGE",
                    detectedIdType,
                    detectedIdLabel,
                    explicitMatchesSelectedType ?? true,
                    frontSlotSide,
                    backSlotSide,
                    areSidesIdentical: true,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            string verdictUpper = (authenticityVerdict ?? string.Empty).Trim().ToUpperInvariant();
            bool isNonIdVerdict = verdictUpper.Contains("NON_ID", StringComparison.Ordinal) ||
                                  verdictUpper.Contains("SELFIE", StringComparison.Ordinal) ||
                                  verdictUpper.Contains("RECEIPT", StringComparison.Ordinal) ||
                                  verdictUpper.Contains("SCREENSHOT", StringComparison.Ordinal);

            bool isUnreadableVerdict = verdictUpper.Contains("UNREADABLE", StringComparison.Ordinal) ||
                                       verdictUpper.Contains("BLANK", StringComparison.Ordinal);

            bool isFakeVerdict = verdictUpper.Contains("FAKE", StringComparison.Ordinal) ||
                                 verdictUpper.Contains("SPECIMEN", StringComparison.Ordinal) ||
                                 verdictUpper.Contains("AI_GENERATED", StringComparison.Ordinal) ||
                                 verdictUpper.Contains("SYNTHETIC", StringComparison.Ordinal) ||
                                 verdictUpper.Contains("EDITED", StringComparison.Ordinal) ||
                                 verdictUpper.Contains("TEMPLATE", StringComparison.Ordinal) ||
                                 verdictUpper.Contains("TAMPERED", StringComparison.Ordinal);

            bool isUncertainVerdict = !isFakeVerdict &&
                                      !isNonIdVerdict &&
                                      !isUnreadableVerdict &&
                                      (verdictUpper.Contains("UNCERTAIN", StringComparison.Ordinal) ||
                                       verdictUpper.Contains("NEEDS_REVIEW", StringComparison.Ordinal) ||
                                       verdictUpper.Contains("NEEDS_MANUAL_REVIEW", StringComparison.Ordinal) ||
                                       verdictUpper.Contains("PENDING_REVIEW", StringComparison.Ordinal) ||
                                       verdictUpper.Contains("PENDING_MANUAL", StringComparison.Ordinal) ||
                                       verdictUpper.Contains("AMBIGUOUS", StringComparison.Ordinal));

            bool isGenuineFrontVerdict =
                string.Equals(authenticityVerdict, "GENUINE_PHYSICAL_ID", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(authenticityVerdict, "VERIFIED_GENUINE", StringComparison.OrdinalIgnoreCase);

            bool isUnknownFrontExempt = explicitIsGenuineId != false && isGenuineFrontVerdict;

            if (string.Equals(frontSlotSide, "BACK", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(reportedErrorCode, "WRONG_ID_SIDE_FRONT_EXPECTED", StringComparison.OrdinalIgnoreCase) ||
                (string.Equals(frontSlotSide, "UNKNOWN", StringComparison.OrdinalIgnoreCase) &&
                 !isUnknownFrontExempt &&
                 explicitIsGenuineId == false &&
                 !isUncertainVerdict &&
                 !isNonIdVerdict &&
                 !isUnreadableVerdict &&
                 !isFakeVerdict &&
                 unreadable != true &&
                 string.IsNullOrWhiteSpace(reportedErrorCode)))
            {
                bool isExplicitBack = string.Equals(frontSlotSide, "BACK", StringComparison.OrdinalIgnoreCase);
                return BuildFailureResult(
                    "WRONG_ID_SIDE_FRONT_EXPECTED",
                    reportedErrorMessage ?? (isExplicitBack
                        ? "Invalid Government ID: You uploaded the Back side of your Government ID in the Front ID slot. Please upload the Front side showing your photo and identity details."
                        : "Invalid Government ID: The Front ID slot could not be confirmed as the Front side of a physical Government ID."),
                    authenticityVerdict ?? "WRONG_ID_SIDE",
                    detectedIdType,
                    detectedIdLabel,
                    explicitMatchesSelectedType ?? true,
                    frontSlotSide ?? "BACK",
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            if ((hasBackBytes && string.Equals(backSlotSide, "FRONT", StringComparison.OrdinalIgnoreCase)) ||
                string.Equals(reportedErrorCode, "WRONG_ID_SIDE_BACK_EXPECTED", StringComparison.OrdinalIgnoreCase))
            {
                return BuildFailureResult(
                    "WRONG_ID_SIDE_BACK_EXPECTED",
                    reportedErrorMessage ?? "Invalid Government ID: You uploaded the Front side of your Government ID in the Back ID slot. Please upload the Back side of your card.",
                    authenticityVerdict ?? "WRONG_ID_SIDE",
                    detectedIdType,
                    detectedIdLabel,
                    explicitMatchesSelectedType ?? true,
                    frontSlotSide,
                    backSlotSide ?? "FRONT",
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            if (unreadable == true ||
                reportedErrorCode is not null && (
                    reportedErrorCode.Equals("UNREADABLE_OR_BLANK_IMAGE", StringComparison.OrdinalIgnoreCase) ||
                    reportedErrorCode.Equals("INSUFFICIENT_VISIBLE_TEXT", StringComparison.OrdinalIgnoreCase) ||
                    reportedErrorCode.Equals("MISSING_FRONT_IMAGE", StringComparison.OrdinalIgnoreCase) ||
                    reportedErrorCode.Equals("MISSING_BACK_IMAGE", StringComparison.OrdinalIgnoreCase)))
            {
                string code = string.IsNullOrWhiteSpace(reportedErrorCode)
                    ? "UNREADABLE_OR_BLANK_IMAGE"
                    : reportedErrorCode.Trim().ToUpperInvariant();
                return BuildFailureResult(
                    code,
                    reportedErrorMessage ?? "The uploaded Government ID image is blank, blurry, or contains no readable text.",
                    authenticityVerdict ?? "UNREADABLE_OR_BLANK",
                    detectedIdType,
                    detectedIdLabel,
                    explicitMatchesSelectedType ?? true,
                    frontSlotSide,
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            if (string.Equals(reportedErrorCode, "NON_ID_DOCUMENT", StringComparison.OrdinalIgnoreCase) ||
                (explicitIsGenuineId == false && isNonIdVerdict) ||
                isNonIdVerdict)
            {
                return BuildFailureResult(
                    "NON_ID_DOCUMENT",
                    reportedErrorMessage ?? BuildNonIdMessage(authenticityReason),
                    authenticityVerdict ?? "NON_ID_DOCUMENT",
                    detectedIdType,
                    detectedIdLabel,
                    explicitMatchesSelectedType ?? true,
                    frontSlotSide,
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            if (isUnreadableVerdict)
            {
                return BuildFailureResult(
                    "UNREADABLE_OR_BLANK_IMAGE",
                    reportedErrorMessage ?? "The uploaded Government ID image is blank, blurry, or contains no readable text.",
                    authenticityVerdict ?? "UNREADABLE_OR_BLANK",
                    detectedIdType,
                    detectedIdLabel,
                    explicitMatchesSelectedType ?? true,
                    frontSlotSide,
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            if (string.Equals(reportedErrorCode, "FAKE_OR_AI_GENERATED_ID", StringComparison.OrdinalIgnoreCase) ||
                isFakeVerdict ||
                (explicitIsGenuineId == false && !isUncertainVerdict))
            {
                return BuildFailureResult(
                    "FAKE_OR_AI_GENERATED_ID",
                    reportedErrorMessage ?? BuildFakeIdMessage(authenticityReason),
                    authenticityVerdict ?? "FAKE_OR_AI_GENERATED",
                    detectedIdType,
                    detectedIdLabel,
                    explicitMatchesSelectedType ?? true,
                    frontSlotSide,
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            string? effectiveDetectedForMatch = detectedIdType ?? TryReadOptionalString(root, "IdType");
            bool isEquivalentOrNonConflicting =
                RoboflowPretrainedDatasets.AreEquivalentIdClasses(selectedIdType, effectiveDetectedForMatch) ||
                !IsCanonicalIdTypeConflict(selectedIdType, effectiveDetectedForMatch);
            bool canonicalConflict = IsCanonicalIdTypeConflict(selectedIdType, effectiveDetectedForMatch);

            if (canonicalConflict ||
                (explicitMatchesSelectedType == false && !isEquivalentOrNonConflicting) ||
                (string.Equals(reportedErrorCode, "WRONG_GOVERNMENT_ID_TYPE", StringComparison.OrdinalIgnoreCase) &&
                 (string.IsNullOrWhiteSpace(effectiveDetectedForMatch) || !isEquivalentOrNonConflicting)))
            {
                string detectedLabel = !string.IsNullOrWhiteSpace(detectedIdLabel)
                    ? detectedIdLabel!
                    : FormatIdTypeLabel(effectiveDetectedForMatch);
                return BuildFailureResult(
                    "WRONG_GOVERNMENT_ID_TYPE",
                    reportedErrorMessage ?? $"Invalid Government ID: The uploaded image appears to be a {detectedLabel}, which does not match your selected Government ID type ({FormatIdTypeLabel(selectedIdType)}). Please upload the matching ID or change your selected ID type.",
                    authenticityVerdict ?? "WRONG_GOVERNMENT_ID_TYPE",
                    detectedIdType,
                    detectedIdLabel,
                    matchesSelectedIdType: false,
                    frontSlotSide,
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            if (explicitSuccess == false && !isUncertainVerdict)
            {
                string fallbackCode = string.IsNullOrWhiteSpace(reportedErrorCode)
                    ? "UNREADABLE_OR_BLANK_IMAGE"
                    : reportedErrorCode.Trim().ToUpperInvariant();
                return BuildFailureResult(
                    fallbackCode,
                    reportedErrorMessage ?? "The uploaded Government ID image could not be verified.",
                    authenticityVerdict ?? "REJECTED",
                    detectedIdType,
                    detectedIdLabel,
                    true,
                    frontSlotSide,
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            double? rootConfidence = null;
            if (TryGetPropertyCaseInsensitive(root, "confidence", out var confProp) &&
                confProp.ValueKind == JsonValueKind.Number &&
                confProp.TryGetDouble(out var parsedRootConf) &&
                double.IsFinite(parsedRootConf))
            {
                rootConfidence = Math.Clamp(parsedRootConf, 0.0, 1.0);
            }

            JsonElement? nestedFieldsObj = null;
            foreach (string containerKey in new[] { "fields", "extractedFields", "data" })
            {
                if (TryGetPropertyCaseInsensitive(root, containerKey, out var candidateObj) &&
                    candidateObj.ValueKind == JsonValueKind.Object)
                {
                    nestedFieldsObj = candidateObj;
                    break;
                }
            }

            var fields = new Dictionary<string, ExtractedFieldDto>(StringComparer.OrdinalIgnoreCase);
            var explicitConfidences = new List<double>();

            foreach (var coreKey in CoreIdFields)
            {
                var parsed = TryExtractBestField(root, nestedFieldsObj, coreKey, rootConfidence);
                if (parsed.HasValue)
                {
                    fields[coreKey] = parsed.Value.Field;
                    if (parsed.Value.HasExplicitConfidence)
                    {
                        explicitConfidences.Add(parsed.Value.Field.Confidence);
                    }
                }
            }

            int visibleIdentityFieldCount = fields.Count(kvp =>
                !string.Equals(kvp.Key, "RawText", StringComparison.OrdinalIgnoreCase));

            if (visibleIdentityFieldCount == 0)
            {
                if (isUncertainVerdict)
                {
                    return BuildFailureResult(
                        "PENDING_MANUAL_REVIEW",
                        reportedErrorMessage ?? authenticityReason ?? "Government ID authenticity is uncertain due to glare or lighting; proceed with pending manual review.",
                        authenticityVerdict ?? "NEEDS_REVIEW",
                        detectedIdType,
                        detectedIdLabel,
                        true,
                        frontSlotSide,
                        backSlotSide,
                        false,
                        imagePairSha256,
                        requiresPendingManualReview: true,
                        provider,
                        provider,
                        authenticityReason);
                }

                return BuildFailureResult(
                    "UNREADABLE_OR_BLANK_IMAGE",
                    "No readable identification fields were visible in the uploaded image.",
                    authenticityVerdict ?? "UNREADABLE_OR_BLANK",
                    detectedIdType,
                    detectedIdLabel,
                    true,
                    frontSlotSide,
                    backSlotSide,
                    false,
                    imagePairSha256,
                    false,
                    provider,
                    provider,
                    authenticityReason);
            }

            string? GetVisible(string key) =>
                fields.TryGetValue(key, out var dto) && !string.IsNullOrWhiteSpace(dto.Value)
                    ? dto.Value
                    : null;

            double computedConfidence = explicitConfidences.Count > 0
                ? Math.Clamp(Math.Round(explicitConfidences.Average(), 4), 0.0, 1.0)
                : (rootConfidence ?? 0.0);

            string? parsedIdType = CleanSentinelText(TryReadOptionalString(root, "IdType"));
            string? rawVisibleText = GetVisible("RawText");
            string canonicalDetected = CanonicalizeIdCategory(detectedIdType ?? parsedIdType ?? selectedIdType);
            bool matchesSelectedIdType = string.IsNullOrWhiteSpace(selectedIdType) ||
                                         canonicalDetected == "unknown" ||
                                         RoboflowPretrainedDatasets.AreEquivalentIdClasses(selectedIdType, canonicalDetected) ||
                                         RoboflowPretrainedDatasets.AreEquivalentIdClasses(selectedIdType, detectedIdType) ||
                                         !IsCanonicalIdTypeConflict(selectedIdType, detectedIdType ?? parsedIdType);

            string? street = GetVisible("Street");
            string? barangay = GetVisible("Barangay");
            string? cityOrMunicipality = GetVisible("CityOrMunicipality");
            string? province = GetVisible("Province");
            string? address = GetVisible("Address");

            if (!string.IsNullOrWhiteSpace(address) &&
                (street is null || barangay is null || cityOrMunicipality is null || province is null))
            {
                (street, barangay, cityOrMunicipality, province) = ApplyPhilippineAddressFallback(
                    address,
                    street,
                    barangay,
                    cityOrMunicipality,
                    province);
            }

            var fieldsDto = new AiOcrFieldsDto
            {
                IdType = parsedIdType is not null
                    ? (string.Equals(parsedIdType, "driver", StringComparison.OrdinalIgnoreCase)
                        ? NormalizeIdTypeCode(parsedIdType)
                        : parsedIdType)
                    : NormalizeIdTypeCode(detectedIdType ?? selectedIdType),
                FirstName = GetVisible("FirstName"),
                MiddleName = GetVisible("MiddleName"),
                Surname = GetVisible("Surname"),
                Suffix = GetVisible("Suffix"),
                FullName = GetVisible("FullName"),
                DateOfBirth = GetVisible("DateOfBirth"),
                Age = GetVisible("Age"),
                ExpirationDate = GetVisible("ExpirationDate"),
                Sex = NormalizeVisibleSex(GetVisible("Sex")),
                LicenseNumber = GetVisible("LicenseNumber"),
                IdNumber = GetVisible("IdNumber"),
                Barangay = barangay,
                Street = street,
                CityOrMunicipality = cityOrMunicipality,
                Province = province,
                Address = address,
                Weight = GetVisible("Weight"),
                Height = GetVisible("Height"),
                PhoneNumber = GetVisible("PhoneNumber"),
                RawText = rawVisibleText ?? rawText,
                ExtractedFields = fields
            };

            List<string> warnings = isUncertainVerdict
                ? [authenticityReason ?? "AI authenticity check was uncertain due to glare or lighting; flagged for manual review."]
                : [];

            return new GovIdForensicsResult(
                Success: true,
                IsGenuineId: isUncertainVerdict ? false : (explicitIsGenuineId ?? true),
                AuthenticityVerdict: string.IsNullOrWhiteSpace(authenticityVerdict) ? "GENUINE_PHYSICAL_ID" : authenticityVerdict!,
                AuthenticityReason: authenticityReason,
                DetectedIdType: canonicalDetected == "unknown" ? detectedIdType : canonicalDetected,
                DetectedIdLabel: detectedIdLabel ?? FormatIdTypeLabel(canonicalDetected),
                MatchesSelectedIdType: matchesSelectedIdType,
                FrontSlotDetectedSide: frontSlotSide,
                BackSlotDetectedSide: backSlotSide,
                AreSidesIdentical: false,
                ImagePairSha256: imagePairSha256,
                RequiresPendingManualReview: isUncertainVerdict,
                ErrorCode: null,
                ErrorMessage: null,
                ProviderUsed: provider,
                ModelUsed: provider,
                Confidence: computedConfidence,
                RawJson: cleanJson,
                Fields: fieldsDto,
                RawText: rawVisibleText ?? rawText,
                Warnings: warnings);
        }
        catch (JsonException)
        {
            return BuildFailureResult(
                "UNREADABLE_OR_BLANK_IMAGE",
                "AI OCR response could not be parsed as structured JSON.",
                "UNREADABLE_OR_BLANK",
                null,
                null,
                true,
                null,
                null,
                false,
                imagePairSha256,
                false,
                provider,
                provider);
        }
    }

    private static string BuildNonIdMessage(string? authenticityReason) =>
        string.IsNullOrWhiteSpace(authenticityReason)
            ? "Invalid Government ID: The uploaded image does not appear to be a valid Philippine Government ID document."
            : $"Invalid Government ID: The uploaded image does not appear to be a valid Philippine Government ID document ({authenticityReason}).";

    private static string BuildFakeIdMessage(string? authenticityReason) =>
        string.IsNullOrWhiteSpace(authenticityReason)
            ? "Invalid Government ID: Security validation flagged this upload as a fabricated, altered, specimen, or AI-generated image. Please upload clear photos of your real physical Government ID."
            : $"Invalid Government ID: Security validation flagged this upload as a fabricated, altered, specimen, or AI-generated image ({authenticityReason}). Please upload clear photos of your real physical Government ID.";

    private static GovIdForensicsResult BuildFailureResult(
        string errorCode,
        string errorMessage,
        string authenticityVerdict,
        string? detectedIdType,
        string? detectedIdLabel,
        bool matchesSelectedIdType,
        string? frontSlotSide,
        string? backSlotSide,
        bool areSidesIdentical,
        string? imagePairSha256,
        bool requiresPendingManualReview,
        string providerUsed,
        string? modelUsed,
        string? authenticityReason = null,
        RoboflowWorkflowDetectionResult? roboflowDetection = null) =>
        new(
            Success: false,
            IsGenuineId: false,
            AuthenticityVerdict: authenticityVerdict,
            AuthenticityReason: authenticityReason ?? errorMessage,
            DetectedIdType: detectedIdType,
            DetectedIdLabel: detectedIdLabel,
            MatchesSelectedIdType: matchesSelectedIdType,
            FrontSlotDetectedSide: frontSlotSide,
            BackSlotDetectedSide: backSlotSide,
            AreSidesIdentical: areSidesIdentical,
            ImagePairSha256: imagePairSha256,
            RequiresPendingManualReview: requiresPendingManualReview,
            ErrorCode: errorCode,
            ErrorMessage: errorMessage,
            ProviderUsed: providerUsed,
            ModelUsed: modelUsed,
            Confidence: 0.0,
            RawJson: "{}",
            Fields: null,
            RawText: null,
            Warnings: [errorMessage],
            RoboflowDetection: roboflowDetection);

    internal static string ComputeImagePairSha256(byte[]? frontBytes, byte[]? backBytes)
    {
        byte[] frontHash = frontBytes is { Length: > 0 } ? SHA256.HashData(frontBytes) : [];
        byte[] backHash = backBytes is { Length: > 0 } ? SHA256.HashData(backBytes) : [];
        string combined = $"{Convert.ToHexString(frontHash)}|{Convert.ToHexString(backHash)}";
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(combined))).ToLowerInvariant();
    }

    private static string? CanonicalizeDetectedIdType(string? detectedIdType)
    {
        if (string.IsNullOrWhiteSpace(detectedIdType))
        {
            return null;
        }

        string trimmed = detectedIdType.Trim();
        string rfCanonical = RoboflowPretrainedDatasets.CanonicalizePhilippineIdClass(trimmed);
        return rfCanonical switch
        {
            "drivers" when trimmed.Equals("driver", StringComparison.OrdinalIgnoreCase) ||
                           trimmed.Equals("drivers", StringComparison.OrdinalIgnoreCase) => "drivers",
            "postal" when trimmed.Equals("postal", StringComparison.OrdinalIgnoreCase) => "postal",
            "umid" when trimmed.Equals("umid", StringComparison.OrdinalIgnoreCase) => "umid",
            _ => trimmed
        };
    }

    internal static string CanonicalizeIdCategory(string? idType)
    {
        if (string.IsNullOrWhiteSpace(idType))
        {
            return "unknown";
        }

        string rfCanonical = RoboflowPretrainedDatasets.CanonicalizePhilippineIdClass(idType);
        string s = string.IsNullOrWhiteSpace(rfCanonical)
            ? idType.Trim().ToLowerInvariant()
            : rfCanonical;

        return s switch
        {
            var x when x == "dl" || x.Contains("driver", StringComparison.Ordinal) || x.Contains("lto", StringComparison.Ordinal) => "drivers",
            var x when x.Contains("philsys", StringComparison.Ordinal) || x.Contains("national", StringComparison.Ordinal) || x.Contains("ephilid", StringComparison.Ordinal) || x.Contains("e-philid", StringComparison.Ordinal) || x.Contains("philid", StringComparison.Ordinal) || x.Contains("psa", StringComparison.Ordinal) => "philsys",
            var x when x.Contains("passport", StringComparison.Ordinal) || x.Contains("dfa", StringComparison.Ordinal) => "passport",
            var x when x.Contains("prc", StringComparison.Ordinal) || x.Contains("professional", StringComparison.Ordinal) => "prc",
            var x when x.Contains("umid", StringComparison.Ordinal) => "umid",
            var x when x.Contains("postal", StringComparison.Ordinal) || x.Contains("phlpost", StringComparison.Ordinal) || x.Contains("philpost", StringComparison.Ordinal) => "postal",
            var x when x.Contains("voter", StringComparison.Ordinal) || x.Contains("comelec", StringComparison.Ordinal) => "voters",
            var x when x.Contains("senior", StringComparison.Ordinal) || x.Contains("osca", StringComparison.Ordinal) => "senior_citizen",
            var x when x.Contains("pwd", StringComparison.Ordinal) || x.Contains("disability", StringComparison.Ordinal) || x.Contains("ncda", StringComparison.Ordinal) => "pwd",
            var x when x.Contains("sss", StringComparison.Ordinal) => "sss",
            var x when x is "tin" or "tin_id" or "tin id" || x.Contains("bir", StringComparison.Ordinal) || x.Contains("taxpayer", StringComparison.Ordinal) => "tin",
            var x when x.Contains("philhealth", StringComparison.Ordinal) => "philhealth",
            var x when x.Contains("pagibig", StringComparison.Ordinal) || x.Contains("pag-ibig", StringComparison.Ordinal) || x.Contains("hdmf", StringComparison.Ordinal) => "pagibig",
            var x when x.Contains("gsis", StringComparison.Ordinal) => "gsis",
            var x when x.Contains("owwa", StringComparison.Ordinal) => "owwa",
            var x when x.Contains("solo", StringComparison.Ordinal) => "solo_parent",
            var x when x.Contains("barangay", StringComparison.Ordinal) || x.Contains("brgy", StringComparison.Ordinal) => "barangay",
            var x when x.Contains("fire", StringComparison.Ordinal) || x.Contains("bfp", StringComparison.Ordinal) => "fire",
            var x when x.Contains("police", StringComparison.Ordinal) || x.Contains("pnp", StringComparison.Ordinal) => "police",
            var x when x.Contains("rhu", StringComparison.Ordinal) || x.Contains("medic", StringComparison.Ordinal) || x.Contains("doh", StringComparison.Ordinal) => "rhu",
            _ => "unknown"
        };
    }

    internal static bool IsCanonicalIdTypeConflict(string? selectedIdType, string? detectedIdType)
    {
        if (RoboflowPretrainedDatasets.AreEquivalentIdClasses(selectedIdType, detectedIdType))
        {
            return false;
        }

        string selectedCanonical = CanonicalizeIdCategory(selectedIdType);
        string detectedCanonical = CanonicalizeIdCategory(detectedIdType);
        return selectedCanonical != "unknown" &&
               detectedCanonical != "unknown" &&
               !RoboflowPretrainedDatasets.AreEquivalentIdClasses(selectedCanonical, detectedCanonical) &&
               !string.Equals(selectedCanonical, detectedCanonical, StringComparison.OrdinalIgnoreCase);
    }

    internal static string FormatIdTypeLabel(string? idType) =>
        CanonicalizeIdCategory(idType) switch
        {
            "drivers" => "Philippine Driver's License (LTO)",
            "philsys" => "PhilSys National ID",
            "passport" => "Philippine Passport (DFA)",
            "prc" => "PRC Professional ID",
            "umid" => "Unified Multi-Purpose ID (UMID)",
            "postal" => "Philippine Postal ID",
            "voters" => "COMELEC Voter's ID",
            "senior_citizen" => "Senior Citizen ID (OSCA)",
            "pwd" => "PWD ID (NCDA)",
            "sss" => "SSS ID",
            "tin" => "BIR TIN ID",
            "philhealth" => "PhilHealth ID",
            "pagibig" => "Pag-IBIG Loyalty Card",
            "gsis" => "GSIS eCard",
            "owwa" => "OWWA ID",
            "solo_parent" => "Solo Parent ID",
            "barangay" => "Barangay ID",
            "fire" => "BFP Fire Responder ID",
            "police" => "PNP Police ID",
            "rhu" => "RHU Medical ID",
            _ => string.IsNullOrWhiteSpace(idType) ? "Government ID" : idType.Trim()
        };

    internal static string NormalizeIdTypeCode(string? idType) =>
        CanonicalizeIdCategory(
            RoboflowPretrainedDatasets.CanonicalizePhilippineIdClass(idType) is { Length: > 0 } rfClass
                ? rfClass
                : idType) switch
        {
            "drivers" => "DRIVERS_LICENSE",
            "philsys" => "PH_NATIONAL_ID",
            "passport" => "PASSPORT",
            "prc" => "PRC_ID",
            "umid" => "UMID",
            "postal" => "POSTAL_ID",
            "voters" => "VOTERS_ID",
            "senior_citizen" => "SENIOR_CITIZEN_ID",
            "pwd" => "PWD_ID",
            "sss" => "SSS_ID",
            "tin" => "TIN_ID",
            "philhealth" => "PHILHEALTH_ID",
            "pagibig" => "PAGIBIG_ID",
            "gsis" => "GSIS_ID",
            "owwa" => "OWWA_ID",
            "solo_parent" => "SOLO_PARENT_ID",
            "barangay" => "BARANGAY_ID",
            "fire" => "BFP_ID",
            "police" => "PNP_ID",
            "rhu" => "RHU_ID",
            _ => "UNKNOWN"
        };

    internal static string NormalizeClaudeMime(string mime) =>
        mime.Trim().ToLowerInvariant() switch
        {
            "image/png" => "image/png",
            "image/webp" => "image/webp",
            "image/gif" => "image/gif",
            _ => "image/jpeg"
        };

    internal static string CleanJsonFences(string input)
    {
        if (string.IsNullOrWhiteSpace(input))
        {
            return string.Empty;
        }

        string? fencedInner = TryExtractMarkdownFenceInner(input);
        if (!string.IsNullOrWhiteSpace(fencedInner) &&
            TryFindValidJsonObject(fencedInner, out string? fencedObject))
        {
            return fencedObject!;
        }

        if (TryFindValidJsonObject(input, out string? rawObject))
        {
            return rawObject!;
        }

        return (fencedInner ?? input).Trim();
    }

    private static string? TryExtractMarkdownFenceInner(string input)
    {
        int fenceStart = input.IndexOf("```", StringComparison.Ordinal);
        if (fenceStart < 0)
        {
            return null;
        }

        int contentStart = fenceStart + 3;
        int fenceEnd = input.IndexOf("```", contentStart, StringComparison.Ordinal);
        string inner = fenceEnd >= 0
            ? input[contentStart..fenceEnd]
            : input[contentStart..];

        string trimmedStart = inner.TrimStart();
        if (trimmedStart.StartsWith("json", StringComparison.OrdinalIgnoreCase))
        {
            if (trimmedStart.Length == 4 || char.IsWhiteSpace(trimmedStart[4]) || trimmedStart[4] == '{')
            {
                trimmedStart = trimmedStart[4..];
            }
        }
        else
        {
            int newlineIdx = trimmedStart.IndexOfAny(['\r', '\n']);
            if (newlineIdx >= 0 && trimmedStart[..newlineIdx].IndexOf('{') < 0)
            {
                trimmedStart = trimmedStart[(newlineIdx + 1)..];
            }
        }

        return trimmedStart.Trim();
    }

    private static bool TryFindValidJsonObject(string text, out string? jsonObject)
    {
        int scanFrom = 0;
        while (scanFrom < text.Length)
        {
            int start = text.IndexOf('{', scanFrom);
            if (start < 0)
            {
                break;
            }

            int depth = 0;
            bool inString = false;
            bool escaped = false;
            bool closed = false;

            for (int i = start; i < text.Length; i++)
            {
                char c = text[i];
                if (inString)
                {
                    if (escaped)
                    {
                        escaped = false;
                    }
                    else if (c == '\\')
                    {
                        escaped = true;
                    }
                    else if (c == '"')
                    {
                        inString = false;
                    }

                    continue;
                }

                if (c == '"')
                {
                    inString = true;
                }
                else if (c == '{')
                {
                    depth++;
                }
                else if (c == '}')
                {
                    depth--;
                    if (depth == 0)
                    {
                        string candidate = text[start..(i + 1)];
                        if (TryIsValidJsonObject(candidate))
                        {
                            jsonObject = candidate;
                            return true;
                        }

                        scanFrom = i + 1;
                        closed = true;
                        break;
                    }
                }
            }

            if (!closed)
            {
                scanFrom = start + 1;
            }
        }

        jsonObject = null;
        return false;
    }

    private static bool TryIsValidJsonObject(string candidate)
    {
        try
        {
            using var doc = JsonDocument.Parse(candidate);
            return doc.RootElement.ValueKind == JsonValueKind.Object;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    internal static (string MimeType, string Base64Data) ParseDataUrl(string? dataUrl)
    {
        if (string.IsNullOrWhiteSpace(dataUrl))
            return ("image/jpeg", string.Empty);

        string trimmed = dataUrl.Trim();
        if (trimmed.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            int semiIdx = trimmed.IndexOf(';');
            int commaIdx = trimmed.IndexOf(',');
            if (semiIdx > 5 && commaIdx > semiIdx)
            {
                string mime = trimmed[5..semiIdx];
                string base64 = trimmed[(commaIdx + 1)..];
                return (mime, base64);
            }
        }

        byte[] decoded = TryDecodeBase64(trimmed);
        return (InferImageMimeFromBytes(decoded), trimmed);
    }

    internal static string InferImageMimeFromBytes(byte[]? bytes)
    {
        if (bytes is null || bytes.Length < 4)
        {
            return "image/jpeg";
        }

        if (bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47)
        {
            return "image/png";
        }

        if (bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
        {
            return "image/jpeg";
        }

        if (bytes.Length >= 12 &&
            bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
            bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50)
        {
            return "image/webp";
        }

        if (bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x38)
        {
            return "image/gif";
        }

        return "image/jpeg";
    }

    internal static byte[] TryDecodeDataUrlBytes(string? dataUrlOrBase64)
    {
        var (_, b64) = ParseDataUrl(dataUrlOrBase64);
        return TryDecodeBase64(b64);
    }

    internal static byte[] TryDecodeBase64(string? base64)
    {
        if (string.IsNullOrWhiteSpace(base64)) return [];
        try
        {
            return Convert.FromBase64String(base64.Trim());
        }
        catch
        {
            return [];
        }
    }

    internal static bool TryGetPropertyCaseInsensitive(JsonElement obj, string propertyName, out JsonElement value)
    {
        if (obj.ValueKind == JsonValueKind.Object)
        {
            if (obj.TryGetProperty(propertyName, out value))
                return true;

            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, propertyName, StringComparison.OrdinalIgnoreCase))
                {
                    value = prop.Value;
                    return true;
                }
            }
        }

        value = default;
        return false;
    }

    internal static bool? TryReadOptionalBool(JsonElement obj, string propertyName) =>
        TryGetPropertyCaseInsensitive(obj, propertyName, out var prop)
            ? prop.ValueKind switch
            {
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                JsonValueKind.String when bool.TryParse(prop.GetString(), out bool parsed) => parsed,
                _ => null
            }
            : null;

    internal static string? TryReadOptionalString(JsonElement obj, string propertyName) =>
        TryGetPropertyCaseInsensitive(obj, propertyName, out var prop) && prop.ValueKind == JsonValueKind.String
            ? CleanSentinelText(prop.GetString())
            : null;

    private static string? NormalizeSlotSide(string? side)
    {
        if (string.IsNullOrWhiteSpace(side)) return null;
        string upper = side.Trim().ToUpperInvariant();
        return upper switch
        {
            "FRONT" or "DATA-PAGE" or "DATAPAGE" or "DOCUMENT" => "FRONT",
            "BACK" or "REVERSE" => "BACK",
            "UNKNOWN" => "UNKNOWN",
            _ => upper
        };
    }

    private static (ExtractedFieldDto Field, bool HasExplicitConfidence)? TryExtractBestField(
        JsonElement root,
        JsonElement? nestedFieldsObj,
        string canonicalKey,
        double? rootConfidence)
    {
        if (nestedFieldsObj.HasValue && TryGetPropertyCaseInsensitive(nestedFieldsObj.Value, canonicalKey, out var nestedEl))
        {
            var parsed = ReadFieldProperty(nestedEl, rootConfidence);
            if (parsed.HasValue) return parsed;
        }

        if (TryGetPropertyCaseInsensitive(root, canonicalKey, out var rootEl))
        {
            var parsed = ReadFieldProperty(rootEl, rootConfidence);
            if (parsed.HasValue) return parsed;
        }

        if (FieldAliases.TryGetValue(canonicalKey, out var aliases))
        {
            foreach (string alias in aliases)
            {
                if (nestedFieldsObj.HasValue && TryGetPropertyCaseInsensitive(nestedFieldsObj.Value, alias, out var aliasNestedEl))
                {
                    var parsed = ReadFieldProperty(aliasNestedEl, rootConfidence);
                    if (parsed.HasValue) return parsed;
                }

                if (TryGetPropertyCaseInsensitive(root, alias, out var aliasRootEl))
                {
                    var parsed = ReadFieldProperty(aliasRootEl, rootConfidence);
                    if (parsed.HasValue) return parsed;
                }
            }
        }

        return null;
    }

    private static (ExtractedFieldDto Field, bool HasExplicitConfidence)? ReadFieldProperty(
        JsonElement element,
        double? rootConfidence)
    {
        if (element.ValueKind == JsonValueKind.Object)
        {
            string? rawVal = null;
            if (TryGetPropertyCaseInsensitive(element, "value", out var valProp))
            {
                rawVal = ReadScalarJsonValue(valProp);
            }

            string? cleaned = CleanSentinelText(rawVal);
            if (string.IsNullOrWhiteSpace(cleaned))
                return null;

            bool hasExplicitConf = false;
            double conf = rootConfidence ?? 0.0;
            if (TryGetPropertyCaseInsensitive(element, "confidence", out var confProp) &&
                confProp.ValueKind == JsonValueKind.Number &&
                confProp.TryGetDouble(out var parsedConf) &&
                double.IsFinite(parsedConf))
            {
                conf = Math.Clamp(parsedConf, 0.0, 1.0);
                hasExplicitConf = true;
            }

            return (new ExtractedFieldDto(cleaned, conf), hasExplicitConf);
        }

        string? scalar = CleanSentinelText(ReadScalarJsonValue(element));
        if (string.IsNullOrWhiteSpace(scalar))
            return null;

        return (new ExtractedFieldDto(scalar, rootConfidence ?? 0.0), false);
    }

    private static string? ReadScalarJsonValue(JsonElement element) =>
        element.ValueKind switch
        {
            JsonValueKind.String => element.GetString(),
            JsonValueKind.Number => element.GetRawText(),
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            _ => null
        };

    internal static (string? Street, string? Barangay, string? CityOrMunicipality, string? Province) ApplyPhilippineAddressFallback(
        string? address,
        string? street,
        string? barangay,
        string? cityOrMunicipality,
        string? province)
    {
        if (string.IsNullOrWhiteSpace(address) ||
            (street is not null && barangay is not null && cityOrMunicipality is not null && province is not null))
        {
            return (street, barangay, cityOrMunicipality, province);
        }

        List<string?> segments = [.. address
            .Split(',', StringSplitOptions.TrimEntries)
            .Select(CleanSentinelText)];

        if (segments.Count > 0 && IsFourDigitPostalCode(segments[^1]))
        {
            segments.RemoveAt(segments.Count - 1);
        }

        if (segments.Count == 0)
        {
            return (street, barangay, cityOrMunicipality, province);
        }

        bool lastLooksLikeProvince = segments[^1] is { } lastSegment && IsProvinceLike(lastSegment);
        bool hasProvinceSegment = lastLooksLikeProvince || (segments.Count >= 2 && province is null);

        int cityIndex;
        if (hasProvinceSegment)
        {
            int provinceIndex = segments.Count - 1;
            province ??= segments[provinceIndex];
            cityIndex = provinceIndex - 1;
        }
        else
        {
            cityIndex = segments.Count - 1;
        }

        if (cityIndex >= 0)
        {
            cityOrMunicipality ??= segments[cityIndex];
        }

        int barangayIndex = cityIndex - 1;
        if (barangayIndex >= 0)
        {
            barangay ??= segments[barangayIndex];
        }

        if (street is null && barangayIndex > 0)
        {
            string[] streetParts = [.. segments
                .Take(barangayIndex)
                .Where(static segment => !string.IsNullOrWhiteSpace(segment))
                .Select(static segment => segment!)];

            if (streetParts.Length > 0)
            {
                street = string.Join(", ", streetParts);
            }
        }

        return (street, barangay, cityOrMunicipality, province);
    }

    private static bool IsFourDigitPostalCode(string? segment) =>
        segment is { Length: 4 } && segment.All(char.IsAsciiDigit);

    private static bool IsProvinceLike(string segment) =>
        segment.Contains("ZAMBOANGA", StringComparison.OrdinalIgnoreCase) ||
        segment.Contains("PROVINCE", StringComparison.OrdinalIgnoreCase) ||
        segment.Contains("DEL NORTE", StringComparison.OrdinalIgnoreCase) ||
        segment.Contains("DEL SUR", StringComparison.OrdinalIgnoreCase) ||
        segment.Contains("SIBUGAY", StringComparison.OrdinalIgnoreCase);

    private static string? CleanSentinelText(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;

        string trimmed = raw.Trim();
        return SentinelEmptyTokens.Contains(trimmed) ? null : trimmed;
    }

    private static string? NormalizeVisibleSex(string? sex)
    {
        if (string.IsNullOrWhiteSpace(sex))
            return null;

        string trimmed = sex.Trim();
        if (trimmed.Equals("M", StringComparison.OrdinalIgnoreCase) ||
            trimmed.Equals("Male", StringComparison.OrdinalIgnoreCase))
            return "Male";

        if (trimmed.Equals("F", StringComparison.OrdinalIgnoreCase) ||
            trimmed.Equals("Female", StringComparison.OrdinalIgnoreCase))
            return "Female";

        return trimmed;
    }
}

public class ClaudeFaceToGovIdMatchStrategy(
    IConfiguration configuration,
    IClaudeMessagesClient? claudeClient = null,
    IOptions<VerificationTokenOptions>? tokenOptions = null,
    ILogger<ClaudeFaceToGovIdMatchStrategy>? logger = null,
    IRoboflowWorkflowStrategy? roboflowWorkflowStrategy = null) : IFaceToGovIdMatchStrategy
{
    private const int MinimumBlurVariance = 80;
    private const double MinimumLivenessConfidence = 0.70;
    private const double DefaultFaceToIdThreshold = 0.72;

    private readonly IClaudeMessagesClient _claudeClient =
        claudeClient ?? new ClaudeMessagesClient(null, configuration, NullLogger<ClaudeMessagesClient>.Instance);

    private readonly ILogger<ClaudeFaceToGovIdMatchStrategy> _logger =
        logger ?? NullLogger<ClaudeFaceToGovIdMatchStrategy>.Instance;

    private readonly IRoboflowWorkflowStrategy _roboflowWorkflowStrategy =
        roboflowWorkflowStrategy ?? new RoboflowServerlessWorkflowStrategy(null, configuration);

    public async Task<FaceToGovIdMatchResult> EvaluateMatchAsync(
        FaceToGovIdMatchInput input,
        CancellationToken ct = default)
    {
        if (input.FrontIdBytes is null || input.FrontIdBytes.Length == 0)
        {
            return BuildFailure(
                errorCode: "MISSING_FRONT_IMAGE",
                errorMessage: "Front Government ID image is required for Face-to-Gov-ID verification.",
                providerUsed: "DeterministicBiometricPreFlight",
                modelUsed: null,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: false,
                geometryVerdict: "MISSING_FRONT_ID",
                diagnostics: ["FrontIdBytes were empty."]);
        }

        if (input.LiveFacialBytes is null || input.LiveFacialBytes.Length == 0)
        {
            return BuildFailure(
                errorCode: "LIVENESS_SPOOF_REJECTED",
                errorMessage: "Live facial capture image is required for biometric verification.",
                providerUsed: "DeterministicBiometricPreFlight",
                modelUsed: null,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: false,
                geometryVerdict: "NO_LIVE_FACIAL_FRAME",
                diagnostics: ["LiveFacialBytes were empty."]);
        }

        if (input.BlurVariance < MinimumBlurVariance)
        {
            return BuildFailure(
                errorCode: "LIVENESS_SPOOF_REJECTED",
                errorMessage: $"Facial frame optical sharpness ({input.BlurVariance}) is below the minimum anti-spoofing threshold ({MinimumBlurVariance}).",
                providerUsed: "DeterministicBiometricPreFlight",
                modelUsed: null,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: false,
                geometryVerdict: "LOW_BLUR_VARIANCE",
                diagnostics: [$"BlurVariance={input.BlurVariance} < {MinimumBlurVariance}"]);
        }

        if (input.LivenessConfidence > 0.0 && input.LivenessConfidence < MinimumLivenessConfidence)
        {
            return BuildFailure(
                errorCode: "LIVENESS_SPOOF_REJECTED",
                errorMessage: $"Optical liveness confidence ({input.LivenessConfidence:F2}) is below the required threshold ({MinimumLivenessConfidence:F2}).",
                providerUsed: "DeterministicBiometricPreFlight",
                modelUsed: null,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: false,
                geometryVerdict: "LOW_LIVENESS_CONFIDENCE",
                diagnostics: [$"LivenessConfidence={input.LivenessConfidence:F2} < {MinimumLivenessConfidence:F2}"]);
        }

        var extraPoseFrames = ExtractPoseFramesForInspection(
            input.PoseFramesJson,
            input.LiveFacialBytes,
            out bool isStaticSpoof,
            out string? staticReason);

        if (isStaticSpoof)
        {
            return BuildFailure(
                errorCode: "LIVENESS_SPOOF_REJECTED",
                errorMessage: staticReason ?? "Static single-photo upload cannot satisfy live 4-pose liveness verification.",
                providerUsed: "DeterministicBiometricPreFlight",
                modelUsed: null,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: false,
                geometryVerdict: "STATIC_UPLOAD_REJECTED",
                diagnostics: [staticReason ?? "Static upload marker or duplicated pose frames detected."]);
        }

        if (!_claudeClient.IsConfigured)
        {
            return BuildFailure(
                errorCode: "PROVIDER_UNAVAILABLE",
                errorMessage: "Claude Vision biometric service is unavailable; registration may proceed with pending manual review.",
                providerUsed: _claudeClient.PrimaryModel,
                modelUsed: _claudeClient.PrimaryModel,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: true,
                geometryVerdict: "PROVIDER_UNAVAILABLE",
                diagnostics: ["Claude API key is not configured."]);
        }

        RoboflowWorkflowDetectionResult? rfFaceDetection = null;
        RoboflowWorkflowDetectionResult? rfIdPortraitDetection = null;
        if (_roboflowWorkflowStrategy.IsFaceWorkflowConfigured)
        {
            try
            {
                Task<RoboflowWorkflowDetectionResult> liveFaceTask = _roboflowWorkflowStrategy.DetectFaceAsync(
                    new RoboflowWorkflowImageInput(input.LiveFacialBytes, input.LiveFacialMimeType),
                    ct);
                Task<RoboflowWorkflowDetectionResult> idFaceTask = _roboflowWorkflowStrategy.DetectFaceAsync(
                    new RoboflowWorkflowImageInput(input.FrontIdBytes, input.FrontIdMimeType),
                    ct);

                await Task.WhenAll(liveFaceTask, idFaceTask);
                rfFaceDetection = await liveFaceTask;
                rfIdPortraitDetection = await idFaceTask;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Roboflow face workflow detection failed; continuing with Claude pretrained face dataset priors.");
            }
        }

        string faceDatasetContext = _roboflowWorkflowStrategy.GetPretrainedDatasetPromptContext(
            "FACE_DETECTION",
            null,
            rfFaceDetection);

        if (rfIdPortraitDetection is { Predictions.Count: > 0 } &&
            rfIdPortraitDetection.Predictions.OrderByDescending(p => p.Confidence).FirstOrDefault() is { } topIdFace)
        {
            faceDatasetContext +=
                $"\nDetected Front ID portrait bounding box ROI (class={topIdFace.ClassName}, conf={topIdFace.Confidence:F2}, center=({topIdFace.X:F0},{topIdFace.Y:F0}), size={topIdFace.Width:F0}x{topIdFace.Height:F0}).";
        }

        string systemPromptText = string.IsNullOrWhiteSpace(faceDatasetContext)
            ? BuildBiometricMatchSystemPrompt()
            : $"{BuildBiometricMatchSystemPrompt()}\n{faceDatasetContext}";

        const int maxAnthropicBase64Length = 5_242_880;
        string frontIdBase64 = Convert.ToBase64String(input.FrontIdBytes);
        string liveFacialBase64 = Convert.ToBase64String(input.LiveFacialBytes);
        if (frontIdBase64.Length > maxAnthropicBase64Length || liveFacialBase64.Length > maxAnthropicBase64Length)
        {
            return BuildFailure(
                errorCode: "IMAGE_TOO_LARGE",
                errorMessage: "Uploaded Government ID or live facial capture exceeds the 5 MB AI Vision base64 payload limit.",
                providerUsed: "DeterministicBiometricPreFlight",
                modelUsed: null,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: false,
                geometryVerdict: "IMAGE_TOO_LARGE",
                diagnostics: ["Image base64 length exceeded 5,242,880 bytes."]);
        }

        var contentBlocks = new List<object>
        {
            new
            {
                type = "image",
                source = new
                {
                    type = "base64",
                    media_type = SharedGovIdForensicsEvaluator.NormalizeClaudeMime(input.FrontIdMimeType),
                    data = frontIdBase64
                }
            },
            new
            {
                type = "image",
                source = new
                {
                    type = "base64",
                    media_type = SharedGovIdForensicsEvaluator.NormalizeClaudeMime(input.LiveFacialMimeType),
                    data = liveFacialBase64
                }
            }
        };

        foreach (var (bytes, mime) in extraPoseFrames)
        {
            string poseBase64 = Convert.ToBase64String(bytes);
            if (poseBase64.Length > maxAnthropicBase64Length)
            {
                continue;
            }

            contentBlocks.Add(new
            {
                type = "image",
                source = new
                {
                    type = "base64",
                    media_type = SharedGovIdForensicsEvaluator.NormalizeClaudeMime(mime),
                    data = poseBase64
                }
            });
        }

        contentBlocks.Add(new
        {
            type = "text",
            text = "Image 1 is the Front Government ID card portrait. Image 2 is the live camera CENTER frame" +
                   (extraPoseFrames.Count > 0 ? $" followed by {extraPoseFrames.Count} additional live pose frame(s)." : ".") +
                   " Evaluate human liveness (reject printed photo, phone screen replay, or mask) and compare whether the live person matches the portrait photo on the Front Government ID."
        });

        var payloadWithoutModel = new Dictionary<string, object>
        {
            ["max_tokens"] = 768,
            ["temperature"] = 0.0,
            ["system"] = new object[]
            {
                new
                {
                    type = "text",
                    text = systemPromptText,
                    cache_control = new { type = "ephemeral" }
                }
            },
            ["messages"] = new object[]
            {
                new
                {
                    role = "user",
                    content = contentBlocks.ToArray()
                }
            }
        };

        ClaudeMessageAttemptResult attempt;
        try
        {
            attempt = await _claudeClient.SendMessagesAsync(payloadWithoutModel, ct, input.PreferredModel);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning("Claude Face-to-Gov-ID match request failed ({Message}).", ex.Message);
            return BuildFailure(
                errorCode: "PROVIDER_UNAVAILABLE",
                errorMessage: "Claude Vision biometric matching service is temporarily unavailable; proceed with pending manual review.",
                providerUsed: _claudeClient.PrimaryModel,
                modelUsed: _claudeClient.PrimaryModel,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: true,
                geometryVerdict: "PROVIDER_UNAVAILABLE",
                diagnostics: [ex.Message],
                roboflowFaceDetection: rfFaceDetection);
        }

        if (!attempt.Success)
        {
            return BuildFailure(
                errorCode: "PROVIDER_UNAVAILABLE",
                errorMessage: attempt.ErrorMessage ?? "Claude Vision biometric service is unavailable; proceed with pending manual review.",
                providerUsed: attempt.ModelUsed,
                modelUsed: attempt.ModelUsed,
                isLiveHuman: false,
                faceToIdSimilarity: 0.0,
                requiresPendingManualReview: true,
                geometryVerdict: "PROVIDER_UNAVAILABLE",
                diagnostics: [attempt.ErrorCode ?? "PROVIDER_UNAVAILABLE"],
                roboflowFaceDetection: rfFaceDetection);
        }

        double threshold = ResolveSimilarityThreshold();
        return ParseClaudeFaceMatchResponse(
            attempt.RawText ?? string.Empty,
            attempt.ModelUsed,
            threshold,
            input.IdVerificationToken) with
        {
            RoboflowFaceDetection = rfFaceDetection
        };
    }

    private double ResolveSimilarityThreshold()
    {
        double? fromOptions = tokenOptions?.Value?.FaceToIdMatchThreshold;
        if (fromOptions is > 0.0 and <= 1.0)
        {
            return fromOptions.Value;
        }

        string? rawConfig = configuration[$"{VerificationTokenOptions.SectionName}:FaceToIdMatchThreshold"];
        if (double.TryParse(rawConfig, NumberStyles.Float, CultureInfo.InvariantCulture, out double parsed) &&
            parsed is > 0.0 and <= 1.0)
        {
            return parsed;
        }

        return DefaultFaceToIdThreshold;
    }

    private static string BuildBiometricMatchSystemPrompt() =>
        "You are a forensic facial biometric liveness and 1:1 identity verification engine.\n" +
        "Compare the portrait photograph printed on the Government ID (Image 1) with the live camera facial capture frame(s) (Image 2+).\n" +
        "1. Verify anti-spoofing liveness (isLiveHuman): set false if the live frame shows a photo-of-a-photo, phone/monitor screen replay, bezel, moire pattern, or synthetic mask.\n" +
        "2. Compute faceToIdSimilarity between 0.0 and 1.0 representing facial structure & identity consistency between Image 1 portrait and Image 2+ live face.\n" +
        "3. Return ONLY valid JSON (no markdown fences, no prose):\n" +
        "{\"isLiveHuman\": true|false, \"faceToIdSimilarity\": <0.0-1.0>, \"verdict\": \"LIVE_FACE_ID_MATCHED\"|\"LIVENESS_SPOOF_REJECTED\"|\"FACE_TO_ID_MISMATCH\", \"spoofIndicators\": [<string>], \"reason\": \"<concise 1-sentence justification>\", \"confidence\": <0.0-1.0>}";

    private static FaceToGovIdMatchResult ParseClaudeFaceMatchResponse(
        string rawText,
        string modelUsed,
        double threshold,
        string? idVerificationToken)
    {
        if (string.IsNullOrWhiteSpace(rawText))
        {
            return BuildFailure(
                "LIVENESS_SPOOF_REJECTED",
                "Biometric matching engine returned an empty response.",
                modelUsed,
                modelUsed,
                false,
                0.0,
                false,
                "EMPTY_AI_RESPONSE",
                ["Empty Claude biometric JSON response."]);
        }

        string cleanJson = SharedGovIdForensicsEvaluator.CleanJsonFences(rawText);
        try
        {
            using var doc = JsonDocument.Parse(cleanJson);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return BuildFailure(
                    "LIVENESS_SPOOF_REJECTED",
                    "Biometric matching response was not a structured JSON object.",
                    modelUsed,
                    modelUsed,
                    false,
                    0.0,
                    false,
                    "INVALID_AI_RESPONSE",
                    ["Non-object JSON payload."]);
            }

            bool isLiveHuman = SharedGovIdForensicsEvaluator.TryReadOptionalBool(root, "isLiveHuman") ?? false;
            string verdict = SharedGovIdForensicsEvaluator.TryReadOptionalString(root, "verdict") ?? string.Empty;
            string? reason = SharedGovIdForensicsEvaluator.TryReadOptionalString(root, "reason");

            double similarity = 0.0;
            if (SharedGovIdForensicsEvaluator.TryGetPropertyCaseInsensitive(root, "faceToIdSimilarity", out var simProp) &&
                simProp.ValueKind == JsonValueKind.Number &&
                simProp.TryGetDouble(out double parsedSim) &&
                double.IsFinite(parsedSim))
            {
                similarity = Math.Clamp(Math.Round(parsedSim, 4), 0.0, 1.0);
            }

            double confidence = similarity;
            if (SharedGovIdForensicsEvaluator.TryGetPropertyCaseInsensitive(root, "confidence", out var confProp) &&
                confProp.ValueKind == JsonValueKind.Number &&
                confProp.TryGetDouble(out double parsedConf) &&
                double.IsFinite(parsedConf))
            {
                confidence = Math.Clamp(Math.Round(parsedConf, 4), 0.0, 1.0);
            }

            var diagnostics = new List<string>();
            if (SharedGovIdForensicsEvaluator.TryGetPropertyCaseInsensitive(root, "spoofIndicators", out var spoofArr) &&
                spoofArr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in spoofArr.EnumerateArray())
                {
                    if (item.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(item.GetString()))
                    {
                        diagnostics.Add(item.GetString()!.Trim());
                    }
                }
            }

            if (!string.IsNullOrWhiteSpace(reason))
            {
                diagnostics.Add(reason!);
            }

            string verdictUpper = verdict.Trim().ToUpperInvariant();
            bool isSpoofVerdict = verdictUpper.Contains("SPOOF", StringComparison.Ordinal) ||
                                  verdictUpper.Contains("REPLAY", StringComparison.Ordinal) ||
                                  verdictUpper.Contains("MASK", StringComparison.Ordinal);

            if (!isLiveHuman || isSpoofVerdict)
            {
                return BuildFailure(
                    "LIVENESS_SPOOF_REJECTED",
                    reason ?? "Live facial liveness check rejected the capture due to suspected static photo, screen replay, or spoof presentation.",
                    modelUsed,
                    modelUsed,
                    false,
                    similarity,
                    false,
                    string.IsNullOrWhiteSpace(verdict) ? "LIVENESS_SPOOF_REJECTED" : verdict,
                    diagnostics);
            }

            if (similarity < threshold)
            {
                return BuildFailure(
                    "FACE_TO_ID_MISMATCH",
                    reason ?? $"Live facial scan similarity ({similarity:F2}) is below the required threshold ({threshold:F2}) against your uploaded Government ID portrait. Please ensure good lighting and retake your 4-pose capture.",
                    modelUsed,
                    modelUsed,
                    true,
                    similarity,
                    false,
                    string.IsNullOrWhiteSpace(verdict) ? "FACE_TO_ID_MISMATCH" : verdict,
                    diagnostics);
            }

            bool hasTokenFormat = !string.IsNullOrWhiteSpace(idVerificationToken) && idVerificationToken.Contains('.');
            return new FaceToGovIdMatchResult(
                Success: true,
                IsLiveHuman: true,
                IsFaceMatchedToId: true,
                FaceToIdSimilarity: similarity,
                IsAutoApproveEligible: hasTokenFormat,
                RequiresPendingManualReview: false,
                FacialVerificationToken: null,
                ErrorCode: null,
                ErrorMessage: null,
                ProviderUsed: modelUsed,
                ModelUsed: modelUsed,
                AuthenticityConfidence: confidence,
                GeometryVerdict: string.IsNullOrWhiteSpace(verdict) ? "LIVE_FACE_ID_MATCHED" : verdict,
                Diagnostics: diagnostics);
        }
        catch (JsonException)
        {
            return BuildFailure(
                "LIVENESS_SPOOF_REJECTED",
                "Biometric matching engine returned malformed JSON.",
                modelUsed,
                modelUsed,
                false,
                0.0,
                false,
                "INVALID_AI_RESPONSE",
                ["Malformed JSON returned by Claude biometric match."]);
        }
    }

    private static List<(byte[] Bytes, string MimeType)> ExtractPoseFramesForInspection(
        string? poseFramesJson,
        byte[] centerBytes,
        out bool isStaticSpoof,
        out string? staticReason)
    {
        isStaticSpoof = false;
        staticReason = null;
        var extraFrames = new List<(byte[] Bytes, string MimeType)>();

        if (string.IsNullOrWhiteSpace(poseFramesJson))
        {
            return extraFrames;
        }

        try
        {
            using var doc = JsonDocument.Parse(poseFramesJson);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return extraFrames;
            }

            if (SharedGovIdForensicsEvaluator.TryReadOptionalBool(root, "isStaticUpload") == true)
            {
                isStaticSpoof = true;
                staticReason = "Static single-photo upload cannot satisfy live 4-pose liveness verification.";
                return extraFrames;
            }

            string? captureSource = SharedGovIdForensicsEvaluator.TryReadOptionalString(root, "captureSource");
            if (string.Equals(captureSource, "static_upload", StringComparison.OrdinalIgnoreCase))
            {
                isStaticSpoof = true;
                staticReason = "Static single-photo upload cannot satisfy live 4-pose liveness verification.";
                return extraFrames;
            }

            JsonElement poseContainer = root;
            if (SharedGovIdForensicsEvaluator.TryGetPropertyCaseInsensitive(root, "poses", out var posesObj) &&
                posesObj.ValueKind == JsonValueKind.Object)
            {
                poseContainer = posesObj;
            }
            else if (SharedGovIdForensicsEvaluator.TryGetPropertyCaseInsensitive(root, "bestFrames", out var bestObj) &&
                     bestObj.ValueKind == JsonValueKind.Object)
            {
                poseContainer = bestObj;
            }

            var distinctHashes = new HashSet<string>(StringComparer.Ordinal);
            distinctHashes.Add(Convert.ToHexString(SHA256.HashData(centerBytes)));

            int poseFrameCount = 0;
            foreach (string poseKey in new[] { "CENTER", "RIGHT", "LEFT", "BLINK" })
            {
                if (!SharedGovIdForensicsEvaluator.TryGetPropertyCaseInsensitive(poseContainer, poseKey, out var poseEl))
                {
                    continue;
                }

                string? dataUrl = poseEl.ValueKind == JsonValueKind.String
                    ? poseEl.GetString()
                    : (poseEl.ValueKind == JsonValueKind.Object
                        ? (SharedGovIdForensicsEvaluator.TryReadOptionalString(poseEl, "bestFrameDataUrl") ??
                           SharedGovIdForensicsEvaluator.TryReadOptionalString(poseEl, "frameDataUrl"))
                        : null);

                if (string.IsNullOrWhiteSpace(dataUrl))
                {
                    continue;
                }

                var (mime, b64) = SharedGovIdForensicsEvaluator.ParseDataUrl(dataUrl);
                byte[] decoded = SharedGovIdForensicsEvaluator.TryDecodeBase64(b64);
                if (decoded.Length == 0)
                {
                    continue;
                }

                poseFrameCount += 1;
                distinctHashes.Add(Convert.ToHexString(SHA256.HashData(decoded)));
                if (!string.Equals(poseKey, "CENTER", StringComparison.OrdinalIgnoreCase) &&
                    !decoded.AsSpan().SequenceEqual(centerBytes))
                {
                    extraFrames.Add((decoded, mime));
                }
            }

            if (poseFrameCount >= 2 && distinctHashes.Count == 1)
            {
                isStaticSpoof = true;
                staticReason = "All pose slots contain identical image bytes; live multi-angle 4-pose video capture is required.";
                return [];
            }
        }
        catch (JsonException)
        {
            // Ignore malformed optional pose metadata and rely on primary live frame bytes.
        }

        return extraFrames;
    }

    private static FaceToGovIdMatchResult BuildFailure(
        string errorCode,
        string errorMessage,
        string providerUsed,
        string? modelUsed,
        bool isLiveHuman,
        double faceToIdSimilarity,
        bool requiresPendingManualReview,
        string geometryVerdict,
        List<string> diagnostics,
        RoboflowWorkflowDetectionResult? roboflowFaceDetection = null) =>
        new(
            Success: false,
            IsLiveHuman: isLiveHuman,
            IsFaceMatchedToId: false,
            FaceToIdSimilarity: faceToIdSimilarity,
            IsAutoApproveEligible: false,
            RequiresPendingManualReview: requiresPendingManualReview,
            FacialVerificationToken: null,
            ErrorCode: errorCode,
            ErrorMessage: errorMessage,
            ProviderUsed: providerUsed,
            ModelUsed: modelUsed,
            AuthenticityConfidence: 0.0,
            GeometryVerdict: geometryVerdict,
            Diagnostics: diagnostics,
            RoboflowFaceDetection: roboflowFaceDetection);
}
