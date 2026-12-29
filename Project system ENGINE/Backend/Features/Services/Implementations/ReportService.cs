// [Layer: Backend/Services/Implementations]
// Responsibility: Implements incident report ingestion, validation, agency routing, and image retrieval using Universal Lambdas (=>).
// Zero emojis.

using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.IncidentVision;
using Backend.Features.Services.Interfaces;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Features.Services.Implementations;

public class ReportService(
    IReportRepository reportRepo,
    IUserRepository userRepo,
    IAuditLogRepository auditRepo,
    IIncidentSceneAiAnalysisStrategy? incidentVisionStrategy = null,
    IIncidentAutoApprovalStrategy? incidentAutoApprovalStrategy = null,
    AppDbContext? db = null,
    IIncidentClosureAiStrategy? closureAiStrategy = null,
    IAlertRepository? alertRepo = null,
    IStandbyResponderAutoDispatchStrategy? standbyDispatchStrategy = null,
    ISettingsRepository? settingsRepo = null,
    IConfiguration? configuration = null,
    IInvestigationStatusTransitionStrategy? investigationStatusStrategy = null,
    ITacticalRealtimePublisher? realtimePublisher = null,
    IReportEditPolicyStrategy? reportEditPolicy = null) : IReportService
{
    private readonly IIncidentSceneAiAnalysisStrategy _incidentVisionStrategy =
        incidentVisionStrategy ?? new DualStageIncidentSceneAiStrategy();
    private readonly IInvestigationStatusTransitionStrategy _investigationStatusStrategy =
        investigationStatusStrategy ?? new InvestigationStatusTransitionStrategy();
    private readonly IReportEditPolicyStrategy _reportEditPolicy =
        reportEditPolicy ?? new DefaultReportEditPolicyStrategy();

    public Task<IncidentImageAiAnalysisResponseDto> AnalyzeIncidentImageAsync(
        AnalyzeIncidentImageRequest request,
        CancellationToken ct = default) =>
        _incidentVisionStrategy.AnalyzeAsync(request, ct);

    public async Task<ReportResponse> CreateReportAsync(Guid reporterId, CreateReportRequest request, string reportsRootPath, CancellationToken ct = default, string? submittedIpAddress = null)
    {
        if (request.ClientRequestId is Guid cid && cid != Guid.Empty && db is not null)
        {
            Report? existingReport = await db.Reports
                .AsNoTracking()
                .Include(r => r.AllocatedUnit)
                .FirstOrDefaultAsync(r => r.ClientRequestId == cid && r.ReporterId == reporterId, ct);
            if (existingReport is not null)
            {
                return await MapSingleReportAsync(existingReport, ct);
            }
        }

        string sanitizedTitle = Truncate(InputSanitizer.Sanitize(request.Title), 200);
        if (string.IsNullOrWhiteSpace(sanitizedTitle))
        {
            throw new ArgumentException("Incident title cannot be empty.");
        }

        if (!OpenLocationCodeHelper.TryResolveCoordinates(
                request.Latitude,
                request.Longitude,
                request.LocationLabel,
                out double resolvedLatitude,
                out double resolvedLongitude))
        {
            throw new ArgumentException("Valid GPS coordinates (non-zero latitude and longitude) or a valid Plus Code are required.");
        }

        string sanitizedNote = Truncate(InputSanitizer.Sanitize(request.Note), 2000);
        string rawLocationLabel = Truncate(InputSanitizer.Sanitize(request.LocationLabel), 255);
        string sanitizedLocationLabel = OpenLocationCodeHelper.FormatWithPlusCode(
            resolvedLatitude,
            resolvedLongitude,
            rawLocationLabel);

        var reporter = await userRepo.GetByIdAsync(reporterId, ct);
        bool isResponderReporter = reporter?.Role == UserRole.Responder;

        List<TaggedColleagueDto> taggedColleagues = [];
        if (request.TaggedColleagueIds is { Count: > 0 })
        {
            var (colleaguesOk, colleaguesError, resolved) = await ValidateAndResolveTaggedColleaguesAsync(
                request.TaggedColleagueIds,
                reporter?.Role ?? UserRole.Civilian,
                reporter?.Unit ?? ResponderUnitType.None,
                expectedUnit: null,
                ct);
            if (!colleaguesOk)
                throw new UnauthorizedAccessException(colleaguesError ?? "Colleague tagging is strictly restricted to active same-unit responders.");

            taggedColleagues = resolved;
        }

        string? imagePath = null;
        if (!string.IsNullOrWhiteSpace(request.ImageDataUrl))
        {
            imagePath = await CaptureStorageHelper.SavePngDataUrlAsync(request.ImageDataUrl, reportsRootPath, "REPORT", ct);
            if (string.IsNullOrWhiteSpace(imagePath))
            {
                throw new ArgumentException("Uploaded image could not be stored (must be valid PNG/JPEG/WebP under 5 MB).");
            }
        }

        IncidentCategory safeCategory = Enum.IsDefined(request.Category) ? request.Category : IncidentCategory.VehicularAccident;
        IncidentSeverity safeSeverity = Enum.IsDefined(request.Severity) ? request.Severity : IncidentSeverity.Medium;

        IncidentImageAiAnalysisResponseDto? aiAnalysis = null;
        bool hasCompletePreAnalyzedFields =
            !string.IsNullOrWhiteSpace(request.RoboflowPrediction) &&
            !string.IsNullOrWhiteSpace(request.ClaudeSituationSummary) &&
            !string.IsNullOrWhiteSpace(request.PointerIconType);
        bool hasAnyPreAnalyzedField =
            !string.IsNullOrWhiteSpace(request.RoboflowPrediction) ||
            !string.IsNullOrWhiteSpace(request.ClaudeSituationSummary) ||
            !string.IsNullOrWhiteSpace(request.PointerIconType);

        string? normalizedCaptureSource = NormalizeCaptureSource(request.CaptureSource);
        string? resolvedPlusCode = OpenLocationCodeHelper.TryExtractLeadingPlusCode(sanitizedLocationLabel, out string leadingPlusCode)
            ? leadingPlusCode
            : OpenLocationCodeHelper.Encode(resolvedLatitude, resolvedLongitude, 11);
        string? sanitizedForwardIp = SanitizeOptionalField(submittedIpAddress, 64);
        if (!string.IsNullOrWhiteSpace(request.ImageDataUrl) &&
            (!hasCompletePreAnalyzedFields || incidentAutoApprovalStrategy is not null))
        {
            aiAnalysis = await _incidentVisionStrategy.AnalyzeAsync(
                new AnalyzeIncidentImageRequest(
                    ImageDataUrl: request.ImageDataUrl,
                    TitleHint: sanitizedTitle,
                    NoteHint: sanitizedNote,
                    CategoryHint: safeCategory.ToString(),
                    CaptureSource: normalizedCaptureSource,
                    IsBlurry: request.IsBlurry,
                    Latitude: resolvedLatitude,
                    Longitude: resolvedLongitude,
                    GpsAccuracyMeters: request.GpsAccuracyMeters,
                    PlusCode: resolvedPlusCode,
                    LocationLabel: sanitizedLocationLabel,
                    CameraFovMode: null,
                    SubmittedIpAddress: sanitizedForwardIp),
                ct);
        }

        if (!isResponderReporter && aiAnalysis is not null && aiAnalysis.IsGenuineIncident)
        {
            if (Enum.TryParse<IncidentCategory>(aiAnalysis.DetectedCategory, ignoreCase: true, out var aiCategory) &&
                Enum.IsDefined(aiCategory))
            {
                safeCategory = aiCategory;
            }
            else if (ClaudeHaikuIncidentVisionStrategy.TryParseIncidentCategoryLabel(aiAnalysis.DetectedCategory, out var mappedAiCategory))
            {
                safeCategory = mappedAiCategory;
            }

            if (Enum.TryParse<IncidentSeverity>(aiAnalysis.RecommendedSeverity, ignoreCase: true, out var aiSeverity) &&
                Enum.IsDefined(aiSeverity))
            {
                safeSeverity = aiSeverity;
            }
        }

        bool isBlurryReport = (request.IsBlurry ?? false) || (aiAnalysis?.IsBlurryImage == true);
        bool isOfflineManualReview =
            aiAnalysis is not null &&
            aiAnalysis.RoboflowOnline == false &&
            aiAnalysis.ClaudeOnline == false &&
            !aiAnalysis.IsNonIncidentRejection;
        bool isNonIncidentAi =
            !isOfflineManualReview &&
            (!isBlurryReport || (aiAnalysis?.IsNonIncidentRejection == true)) &&
            ((aiAnalysis is not null &&
              (aiAnalysis.IsNonIncidentRejection ||
               !aiAnalysis.IsGenuineIncident ||
               ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(aiAnalysis.DetectedCategory))) ||
             (aiAnalysis is null &&
              !string.IsNullOrWhiteSpace(request.ClaudeIncidentCategory) &&
              ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(request.ClaudeIncidentCategory)));

        bool preferServerAnalysis = incidentAutoApprovalStrategy is not null && aiAnalysis is not null;

        string roboflowModelId = SanitizeOptionalField(
            preferServerAnalysis
                ? aiAnalysis!.RoboflowModelId
                : (request.RoboflowModelId ?? aiAnalysis?.RoboflowModelId ?? RoboflowServerlessAccidentDetectionStrategy.DefaultModelId),
            120) ?? RoboflowServerlessAccidentDetectionStrategy.DefaultModelId;
        string? roboflowPrediction = SanitizeOptionalField(
            preferServerAnalysis
                ? aiAnalysis!.RoboflowPrediction
                : (request.RoboflowPrediction ?? aiAnalysis?.RoboflowPrediction),
            64);
        double? roboflowConfidence = preferServerAnalysis
            ? aiAnalysis!.RoboflowConfidence
            : (request.RoboflowConfidence ?? aiAnalysis?.RoboflowConfidence);
        bool roboflowNeedsReview = preferServerAnalysis
            ? aiAnalysis!.RoboflowNeedsReview
            : (request.RoboflowNeedsReview ?? aiAnalysis?.RoboflowNeedsReview ?? true);
        string? claudeModelUsed = SanitizeOptionalField(
            preferServerAnalysis
                ? aiAnalysis!.ClaudeModelUsed
                : (request.ClaudeModelUsed ?? aiAnalysis?.ClaudeModelUsed),
            64);
        string? rawDetectedCategory = preferServerAnalysis
            ? aiAnalysis!.DetectedCategory
            : (request.ClaudeIncidentCategory ?? aiAnalysis?.DetectedCategory);
        string? claudeIncidentCategory = isNonIncidentAi
            ? "NonIncident"
            : SanitizeOptionalField(
                !string.IsNullOrWhiteSpace(rawDetectedCategory) &&
                !ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(rawDetectedCategory)
                    ? rawDetectedCategory
                    : safeCategory.ToString(),
                64);
        string? claudeSituationSummary = SanitizeOptionalField(
            preferServerAnalysis
                ? aiAnalysis!.SituationDescription
                : (request.ClaudeSituationSummary ?? aiAnalysis?.SituationDescription),
            1000);
        string? claudeVisibleHazards = SanitizeOptionalField(
            preferServerAnalysis
                ? aiAnalysis!.VisibleHazards
                : (request.ClaudeVisibleHazards ?? aiAnalysis?.VisibleHazards),
            600);
        string? claudeUncertaintyNotes = SanitizeOptionalField(
            preferServerAnalysis
                ? aiAnalysis!.UncertaintyNotes
                : (request.ClaudeUncertaintyNotes ?? aiAnalysis?.UncertaintyNotes),
            600);
        bool isOnlineClaudeAnalysis = aiAnalysis is not null && aiAnalysis.ClaudeRanOnline;
        string? rawPointerIcon = preferServerAnalysis
            ? aiAnalysis!.PointerIconType
            : (request.PointerIconType ?? aiAnalysis?.PointerIconType);
        string resolvedPointerIcon = isNonIncidentAi
            ? "non-incident"
            : (isOnlineClaudeAnalysis
                ? ClaudeHaikuIncidentVisionStrategy.NormalizePointerIconType(
                    rawPointerIcon,
                    claudeIncidentCategory ?? safeCategory.ToString())
                : ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
                    claudeIncidentCategory ?? safeCategory.ToString(),
                    sanitizedTitle,
                    sanitizedNote,
                    rawPointerIcon));
        string pointerIconType = isNonIncidentAi
            ? "non-incident"
            : (SanitizeOptionalField(resolvedPointerIcon, 40)
                ?? ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
                    safeCategory.ToString(),
                    sanitizedTitle,
                    sanitizedNote));

        bool isHardwareGeolocated = request.IsHardwareGeolocated ?? false;
        bool requiresManualReviewOverride = !isHardwareGeolocated;

        IncidentAutoApprovalDecision? autoDecision = !isResponderReporter &&
                                                     incidentAutoApprovalStrategy is not null &&
                                                     !string.IsNullOrWhiteSpace(imagePath)
            ? incidentAutoApprovalStrategy.Evaluate(new IncidentAutoApprovalContext(
                HasImage: true,
                IsBlurry: isBlurryReport,
                IsGenuineIncident: aiAnalysis?.IsGenuineIncident ?? false,
                DetectedCategory: claudeIncidentCategory,
                RoboflowAuthTransport: aiAnalysis?.RoboflowAuthTransport,
                RoboflowPrediction: roboflowPrediction,
                RoboflowConfidence: roboflowConfidence,
                RoboflowNeedsReview: roboflowNeedsReview,
                ClaudeRanOnline: aiAnalysis?.ClaudeRanOnline ?? false,
                ClaudeModelUsed: claudeModelUsed,
                ClaudeSituationSummary: claudeSituationSummary,
                ClaudeUncertaintyNotes: claudeUncertaintyNotes))
            : null;

        bool aiAutoApproved = !isResponderReporter && !isBlurryReport && !requiresManualReviewOverride && (autoDecision?.AutoApproved ?? false);
        string aiVerificationStatus = isResponderReporter
            ? "AWAITING_ADMIN_MANUAL_APPROVAL"
            : (isNonIncidentAi
                ? (autoDecision?.AiVerificationStatus ?? ClaudeIncidentAutoApprovalStrategy.StatusNonIncidentFlagged)
                : (isBlurryReport || requiresManualReviewOverride
                    ? ClaudeIncidentAutoApprovalStrategy.StatusPendingManualReview
                    : (autoDecision?.AiVerificationStatus ?? "AWAITING_MANUAL_REVIEW")));

        string? aiAnalysisJson = (aiAnalysis is not null || hasAnyPreAnalyzedField || autoDecision is not null || isResponderReporter)
            ? SerializeAiAnalysisJson(
                roboflowModelId,
                roboflowPrediction,
                roboflowConfidence,
                roboflowNeedsReview,
                claudeModelUsed,
                claudeIncidentCategory,
                claudeSituationSummary,
                claudeVisibleHazards,
                claudeUncertaintyNotes,
                pointerIconType,
                aiVerificationStatus,
                aiAutoApproved)
            : null;

        List<string>? explicitFieldAgencies = NormalizeFieldResponderAgencies(request.RequestedResponderAgencies);
        List<string>? aiRecommendedFieldAgencies = !isNonIncidentAi
            ? NormalizeFieldResponderAgencies(aiAnalysis?.RecommendedAgencies)
            : null;
        List<string>? effectiveRequestedAgencies = explicitFieldAgencies ?? aiRecommendedFieldAgencies;

        string refCode = $"RESQ-{DateTime.UtcNow:yyyyMMdd}-{Guid.NewGuid():N}"[..22].ToUpperInvariant();
        string? explicitRequestedAgency = await ResolveExplicitRequestedAgencyLabelAsync(
            effectiveRequestedAgencies,
            request.RequestedResponderUnitIds,
            ct);
        if (string.IsNullOrWhiteSpace(explicitRequestedAgency) &&
            !isNonIncidentAi &&
            request.VisibilityScope.HasValue &&
            request.VisibilityScope.Value != ResponderVisibilityScope.UnassignedOrAdminOnly)
        {
            explicitRequestedAgency = FormatAgencyLabelFromScope(request.VisibilityScope.Value);
        }

        string recommendedAgency = isNonIncidentAi
            ? "LDRRMO Triage (Non-Incident)"
            : Truncate(
                !string.IsNullOrWhiteSpace(explicitRequestedAgency)
                    ? explicitRequestedAgency
                    : (aiAnalysis is not null &&
                       aiAnalysis.IsGenuineIncident &&
                       !string.IsNullOrWhiteSpace(aiAnalysis.RecommendedAgencyUnit) &&
                       !aiAnalysis.RecommendedAgencyUnit.Contains("Non-Incident", StringComparison.OrdinalIgnoreCase) &&
                       !aiAnalysis.RecommendedAgencyUnit.Contains("NonIncident", StringComparison.OrdinalIgnoreCase) &&
                       !aiAnalysis.RecommendedAgencyUnit.Contains("LDRRMO", StringComparison.OrdinalIgnoreCase)
                        ? aiAnalysis.RecommendedAgencyUnit
                        : DetermineRecommendedAgency(safeCategory, safeSeverity, sanitizedTitle, sanitizedNote)),
                50);

        string? sanitizedIp = SanitizeOptionalField(submittedIpAddress, 64);
        string? sanitizedContact = SanitizeOptionalField(request.ReporterContactNumber, 40);

        DateTime createdUtc = DateTime.UtcNow;
        var report = new Report
        {
            ReferenceCode = refCode,
            ClientRequestId = request.ClientRequestId is Guid newCid && newCid != Guid.Empty ? newCid : null,
            ReporterId = reporterId,
            ReporterName = Truncate(reporter?.FullName ?? "Anonymous Resident", 150),
            ReporterRole = reporter?.Role ?? UserRole.Civilian,
            SubmittedIpAddress = sanitizedIp,
            ReporterContactNumber = sanitizedContact,
            Title = sanitizedTitle,
            Note = sanitizedNote,
            Category = safeCategory,
            Severity = safeSeverity,
            Status = aiAutoApproved ? ReportStatus.Verified : ReportStatus.Reported,
            Latitude = resolvedLatitude,
            Longitude = resolvedLongitude,
            GpsAccuracyMeters = request.GpsAccuracyMeters,
            IsHardwareGeolocated = isHardwareGeolocated,
            IsBlurry = isBlurryReport,
            RequiresManualVerification = isResponderReporter || isBlurryReport || requiresManualReviewOverride || !aiAutoApproved,
            RecommendedAgencyUnit = recommendedAgency,
            LocationLabel = sanitizedLocationLabel,
            ImageCapturePath = imagePath,
            CreatedAt = createdUtc,
            VerifiedAt = aiAutoApproved ? createdUtc : null,
            RoboflowModelId = roboflowModelId,
            RoboflowPrediction = roboflowPrediction,
            RoboflowConfidence = roboflowConfidence,
            RoboflowNeedsReview = roboflowNeedsReview,
            ClaudeModelUsed = claudeModelUsed,
            ClaudeIncidentCategory = claudeIncidentCategory,
            ClaudeSituationSummary = claudeSituationSummary,
            ClaudeVisibleHazards = claudeVisibleHazards,
            ClaudeUncertaintyNotes = claudeUncertaintyNotes,
            PointerIconType = pointerIconType,
            CaptureSource = normalizedCaptureSource,
            AiAnalysisJson = aiAnalysisJson,
            TaggedColleaguesJson = taggedColleagues.Count > 0 ? JsonSerializer.Serialize(taggedColleagues) : null
        };
        report.VisibilityScope = isNonIncidentAi
            ? ResponderVisibilityScope.UnassignedOrAdminOnly
            : ResolveEffectiveVisibilityScope(report, effectiveRequestedAgencies, explicitScope: request.VisibilityScope);

        Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction? tx =
            db is not null && db.Database.IsRelational()
                ? await db.Database.BeginTransactionAsync(ct)
                : null;

        try
        {
            await reportRepo.AddAsync(report, ct);

            await AppendAuditLogAsync(
                reporterId,
                "REPORT_CREATED",
                $"Report: {refCode}, Cat: {report.Category}, Sev: {report.Severity}, Loc: {report.Latitude:F4},{report.Longitude:F4}, Blurry: {report.IsBlurry}, RecAgency: {recommendedAgency}, IP: {sanitizedIp ?? "unknown"}",
                ct);

            if (aiAutoApproved)
            {
                await AppendAuditLogAsync(
                    reporterId,
                    "REPORT_AI_AUTO_APPROVED",
                    $"Report: {refCode}, Status: Verified, Category: {claudeIncidentCategory}, Reason: {autoDecision!.Reason}",
                    ct);
            }

            if (tx is not null)
            {
                await tx.CommitAsync(ct);
            }
        }
        catch
        {
            if (tx is not null)
            {
                await tx.RollbackAsync(CancellationToken.None);
            }
            await TryDeleteFileQuietlyAsync(imagePath);
            throw;
        }
        finally
        {
            if (tx is not null)
            {
                await tx.DisposeAsync();
            }
        }

        if (aiAutoApproved)
        {
            report = await TryAutoDispatchOnAiApprovalAsync(
                report,
                effectiveRequestedAgencies,
                request.RequestedResponderUnitIds,
                ct);
        }

        ReportResponse createdResponse = await MapSingleReportAsync(report, ct);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishReportUpdatedAsync(createdResponse, ct);
        }

        return createdResponse;
    }

    public async Task<AiAutoApproveReportResult> AutoApprovePendingReportWithAiAsync(
        Guid reportId,
        Guid actorUserId,
        CancellationToken ct = default)
    {
        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
        {
            return new AiAutoApproveReportResult(
                AutoApproved: false,
                Status: ReportStatus.Reported,
                AiVerificationStatus: "NOT_FOUND",
                Message: "Report not found.",
                Report: null,
                NotFound: true);
        }

        if (report.ReporterRole == UserRole.Responder)
        {
            return new AiAutoApproveReportResult(
                AutoApproved: false,
                Status: report.Status,
                AiVerificationStatus: "ADMIN_MANUAL_APPROVAL_REQUIRED",
                Message: "Responder-submitted reports require manual LDRRMO Admin approval.",
                Report: await MapSingleReportAsync(report, ct));
        }

        if (report.Status != ReportStatus.Reported)
        {
            var (existingApproved, existingStatus) = ExtractAiApprovalMetadata(report);
            return new AiAutoApproveReportResult(
                AutoApproved: existingApproved || report.Status == ReportStatus.Verified,
                Status: report.Status,
                AiVerificationStatus: existingStatus,
                Message: $"Report {report.ReferenceCode} is already in {report.Status} status.",
                Report: await MapSingleReportAsync(report, ct));
        }

        if (string.IsNullOrWhiteSpace(report.ImageCapturePath) ||
            !CaptureStorageHelper.IsPathWithinAllowedRoots(report.ImageCapturePath) ||
            !await CaptureStorageHelper.CaptureExistsAsync(report.ImageCapturePath, ct))
        {
            return new AiAutoApproveReportResult(
                AutoApproved: false,
                Status: report.Status,
                AiVerificationStatus: ClaudeIncidentAutoApprovalStrategy.StatusPendingManualReview,
                Message: "Stored incident image capture is unavailable; manual verification required.",
                Report: await MapSingleReportAsync(report, ct));
        }

        var (bytes, contentType) = await CaptureStorageHelper.ReadCaptureFileAsync(report.ImageCapturePath, ct);
        bool isSyntheticOrUnreadableCapture =
            bytes.Length == 0 ||
            bytes.AsSpan().SequenceEqual(CaptureStorageHelper.GenerateSyntheticFallbackPng()) ||
            (bytes.Length <= 80 &&
             CaptureStorageHelper.TryReadImageDimensions(bytes, out int imgWidth, out int imgHeight) &&
             imgWidth <= 1 &&
             imgHeight <= 1);
        if (isSyntheticOrUnreadableCapture)
        {
            return new AiAutoApproveReportResult(
                AutoApproved: false,
                Status: report.Status,
                AiVerificationStatus: "CAPTURE_DECRYPTION_UNAVAILABLE",
                Message: "Stored incident image capture could not be decrypted or decoded; manual verification required.",
                Report: await MapSingleReportAsync(report, ct));
        }

        string dataUrl = $"data:{contentType};base64,{Convert.ToBase64String(bytes)}";
        bool hasValidReportCoords = OpenLocationCodeHelper.IsValidWgs84Coordinate(report.Latitude, report.Longitude);
        string? reportPlusCode = OpenLocationCodeHelper.TryExtractLeadingPlusCode(report.LocationLabel, out string storedPlusCode)
            ? storedPlusCode
            : (hasValidReportCoords
                ? OpenLocationCodeHelper.Encode(report.Latitude, report.Longitude, 11)
                : null);
        IncidentImageAiAnalysisResponseDto analysis = await _incidentVisionStrategy.AnalyzeAsync(
            new AnalyzeIncidentImageRequest(
                ImageDataUrl: dataUrl,
                TitleHint: report.Title,
                NoteHint: report.Note,
                CategoryHint: report.Category.ToString(),
                CaptureSource: report.CaptureSource,
                IsBlurry: report.IsBlurry,
                Latitude: hasValidReportCoords ? report.Latitude : null,
                Longitude: hasValidReportCoords ? report.Longitude : null,
                GpsAccuracyMeters: report.GpsAccuracyMeters,
                PlusCode: reportPlusCode,
                LocationLabel: report.LocationLabel,
                CameraFovMode: null,
                SubmittedIpAddress: report.SubmittedIpAddress),
            ct);

        bool isBlurryReport = report.IsBlurry || analysis.IsBlurryImage;
        report.IsBlurry = isBlurryReport;

        var approvalStrategy = incidentAutoApprovalStrategy ?? new ClaudeIncidentAutoApprovalStrategy();
        IncidentAutoApprovalDecision decision = approvalStrategy.Evaluate(new IncidentAutoApprovalContext(
            HasImage: true,
            IsBlurry: isBlurryReport,
            IsGenuineIncident: analysis.IsGenuineIncident,
            DetectedCategory: analysis.DetectedCategory,
            RoboflowAuthTransport: analysis.RoboflowAuthTransport,
            RoboflowPrediction: analysis.RoboflowPrediction,
            RoboflowConfidence: analysis.RoboflowConfidence,
            RoboflowNeedsReview: analysis.RoboflowNeedsReview,
            ClaudeRanOnline: analysis.ClaudeRanOnline,
            ClaudeModelUsed: analysis.ClaudeModelUsed,
            ClaudeSituationSummary: analysis.SituationDescription,
            ClaudeUncertaintyNotes: analysis.UncertaintyNotes));

        bool effectiveAutoApproved = !isBlurryReport && decision.AutoApproved;
        string effectiveVerificationStatus = isBlurryReport
            ? ClaudeIncidentAutoApprovalStrategy.StatusPendingManualReview
            : decision.AiVerificationStatus;

        bool isOfflineManualReview =
            analysis.RoboflowOnline == false &&
            analysis.ClaudeOnline == false &&
            !analysis.IsNonIncidentRejection;
        bool analysisIsNonIncident =
            !isOfflineManualReview &&
            (!isBlurryReport || analysis.IsNonIncidentRejection) &&
            (analysis.IsNonIncidentRejection ||
             !analysis.IsGenuineIncident ||
             ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(analysis.DetectedCategory));

        report.RoboflowModelId = analysis.RoboflowModelId;
        report.RoboflowPrediction = SanitizeOptionalField(analysis.RoboflowPrediction, 64);
        report.RoboflowConfidence = analysis.RoboflowConfidence;
        report.RoboflowNeedsReview = analysis.RoboflowNeedsReview;
        report.ClaudeModelUsed = SanitizeOptionalField(analysis.ClaudeModelUsed, 64);
        report.ClaudeIncidentCategory = analysisIsNonIncident
            ? "NonIncident"
            : SanitizeOptionalField(
                !string.IsNullOrWhiteSpace(analysis.DetectedCategory) &&
                !ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(analysis.DetectedCategory)
                    ? analysis.DetectedCategory
                    : report.Category.ToString(),
                64);
        report.ClaudeSituationSummary = SanitizeOptionalField(analysis.SituationDescription, 1000);
        report.ClaudeVisibleHazards = SanitizeOptionalField(analysis.VisibleHazards, 600);
        report.ClaudeUncertaintyNotes = SanitizeOptionalField(analysis.UncertaintyNotes, 600);
        string effectiveDetectedCategoryForIcon = report.ClaudeIncidentCategory ?? report.Category.ToString();
        report.PointerIconType = analysisIsNonIncident
            ? "non-incident"
            : (SanitizeOptionalField(
                analysis.ClaudeRanOnline
                    ? ClaudeHaikuIncidentVisionStrategy.NormalizePointerIconType(analysis.PointerIconType, effectiveDetectedCategoryForIcon)
                    : ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
                        effectiveDetectedCategoryForIcon,
                        report.Title,
                        report.Note,
                        analysis.PointerIconType),
                40) ?? ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
                    effectiveDetectedCategoryForIcon,
                    report.Title,
                    report.Note));

        List<string>? aiRecommendedAgencies = null;
        if (analysisIsNonIncident)
        {
            report.RecommendedAgencyUnit = "LDRRMO Triage (Non-Incident)";
        }
        else
        {
            if (Enum.TryParse<IncidentCategory>(analysis.DetectedCategory, ignoreCase: true, out var upgradedCategory) &&
                Enum.IsDefined(upgradedCategory))
            {
                report.Category = upgradedCategory;
            }
            else if (ClaudeHaikuIncidentVisionStrategy.TryParseIncidentCategoryLabel(analysis.DetectedCategory, out var mappedUpgradedCategory))
            {
                report.Category = mappedUpgradedCategory;
            }

            if (Enum.TryParse<IncidentSeverity>(analysis.RecommendedSeverity, ignoreCase: true, out var upgradedSeverity) &&
                Enum.IsDefined(upgradedSeverity))
            {
                report.Severity = upgradedSeverity;
            }

            aiRecommendedAgencies = NormalizeFieldResponderAgencies(analysis.RecommendedAgencies);
            string? resolvedAiAgencyLabel = await ResolveExplicitRequestedAgencyLabelAsync(aiRecommendedAgencies, null, ct);
            if (!string.IsNullOrWhiteSpace(resolvedAiAgencyLabel))
            {
                report.RecommendedAgencyUnit = Truncate(resolvedAiAgencyLabel, 50);
            }
            else if (!string.IsNullOrWhiteSpace(analysis.RecommendedAgencyUnit) &&
                !analysis.RecommendedAgencyUnit.Contains("Non-Incident", StringComparison.OrdinalIgnoreCase) &&
                !analysis.RecommendedAgencyUnit.Contains("NonIncident", StringComparison.OrdinalIgnoreCase) &&
                !analysis.RecommendedAgencyUnit.Contains("LDRRMO", StringComparison.OrdinalIgnoreCase))
            {
                report.RecommendedAgencyUnit = Truncate(analysis.RecommendedAgencyUnit, 50);
            }
        }

        if (effectiveAutoApproved)
        {
            report.Status = ReportStatus.Verified;
            report.VerifiedAt = DateTime.UtcNow;
            report.RequiresManualVerification = false;
        }
        else
        {
            report.RequiresManualVerification = true;
        }

        report.AiAnalysisJson = SerializeAiAnalysisJson(
            report.RoboflowModelId,
            report.RoboflowPrediction,
            report.RoboflowConfidence,
            report.RoboflowNeedsReview,
            report.ClaudeModelUsed,
            report.ClaudeIncidentCategory,
            report.ClaudeSituationSummary,
            report.ClaudeVisibleHazards,
            report.ClaudeUncertaintyNotes,
            report.PointerIconType,
            effectiveVerificationStatus,
            effectiveAutoApproved);

        report.VisibilityScope = analysisIsNonIncident
            ? ResponderVisibilityScope.UnassignedOrAdminOnly
            : ResolveEffectiveVisibilityScope(report, requestedAgencies: aiRecommendedAgencies);

        await reportRepo.UpdateAsync(report, ct);
        if (effectiveAutoApproved && alertRepo is not null)
        {
            await alertRepo.ResetReadStatesForReportAsync(report.Id, ct);
        }

        await AppendAuditLogAsync(
            actorUserId,
            effectiveAutoApproved ? "REPORT_AI_AUTO_APPROVED" : "REPORT_AI_MANUAL_REVIEW_REQUIRED",
            $"Report: {report.ReferenceCode}, AutoApproved: {effectiveAutoApproved}, Status: {effectiveVerificationStatus}, Reason: {decision.Reason}",
            ct);

        if (effectiveAutoApproved)
        {
            report = await TryAutoDispatchOnAiApprovalAsync(report, aiRecommendedAgencies, null, ct);
        }

        ReportResponse autoApprovedReportDto = await MapSingleReportAsync(report, ct);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishReportUpdatedAsync(autoApprovedReportDto, ct);
        }

        return new AiAutoApproveReportResult(
            AutoApproved: effectiveAutoApproved,
            Status: report.Status,
            AiVerificationStatus: effectiveVerificationStatus,
            Message: decision.Reason,
            Report: autoApprovedReportDto);
    }

    public async Task<List<DispatchedUnitSummaryDto>> GetDispatchedUnitsAsync(Guid reportId, CancellationToken ct = default)
    {
        Report? report = await reportRepo.GetByIdAsync(reportId, ct);
        return report is null
            ? []
            : await GetDispatchedUnitsForReportAsync(report, ct);
    }

    private static bool IsWarningRecord(Report report) =>
        !string.IsNullOrWhiteSpace(report.ReferenceCode) &&
        report.ReferenceCode.Trim().StartsWith("WRN-", StringComparison.OrdinalIgnoreCase);

    public async Task<List<ReportResponse>> GetAllReportsAsync(CancellationToken ct = default) =>
        await MapReportsWithFeedbackAsync(
            (await reportRepo.GetAllAsync(ct)).Where(r => !IsWarningRecord(r)).ToList(),
            ct,
            includePoliceBlotters: true);

    public async Task<List<ReportResponse>> GetMyReportsAsync(Guid userId, CancellationToken ct = default) =>
        await MapReportsWithFeedbackAsync(
            (await reportRepo.GetByReporterIdAsync(userId, ct)).Where(r => !IsWarningRecord(r)).ToList(),
            ct);

    public async Task<List<ReportResponse>> GetAgencyReportsAsync(ResponderUnitType agency, CancellationToken ct = default) =>
        await MapReportsWithFeedbackAsync(
            (await reportRepo.GetByUnitAgencyAsync(agency, ct)).Where(r => !IsWarningRecord(r)).ToList(),
            ct,
            includePoliceBlotters: agency == ResponderUnitType.PNP);

    public async Task<List<ReportResponse>> GetScopedReportsForResponderAsync(ResponderUnitType agency, CancellationToken ct = default) =>
        await MapReportsWithFeedbackAsync(
            (await reportRepo.GetVisibleToResponderAsync(agency, ct)).Where(r => !IsWarningRecord(r)).ToList(),
            ct,
            includePoliceBlotters: agency == ResponderUnitType.PNP);

    public async Task<List<ReportResponse>> GetReportsForCivilianAsync(Guid reporterId, CancellationToken ct = default) =>
        await MapReportsWithFeedbackAsync(
            (await reportRepo.GetVisibleToCivilianAsync(reporterId, ct)).Where(r => !IsWarningRecord(r)).ToList(),
            ct);

    public async Task<string?> GetReportImagePathAsync(Guid reportId, CancellationToken ct = default) =>
        (await reportRepo.GetByIdAsync(reportId, ct))?.ImageCapturePath;

    public async Task<List<ReportEvidenceResponse>> GetReportEvidencesAsync(Guid reportId, CancellationToken ct = default) =>
        db is null
            ? []
            : (await db.ReportEvidences
                .AsNoTracking()
                .Where(e => e.ReportId == reportId)
                .OrderByDescending(e => e.CreatedAtUtc)
                .ToListAsync(ct))
                .Select(MapToEvidenceResponse)
                .ToList();

    public async Task<(bool Success, bool NotFound, string? Error, ReportEvidenceResponse? Evidence)> AddReportEvidenceAsync(
        Guid reportId,
        CreateReportEvidenceRequest request,
        Guid? uploaderId,
        string? uploaderName,
        string reportsRootPath,
        CancellationToken ct = default)
    {
        if (db is null)
            return (false, false, "Evidence database context unavailable.", null);

        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
            return (false, true, "Report not found.", null);

        if (report.Status is ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected)
            throw new InvalidOperationException($"Cannot add evidence to a report in terminal {report.Status} status.");

        string? rawDataUrl = !string.IsNullOrWhiteSpace(request.ImageDataUrl) ? request.ImageDataUrl : request.DataUrl;
        string? savedPath = await CaptureStorageHelper.SaveCaptureDataUrlAsync(rawDataUrl, reportsRootPath, $"EVIDENCE_{reportId:N}", ct);
        if (string.IsNullOrWhiteSpace(savedPath))
            return (false, false, "Invalid or unsupported evidence image payload. Only PNG, JPEG, and WebP up to 5 MB are allowed.", null);

        string resolvedUploader = !string.IsNullOrWhiteSpace(uploaderName)
            ? InputSanitizer.Sanitize(uploaderName)
            : (uploaderId.HasValue && uploaderId.Value != Guid.Empty
                ? (await userRepo.GetByIdAsync(uploaderId.Value, ct))?.FullName ?? "Operational Responder"
                : "Operational Responder");

        var evidence = new ReportEvidenceRecord
        {
            ReportId = reportId,
            FilePath = savedPath,
            MediaType = SanitizeOptionalField(request.MediaType, 32) ?? "image",
            Caption = SanitizeOptionalField(request.Caption, 500) ?? string.Empty,
            UploadedByUserId = uploaderId.HasValue && uploaderId.Value != Guid.Empty ? uploaderId.Value : null,
            UploadedByName = resolvedUploader.Length > 150 ? resolvedUploader[..150] : resolvedUploader,
            CreatedAtUtc = DateTime.UtcNow
        };

        await db.ReportEvidences.AddAsync(evidence, ct);
        await db.SaveChangesAsync(ct);

        await AppendAuditLogAsync(
            uploaderId ?? Guid.Empty,
            "REPORT_EVIDENCE_ADDED",
            $"Report: {report.ReferenceCode}, EvidenceId: {evidence.Id}, UploadedBy: {evidence.UploadedByName}",
            ct);

        return (true, false, null, MapToEvidenceResponse(evidence));
    }

    public async Task<ReportEvidenceRecord?> GetReportEvidenceRecordAsync(Guid reportId, Guid evidenceId, CancellationToken ct = default) =>
        db is null
            ? null
            : await db.ReportEvidences.AsNoTracking().FirstOrDefaultAsync(e => e.ReportId == reportId && e.Id == evidenceId, ct);

    public async Task<List<ReportFeedbackResponse>> GetReportFeedbackAsync(Guid reportId, CancellationToken ct = default) =>
        db is null
            ? []
            : (await db.ReportFeedbacks
                .AsNoTracking()
                .Where(f => f.ReportId == reportId)
                .OrderByDescending(f => f.CreatedAtUtc)
                .ToListAsync(ct))
                .Select(MapToFeedbackResponse)
                .ToList();

    public async Task<(bool Success, bool NotFound, string? Error, ReportFeedbackResponse? Feedback)> SubmitReportFeedbackAsync(
        Guid reportId,
        Guid userId,
        SubmitReportFeedbackRequest request,
        CancellationToken ct = default)
    {
        if (db is null)
            return (false, false, "Feedback database context unavailable.", null);

        if (request.Rating < 1 || request.Rating > 5)
            return (false, false, "Feedback rating must be between 1 and 5.", null);

        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
            return (false, true, "Report not found.", null);

        if (report.Status is ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected)
            throw new InvalidOperationException($"Cannot add evidence to a report in terminal {report.Status} status.");

        string cleanComment = SanitizeOptionalField(request.Comment, 1000) ?? string.Empty;
        DateTime now = DateTime.UtcNow;

        ReportFeedbackRecord? existing = userId != Guid.Empty
            ? await db.ReportFeedbacks.FirstOrDefaultAsync(f => f.ReportId == reportId && f.UserId == userId, ct)
            : null;

        if (existing is not null)
        {
            existing.Rating = request.Rating;
            existing.Comment = cleanComment;
            existing.CreatedAtUtc = now;
        }
        else
        {
            existing = new ReportFeedbackRecord
            {
                ReportId = reportId,
                UserId = userId,
                Rating = request.Rating,
                Comment = cleanComment,
                CreatedAtUtc = now
            };
            await db.ReportFeedbacks.AddAsync(existing, ct);
        }

        await db.SaveChangesAsync(ct);

        await AppendAuditLogAsync(
            userId,
            "REPORT_FEEDBACK_SUBMITTED",
            $"Report: {report.ReferenceCode}, Rating: {existing.Rating}",
            ct);

        return (true, false, null, MapToFeedbackResponse(existing));
    }

    public async Task<(bool Success, bool NotFound, bool Forbidden, string? Error, ClosureEvidenceSubmissionResponse? Result)> SubmitClosureEvidenceAsync(
        Guid reportId,
        SubmitClosureEvidenceRequest request,
        Guid actorUserId,
        UserRole actorRole,
        ResponderUnitType actorUnit,
        string? actorName,
        string reportsRootPath,
        CancellationToken ct = default)
    {
        if (db is null)
            return (false, false, false, "Closure database context unavailable.", null);

        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
            return (false, true, false, "Report not found.", null);

        if (actorRole != UserRole.Responder && actorRole != UserRole.LDRRMO_Admin)
            return (false, false, true, "Only Responders and LDRRMO Administrators may submit closure evidence.", null);

        if (report.Status is ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected)
            throw new InvalidOperationException($"Cannot submit closure evidence for a report in terminal {report.Status} status.");

        if (actorRole != UserRole.LDRRMO_Admin &&
            report.Status == ReportStatus.Reported &&
            report.ReporterRole != UserRole.Responder)
            throw new InvalidOperationException("Responders cannot submit closure evidence for unverified (Reported) Civilian incidents.");

        var (colleaguesOk, colleaguesError, taggedColleagues) = await ValidateAndResolveTaggedColleaguesAsync(
            request.TaggedColleagueIds,
            actorRole,
            actorUnit,
            report.AllocatedUnit?.Agency,
            ct);
        if (!colleaguesOk)
            return (false, false, true, colleaguesError ?? "Colleague tagging is strictly restricted to active same-unit responders.", null);

        string? savedPath = await CaptureStorageHelper.SaveCaptureDataUrlAsync(request.ImageDataUrl, reportsRootPath, $"CLOSURE_{reportId:N}", ct);
        if (string.IsNullOrWhiteSpace(savedPath))
            return (false, false, false, "Invalid or unsupported closure evidence image payload. Only PNG, JPEG, and WebP up to 5 MB are allowed.", null);

        string unitLabel = actorUnit != ResponderUnitType.None
            ? actorUnit.ToString()
            : report.AllocatedUnitCode ?? report.RecommendedAgencyUnit ?? "LDRRMO";

        bool isResponderSubmission = actorRole == UserRole.Responder;
        IncidentClosureAiEvaluation eval = !isResponderSubmission && request.TriggerAiAutoApprove && closureAiStrategy is not null
            ? await closureAiStrategy.EvaluateClosureEvidenceAsync(
                new IncidentClosureAiInput(
                    ImageDataUrl: request.ImageDataUrl,
                    Notes: request.Notes,
                    RequestedOutcome: request.RequestedOutcome,
                    IncidentTitle: report.Title,
                    IncidentCategory: report.Category.ToString(),
                    ResponderUnit: unitLabel),
                ct)
            : new IncidentClosureAiEvaluation(
                Verdict: "ManualReviewRequired",
                EvidenceCategory: "FieldClosureEvidence",
                AutoApproved: false,
                Confidence: 0.0,
                Reasoning: isResponderSubmission
                    ? "Responder closure evidence submitted; awaiting manual LDRRMO Admin approval."
                    : "Manual command review requested.",
                ModelUsed: isResponderSubmission ? "manual-admin-approval-required" : "manual-review",
                RanOnline: false);

        string resolvedUploader = !string.IsNullOrWhiteSpace(actorName)
            ? InputSanitizer.Sanitize(actorName)
            : (actorUserId != Guid.Empty
                ? (await userRepo.GetByIdAsync(actorUserId, ct))?.FullName ?? "Operational Responder"
                : "Operational Responder");

        DateTime now = DateTime.UtcNow;
        bool promotedToResolved = false;

        if (isResponderSubmission)
        {
            string? sanitizedSummary = SanitizeOptionalField(request.Notes, 1000);
            if (!string.IsNullOrWhiteSpace(sanitizedSummary))
            {
                report.ClosureSummary = sanitizedSummary;
            }

            if (taggedColleagues is { Count: > 0 })
            {
                report.TaggedColleaguesJson = JsonSerializer.Serialize(taggedColleagues);
            }

            report.Status = ReportStatus.InProgress;
            report.ResolvedAt = null;
            report.ClosedAt = null;
            report.RequiresManualVerification = true;
            report.ClosureApprovalMode = "AWAITING_ADMIN_MANUAL_APPROVAL";
        }
        else
        {
            bool requestedInProgress = string.Equals(request.RequestedOutcome?.Trim(), "InProgress", StringComparison.OrdinalIgnoreCase);
            bool allowFallbackInProgress = requestedInProgress &&
                (!request.TriggerAiAutoApprove ||
                 closureAiStrategy is null ||
                 (!eval.RanOnline && !string.Equals(eval.Verdict, "Rejected", StringComparison.OrdinalIgnoreCase)));

            promotedToResolved = await ApplyClosureEvaluationToReportAsync(report, eval, actorUserId, request.Notes, taggedColleagues, now, ct);
            if (!promotedToResolved && allowFallbackInProgress && report.Status != ReportStatus.InProgress)
            {
                report.Status = ReportStatus.InProgress;
                report.ResolvedAt = null;
                report.ClosureApprovalMode = "RESPONDER_WORKING_PROGRESS";
            }
        }

        string colleagueIdsJson = JsonSerializer.Serialize(taggedColleagues.Select(c => c.UserId).ToList());
        string colleagueNamesJson = JsonSerializer.Serialize(taggedColleagues.Select(c => c.FullName).ToList());
        string safeOutcome = isResponderSubmission
            ? "InProgress"
            : ((eval.Verdict ?? "ManualReviewRequired").Length > 40 ? eval.Verdict![..40] : (eval.Verdict ?? "ManualReviewRequired"));
        string safeVerdict = (eval.Verdict ?? "ManualReviewRequired").Length > 40 ? eval.Verdict![..40] : (eval.Verdict ?? "ManualReviewRequired");
        string safeReasoning = (eval.Reasoning ?? string.Empty).Length > 1000 ? eval.Reasoning![..1000] : (eval.Reasoning ?? string.Empty);

        var evidence = new ReportEvidenceRecord
        {
            ReportId = reportId,
            FilePath = savedPath,
            MediaType = "image",
            Caption = SanitizeOptionalField(request.Notes, 500) ?? string.Empty,
            UploadedByUserId = actorUserId != Guid.Empty ? actorUserId : null,
            UploadedByName = resolvedUploader.Length > 150 ? resolvedUploader[..150] : resolvedUploader,
            CreatedAtUtc = now,
            ClosureOutcome = safeOutcome,
            AiVerdict = safeVerdict,
            AiReasoning = safeReasoning,
            TaggedColleagueUserIdsJson = taggedColleagues.Count > 0 ? colleagueIdsJson : null,
            TaggedColleagueNamesJson = taggedColleagues.Count > 0 ? colleagueNamesJson : null,
            ApprovedByUserId = !isResponderSubmission && promotedToResolved && actorUserId != Guid.Empty ? actorUserId : null,
            ApprovedAtUtc = !isResponderSubmission && promotedToResolved ? now : null
        };

        await db.ReportEvidences.AddAsync(evidence, ct);
        await reportRepo.UpdateAsync(report, ct);
        if ((promotedToResolved || report.Status == ReportStatus.InProgress) && alertRepo is not null)
        {
            await alertRepo.ResetReadStatesForReportAsync(report.Id, ct);
        }

        await AppendAuditLogAsync(
            actorUserId,
            "REPORT_CLOSURE_EVIDENCE_SUBMITTED",
            $"Report: {report.ReferenceCode}, Verdict: {eval.Verdict}, AutoApproved: {!isResponderSubmission && eval.AutoApproved}, Mode: {report.ClosureApprovalMode}, Status: {report.Status}, Colleagues: {taggedColleagues.Count}",
            ct);

        string message = isResponderSubmission
            ? "Closure evidence recorded; awaiting manual LDRRMO Admin approval."
            : (promotedToResolved
                ? "Closure evidence verified by AI; incident resolved."
                : report.Status == ReportStatus.InProgress
                    ? "Progress evidence recorded; incident marked InProgress."
                    : "Closure evidence recorded; awaiting manual LDRRMO approval.");

        ReportResponse closureReportDto = await MapSingleReportAsync(report, ct);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishReportUpdatedAsync(closureReportDto, ct);
        }

        return (true, false, false, null, new ClosureEvidenceSubmissionResponse(
            Success: true,
            Message: message,
            Verdict: eval.Verdict ?? "ManualReviewRequired",
            AutoApproved: !isResponderSubmission && eval.AutoApproved,
            ApprovalMode: report.ClosureApprovalMode ?? "AWAITING_ADMIN_MANUAL_APPROVAL",
            ReportStatus: report.Status,
            AiReasoning: eval.Reasoning ?? string.Empty,
            ModelUsed: eval.ModelUsed ?? "unknown",
            Report: closureReportDto,
            Evidence: MapToEvidenceResponse(evidence)));
    }

    public async Task<(bool Success, bool NotFound, bool Forbidden, string? Error, ClosureEvidenceSubmissionResponse? Result)> ApproveClosureAsync(
        Guid reportId,
        ApproveClosureRequest request,
        Guid actorUserId,
        UserRole actorRole,
        string? actorName,
        CancellationToken ct = default)
    {
        if (db is null)
            return (false, false, false, "Closure database context unavailable.", null);

        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
            return (false, true, false, "Report not found.", null);

        if (actorRole != UserRole.LDRRMO_Admin)
            return (false, false, true, "Only LDRRMO Administrators may approve incident closure.", null);

        if (report.Status == ReportStatus.Rejected)
            throw new InvalidOperationException("Rejected reports cannot be approved for closure.");

        ReportEvidenceRecord? latestEvidence = await db.ReportEvidences
            .Where(e => e.ReportId == reportId)
            .OrderByDescending(e => e.CreatedAtUtc)
            .FirstOrDefaultAsync(ct);

        DateTime now = DateTime.UtcNow;

        ReportStatus targetStatus = request.TargetStatus is ReportStatus.InProgress or ReportStatus.Closed or ReportStatus.Resolved
            ? request.TargetStatus
            : ReportStatus.Resolved;

        IncidentClosureAiEvaluation? aiEval = null;
        if (request.UseAi &&
            closureAiStrategy is not null &&
            latestEvidence is not null &&
            !string.IsNullOrWhiteSpace(latestEvidence.FilePath) &&
            CaptureStorageHelper.IsPathWithinAllowedRoots(latestEvidence.FilePath) &&
            await CaptureStorageHelper.CaptureExistsAsync(latestEvidence.FilePath, ct))
        {
            var (bytes, contentType) = await CaptureStorageHelper.ReadCaptureFileAsync(latestEvidence.FilePath, ct);
            if (bytes.Length > 0)
            {
                string dataUrl = $"data:{contentType};base64,{Convert.ToBase64String(bytes)}";
                aiEval = await closureAiStrategy.EvaluateClosureEvidenceAsync(
                    new IncidentClosureAiInput(
                        ImageDataUrl: dataUrl,
                        Notes: request.AdminNote ?? latestEvidence.Caption,
                        RequestedOutcome: targetStatus.ToString(),
                        IncidentTitle: report.Title,
                        IncidentCategory: report.Category.ToString(),
                        ResponderUnit: report.AllocatedUnitCode ?? report.RecommendedAgencyUnit ?? "LDRRMO"),
                    ct);
            }
        }

        bool aiUsed = aiEval is not null;
        report.Status = targetStatus;
        report.RequiresManualVerification = false;
        if (targetStatus == ReportStatus.InProgress)
        {
            report.ResolvedAt = null;
            report.ClosedAt = null;
            report.ClosureApprovalMode = aiUsed ? "ADMIN_AI_WORKING_PROGRESS" : "ADMIN_MANUAL_WORKING_PROGRESS";
        }
        else
        {
            report.ResolvedAt ??= now;
            if (targetStatus == ReportStatus.Closed)
                report.ClosedAt ??= now;
            report.ClosureApprovalMode = aiUsed && aiEval!.AutoApproved
                ? "ADMIN_AI_APPROVED_CLOSURE"
                : "ADMIN_MANUAL_APPROVED_CLOSURE";
            await ReleaseAllocatedUnitAsync(report, ct);
        }

        if (!string.IsNullOrWhiteSpace(request.AdminNote))
            report.ClosureSummary = SanitizeOptionalField(request.AdminNote, 1000) ?? report.ClosureSummary;
        else if (aiUsed && !string.IsNullOrWhiteSpace(aiEval!.Reasoning) && string.IsNullOrWhiteSpace(report.ClosureSummary))
            report.ClosureSummary = SanitizeOptionalField(aiEval.Reasoning, 1000);

        if (latestEvidence is not null)
        {
            latestEvidence.ApprovedByUserId = actorUserId != Guid.Empty ? actorUserId : null;
            latestEvidence.ApprovedAtUtc = now;
            latestEvidence.ClosureOutcome = targetStatus.ToString();
            if (aiUsed)
            {
                latestEvidence.AiVerdict = (aiEval!.Verdict ?? "ManualReviewRequired").Length > 40
                    ? aiEval.Verdict![..40]
                    : (aiEval.Verdict ?? "ManualReviewRequired");
                if (!string.IsNullOrWhiteSpace(aiEval.Reasoning))
                    latestEvidence.AiReasoning = SanitizeOptionalField(aiEval.Reasoning, 1000) ?? latestEvidence.AiReasoning;
            }
            else if (!string.IsNullOrWhiteSpace(request.AdminNote) && string.IsNullOrWhiteSpace(latestEvidence.AiReasoning))
            {
                latestEvidence.AiReasoning = SanitizeOptionalField(request.AdminNote, 1000) ?? string.Empty;
            }
        }

        await reportRepo.UpdateAsync(report, ct);
        if (alertRepo is not null)
        {
            await alertRepo.ResetReadStatesForReportAsync(report.Id, ct);
        }

        await AppendAuditLogAsync(
            actorUserId,
            aiUsed ? "REPORT_CLOSURE_AI_APPROVED" : "REPORT_CLOSURE_MANUAL_APPROVED",
            $"Report: {report.ReferenceCode}, TargetStatus: {targetStatus}, UseAi: {request.UseAi}, Verdict: {aiEval?.Verdict ?? "ManualApproved"}, AdminId: {actorUserId}, Note: {SanitizeOptionalField(request.AdminNote, 200)}",
            ct);

        string responseVerdict = aiUsed ? (aiEval!.Verdict ?? "ManualReviewRequired") : "ManualApproved";
        bool responseAutoApproved = aiUsed && aiEval!.AutoApproved;
        string responseModel = aiUsed ? (aiEval!.ModelUsed ?? "unknown") : "manual-admin-approval";
        string responseReasoning = aiUsed && !string.IsNullOrWhiteSpace(aiEval!.Reasoning)
            ? aiEval.Reasoning
            : (report.ClosureSummary ?? "Manually approved by LDRRMO Administrator.");

        ReportEvidenceResponse evidenceResponse = latestEvidence is not null
            ? MapToEvidenceResponse(latestEvidence)
            : new ReportEvidenceResponse(
                Guid.Empty,
                report.Id,
                string.Empty,
                "note",
                report.ClosureSummary ?? string.Empty,
                !string.IsNullOrWhiteSpace(actorName) ? InputSanitizer.Sanitize(actorName) : "LDRRMO Administrator",
                now,
                targetStatus.ToString(),
                responseVerdict,
                responseReasoning,
                DeserializeTaggedColleagues(report.TaggedColleaguesJson),
                actorUserId != Guid.Empty ? actorUserId : null,
                now);

        ReportResponse approvedReportDto = await MapSingleReportAsync(report, ct);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishReportUpdatedAsync(approvedReportDto, ct);
        }

        return (true, false, false, null, new ClosureEvidenceSubmissionResponse(
            Success: true,
            Message: aiUsed && responseAutoApproved
                ? $"Incident AI-verified and approved as {targetStatus}."
                : $"Incident manually approved as {targetStatus}.",
            Verdict: responseVerdict,
            AutoApproved: responseAutoApproved,
            ApprovalMode: report.ClosureApprovalMode,
            ReportStatus: report.Status,
            AiReasoning: responseReasoning,
            ModelUsed: responseModel,
            Report: approvedReportDto,
            Evidence: evidenceResponse));
    }

    public async Task<bool> RecordDistressBeaconAsync(Guid reportId, DistressBeaconRequest beacon, CancellationToken ct = default)
    {
        if (!OpenLocationCodeHelper.IsValidWgs84Coordinate(beacon.Latitude, beacon.Longitude))
        {
            return false;
        }

        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report == null) return false;

        if (report.Status is ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected)
            throw new InvalidOperationException($"Cannot record distress beacon for a report in terminal {report.Status} status.");

        report.CurrentLatitude = beacon.Latitude;
        report.CurrentLongitude = beacon.Longitude;
        report.Latitude = beacon.Latitude;
        report.Longitude = beacon.Longitude;
        report.LastBeaconAt = DateTime.UtcNow;
        report.BeaconCount++;
        if (beacon.GpsAccuracyMeters.HasValue)
        {
            report.GpsAccuracyMeters = beacon.GpsAccuracyMeters.Value;
        }
        if (SanitizeOptionalSingleLine(beacon.LocationLabel, 255) is { } sanitizedLocationLabel)
        {
            report.LocationLabel = OpenLocationCodeHelper.TryExtractLeadingPlusCode(sanitizedLocationLabel, out _)
                ? OpenLocationCodeHelper.FormatWithPlusCode(beacon.Latitude, beacon.Longitude, sanitizedLocationLabel)
                : sanitizedLocationLabel;
        }
        else if (OpenLocationCodeHelper.TryExtractLeadingPlusCode(report.LocationLabel, out _))
        {
            report.LocationLabel = OpenLocationCodeHelper.FormatWithPlusCode(
                beacon.Latitude,
                beacon.Longitude,
                report.LocationLabel);
        }

        await reportRepo.UpdateAsync(report, ct);
        if (realtimePublisher is not null)
        {
            ResponderVisibilityScope visibilityScope = ResolveEffectiveVisibilityScope(report);
            await realtimePublisher.PublishBeaconMovedAsync(
                new TacticalBeaconMovedEvent(
                    report.Id,
                    report.CurrentLatitude ?? report.Latitude,
                    report.CurrentLongitude ?? report.Longitude,
                    report.LocationLabel,
                    report.LastBeaconAt ?? DateTime.UtcNow,
                    report.BeaconCount),
                visibilityScope,
                report.ReporterId,
                ct);
        }

        return true;
    }

    public async Task<(bool Success, bool NotFound, string? Error, ReportResponse? Report)> UpdateInvestigationStatusAsync(
        Guid reportId,
        Guid adminId,
        UpdateInvestigationStatusRequest request,
        CancellationToken ct = default)
    {
        if (!Enum.IsDefined(request.InvestigationStatus) ||
            !_investigationStatusStrategy.IsSupported(request.InvestigationStatus))
        {
            return (false, false, "Invalid investigation status value.", null);
        }

        Report? report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
        {
            return (false, true, "Report not found.", null);
        }

        InvestigationStatusTransitionResult transition = _investigationStatusStrategy.Apply(
            report,
            request.InvestigationStatus,
            DateTime.UtcNow);

        await reportRepo.UpdateAsync(report, ct);

        string? sanitizedAdminNote = SanitizeOptionalField(request.AdminNote, 200);
        await AppendAuditLogAsync(
            adminId,
            "REPORT_INVESTIGATION_STATUS_UPDATED",
            $"Report: {report.ReferenceCode}, PreviousStatus: {transition.PreviousStatus}, NewStatus: {transition.NewStatus}, Group: {transition.CategoryGroup}, Label: {transition.DisplayLabel}, AdminId: {adminId}, Note: {sanitizedAdminNote ?? "None"}",
            ct);

        ReportResponse updatedReportDto = await MapSingleReportAsync(report, ct);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishReportUpdatedAsync(updatedReportDto, ct);
        }

        return (true, false, null, updatedReportDto);
    }

    public async Task<(bool Success, bool NotFound, bool Forbidden, bool Conflict, string? Error, ReportResponse? Report)> UpdateReportAsync(
        Guid reportId,
        UpdateReportRequest request,
        Guid actorUserId,
        UserRole actorRole,
        CancellationToken ct = default)
    {
        if (request is null)
        {
            return (false, false, false, false, "Request body is required.", null);
        }

        Report? report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
        {
            return (false, true, false, false, "Report not found.", null);
        }

        ReportEditPolicyDecision decision = _reportEditPolicy.Evaluate(report, actorUserId, actorRole);
        if (!decision.Allowed)
        {
            return (false, false, decision.Forbidden, decision.Conflict, decision.Reason, null);
        }

        string sanitizedTitle = InputSanitizer.Sanitize(request.Title);
        if (string.IsNullOrWhiteSpace(sanitizedTitle) || sanitizedTitle.Length < 3 || sanitizedTitle.Length > 200)
        {
            return (false, false, false, false, "Title must be between 3 and 200 characters.", null);
        }

        if (request.Category.HasValue && !Enum.IsDefined(request.Category.Value))
        {
            return (false, false, false, false, "Invalid incident category value.", null);
        }

        if (request.Severity.HasValue && !Enum.IsDefined(request.Severity.Value))
        {
            return (false, false, false, false, "Invalid incident severity value.", null);
        }

        string? sanitizedNote = request.Note is not null
            ? Truncate(InputSanitizer.Sanitize(request.Note), 2000)
            : null;
        string? sanitizedLocationLabel = request.LocationLabel is not null
            ? Truncate(InputSanitizer.Sanitize(request.LocationLabel), 255)
            : null;
        string? sanitizedContact = request.ReporterContactNumber is not null
            ? SanitizeOptionalField(request.ReporterContactNumber, 40)
            : null;
        string? sanitizedEditReason = SanitizeOptionalField(request.EditReason, 400);

        List<string> changedFields = [];
        if (!string.Equals(report.Title, sanitizedTitle, StringComparison.Ordinal))
        {
            changedFields.Add("Title");
        }
        if (sanitizedNote is not null && !string.Equals(report.Note, sanitizedNote, StringComparison.Ordinal))
        {
            changedFields.Add("Note");
        }
        if (request.Category.HasValue && report.Category != request.Category.Value)
        {
            changedFields.Add("Category");
        }
        if (request.Severity.HasValue && report.Severity != request.Severity.Value)
        {
            changedFields.Add("Severity");
        }
        if (sanitizedLocationLabel is not null && !string.Equals(report.LocationLabel, sanitizedLocationLabel, StringComparison.Ordinal))
        {
            changedFields.Add("LocationLabel");
        }
        if (request.ReporterContactNumber is not null && !string.Equals(report.ReporterContactNumber, sanitizedContact, StringComparison.Ordinal))
        {
            changedFields.Add("ReporterContactNumber");
        }

        report.Title = sanitizedTitle;
        if (sanitizedNote is not null)
        {
            report.Note = sanitizedNote;
        }
        if (request.Category.HasValue)
        {
            report.Category = request.Category.Value;
        }
        if (request.Severity.HasValue)
        {
            report.Severity = request.Severity.Value;
        }
        if (sanitizedLocationLabel is not null)
        {
            report.LocationLabel = sanitizedLocationLabel;
        }
        if (request.ReporterContactNumber is not null)
        {
            report.ReporterContactNumber = sanitizedContact;
        }

        report.EditCount += 1;
        report.LastEditedAtUtc = DateTime.UtcNow;

        await reportRepo.UpdateAsync(report, ct);

        string changedSummary = changedFields.Count > 0 ? string.Join(", ", changedFields) : "None";
        string auditPayload = sanitizedEditReason is not null
            ? $"Report: {report.ReferenceCode}, EditCount: {report.EditCount}, ActorRole: {actorRole}, ChangedFields: [{changedSummary}], EditReason: {sanitizedEditReason}"
            : $"Report: {report.ReferenceCode}, EditCount: {report.EditCount}, ActorRole: {actorRole}, ChangedFields: [{changedSummary}]";

        await AppendAuditLogAsync(
            actorUserId,
            "REPORT_EDITED",
            auditPayload,
            ct);

        ReportResponse mapped = await MapSingleReportAsync(report, ct);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishReportUpdatedAsync(mapped, ct);
        }

        return (true, false, false, false, null, mapped);
    }

    public Task<Guid> ResolveReporterIdAsync(Guid? currentUserId, CancellationToken ct = default) =>
        currentUserId.HasValue && currentUserId.Value != Guid.Empty
            ? Task.FromResult(currentUserId.Value)
            : throw new UnauthorizedAccessException("Authentication session required.");

    public async Task<ResponderUnitType> ResolveUserUnitAsync(Guid userId, CancellationToken ct = default) =>
        userId == Guid.Empty
            ? ResponderUnitType.None
            : (await userRepo.GetByIdAsync(userId, ct))?.Unit ?? ResponderUnitType.None;

    private static string DetermineRecommendedAgency(IncidentCategory category, IncidentSeverity severity, string title, string? note)
    {
        string text = $"{title} {note}".ToLowerInvariant();
        if (category == IncidentCategory.StructuralFire || text.Contains("fire") || text.Contains("smoke") || text.Contains("hazmat") || text.Contains("explosion") || text.Contains("gas"))
            return "FIRE (BFP)";
        if (category == IncidentCategory.MedicalEmergency || text.Contains("medical") || text.Contains("injury") || text.Contains("unconscious") || text.Contains("casualty") || text.Contains("bleeding"))
            return "RHU (Medical)";
        if (category == IncidentCategory.VehicularAccident || text.Contains("collision") || text.Contains("crash") || text.Contains("vehicle") || text.Contains("motorcycle"))
        {
            if (severity == IncidentSeverity.Critical || text.Contains("trapped") || text.Contains("fatal") || text.Contains("multiple"))
                return "Joint Dispatch: RHU + FIRE + PNP";
            return "Joint Dispatch: RHU + PNP";
        }
        if (category == IncidentCategory.CrimeOrSecurity || text.Contains("fight") || text.Contains("assault") || text.Contains("robbery"))
            return "PNP (Police Sector)";

        return "LDRRMO Command Triage";
    }

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;

    private static async Task TryDeleteFileQuietlyAsync(string? filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath)) return;
        try
        {
            await CaptureStorageHelper.DeleteCaptureAsync(filePath, CancellationToken.None);
        }
        catch
        {
            // Ignore cleanup failure when rolling back failed report creation
        }
    }

    private static string? SanitizeOptionalField(string? value, int maxLength) =>
        InputSanitizer.Sanitize(value) is var sanitized && !string.IsNullOrWhiteSpace(sanitized)
            ? (sanitized.Length > maxLength ? sanitized[..maxLength] : sanitized)
            : null;

    private static string? SanitizeOptionalSingleLine(string? value, int maxLength) =>
        !string.IsNullOrWhiteSpace(value)
            ? SanitizeOptionalField(Regex.Replace(value, @"[\r\n\t]+", " "), maxLength)
            : null;

    private async Task AppendAuditLogAsync(Guid actorUserId, string action, string payload, CancellationToken ct)
    {
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, actorUserId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = actorUserId == Guid.Empty ? null : actorUserId,
            Action = action,
            TargetEntity = nameof(Report),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);
    }

    private static string SerializeAiAnalysisJson(
        string? roboflowModelId,
        string? roboflowPrediction,
        double? roboflowConfidence,
        bool roboflowNeedsReview,
        string? claudeModelUsed,
        string? claudeIncidentCategory,
        string? claudeSituationSummary,
        string? claudeVisibleHazards,
        string? claudeUncertaintyNotes,
        string? pointerIconType,
        string verificationStatus,
        bool autoApprovedByAi) =>
        JsonSerializer.Serialize(new
        {
            roboflowModelId,
            roboflowPrediction,
            roboflowConfidence,
            roboflowNeedsReview,
            claudeModelUsed,
            claudeIncidentCategory,
            claudeSituationSummary,
            claudeVisibleHazards,
            claudeUncertaintyNotes,
            pointerIconType,
            verificationStatus,
            autoApprovedByAi
        });

    private static (bool AiAutoApproved, string AiVerificationStatus) ExtractAiApprovalMetadata(Report r)
    {
        if (!string.IsNullOrWhiteSpace(r.AiAnalysisJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(r.AiAnalysisJson);
                JsonElement root = doc.RootElement;
                bool approved = root.TryGetProperty("autoApprovedByAi", out JsonElement appProp) &&
                                appProp.ValueKind is JsonValueKind.True or JsonValueKind.False &&
                                appProp.GetBoolean();
                string status = root.TryGetProperty("verificationStatus", out JsonElement statusProp) &&
                                statusProp.ValueKind == JsonValueKind.String &&
                                !string.IsNullOrWhiteSpace(statusProp.GetString())
                    ? statusProp.GetString()!
                    : (approved ? ClaudeIncidentAutoApprovalStrategy.StatusAutoApproved : "AWAITING_MANUAL_REVIEW");
                return (approved, status);
            }
            catch (JsonException)
            {
                // Ignore malformed historical JSON and fall back cleanly
            }
        }

        return (false, "AWAITING_MANUAL_REVIEW");
    }

    private async Task<(bool Ok, string? Error, List<TaggedColleagueDto> Colleagues)> ValidateAndResolveTaggedColleaguesAsync(
        List<Guid>? requestedIds,
        UserRole actorRole,
        ResponderUnitType actorUnit,
        ResponderUnitType? expectedUnit,
        CancellationToken ct)
    {
        if (requestedIds is null || requestedIds.Count == 0)
            return (true, null, []);

        List<Guid> distinctIds = requestedIds.Where(id => id != Guid.Empty).Distinct().ToList();
        if (distinctIds.Count == 0)
            return (true, null, []);

        if (actorRole == UserRole.Civilian)
            return (false, "Colleague tagging is strictly restricted to active same-unit responders.", []);

        if (actorRole == UserRole.Responder && actorUnit == ResponderUnitType.None)
            return (false, "Colleague tagging is strictly restricted to active same-unit responders.", []);

        List<User> users = db is not null
            ? await db.Users
                .AsNoTracking()
                .Where(u => distinctIds.Contains(u.Id))
                .ToListAsync(ct)
            : (await Task.WhenAll(distinctIds.Select(id => userRepo.GetByIdAsync(id, ct))))
                .Where(u => u is not null)
                .Cast<User>()
                .ToList();

        if (users.Count != distinctIds.Count)
            return (false, "Colleague tagging is strictly restricted to active same-unit responders.", []);

        bool allValid = actorRole == UserRole.Responder
            ? users.All(u => u.Role == UserRole.Responder && u.Unit == actorUnit && !u.IsDeleted && u.Status == AccountStatus.Verified)
            : users.All(u =>
                u.Role == UserRole.Responder &&
                !u.IsDeleted &&
                u.Status == AccountStatus.Verified &&
                (!expectedUnit.HasValue || expectedUnit.Value == ResponderUnitType.None || u.Unit == expectedUnit.Value));

        if (!allValid)
            return (false, "Colleague tagging is strictly restricted to active same-unit responders.", []);

        List<TaggedColleagueDto> resolved = users
            .Select(u => new TaggedColleagueDto(u.Id, u.FullName, u.Unit.ToString(), u.RankOrTitle))
            .ToList();

        return (true, null, resolved);
    }

    private async Task<bool> ApplyClosureEvaluationToReportAsync(
        Report report,
        IncidentClosureAiEvaluation eval,
        Guid actorUserId,
        string? notes,
        List<TaggedColleagueDto>? taggedColleagues,
        DateTime now,
        CancellationToken ct)
    {
        string? sanitizedSummary = SanitizeOptionalField(notes, 1000) ?? SanitizeOptionalField(eval.Reasoning, 1000);
        if (!string.IsNullOrWhiteSpace(sanitizedSummary))
            report.ClosureSummary = sanitizedSummary;

        if (taggedColleagues is { Count: > 0 })
            report.TaggedColleaguesJson = JsonSerializer.Serialize(taggedColleagues);

        if (eval.AutoApproved && string.Equals(eval.Verdict, "Done", StringComparison.OrdinalIgnoreCase))
        {
            report.Status = ReportStatus.Resolved;
            report.ResolvedAt ??= now;
            report.RequiresManualVerification = false;
            report.ClosureApprovalMode = "AI_AUTO_APPROVED_CLOSURE";
            await ReleaseAllocatedUnitAsync(report, ct);
            return true;
        }

        if (string.Equals(eval.Verdict, "InProgress", StringComparison.OrdinalIgnoreCase))
        {
            report.Status = ReportStatus.InProgress;
            report.ResolvedAt = null;
            report.ClosureApprovalMode = "AI_WORKING_PROGRESS";
            return false;
        }

        report.ClosureApprovalMode = "AWAITING_MANUAL_APPROVE";
        return false;
    }

    private async Task ReleaseAllocatedUnitAsync(Report report, CancellationToken ct)
    {
        if (db is null)
            return;

        DateTime now = DateTime.UtcNow;
        List<DispatchRequestRecord> reportDispatches = await db.DispatchRequests
            .Where(d => d.IncidentId == report.Id)
            .ToListAsync(ct);

        HashSet<Guid> unitIdsToCheck = [];
        if (report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value != Guid.Empty)
        {
            unitIdsToCheck.Add(report.AllocatedUnitId.Value);
        }

        foreach (DispatchRequestRecord dispatch in reportDispatches)
        {
            if (!DispatchAllocationHelper.IsTerminalDispatchStatus(dispatch.Status))
            {
                dispatch.Status = "CLOSED";
                dispatch.UpdatedAtUtc = now;

                if (dispatch.AllocatedUnitId.HasValue && dispatch.AllocatedUnitId.Value != Guid.Empty)
                {
                    unitIdsToCheck.Add(dispatch.AllocatedUnitId.Value);
                }
            }
        }

        if (unitIdsToCheck.Count == 0)
            return;

        List<DutyUnit> units = await db.DutyUnits
            .Where(u => unitIdsToCheck.Contains(u.Id))
            .ToListAsync(ct);

        if (report.AllocatedUnit is not null &&
            unitIdsToCheck.Contains(report.AllocatedUnit.Id) &&
            units.All(u => u.Id != report.AllocatedUnit.Id))
        {
            units.Add(report.AllocatedUnit);
        }

        foreach (DutyUnit unit in units)
        {
            if (unit.Status == DutyStatus.OnDuty || unit.Status == DutyStatus.OffDuty)
                continue;

            bool activeElsewhere = await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, unit.Id, report.Id, ct);
            if (!activeElsewhere)
            {
                unit.Status = DutyStatus.OnDuty;
                unit.UpdatedAt = now;
            }
        }
    }

    private static List<TaggedColleagueDto>? DeserializeTaggedColleagues(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;

        try
        {
            return JsonSerializer.Deserialize<List<TaggedColleagueDto>>(json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static List<TaggedColleagueDto>? DeserializeEvidenceColleagues(string? idsJson, string? namesJson)
    {
        if (string.IsNullOrWhiteSpace(idsJson))
            return null;

        try
        {
            List<Guid>? ids = JsonSerializer.Deserialize<List<Guid>>(idsJson);
            if (ids is null || ids.Count == 0)
                return null;

            List<string>? names = !string.IsNullOrWhiteSpace(namesJson)
                ? JsonSerializer.Deserialize<List<string>>(namesJson)
                : null;

            return ids
                .Select((id, idx) => new TaggedColleagueDto(
                    id,
                    names is not null && idx < names.Count ? names[idx] : string.Empty,
                    string.Empty,
                    string.Empty))
                .ToList();
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private async Task<List<DispatchedUnitSummaryDto>> GetDispatchedUnitsForReportAsync(Report report, CancellationToken ct)
    {
        if (db is null)
        {
            return DispatchAllocationHelper.BuildActiveDispatchedUnitList(
                report,
                [],
                new Dictionary<Guid, DutyUnit>());
        }

        return await DispatchAllocationHelper.LoadActiveDispatchedUnitsForReportAsync(db, report, ct);
    }

    private async Task<ReportResponse> MapSingleReportAsync(Report report, CancellationToken ct) =>
        MapToResponse(report, dispatchedUnits: await GetDispatchedUnitsForReportAsync(report, ct));

    private async Task<List<ReportResponse>> MapReportsWithFeedbackAsync(
        List<Report> reports,
        CancellationToken ct,
        bool includePoliceBlotters = false)
    {
        if (reports.Count == 0) return [];
        if (db is null)
        {
            return reports
                .Select(r => MapToResponse(
                    r,
                    dispatchedUnits: DispatchAllocationHelper.BuildActiveDispatchedUnitList(
                        r,
                        [],
                        new Dictionary<Guid, DutyUnit>())))
                .ToList();
        }

        List<Guid> reportIds = reports.Select(r => r.Id).ToList();
        Dictionary<Guid, (int Rating, string Comment)> latestFeedbackByReport = (await db.ReportFeedbacks
            .AsNoTracking()
            .Where(f => reportIds.Contains(f.ReportId))
            .OrderByDescending(f => f.CreatedAtUtc)
            .ToListAsync(ct))
            .GroupBy(f => f.ReportId)
            .ToDictionary(g => g.Key, g => (g.First().Rating, g.First().Comment));

        List<DispatchRequestRecord> rawDispatches = await db.DispatchRequests
            .AsNoTracking()
            .Where(d => d.IncidentId != null && reportIds.Contains(d.IncidentId.Value) && d.AllocatedUnitId != null)
            .OrderBy(d => d.CreatedAtUtc)
            .ToListAsync(ct);

        List<DispatchRequestRecord> activeDispatches = rawDispatches
            .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status))
            .ToList();

        HashSet<Guid> unitIds = activeDispatches
            .Where(d => d.AllocatedUnitId.HasValue && d.AllocatedUnitId.Value != Guid.Empty)
            .Select(d => d.AllocatedUnitId!.Value)
            .ToHashSet();

        foreach (Report report in reports)
        {
            if (report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value != Guid.Empty)
            {
                unitIds.Add(report.AllocatedUnitId.Value);
            }
        }

        Dictionary<Guid, DutyUnit> unitsById = unitIds.Count > 0
            ? await db.DutyUnits
                .AsNoTracking()
                .Where(u => unitIds.Contains(u.Id))
                .ToDictionaryAsync(u => u.Id, ct)
            : new Dictionary<Guid, DutyUnit>();

        Dictionary<Guid, List<DispatchRequestRecord>> dispatchesByReportId = activeDispatches
            .GroupBy(d => d.IncidentId!.Value)
            .ToDictionary(g => g.Key, g => g.ToList());

        List<PoliceBlotterEntry> candidateBlotters = includePoliceBlotters
            ? await db.PoliceBlotterEntries
                .AsNoTracking()
                .OrderByDescending(b => b.CreatedAt)
                .Take(500)
                .ToListAsync(ct)
            : [];

        return reports
            .Select(r =>
            {
                IReadOnlyList<DispatchRequestRecord> reportDispatches = dispatchesByReportId.TryGetValue(r.Id, out List<DispatchRequestRecord>? list)
                    ? list
                    : Array.Empty<DispatchRequestRecord>();
                List<DispatchedUnitSummaryDto> dispatchedUnits = DispatchAllocationHelper.BuildActiveDispatchedUnitList(
                    r,
                    reportDispatches,
                    unitsById);

                List<BlotterResponse>? blottersForReport = includePoliceBlotters
                    ? candidateBlotters
                        .Where(b =>
                            b.ReportId == r.Id ||
                            (r.ReferenceCode.StartsWith("BLT-", StringComparison.OrdinalIgnoreCase) &&
                             !string.IsNullOrWhiteSpace(b.BlotterNumber) &&
                             r.Title.Contains(b.BlotterNumber, StringComparison.OrdinalIgnoreCase)))
                        .Select(b => new BlotterResponse(
                            b.Id, b.BlotterNumber, b.ReportId, b.IncidentClassification, b.ComplainantName,
                            b.ComplainantContact, b.ComplainantAddress, b.SuspectName, b.SuspectDescription,
                            b.Witnesses, b.NarrativeStatement, b.IncidentLocation, b.IncidentDateTime,
                            b.InvestigatingOfficerName, b.InvestigatingOfficerBadge, b.Station,
                            b.CryptographicSeal, b.CreatedAt, b.IsSuspectEscaping))
                        .ToList()
                    : null;

                if (blottersForReport is { Count: 0 })
                {
                    blottersForReport = null;
                }

                return latestFeedbackByReport.TryGetValue(r.Id, out var fb)
                    ? MapToResponse(r, fb.Rating, fb.Comment, dispatchedUnits, blottersForReport)
                    : MapToResponse(r, dispatchedUnits: dispatchedUnits, policeBlotters: blottersForReport);
            })
            .ToList();
    }

    private static ReportEvidenceResponse MapToEvidenceResponse(ReportEvidenceRecord e) =>
        new(
            e.Id,
            e.ReportId,
            $"/api/reports/{e.ReportId}/evidences/{e.Id}",
            e.MediaType,
            e.Caption,
            e.UploadedByName,
            e.CreatedAtUtc,
            e.ClosureOutcome,
            e.AiVerdict,
            e.AiReasoning,
            DeserializeEvidenceColleagues(e.TaggedColleagueUserIdsJson, e.TaggedColleagueNamesJson),
            e.ApprovedByUserId,
            e.ApprovedAtUtc);

    private static ReportFeedbackResponse MapToFeedbackResponse(ReportFeedbackRecord f) =>
        new(
            f.Id,
            f.ReportId,
            f.UserId,
            f.Rating,
            f.Comment,
            f.CreatedAtUtc);

    internal static ReportResponse MapToResponse(
        Report r,
        int? feedbackRating = null,
        string? feedbackComment = null,
        List<DispatchedUnitSummaryDto>? dispatchedUnits = null,
        List<BlotterResponse>? policeBlotters = null)
    {
        var (aiAutoApproved, aiVerificationStatus) = ExtractAiApprovalMetadata(r);
        bool isNonIncidentReport =
            (!string.IsNullOrWhiteSpace(r.ClaudeIncidentCategory) &&
             ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(r.ClaudeIncidentCategory)) ||
            string.Equals(r.PointerIconType?.Trim(), "non-incident", StringComparison.OrdinalIgnoreCase);

        string resolvedIcon = isNonIncidentReport
            ? "non-incident"
            : (!string.IsNullOrWhiteSpace(r.ClaudeModelUsed) && !string.IsNullOrWhiteSpace(r.PointerIconType)
                ? ClaudeHaikuIncidentVisionStrategy.NormalizePointerIconType(
                    r.PointerIconType,
                    r.ClaudeIncidentCategory ?? (Enum.IsDefined(r.Category) ? r.Category : IncidentCategory.VehicularAccident).ToString())
                : ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
                    r.ClaudeIncidentCategory ?? (Enum.IsDefined(r.Category) ? r.Category : IncidentCategory.VehicularAccident).ToString(),
                    r.Title,
                    r.Note,
                    r.PointerIconType));

        List<DispatchedUnitSummaryDto> resolvedDispatchedUnits = dispatchedUnits ?? DispatchAllocationHelper.BuildActiveDispatchedUnitList(
            r,
            [],
            new Dictionary<Guid, DutyUnit>());

        ResponderVisibilityScope visibilityScope = ResolveEffectiveVisibilityScope(r);
        if (resolvedDispatchedUnits.Count > 0)
        {
            ResponderAgencyMask combinedMask = (ResponderAgencyMask)(int)visibilityScope;
            foreach (DispatchedUnitSummaryDto unit in resolvedDispatchedUnits)
            {
                combinedMask |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(unit.Agency);
                if (unit.Agency == ResponderUnitType.Security)
                {
                    combinedMask |= ResponderAgencyMask.Pnp;
                }
            }
            visibilityScope = (ResponderVisibilityScope)(int)(combinedMask & ResponderAgencyMask.All);
        }

        List<string> involvedAgencies = ToInvolvedAgencies(visibilityScope);

        return new(
            r.Id,
            r.ReferenceCode,
            r.ReporterId,
            r.ReporterName,
            r.ReporterRole,
            r.Title,
            r.Note,
            Enum.IsDefined(r.Category) ? r.Category : IncidentCategory.VehicularAccident,
            Enum.IsDefined(r.Severity) ? r.Severity : IncidentSeverity.Medium,
            Enum.IsDefined(r.Status) ? r.Status : ReportStatus.Reported,
            r.Latitude,
            r.Longitude,
            r.LocationLabel,
            !string.IsNullOrWhiteSpace(r.ImageCapturePath),
            !string.IsNullOrWhiteSpace(r.ImageCapturePath) ? $"/api/reports/{r.Id}/image" : null,
            r.AllocatedUnitId,
            r.AllocatedUnitCode,
            r.CreatedAt,
            r.VerifiedAt,
            r.ResolvedAt,
            r.GpsAccuracyMeters,
            r.IsHardwareGeolocated,
            r.IsBlurry,
            r.RequiresManualVerification,
            r.RecommendedAgencyUnit,
            r.CurrentLatitude ?? r.Latitude,
            r.CurrentLongitude ?? r.Longitude,
            r.LastBeaconAt,
            r.BeaconCount,
            r.SubmittedIpAddress,
            r.ReporterContactNumber,
            r.RoboflowModelId,
            r.RoboflowPrediction,
            r.RoboflowConfidence,
            r.RoboflowNeedsReview,
            r.ClaudeModelUsed,
            r.ClaudeIncidentCategory,
            r.ClaudeSituationSummary,
            r.ClaudeVisibleHazards,
            r.ClaudeUncertaintyNotes,
            resolvedIcon,
            aiAutoApproved,
            aiVerificationStatus,
            feedbackRating,
            feedbackComment,
            r.ClosedAt,
            r.ClosureSummary,
            r.ClosureApprovalMode,
            DeserializeTaggedColleagues(r.TaggedColleaguesJson),
            r.CaptureSource,
            visibilityScope,
            involvedAgencies,
            Enum.IsDefined(r.InvestigationStatus) ? r.InvestigationStatus : InvestigationStatus.Unspecified,
            r.InvestigationStatusUpdatedAt,
            resolvedDispatchedUnits,
            policeBlotters,
            r.LastEditedAtUtc,
            r.EditCount
        );
    }

    private static readonly Regex ExplicitMedicTokenRegex = new(
        @"\b(?:rhu|medic(?:al)?|ems|ambulance|hospital|health)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly Regex ExplicitFireTokenRegex = new(
        @"\b(?:fire|bfp|firefighter)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly Regex ExplicitPnpTokenRegex = new(
        @"\b(?:pnp|police|security|patrol)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly Regex MentionMedicRegex = new(
        @"(?<!\bno\s)(?<!\bno\s+visible\s)(?<!\bwithout\s)\b(?:rhu|medic(?:al)?|ambulance|ems|injur(?:y|ies|ed)|bleed(?:ing)?|unconscious|casualt(?:y|ies)|patient|hospital|first[\s-]+aid|paramedic|fracture|cardiac|stroke)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly Regex MentionFireRegex = new(
        @"(?<!\bno\s)(?<!\bno\s+visible\s)(?<!\bwithout\s)\b(?:fire|bfp|flames?|burning|smoke|explosion|arson|hazmat|gas[\s-]+leak)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly Regex MentionPnpRegex = new(
        @"(?<!\bno\s)(?<!\bno\s+visible\s)(?<!\bwithout\s)\b(?:pnp|police|traffic|road[\s-]+rage|crime|assault|weapon|gun|knife|robbery|altercation|shooting|security|patrol|collision|crash|vehicular|vehicle|motorcycle|truck)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    internal static ResponderVisibilityScope ResolveEffectiveVisibilityScope(
        Report report,
        IReadOnlyList<string>? requestedAgencies = null,
        IReadOnlyList<ResponderUnitType>? requestedUnitAgencies = null,
        ResponderVisibilityScope? explicitScope = null)
    {
        ArgumentNullException.ThrowIfNull(report);

        ResponderAgencyMask mask = ResponderAgencyMask.None;

        if (report.VisibilityScope != ResponderVisibilityScope.UnassignedOrAdminOnly)
        {
            mask |= (ResponderAgencyMask)(int)report.VisibilityScope;
        }

        if (explicitScope.HasValue && explicitScope.Value != ResponderVisibilityScope.UnassignedOrAdminOnly)
        {
            mask |= (ResponderAgencyMask)(int)explicitScope.Value;
        }

        if (requestedAgencies is { Count: > 0 })
        {
            foreach (string rawAgency in requestedAgencies)
            {
                mask |= ParseAgencyMaskFromLabel(rawAgency);
            }
        }

        if (requestedUnitAgencies is { Count: > 0 })
        {
            foreach (ResponderUnitType unitAgency in requestedUnitAgencies)
            {
                mask |= MapUnitTypeToMask(unitAgency);
            }
        }

        if (report.AllocatedUnit is not null)
        {
            mask |= MapUnitTypeToMask(report.AllocatedUnit.Agency);
        }

        if (!string.IsNullOrWhiteSpace(report.AllocatedUnitCode))
        {
            mask |= ParseAgencyMaskFromLabel(report.AllocatedUnitCode);
        }

        if (!string.IsNullOrWhiteSpace(report.RecommendedAgencyUnit))
        {
            mask |= ParseAgencyMaskFromLabel(report.RecommendedAgencyUnit);
        }

        bool isNonIncident =
            (!string.IsNullOrWhiteSpace(report.ClaudeIncidentCategory) &&
             ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(report.ClaudeIncidentCategory)) ||
            string.Equals(report.PointerIconType?.Trim(), "non-incident", StringComparison.OrdinalIgnoreCase) ||
            (!string.IsNullOrWhiteSpace(report.RecommendedAgencyUnit) &&
             report.RecommendedAgencyUnit.Contains("Non-Incident", StringComparison.OrdinalIgnoreCase));

        if (!isNonIncident)
        {
            string mentionText = $"{report.Title} {report.Note} {report.ClaudeSituationSummary} {report.ClaudeVisibleHazards}";
            if (MentionMedicRegex.IsMatch(mentionText))
            {
                mask |= ResponderAgencyMask.Medic;
            }
            if (MentionFireRegex.IsMatch(mentionText))
            {
                mask |= ResponderAgencyMask.Fire;
            }
            if (MentionPnpRegex.IsMatch(mentionText))
            {
                mask |= ResponderAgencyMask.Pnp;
            }

            if (mask == ResponderAgencyMask.None)
            {
                mask = report.Category switch
                {
                    IncidentCategory.StructuralFire => ResponderAgencyMask.Fire,
                    IncidentCategory.MedicalEmergency => ResponderAgencyMask.Medic,
                    IncidentCategory.CrimeOrSecurity => ResponderAgencyMask.Pnp,
                    IncidentCategory.VehicularAccident when report.Severity == IncidentSeverity.Critical => ResponderAgencyMask.All,
                    IncidentCategory.VehicularAccident => ResponderAgencyMask.Pnp | ResponderAgencyMask.Medic,
                    _ => ResponderAgencyMask.None
                };
            }
        }

        return (ResponderVisibilityScope)(int)(mask & ResponderAgencyMask.All);
    }

    internal static List<string> ToInvolvedAgencies(ResponderVisibilityScope scope)
    {
        ResponderAgencyMask mask = (ResponderAgencyMask)(int)scope;
        List<string> agencies = new(3);
        if ((mask & ResponderAgencyMask.Medic) != 0) agencies.Add("RHU");
        if ((mask & ResponderAgencyMask.Fire) != 0) agencies.Add("FIRE");
        if ((mask & ResponderAgencyMask.Pnp) != 0) agencies.Add("PNP");
        return agencies;
    }

    internal static bool IsReportVisibleToResponderAgency(Report report, ResponderUnitType agency)
    {
        if (agency == ResponderUnitType.None)
        {
            return false;
        }

        if (agency == ResponderUnitType.LDRRMO)
        {
            return true;
        }

        ResponderAgencyMask requiredBit = MapUnitTypeToMask(agency);
        if (requiredBit == ResponderAgencyMask.None)
        {
            return false;
        }

        ResponderVisibilityScope scope = ResolveEffectiveVisibilityScope(report);
        ResponderAgencyMask scopeMask = (ResponderAgencyMask)(int)scope;
        return (scopeMask & requiredBit) != 0;
    }

    private static ResponderAgencyMask MapUnitTypeToMask(ResponderUnitType agency) =>
        agency switch
        {
            ResponderUnitType.RHU => ResponderAgencyMask.Medic,
            ResponderUnitType.FIRE => ResponderAgencyMask.Fire,
            ResponderUnitType.PNP or ResponderUnitType.Security => ResponderAgencyMask.Pnp,
            _ => ResponderAgencyMask.None
        };

    private static ResponderAgencyMask ParseAgencyMaskFromLabel(string? rawLabel)
    {
        if (string.IsNullOrWhiteSpace(rawLabel))
        {
            return ResponderAgencyMask.None;
        }

        string trimmed = rawLabel.Trim();
        ResponderAgencyMask mask = ResponderAgencyMask.None;
        if (ExplicitMedicTokenRegex.IsMatch(trimmed) || trimmed.StartsWith("MED", StringComparison.OrdinalIgnoreCase))
        {
            mask |= ResponderAgencyMask.Medic;
        }
        if (ExplicitFireTokenRegex.IsMatch(trimmed) || trimmed.StartsWith("BFP", StringComparison.OrdinalIgnoreCase))
        {
            mask |= ResponderAgencyMask.Fire;
        }
        if (ExplicitPnpTokenRegex.IsMatch(trimmed) || trimmed.StartsWith("SEC", StringComparison.OrdinalIgnoreCase))
        {
            mask |= ResponderAgencyMask.Pnp;
        }

        if (mask == ResponderAgencyMask.None &&
            string.Equals(trimmed, "ALL", StringComparison.OrdinalIgnoreCase))
        {
            mask = ResponderAgencyMask.All;
        }

        return mask;
    }

    private static string? FormatAgencyLabelFromScope(ResponderVisibilityScope scope)
    {
        List<string> agencies = ToInvolvedAgencies(scope);
        return agencies.Count switch
        {
            0 => null,
            1 => agencies[0] switch
            {
                "RHU" => "RHU (Medical)",
                "FIRE" => "FIRE (BFP)",
                "PNP" => "PNP (Police)",
                _ => agencies[0]
            },
            _ => $"Joint Dispatch: {string.Join(" + ", agencies)}"
        };
    }

    private static List<string>? NormalizeFieldResponderAgencies(IReadOnlyList<string>? rawAgencies)
    {
        if (rawAgencies is null || rawAgencies.Count == 0)
        {
            return null;
        }

        List<string> canonical = [];
        foreach (string raw in rawAgencies)
        {
            if (string.IsNullOrWhiteSpace(raw)) continue;
            string upper = raw.Trim().ToUpperInvariant();
            if ((ExplicitMedicTokenRegex.IsMatch(upper) || upper.Contains("MEDIC", StringComparison.Ordinal)) &&
                !canonical.Contains("RHU", StringComparer.Ordinal))
            {
                canonical.Add("RHU");
            }
            if ((ExplicitFireTokenRegex.IsMatch(upper) || upper.Contains("BFP", StringComparison.Ordinal)) &&
                !canonical.Contains("FIRE", StringComparer.Ordinal))
            {
                canonical.Add("FIRE");
            }
            if ((ExplicitPnpTokenRegex.IsMatch(upper) || upper.Contains("POLICE", StringComparison.Ordinal) || upper.Contains("SECURITY", StringComparison.Ordinal)) &&
                !canonical.Contains("PNP", StringComparer.Ordinal))
            {
                canonical.Add("PNP");
            }
        }

        return canonical.Count > 0 ? canonical : null;
    }

    private async Task<string?> ResolveExplicitRequestedAgencyLabelAsync(
        IReadOnlyList<string>? requestedAgencies,
        List<Guid>? requestedUnitIds,
        CancellationToken ct)
    {
        List<string> canonicalAgencies = [];

        static void AddCanonicalAgencies(List<string> list, string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return;
            string upper = raw.Trim().ToUpperInvariant();
            if ((ExplicitMedicTokenRegex.IsMatch(upper) || upper.Contains("MEDIC", StringComparison.Ordinal)) &&
                !list.Contains("RHU", StringComparer.Ordinal))
            {
                list.Add("RHU");
            }

            if ((ExplicitFireTokenRegex.IsMatch(upper) || upper.Contains("BFP", StringComparison.Ordinal)) &&
                !list.Contains("FIRE", StringComparer.Ordinal))
            {
                list.Add("FIRE");
            }

            if ((ExplicitPnpTokenRegex.IsMatch(upper) || upper.Contains("POLICE", StringComparison.Ordinal) || upper.Contains("SECURITY", StringComparison.Ordinal)) &&
                !list.Contains("PNP", StringComparer.Ordinal))
            {
                list.Add("PNP");
            }
        }

        if (requestedAgencies is { Count: > 0 })
        {
            foreach (string agency in requestedAgencies)
            {
                AddCanonicalAgencies(canonicalAgencies, agency);
            }
        }

        if (requestedUnitIds is { Count: > 0 } && db is not null)
        {
            List<Guid> validUnitIds = requestedUnitIds.Where(id => id != Guid.Empty).Distinct().ToList();
            if (validUnitIds.Count > 0)
            {
                List<ResponderUnitType> unitAgencies = await db.DutyUnits
                    .AsNoTracking()
                    .Where(u => validUnitIds.Contains(u.Id))
                    .Select(u => u.Agency)
                    .ToListAsync(ct);
                foreach (ResponderUnitType unitAgency in unitAgencies)
                {
                    AddCanonicalAgencies(canonicalAgencies, unitAgency.ToString());
                }
            }
        }

        if (canonicalAgencies.Count == 0)
        {
            return null;
        }

        if (canonicalAgencies.Count == 1)
        {
            return canonicalAgencies[0] switch
            {
                "RHU" => "RHU (Medical)",
                "FIRE" => "FIRE (BFP)",
                "PNP" => "PNP (Police)",
                _ => canonicalAgencies[0]
            };
        }

        return $"Joint Dispatch: {string.Join(" + ", canonicalAgencies)}";
    }

    private Task<Report> TryAutoDispatchOnAiApprovalAsync(Report report, CancellationToken ct) =>
        TryAutoDispatchOnAiApprovalAsync(report, null, null, ct);

    private async Task<Report> TryAutoDispatchOnAiApprovalAsync(
        Report report,
        IReadOnlyList<string>? requestedAgencies,
        IReadOnlyList<Guid>? requestedUnitIds,
        CancellationToken ct)
    {
        if (standbyDispatchStrategy is null ||
            report.AllocatedUnitId.HasValue ||
            report.Status is ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected)
        {
            return report;
        }

        try
        {
            if (!await IsAutoDispatchEnabledAsync(ct))
            {
                return report;
            }

            IReadOnlyList<string>? effectiveRequestedAgencies = NormalizeFieldResponderAgencies(requestedAgencies);
            if (effectiveRequestedAgencies is null || effectiveRequestedAgencies.Count == 0)
            {
                List<string> scopeAgencies = ToInvolvedAgencies(report.VisibilityScope);
                if (scopeAgencies.Count > 0)
                {
                    effectiveRequestedAgencies = scopeAgencies;
                }
            }

            StandbyAutoDispatchResult dispatchResult = await standbyDispatchStrategy.SelectAndDispatchOptimalUnitAsync(
                new StandbyAutoDispatchRequest(
                    IncidentId: 0,
                    IncidentLat: report.CurrentLatitude ?? report.Latitude,
                    IncidentLng: report.CurrentLongitude ?? report.Longitude,
                    IncidentType: report.ClaudeIncidentCategory ?? report.Category.ToString(),
                    Severity: report.Severity.ToString(),
                    RequiredAgencyType: report.RecommendedAgencyUnit,
                    ApplyDispatch: true,
                    TargetReportId: report.Id,
                    RequestedAgencies: effectiveRequestedAgencies,
                    RequestedUnitIds: requestedUnitIds),
                ct);

            if (dispatchResult.Success)
            {
                return await reportRepo.GetByIdAsync(report.Id, ct) ?? report;
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            // Non-blocking: auto-dispatch errors must never block report creation or AI approval.
        }

        return report;
    }

    private async Task<bool> IsAutoDispatchEnabledAsync(CancellationToken ct)
    {
        if (settingsRepo is not null)
        {
            Settings? setting = await settingsRepo.GetByKeyAsync("autoDispatchMode", ct);
            string? val = setting?.Value?.Trim();
            if (!string.IsNullOrWhiteSpace(val))
            {
                if (string.Equals(val, "false", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(val, "manual", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(val, "semi-automatic", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(val, "off", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(val, "disabled", StringComparison.OrdinalIgnoreCase))
                {
                    return false;
                }

                if (string.Equals(val, "true", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(val, "automatic", StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }

                return false;
            }
        }

        string? configFlag = configuration?["Claude:StandbyAutoDispatchRespondersEnabled"];
        return !bool.TryParse(configFlag, out bool enabled) || enabled;
    }

    private static string? NormalizeCaptureSource(string? rawCaptureSource) =>
        SanitizeOptionalField(rawCaptureSource, 32) switch
        {
            null => null,
            var cleaned => cleaned.Trim().ToUpperInvariant() switch
            {
                "LIVE_CAMERA" or "LIVECAMERA" or "CAMERA" => "LIVE_CAMERA",
                "MANUAL_UPLOAD" or "MANUALUPLOAD" or "UPLOAD" => "MANUAL_UPLOAD",
                var other => other
            }
        };
}
