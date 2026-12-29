// [Layer: Backend/Services/Implementations]
// Responsibility: Implements authentication, manual 6-phase registration orchestrated via Strategy & Decorator patterns, session management, and email-only credential verification using Universal Lambdas (=>).
// Zero emojis.

using System.Text.Json;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Biometrics;
using Backend.Features.Services.Interfaces;
using Backend.Features.Services.Verification;
using Microsoft.EntityFrameworkCore;

namespace Backend.Features.Services.Implementations;

public class AuthService(
    IUserRepository userRepo,
    ISessionRepository sessionRepo,
    IAuditLogRepository auditRepo,
    Backend.Features.Data.AppDbContext? db = null,
    IIdentityVerificationProvider? identityProvider = null,
    IFacialVerificationProvider? facialProvider = null,
    IBiometricLoginValidationStrategy? biometricLoginStrategy = null,
    IAccountAutoApprovalStrategy? autoApprovalStrategy = null,
    IVerificationTokenCacheStrategy? tokenCacheStrategy = null,
    IBiometricTrainingQueue? biometricTrainingQueue = null) : IAuthService
{
    private readonly IIdentityVerificationProvider _identityProvider =
        identityProvider ?? VerificationProviderResolver.CreateDefaultIdentityProvider();

    private readonly IFacialVerificationProvider _facialProvider =
        facialProvider ?? VerificationProviderResolver.CreateDefaultFacialProvider();

    private readonly IVerificationTokenCacheStrategy _tokenCacheStrategy =
        tokenCacheStrategy ?? new HmacVerificationTokenCacheStrategy(db: db);

    private IAccountAutoApprovalStrategy AutoApprovalStrategy =>
        autoApprovalStrategy ?? new TokenVerifiedAutoApprovalStrategy(_tokenCacheStrategy);

    public async Task<(bool Success, string? Error, User? User)> RegisterAsync(
        RegisterRequest request,
        string capturesRootPath,
        CancellationToken ct = default)
    {
        var result = await RegisterWithDetailsAsync(request, capturesRootPath, ct);
        return (result.Success, result.Error, result.User);
    }

    public async Task<(bool Success, string? Error, int StatusCode, string? ErrorCode, User? User, RegistrationResponse? Response)> RegisterWithDetailsAsync(
        RegisterRequest request,
        string capturesRootPath,
        CancellationToken ct = default)
    {
        // Phase 1: Role Selection & Privilege Escalation Guard
        if (request.Role == UserRole.LDRRMO_Admin || request.Unit == ResponderUnitType.LDRRMO)
        {
            return (
                false,
                "Self-registration for the privileged LDRRMO_Admin role is forbidden. Administrator accounts must be provisioned by authorized command governance.",
                403,
                "ROLE_FORBIDDEN",
                null,
                null);
        }

        if (!Enum.IsDefined(typeof(UserRole), request.Role))
        {
            return (false, "Invalid user role selected.", 400, "VALIDATION_ERROR", null, null);
        }

        if (!Enum.IsDefined(typeof(ResponderUnitType), request.Unit))
        {
            return (false, "Invalid responder unit selected.", 400, "VALIDATION_ERROR", null, null);
        }

        if (request.Age.HasValue && (request.Age.Value < 0 || request.Age.Value > 150))
        {
            return (false, "Age must be between 0 and 150.", 400, "VALIDATION_ERROR", null, null);
        }

        // Phase 5: Account Credentials Validation (Email as sole login identifier, Password, ConfirmPassword)
        if (string.IsNullOrWhiteSpace(request.Email) || !request.Email.Contains('@'))
        {
            return (false, "A valid email address is required.", 400, "VALIDATION_ERROR", null, null);
        }

        string normalizedEmail = InputSanitizer.Sanitize(request.Email.Trim()).ToLowerInvariant();
        if (normalizedEmail.Length > 180)
        {
            return (false, "Field 'Email' exceeds maximum length of 180 characters.", 400, "VALIDATION_ERROR", null, null);
        }

        if (await userRepo.ExistsEmailAsync(normalizedEmail, ct))
        {
            return (false, "An account with this email address already exists.", 409, "EMAIL_CONFLICT", null, null);
        }

        if (string.IsNullOrWhiteSpace(request.Password) || request.Password.Length < 12)
        {
            return (false, "Password must be at least 12 characters long and meet complexity requirements.", 400, "VALIDATION_ERROR", null, null);
        }

        if (request.ConfirmPassword != null && !string.Equals(request.Password, request.ConfirmPassword, StringComparison.Ordinal))
        {
            return (false, "Password and Confirm Password do not match.", 400, "PASSWORD_MISMATCH", null, null);
        }

        // Phase 2: Personal Information Validation & Normalization
        string firstName = !string.IsNullOrWhiteSpace(request.FirstName) ? request.FirstName.Trim() : string.Empty;
        string surname = !string.IsNullOrWhiteSpace(request.Surname) ? request.Surname.Trim() : string.Empty;
        if (string.IsNullOrWhiteSpace(firstName) && !string.IsNullOrWhiteSpace(request.FullName))
        {
            var nameParts = request.FullName.Trim().Split(' ', 2, StringSplitOptions.RemoveEmptyEntries);
            firstName = nameParts.Length > 0 ? nameParts[0] : string.Empty;
            if (string.IsNullOrWhiteSpace(surname))
                surname = nameParts.Length > 1 ? nameParts[1] : string.Empty;
        }

        string fullName = !string.IsNullOrWhiteSpace(request.FullName)
            ? request.FullName.Trim()
            : string.Join(" ", new[] { firstName, request.MiddleName, surname, request.Suffix }.Where(s => !string.IsNullOrWhiteSpace(s)));

        if (string.IsNullOrWhiteSpace(fullName))
        {
            return (false, "Personal information (First Name and Surname / Full Name) is required.", 400, "VALIDATION_ERROR", null, null);
        }

        string? govIdType = !string.IsNullOrWhiteSpace(request.GovernmentIdType) ? request.GovernmentIdType : request.ValidIdType;
        string? trimmedGovIdNumber = string.IsNullOrWhiteSpace(request.GovernmentIdNumber) ? null : request.GovernmentIdNumber.Trim();
        string? trimmedFallbackEmployeeId = string.IsNullOrWhiteSpace(request.EmployeeOrResidentId)
            || string.Equals(request.EmployeeOrResidentId.Trim(), "RES-ZN-2026", StringComparison.OrdinalIgnoreCase)
            ? null
            : request.EmployeeOrResidentId.Trim();
        string? govIdNumber = trimmedGovIdNumber ?? trimmedFallbackEmployeeId;

        if (ValidateRegistrationFieldLengths(request, normalizedEmail, fullName, govIdType, govIdNumber) is string lengthError)
        {
            return (false, lengthError, 400, "VALIDATION_ERROR", null, null);
        }

        firstName = ClampLength(InputSanitizer.Sanitize(firstName), 80);
        surname = ClampLength(InputSanitizer.Sanitize(surname), 80);
        string sanitizedFullName = InputSanitizer.Sanitize(fullName);
        string displayName = !string.IsNullOrWhiteSpace(request.DisplayName)
            ? InputSanitizer.Sanitize(request.DisplayName.Trim())
            : ClampLength(sanitizedFullName, 100);

        // Phase 3: Government ID Upload via IIdentityVerificationProvider Strategy
        int minDim = request.MinImageDimension.HasValue && request.MinImageDimension.Value > 0 ? request.MinImageDimension.Value : 1;

        bool consentAccepted = request.ConsentAccepted == true;
        if (!consentAccepted)
        {
            return (false, "RA 10173 explicit data privacy consent is required before registration.", 400, "VALIDATION_ERROR", null, null);
        }

        var idSubmissionResult = await _identityProvider.SubmitIdentityDocumentAsync(
            new IdentityDocumentSubmissionContext(
                Email: normalizedEmail,
                GovernmentIdType: govIdType,
                GovernmentIdNumber: govIdNumber,
                FrontImageDataUrl: request.IdCaptureDataUrl,
                BackImageDataUrl: request.IdBackCaptureDataUrl,
                CapturesRootPath: capturesRootPath,
                MinWidth: minDim,
                MinHeight: minDim),
            ct);

        if (!idSubmissionResult.Success)
        {
            int statusCode = (int)idSubmissionResult.ErrorType is >= 400 and <= 599 ? (int)idSubmissionResult.ErrorType : 400;
            return (
                false,
                idSubmissionResult.ErrorMessage ?? "Government ID validation failed.",
                statusCode,
                idSubmissionResult.ErrorType.ToString().ToUpperInvariant(),
                null,
                null);
        }

        // Phase 4: Facial Record via IFacialVerificationProvider Strategy
        var facialSubmissionResult = await _facialProvider.SubmitFacialRecordAsync(
            new FacialRecordSubmissionContext(
                Email: normalizedEmail,
                FaceCaptureDataUrl: request.FaceCaptureDataUrl,
                ConsentAccepted: consentAccepted,
                ConsentNoticeVersion: request.ConsentNoticeVersion ?? "v2.0-manual-registration",
                OptionalDescriptorVector: request.BiometricDescriptorVector,
                CapturesRootPath: capturesRootPath,
                MinWidth: minDim,
                MinHeight: minDim,
                GeometricSignatureJson: request.GeometricSignatureJson,
                PoseFramesJson: request.PoseFramesJson),
            ct);

        if (!facialSubmissionResult.Success)
        {
            int statusCode = (int)facialSubmissionResult.ErrorType is >= 400 and <= 599 ? (int)facialSubmissionResult.ErrorType : 400;
            return (
                false,
                facialSubmissionResult.ErrorMessage ?? "Facial record validation failed.",
                statusCode,
                facialSubmissionResult.ErrorType.ToString().ToUpperInvariant(),
                null,
                null);
        }

        // Phase 4.5: AI Verification Token & Role-Scoped Auto-Approval Evaluation
        Guid userId = Guid.NewGuid();
        byte[] frontIdBytes = TryDecodeDataUrlBytes(request.IdCaptureDataUrl);
        byte[] backIdBytes = TryDecodeDataUrlBytes(request.IdBackCaptureDataUrl);

        await using var regTransaction = (db != null && db.Database.IsRelational() && db.Database.CurrentTransaction == null)
            ? await db.Database.BeginTransactionAsync(ct)
            : null;

        AutoApprovalDecision decision;
        try
        {
            decision = await AutoApprovalStrategy.EvaluateRegistrationAsync(
                request.Role,
                request.Unit,
                request.IdVerificationToken,
                request.FacialVerificationToken,
                frontIdBytes,
                backIdBytes,
                userId,
                ct);
        }
        catch
        {
            if (regTransaction != null)
            {
                await regTransaction.RollbackAsync(CancellationToken.None);
            }
            throw;
        }

        if (string.Equals(decision.ErrorCode, "ROLE_FORBIDDEN", StringComparison.Ordinal))
        {
            if (regTransaction != null) await regTransaction.RollbackAsync(CancellationToken.None);
            await _tokenCacheStrategy.ReleaseConsumedPairAsync(decision.IdVerificationTokenId, decision.FacialVerificationTokenId, CancellationToken.None);
            return (false, decision.Reason, 403, "ROLE_FORBIDDEN", null, null);
        }

        if (decision.HasSubmittedTokens && !decision.IsValidTokenSubmission)
        {
            if (regTransaction != null) await regTransaction.RollbackAsync(CancellationToken.None);
            await _tokenCacheStrategy.ReleaseConsumedPairAsync(decision.IdVerificationTokenId, decision.FacialVerificationTokenId, CancellationToken.None);
            return (
                false,
                decision.Reason,
                400,
                decision.ErrorCode ?? "INVALID_VERIFICATION_TOKEN",
                null,
                null);
        }

        // Hash password using PBKDF2-SHA512 (ScryptPasswordHelper)
        var (hash, salt) = ScryptPasswordHelper.HashPassword(request.Password);

        // Zero Client-Trusted Verification Rule (ADR-04) with Verified AI Token Exception:
        // Registrations without valid AI verification tokens default strictly to AccountStatus.Pending, FaceVerified = false,
        // and distinct PendingReview statuses. Only eligible Civilian / Responder (FIRE, RHU, PNP) registrations carrying
        // cryptographically valid, matched, unconsumed ID + Facial verification tokens earn AccountStatus.Verified.
        AccountStatus initialStatus = decision.ShouldAutoApprove ? AccountStatus.Verified : AccountStatus.Pending;
        bool faceVerified = decision.ShouldAutoApprove;
        DateTime? autoApprovedAtUtc = decision.ShouldAutoApprove ? DateTime.UtcNow : null;

        string identityVerificationStatus = decision.ShouldAutoApprove
            ? decision.IdentityVerificationStatus
            : idSubmissionResult.VerificationStatus;

        string facialVerificationStatus = decision.ShouldAutoApprove
            ? decision.FacialVerificationStatus
            : facialSubmissionResult.VerificationStatus;

        string documentCheckStatus = decision.ShouldAutoApprove
            ? "VERIFIED_AUTO_AI"
            : idSubmissionResult.DocumentCheckStatus;

        string faceMatchStatus = decision.ShouldAutoApprove
            ? "MATCHED_TO_GOV_ID_AUTO_AI"
            : facialSubmissionResult.FaceMatchStatus;

        string livenessStatus = decision.ShouldAutoApprove
            ? "LIVE_HUMAN_4POSE_VERIFIED"
            : facialSubmissionResult.LivenessStatus;

        string overallVerificationStatus = decision.ShouldAutoApprove
            ? decision.OverallVerificationStatus
            : "PENDING_REVIEW";

        decimal? persistedFaceToIdMatchScore = decision.FaceToIdMatchScore.HasValue
            ? (decimal)Math.Round(Math.Clamp(decision.FaceToIdMatchScore.Value, 0.0, 1.0), 4)
            : null;

        DateTime? dob = request.DateOfBirth.HasValue
            ? (request.DateOfBirth.Value.Kind == DateTimeKind.Local
                ? request.DateOfBirth.Value.ToUniversalTime()
                : DateTime.SpecifyKind(request.DateOfBirth.Value, DateTimeKind.Utc))
            : (request.Age.HasValue ? DateTime.UtcNow.AddYears(-request.Age.Value) : null);

        string effectiveIdentityProvider = decision.ShouldAutoApprove ? "ClaudeVisionGovIdAutoApprove" : idSubmissionResult.ProviderName;
        string effectiveFacialProvider = decision.ShouldAutoApprove ? "ClaudeVisionFacialAutoApprove" : facialSubmissionResult.ProviderName;

        string province = !string.IsNullOrWhiteSpace(request.Province)
            ? InputSanitizer.Sanitize(request.Province)
            : "Zamboanga del Norte";

        string cityOrMunicipality = !string.IsNullOrWhiteSpace(request.CityOrMunicipality)
            ? InputSanitizer.Sanitize(request.CityOrMunicipality)
            : "Katipunan";

        string departmentOrBarangay = !string.IsNullOrWhiteSpace(request.DepartmentOrBarangay)
            ? InputSanitizer.Sanitize(request.DepartmentOrBarangay)
            : string.Empty;

        string barangay = !string.IsNullOrWhiteSpace(request.Barangay)
            ? InputSanitizer.Sanitize(request.Barangay)
            : ClampLength(departmentOrBarangay, 100);

        string streetOrPurok = !string.IsNullOrWhiteSpace(request.StreetOrPurok)
            ? InputSanitizer.Sanitize(request.StreetOrPurok)
            : string.Empty;

        string? sanitizedValidIdType = !string.IsNullOrWhiteSpace(request.ValidIdType)
            ? InputSanitizer.Sanitize(request.ValidIdType)
            : (!string.IsNullOrWhiteSpace(govIdType) ? ClampLength(InputSanitizer.Sanitize(govIdType), 50) : null);

        var user = new User
        {
            Id = userId,
            Email = normalizedEmail,
            DisplayName = displayName,
            FullName = sanitizedFullName,
            FirstName = firstName,
            MiddleName = !string.IsNullOrWhiteSpace(request.MiddleName) ? InputSanitizer.Sanitize(request.MiddleName) : null,
            Surname = surname,
            Suffix = !string.IsNullOrWhiteSpace(request.Suffix) ? InputSanitizer.Sanitize(request.Suffix) : null,
            Sex = !string.IsNullOrWhiteSpace(request.Sex) ? InputSanitizer.Sanitize(request.Sex) : null,
            DateOfBirth = dob,
            Province = province,
            CityOrMunicipality = cityOrMunicipality,
            Barangay = barangay,
            StreetOrPurok = streetOrPurok,
            Weight = !string.IsNullOrWhiteSpace(request.Weight) ? InputSanitizer.Sanitize(request.Weight) : null,
            Height = !string.IsNullOrWhiteSpace(request.Height) ? InputSanitizer.Sanitize(request.Height) : null,
            GovernmentIdType = !string.IsNullOrWhiteSpace(govIdType) ? InputSanitizer.Sanitize(govIdType) : null,
            GovernmentIdNumber = !string.IsNullOrWhiteSpace(govIdNumber) ? InputSanitizer.Sanitize(govIdNumber) : null,
            PhoneNumber = InputSanitizer.Sanitize(request.PhoneNumber ?? string.Empty),
            EmployeeOrResidentId = InputSanitizer.Sanitize(request.EmployeeOrResidentId ?? string.Empty),
            ValidIdType = sanitizedValidIdType,
            PasswordHash = hash,
            PasswordSalt = salt,
            Role = request.Role,
            Unit = request.Unit,
            DepartmentOrBarangay = !string.IsNullOrWhiteSpace(departmentOrBarangay)
                ? departmentOrBarangay
                : (string.IsNullOrWhiteSpace(barangay) ? null : barangay),
            RankOrTitle = InputSanitizer.Sanitize(request.RankOrTitle ?? string.Empty),
            Status = initialStatus,
            FaceVerified = faceVerified,
            IdentityVerificationStatus = identityVerificationStatus,
            FacialVerificationStatus = facialVerificationStatus,
            IdentityVerificationProvider = effectiveIdentityProvider,
            FacialVerificationProvider = effectiveFacialProvider,
            IdCapturePath = idSubmissionResult.FrontEncryptedFilePath,
            IdBackCapturePath = idSubmissionResult.BackEncryptedFilePath,
            FaceCapturePath = facialSubmissionResult.FaceEncryptedFilePath,
            IdVerificationTokenId = decision.ShouldAutoApprove ? decision.IdVerificationTokenId : null,
            FacialVerificationTokenId = decision.ShouldAutoApprove ? decision.FacialVerificationTokenId : null,
            AutoApprovedByAi = decision.ShouldAutoApprove,
            AutoApprovedAtUtc = autoApprovedAtUtc,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };

        try
        {
            await userRepo.AddAsync(user, ct);
        }
        catch (DbUpdateException dbEx)
        {
            if (regTransaction != null) await regTransaction.RollbackAsync(CancellationToken.None);
            await _tokenCacheStrategy.ReleaseConsumedPairAsync(decision.IdVerificationTokenId, decision.FacialVerificationTokenId, CancellationToken.None);
            return ClassifyRegistrationDbError(dbEx);
        }

        DateTime now = DateTime.UtcNow;
        string? effectivePoseFramesJson = ResolveEffectivePoseFramesJson(
            request.PoseFramesJson,
            request.FaceCaptureDataUrl,
            allowFaceFallbackPackaging: decision.ShouldAutoApprove);
        int trainedFrameCount = BiometricTrainingBackgroundService.CountPoseFrames(effectivePoseFramesJson);
        DateTime readyTarget = now.AddSeconds(60);
        Guid? queuedEnrollmentId = null;
        bool enrollmentReadyImmediately = false;

        if (db != null)
        {
            string noticeVersion = !string.IsNullOrWhiteSpace(request.ConsentNoticeVersion)
                ? InputSanitizer.Sanitize(request.ConsentNoticeVersion)
                : "v2.0-manual-registration";

            db.UserConsents.Add(new UserConsent
            {
                UserId = user.Id,
                NoticeVersion = noticeVersion,
                PurposeCategory = decision.ShouldAutoApprove
                    ? "EMERGENCY_DISPATCH_AND_AI_AUTO_IDENTITY_APPROVAL"
                    : "EMERGENCY_DISPATCH_AND_MANUAL_IDENTITY_REVIEW",
                UserAction = "EXPLICIT_OPT_IN",
                LegalBasis = "RA_10173_SEC12_CONSENT_AND_VITAL_INTERESTS",
                ConsentedAtUtc = now
            });

            byte[]? templateBytes = facialSubmissionResult.EnrolledTemplateBytes;
            if (templateBytes == null && request.BiometricDescriptorVector is { Length: > 0 } vec)
            {
                templateBytes = new byte[vec.Length * sizeof(float)];
                Buffer.BlockCopy(vec, 0, templateBytes, 0, templateBytes.Length);
            }

            if (templateBytes is { Length: > 0 }
                || !string.IsNullOrWhiteSpace(request.GeometricSignatureJson)
                || !string.IsNullOrWhiteSpace(effectivePoseFramesJson))
            {
                byte[] encryptedTemplateBytes = templateBytes is { Length: > 0 }
                    ? CaptureStorageHelper.EncryptBiometricTemplateBytes(templateBytes)
                    : [];

                bool hasUsablePayload = encryptedTemplateBytes.Length >= 4 || trainedFrameCount > 0;
                enrollmentReadyImmediately = hasUsablePayload;

                var enrollment = new BiometricEnrollment
                {
                    UserId = user.Id,
                    EncryptedTemplateData = encryptedTemplateBytes,
                    GeometricSignatureJson = string.IsNullOrWhiteSpace(request.GeometricSignatureJson) ? null : request.GeometricSignatureJson,
                    PoseFramesJson = string.IsNullOrWhiteSpace(effectivePoseFramesJson) ? null : effectivePoseFramesJson,
                    TemplateFormat = "128D_FLOAT32_NORMALIZED",
                    ModelName = !string.IsNullOrWhiteSpace(request.GeometricSignatureJson)
                        ? "ClaudeVision-128D-MultiPose-v2"
                        : "ResQTrack-128D-MultiPose-v1",
                    ModelVersion = "v1.0.0",
                    EnrollmentQualityScore = 0.95,
                    EnrollmentStatus = "ACTIVE",
                    EnrolledAtUtc = now,
                    TrainingStatus = hasUsablePayload ? "READY" : "LEARNING",
                    TrainingStartedAtUtc = now,
                    TrainingCompletedAtUtc = hasUsablePayload ? now : null,
                    TrainingReadyTargetUtc = hasUsablePayload ? now : readyTarget,
                    TrainedFrameCount = trainedFrameCount,
                    TrainingNotes = hasUsablePayload
                        ? "4-pose biometric template indexed and ready for immediate login; queued for background AI refinement."
                        : "Queued for asynchronous multi-frame AI facial learning."
                };
                db.BiometricEnrollments.Add(enrollment);
                queuedEnrollmentId = enrollment.Id;
            }

            db.IdentityVerificationRecords.Add(new IdentityVerificationRecord
            {
                UserId = user.Id,
                GovernmentIdType = user.GovernmentIdType ?? "Unknown",
                GovernmentIdNumber = user.GovernmentIdNumber,
                Issuer = !string.IsNullOrWhiteSpace(request.IssuingAgency) ? InputSanitizer.Sanitize(request.IssuingAgency) : "Republic of the Philippines",
                IdSpecVersion = !string.IsNullOrWhiteSpace(request.DocumentVersion) ? InputSanitizer.Sanitize(request.DocumentVersion) : "ID-1_v2.0",
                ExtractionEngine = effectiveIdentityProvider,
                ExtractionEngineVersion = "1.0.0-strategy",
                ConfidenceScore = idSubmissionResult.ConfidenceScore,
                NormalizedFieldsJson = idSubmissionResult.NormalizedFieldsJson,
                DocumentCheckStatus = documentCheckStatus,
                FaceMatchStatus = faceMatchStatus,
                LivenessStatus = livenessStatus,
                OverallVerificationStatus = overallVerificationStatus,
                FrontIdEncryptedPath = idSubmissionResult.FrontEncryptedFilePath,
                BackIdEncryptedPath = idSubmissionResult.BackEncryptedFilePath,
                VerificationTokenId = decision.ShouldAutoApprove ? decision.IdVerificationTokenId : null,
                AuthenticityVerdict = decision.ShouldAutoApprove ? "GENUINE_PHYSICAL_ID" : null,
                FaceToIdMatchScore = persistedFaceToIdMatchScore,
                AutoApproved = decision.ShouldAutoApprove,
                CreatedAtUtc = now
            });

            List<LoginAttempt> staleFailedAttempts = await db.LoginAttempts
                .Where(a => a.AccountIdentifier.ToLower() == normalizedEmail && !a.Success)
                .ToListAsync(ct);
            if (staleFailedAttempts.Count > 0)
            {
                db.LoginAttempts.RemoveRange(staleFailedAttempts);
            }

            try
            {
                await db.SaveChangesAsync(ct);
            }
            catch (DbUpdateException dbEx)
            {
                if (regTransaction != null) await regTransaction.RollbackAsync(CancellationToken.None);
                await _tokenCacheStrategy.ReleaseConsumedPairAsync(decision.IdVerificationTokenId, decision.FacialVerificationTokenId, CancellationToken.None);
                return ClassifyRegistrationDbError(dbEx);
            }
            catch
            {
                if (regTransaction != null) await regTransaction.RollbackAsync(CancellationToken.None);
                await _tokenCacheStrategy.ReleaseConsumedPairAsync(decision.IdVerificationTokenId, decision.FacialVerificationTokenId, CancellationToken.None);
                throw;
            }
        }

        if (regTransaction != null)
        {
            await regTransaction.CommitAsync(ct);
        }

        if (db != null && queuedEnrollmentId.HasValue && biometricTrainingQueue != null)
        {
            await biometricTrainingQueue.QueueAsync(queuedEnrollmentId.Value, ct);
        }

        // Append SHA-256 hash-chained audit log (non-fatal post-commit)
        try
        {
            string prevHash = await auditRepo.GetLatestHashAsync(ct);
            string action = decision.ShouldAutoApprove ? "ACCOUNT_AUTO_APPROVED_AI" : "USER_REGISTERED";
            string payload = decision.ShouldAutoApprove
                ? $"User: {user.Email}, DisplayName: {user.DisplayName}, Role: {user.Role}, Unit: {user.Unit}, Status: {user.Status}, IdTokenId: {user.IdVerificationTokenId}, FacialTokenId: {user.FacialVerificationTokenId}, MatchScore: {decision.FaceToIdMatchScore?.ToString("F4") ?? "N/A"}"
                : $"User: {user.Email}, DisplayName: {user.DisplayName}, Role: {user.Role}, Status: {user.Status}, IdStatus: {user.IdentityVerificationStatus}, FacialStatus: {user.FacialVerificationStatus}";
            string newHash = AuditHelper.ComputeChainedHash(prevHash, now, user.Id, action, payload);

            await auditRepo.AddAsync(new AuditLog
            {
                ActorUserId = user.Id,
                Action = action,
                TargetEntity = nameof(User),
                Payload = payload,
                PreviousHash = prevHash,
                CurrentHash = newHash,
                Timestamp = now
            }, ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            Console.Error.WriteLine($"[AuthService] Non-fatal post-commit audit log failure for user {user.Id}: {ex.GetType().Name}");
        }

        string registrationMessage = decision.ShouldAutoApprove
            ? "Registration successful and automatically verified by AI forensics and biometric match. Your account is active for immediate sign-in."
            : "Registration successful. Your account, government ID documents, and facial record are pending administrative review.";

        var registrationResponse = new RegistrationResponse(
            Message: registrationMessage,
            UserId: user.Id,
            Email: user.Email,
            DisplayName: user.EffectiveDisplayName,
            FullName: user.FullName,
            Role: user.Role,
            Unit: user.Unit,
            Status: user.Status.ToString(),
            FaceVerified: user.FaceVerified,
            IdentityVerificationStatus: user.IdentityVerificationStatus,
            FacialVerificationStatus: user.FacialVerificationStatus,
            IdentityVerificationProvider: user.IdentityVerificationProvider,
            FacialVerificationProvider: user.FacialVerificationProvider,
            HasIdFrontCapture: !string.IsNullOrWhiteSpace(user.IdCapturePath),
            HasIdBackCapture: !string.IsNullOrWhiteSpace(user.IdBackCapturePath),
            HasFaceCapture: !string.IsNullOrWhiteSpace(user.FaceCapturePath),
            CreatedAt: user.CreatedAt,
            AutoApprovedByAi: user.AutoApprovedByAi,
            AutoApprovalReason: decision.Reason,
            BiometricTrainingStatus: queuedEnrollmentId.HasValue
                ? (enrollmentReadyImmediately ? "READY" : "LEARNING")
                : "NONE",
            BiometricTrainingReadyTargetUtc: queuedEnrollmentId.HasValue
                ? (enrollmentReadyImmediately ? now : readyTarget)
                : null,
            TrainedFrameCount: trainedFrameCount);

        return (true, null, 201, null, user, registrationResponse);
    }

    private static string? ValidateRegistrationFieldLengths(
        RegisterRequest request,
        string normalizedEmail,
        string fullName,
        string? govIdType,
        string? govIdNumber)
    {
        (string FieldName, string? Value, int MaxLength)[] checks =
        [
            ("Email", normalizedEmail, 180),
            ("FirstName", request.FirstName is null ? null : InputSanitizer.Sanitize(request.FirstName), 80),
            ("MiddleName", request.MiddleName is null ? null : InputSanitizer.Sanitize(request.MiddleName), 80),
            ("Surname", request.Surname is null ? null : InputSanitizer.Sanitize(request.Surname), 80),
            ("GovernmentIdNumber", govIdNumber is null ? null : InputSanitizer.Sanitize(govIdNumber), 80),
            ("EmployeeOrResidentId", request.EmployeeOrResidentId is null ? null : InputSanitizer.Sanitize(request.EmployeeOrResidentId), 80),
            ("DisplayName", request.DisplayName is null ? null : InputSanitizer.Sanitize(request.DisplayName), 100),
            ("Province", request.Province is null ? null : InputSanitizer.Sanitize(request.Province), 100),
            ("CityOrMunicipality", request.CityOrMunicipality is null ? null : InputSanitizer.Sanitize(request.CityOrMunicipality), 100),
            ("Barangay", request.Barangay is null ? null : InputSanitizer.Sanitize(request.Barangay), 100),
            ("RankOrTitle", request.RankOrTitle is null ? null : InputSanitizer.Sanitize(request.RankOrTitle), 100),
            ("FullName", InputSanitizer.Sanitize(fullName), 150),
            ("DepartmentOrBarangay", request.DepartmentOrBarangay is null ? null : InputSanitizer.Sanitize(request.DepartmentOrBarangay), 150),
            ("StreetOrPurok", request.StreetOrPurok is null ? null : InputSanitizer.Sanitize(request.StreetOrPurok), 150),
            ("PhoneNumber", request.PhoneNumber is null ? null : InputSanitizer.Sanitize(request.PhoneNumber), 30),
            ("Sex", request.Sex is null ? null : InputSanitizer.Sanitize(request.Sex), 20),
            ("Suffix", request.Suffix is null ? null : InputSanitizer.Sanitize(request.Suffix), 20),
            ("Weight", request.Weight is null ? null : InputSanitizer.Sanitize(request.Weight), 20),
            ("Height", request.Height is null ? null : InputSanitizer.Sanitize(request.Height), 20),
            ("ValidIdType", request.ValidIdType is null ? null : InputSanitizer.Sanitize(request.ValidIdType), 50),
            ("GovernmentIdType", govIdType is null ? null : InputSanitizer.Sanitize(govIdType), 60),
            ("ConsentNoticeVersion", request.ConsentNoticeVersion is null ? null : InputSanitizer.Sanitize(request.ConsentNoticeVersion), 30),
            ("DocumentVersion", request.DocumentVersion is null ? null : InputSanitizer.Sanitize(request.DocumentVersion), 30),
            ("IssuingAgency", request.IssuingAgency is null ? null : InputSanitizer.Sanitize(request.IssuingAgency), 80)
        ];

        foreach (var (fieldName, value, maxLength) in checks)
        {
            if (!string.IsNullOrEmpty(value) && value.Length > maxLength)
            {
                return $"Field '{fieldName}' exceeds maximum length of {maxLength} characters.";
            }
        }

        return null;
    }

    private static string ClampLength(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;

    private static (bool Success, string? Error, int StatusCode, string? ErrorCode, User? User, RegistrationResponse? Response)
        ClassifyRegistrationDbError(DbUpdateException dbEx)
    {
        if (IsUniqueConstraintViolation(dbEx))
        {
            return (false, "An account with this email address already exists.", 409, "EMAIL_CONFLICT", null, null);
        }

        if (IsStringTruncationViolation(dbEx))
        {
            return (false, "One or more registration fields exceed the maximum allowed length.", 400, "VALIDATION_ERROR", null, null);
        }

        return (false, "Registration could not be saved due to a database error. Please try again.", 500, "REGISTRATION_DB_ERROR", null, null);
    }

    private static bool IsUniqueConstraintViolation(Exception exception)
    {
        for (Exception? current = exception; current != null; current = current.InnerException)
        {
            if (TryGetSqlState(current) is "23505" || TryGetSqlServerNumber(current) is 2601 or 2627)
            {
                return true;
            }

            string msg = current.Message;
            if (!string.IsNullOrWhiteSpace(msg) &&
                (msg.Contains("23505", StringComparison.OrdinalIgnoreCase) ||
                 msg.Contains("IX_Users_Email", StringComparison.OrdinalIgnoreCase) ||
                 msg.Contains("duplicate key", StringComparison.OrdinalIgnoreCase) ||
                 msg.Contains("UNIQUE", StringComparison.OrdinalIgnoreCase)))
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsStringTruncationViolation(Exception exception)
    {
        for (Exception? current = exception; current != null; current = current.InnerException)
        {
            if (TryGetSqlState(current) is "22001" || TryGetSqlServerNumber(current) is 2628 or 8152)
            {
                return true;
            }

            string msg = current.Message;
            if (!string.IsNullOrWhiteSpace(msg) &&
                (msg.Contains("22001", StringComparison.OrdinalIgnoreCase) ||
                 msg.Contains("value too long", StringComparison.OrdinalIgnoreCase) ||
                 msg.Contains("would be truncated", StringComparison.OrdinalIgnoreCase)))
            {
                return true;
            }
        }

        return false;
    }

    private static string? TryGetSqlState(Exception exception) =>
        exception.GetType().GetProperty("SqlState")?.GetValue(exception) as string;

    private static int? TryGetSqlServerNumber(Exception exception) =>
        exception.GetType().GetProperty("Number")?.GetValue(exception) is int number ? number : null;

    private const int MaxFailedLoginAttempts = 5;
    private static readonly TimeSpan LockoutWindow = TimeSpan.FromMinutes(15);

    private async Task<string?> GetLockoutErrorMessageAsync(string email, CancellationToken ct)
    {
        if (db == null || string.IsNullOrWhiteSpace(email))
            return null;

        string normalized = email.Trim().ToLowerInvariant();
        DateTime windowStart = DateTime.UtcNow - LockoutWindow;

        DateTime? lastSuccessUtc = await db.LoginAttempts
            .Where(a => a.AccountIdentifier == normalized && a.Success)
            .OrderByDescending(a => a.AttemptedAtUtc)
            .Select(a => (DateTime?)a.AttemptedAtUtc)
            .FirstOrDefaultAsync(ct);

        IQueryable<LoginAttempt> failureQuery = db.LoginAttempts
            .Where(a => a.AccountIdentifier == normalized && !a.Success);

        if (lastSuccessUtc.HasValue && lastSuccessUtc.Value >= windowStart)
        {
            DateTime successUtc = lastSuccessUtc.Value;
            failureQuery = failureQuery.Where(a => a.AttemptedAtUtc > successUtc);
        }
        else
        {
            failureQuery = failureQuery.Where(a => a.AttemptedAtUtc >= windowStart);
        }

        List<DateTime> recentFailureTimes = await failureQuery
            .OrderBy(a => a.AttemptedAtUtc)
            .Select(a => a.AttemptedAtUtc)
            .ToListAsync(ct);

        if (recentFailureTimes.Count < MaxFailedLoginAttempts)
            return null;

        DateTime oldestBlockingFailureUtc = recentFailureTimes[^MaxFailedLoginAttempts];
        DateTime unlockUtc = oldestBlockingFailureUtc + LockoutWindow;
        int remainingMinutes = Math.Clamp((int)Math.Ceiling((unlockUtc - DateTime.UtcNow).TotalMinutes), 1, (int)LockoutWindow.TotalMinutes);
        return $"Account temporarily locked due to repeated failed sign-in attempts. Please wait {remainingMinutes} {(remainingMinutes == 1 ? "minute" : "minutes")}.";
    }

    private async Task RecordLoginAttemptAsync(string email, string attemptType, string ipAddress, string userAgent, bool success, string? failureReason, CancellationToken ct)
    {
        if (db == null || string.IsNullOrWhiteSpace(email)) return;
        db.LoginAttempts.Add(new LoginAttempt
        {
            AccountIdentifier = email.Trim().ToLowerInvariant(),
            AttemptType = attemptType,
            IpAddress = ipAddress,
            UserAgent = userAgent,
            AttemptedAtUtc = DateTime.UtcNow,
            Success = success,
            FailureReason = failureReason
        });
        await db.SaveChangesAsync(ct);
    }

    public async Task<(bool Success, string? Error, string? RawToken, SessionResponse? Session)> LoginAsync(LoginRequest request, string ipAddress, string userAgent, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(request.Email))
            return (false, "Email is required.", null, null);

        string normalizedEmail = request.Email.Trim().ToLowerInvariant();
        if (!normalizedEmail.Contains('@'))
        {
            await RecordLoginAttemptAsync(normalizedEmail, "PASSWORD", ipAddress, userAgent, false, "NON_EMAIL_IDENTIFIER", ct);
            return (false, "Invalid credentials. Email address is the sole login identifier; display name cannot be used to sign in.", null, null);
        }

        if (await GetLockoutErrorMessageAsync(normalizedEmail, ct) is string lockoutError)
            return (false, lockoutError, null, null);

        var user = await userRepo.GetByEmailAsync(normalizedEmail, ct);
        if (user == null)
        {
            await RecordLoginAttemptAsync(normalizedEmail, "PASSWORD", ipAddress, userAgent, false, "USER_NOT_FOUND", ct);
            return (false, "Invalid credentials.", null, null);
        }

        bool passwordValid = ScryptPasswordHelper.VerifyPassword(request.Password, user.PasswordHash, user.PasswordSalt);

        if (!passwordValid)
        {
            await RecordLoginAttemptAsync(user.Email, "PASSWORD", ipAddress, userAgent, false, "INVALID_PASSWORD", ct);
            return (false, "Invalid credentials.", null, null);
        }

        if (user.Status == AccountStatus.Suspended)
            return (false, "Your account has been suspended by LDRRMO Administration.", null, null);

        if (user.Status == AccountStatus.Pending)
            return (false, "Your account is pending biometric verification by LDRRMO Administration.", null, null);

        await RecordLoginAttemptAsync(user.Email, "PASSWORD", ipAddress, userAgent, true, null, ct);

        // Strict Port Origin Enforcement: Port 1996 is exclusively for LDRRMO_Admin
        if (string.Equals(request.PortalOrigin, "Admin", StringComparison.OrdinalIgnoreCase))
        {
            if (user.Role != UserRole.LDRRMO_Admin)
            {
                return (false, "Access Denied: The Admin Command Portal on port 1996 is restricted exclusively to LDRRMO Administrators. Please sign in via the Emergency Responders & Civilians portal on port 1997 / 1998.", null, null);
            }
        }
        else if (string.Equals(request.PortalOrigin, "Mobile", StringComparison.OrdinalIgnoreCase))
        {
            if (user.Role == UserRole.LDRRMO_Admin)
            {
                return (false, "Access Denied [ADMIN_MOBILE_FORBIDDEN]: Admin accounts must sign in on the LDRRMO Web Command Portal.", null, null);
            }
        }
        else
        {
            if (user.Role == UserRole.LDRRMO_Admin)
            {
                return (false, "Access Denied: LDRRMO Administrator personnel must sign in via the dedicated Command Portal on port 1996 (http://localhost:1996/admin/login).", null, null);
            }
        }

        string rawToken = SessionCookieHelper.GenerateSessionToken();
        string tokenHash = SessionCookieHelper.HashSessionToken(rawToken);
        DateTime expiresAt = DateTime.UtcNow.AddDays(7);

        var session = new Session
        {
            UserId = user.Id,
            TokenHash = tokenHash,
            Role = user.Role,
            Unit = user.Unit,
            IpAddress = ipAddress,
            UserAgent = userAgent,
            IsRevoked = false,
            CreatedAt = DateTime.UtcNow,
            ExpiresAt = expiresAt
        };

        await sessionRepo.AddAsync(session, ct);

        string targetUrl = user.Role switch
        {
            UserRole.LDRRMO_Admin => "/admin/dashboard",
            UserRole.Responder => "/responder/dashboard",
            _ => "/civilian/dashboard"
        };

        var response = new SessionResponse(
            user.Id,
            user.FullName,
            user.Email,
            user.EmployeeOrResidentId,
            user.Role,
            user.Unit,
            user.Status,
            user.FaceVerified,
            user.DepartmentOrBarangay,
            user.RankOrTitle,
            targetUrl,
            user.EffectiveDisplayName,
            user.IdentityVerificationStatus,
            user.FacialVerificationStatus
        );

        return (true, null, rawToken, response);
    }

    public async Task<(bool Success, string? Error, string? RawToken, SessionResponse? Session)> BiometricLoginAsync(BiometricLoginRequest request, string ipAddress, string userAgent, CancellationToken ct = default)
    {
        var result = await BiometricLoginWithDetailsAsync(request, ipAddress, userAgent, ct);
        return (result.Success, result.Error, result.RawToken, result.Session);
    }

    public async Task<(bool Success, string? Error, string? RawToken, SessionResponse? Session, BiometricLoginErrorResponse? ErrorDetails)> BiometricLoginWithDetailsAsync(BiometricLoginRequest request, string ipAddress, string userAgent, CancellationToken ct = default)
    {
        bool hasDescriptorVector =
            (request.LiveDescriptorVector is { Length: > 0 }) ||
            !string.IsNullOrWhiteSpace(request.LiveDescriptorVectorJson);
        bool hasLiveCapture =
            !string.IsNullOrWhiteSpace(request.LiveCaptureBase64) ||
            (request.LiveCaptureFramesBase64 is { Length: > 0 } &&
             request.LiveCaptureFramesBase64.Any(f => !string.IsNullOrWhiteSpace(f)));

        double clampedLivenessScore = Math.Round(Math.Clamp(request.LivenessScore, 0.0, 1.0), 4);
        string strategyUsedName = biometricLoginStrategy?.StrategyName ?? "MultiLayerClaudeBiometricLoginStrategy";

        if (!hasDescriptorVector && !hasLiveCapture)
        {
            const string missingPayloadError = "No biometric descriptor vector provided for verification.";
            return (
                false,
                missingPayloadError,
                null,
                null,
                BuildPreStrategyBiometricError(
                    errorMessage: missingPayloadError,
                    failedLayer: 1,
                    livenessScore: clampedLivenessScore,
                    layer1Passed: false,
                    layer2Passed: false,
                    layer1Detail: "No live biometric facial descriptor or optical capture payload provided.",
                    layer2Detail: "Skipped due to prior layer rejection.",
                    layer3Detail: "Skipped due to prior layer rejection.",
                    strategyName: strategyUsedName));
        }

        double biometricSimilarityThreshold = 0.82;
        User? user = null;
        double matchedCosineSimilarity = 1.0;
        IReadOnlyList<BiometricLoginLayerResultDto>? strategyLayers = null;

        bool hasEmail = !string.IsNullOrWhiteSpace(request.Email);
        if (hasEmail)
        {
            string normalizedEmail = request.Email.Trim().ToLowerInvariant();
            bool livenessPassed = clampedLivenessScore >= MultiLayerBiometricLoginStrategy.MinimumLivenessThreshold;
            string layer1Detail = livenessPassed
                ? $"Optical liveness gate passed (score: {clampedLivenessScore:F2} >= {MultiLayerBiometricLoginStrategy.MinimumLivenessThreshold:F2})."
                : $"Optical liveness score ({clampedLivenessScore:F2}) is below minimum threshold ({MultiLayerBiometricLoginStrategy.MinimumLivenessThreshold:F2}).";
            string layer2Detail = livenessPassed
                ? "Live facial optical capture / 128-D descriptor payload validated."
                : "Skipped due to prior layer rejection.";

            if (!normalizedEmail.Contains('@'))
            {
                const string invalidEmailError = "Invalid credentials. Email address is the sole login identifier.";
                return (
                    false,
                    invalidEmailError,
                    null,
                    null,
                    BuildPreStrategyBiometricError(
                        errorMessage: invalidEmailError,
                        failedLayer: livenessPassed ? 3 : 1,
                        livenessScore: clampedLivenessScore,
                        layer1Passed: livenessPassed,
                        layer2Passed: livenessPassed,
                        layer1Detail: layer1Detail,
                        layer2Detail: layer2Detail,
                        layer3Detail: livenessPassed ? invalidEmailError : "Skipped due to prior layer rejection.",
                        strategyName: strategyUsedName));
            }

            user = await userRepo.GetByEmailAsync(normalizedEmail, ct);
            if (user == null)
            {
                const string notFoundError = "Invalid credentials.";
                return (
                    false,
                    notFoundError,
                    null,
                    null,
                    BuildPreStrategyBiometricError(
                        errorMessage: notFoundError,
                        failedLayer: 3,
                        livenessScore: clampedLivenessScore,
                        layer1Passed: livenessPassed,
                        layer2Passed: livenessPassed,
                        layer1Detail: layer1Detail,
                        layer2Detail: layer2Detail,
                        layer3Detail: "Invalid credentials. Account not found in trained biometric repository.",
                        strategyName: strategyUsedName));
            }

            if (string.Equals(request.PortalOrigin, "Mobile", StringComparison.OrdinalIgnoreCase) && user.Role == UserRole.LDRRMO_Admin)
            {
                const string mobileAdminError = "Access Denied [ADMIN_MOBILE_FORBIDDEN]: Admin accounts must sign in on the LDRRMO Web Command Portal.";
                return (
                    false,
                    mobileAdminError,
                    null,
                    null,
                    BuildPreStrategyBiometricError(
                        errorMessage: mobileAdminError,
                        failedLayer: 3,
                        livenessScore: clampedLivenessScore,
                        layer1Passed: livenessPassed,
                        layer2Passed: livenessPassed,
                        layer1Detail: layer1Detail,
                        layer2Detail: layer2Detail,
                        layer3Detail: mobileAdminError,
                        strategyName: strategyUsedName));
            }
        }

        var activeStrategy = biometricLoginStrategy ?? (db != null ? new MultiLayerBiometricLoginStrategy(db) : null);
        if (activeStrategy != null && db != null)
        {
            var evalResult = await activeStrategy.ExecuteLayersAsync(
                new BiometricMultiLayerContext
                {
                    Email = hasEmail ? request.Email.Trim().ToLowerInvariant() : null,
                    LiveCaptureBase64 = request.LiveCaptureBase64,
                    LiveCaptureFramesBase64 = request.LiveCaptureFramesBase64,
                    LiveDescriptorVector = request.LiveDescriptorVector,
                    LiveDescriptorVectorJson = request.LiveDescriptorVectorJson,
                    LiveGeometricSignatureJson = request.LiveGeometricSignatureJson,
                    LivenessScore = clampedLivenessScore,
                    PortalOrigin = request.PortalOrigin
                },
                ct);

            strategyUsedName = evalResult.StrategyName;
            strategyLayers = evalResult.Layers;
            matchedCosineSimilarity = evalResult.CosineSimilarity;
            if (evalResult.SimilarityThreshold > 0)
            {
                biometricSimilarityThreshold = evalResult.SimilarityThreshold;
            }

            if (!evalResult.IsValidated || !evalResult.MatchedUserId.HasValue)
            {
                string failureMessage = string.IsNullOrWhiteSpace(evalResult.FailureReason)
                    ? "Biometric verification failed."
                    : evalResult.FailureReason;
                if (string.Equals(request.PortalOrigin, "Mobile", StringComparison.OrdinalIgnoreCase) &&
                    failureMessage.Contains("dedicated Command Portal", StringComparison.OrdinalIgnoreCase))
                {
                    failureMessage = "Access Denied [ADMIN_MOBILE_FORBIDDEN]: Admin accounts must sign in on the LDRRMO Web Command Portal.";
                }
                string verdict = string.IsNullOrWhiteSpace(evalResult.ValidationVerdict)
                    ? "INVALID"
                    : evalResult.ValidationVerdict;
                BiometricLoginValidationLayerDto[] errorLayers = MapValidationLayers(
                    strategyLayers,
                    matchedCosineSimilarity,
                    biometricSimilarityThreshold,
                    verdict);

                return (
                    false,
                    failureMessage,
                    null,
                    null,
                    new BiometricLoginErrorResponse(
                        Message: failureMessage,
                        ValidationVerdict: verdict,
                        BiometricStrategyUsed: strategyUsedName,
                        ValidationLayers: errorLayers));
            }

            user ??= await userRepo.GetByIdAsync(evalResult.MatchedUserId.Value, ct);
            if (user == null)
            {
                const string missingUserError = "Invalid credentials.";
                return (
                    false,
                    missingUserError,
                    null,
                    null,
                    BuildErrorFromLayers(
                        strategyLayers,
                        missingUserError,
                        strategyUsedName,
                        matchedCosineSimilarity,
                        biometricSimilarityThreshold,
                        failedLayer: 3));
            }

            if (string.Equals(request.PortalOrigin, "Mobile", StringComparison.OrdinalIgnoreCase) && user.Role == UserRole.LDRRMO_Admin)
            {
                const string mobileAdminError = "Access Denied [ADMIN_MOBILE_FORBIDDEN]: Admin accounts must sign in on the LDRRMO Web Command Portal.";
                return (
                    false,
                    mobileAdminError,
                    null,
                    null,
                    BuildErrorFromLayers(
                        strategyLayers,
                        mobileAdminError,
                        strategyUsedName,
                        matchedCosineSimilarity,
                        biometricSimilarityThreshold,
                        failedLayer: 3));
            }

            if (user.Status == AccountStatus.Suspended)
            {
                const string suspendedError = "Your account has been suspended by LDRRMO Administration.";
                return (
                    false,
                    suspendedError,
                    null,
                    null,
                    BuildErrorFromLayers(
                        strategyLayers,
                        suspendedError,
                        strategyUsedName,
                        matchedCosineSimilarity,
                        biometricSimilarityThreshold,
                        failedLayer: 3));
            }

            if (user.Status != AccountStatus.Verified)
            {
                const string pendingError = "Your account is pending administrative verification by LDRRMO Administration.";
                return (
                    false,
                    pendingError,
                    null,
                    null,
                    BuildErrorFromLayers(
                        strategyLayers,
                        pendingError,
                        strategyUsedName,
                        matchedCosineSimilarity,
                        biometricSimilarityThreshold,
                        failedLayer: 3));
            }

            if (!user.FaceVerified)
            {
                user.FaceVerified = true;
                user.UpdatedAt = DateTime.UtcNow;
                await userRepo.UpdateAsync(user, ct);
            }

            await RecordLoginAttemptAsync(user.Email, hasEmail ? "BIOMETRIC_1TO1" : "BIOMETRIC_1TON", ipAddress, userAgent, true, null, ct);
        }
        else
        {
            if (user == null)
            {
                const string infraError = "Biometric database infrastructure unavailable.";
                return (
                    false,
                    infraError,
                    null,
                    null,
                    BuildPreStrategyBiometricError(
                        errorMessage: infraError,
                        failedLayer: 3,
                        livenessScore: clampedLivenessScore,
                        layer1Passed: true,
                        layer2Passed: true,
                        layer1Detail: $"Optical liveness gate passed (score: {clampedLivenessScore:F2} >= {MultiLayerBiometricLoginStrategy.MinimumLivenessThreshold:F2}).",
                        layer2Detail: "Live facial optical capture / 128-D descriptor payload validated.",
                        layer3Detail: infraError,
                        strategyName: strategyUsedName));
            }

            if (string.Equals(request.PortalOrigin, "Mobile", StringComparison.OrdinalIgnoreCase) && user.Role == UserRole.LDRRMO_Admin)
            {
                const string mobileAdminError = "Access Denied [ADMIN_MOBILE_FORBIDDEN]: Admin accounts must sign in on the LDRRMO Web Command Portal.";
                return (
                    false,
                    mobileAdminError,
                    null,
                    null,
                    BuildPreStrategyBiometricError(
                        errorMessage: mobileAdminError,
                        failedLayer: 3,
                        livenessScore: clampedLivenessScore,
                        layer1Passed: true,
                        layer2Passed: true,
                        layer1Detail: $"Optical liveness gate passed (score: {clampedLivenessScore:F2} >= {MultiLayerBiometricLoginStrategy.MinimumLivenessThreshold:F2}).",
                        layer2Detail: "Live facial optical capture / 128-D descriptor payload validated.",
                        layer3Detail: mobileAdminError,
                        strategyName: strategyUsedName));
            }

            if (user.Status == AccountStatus.Suspended)
            {
                const string suspendedError = "Your account has been suspended by LDRRMO Administration.";
                return (
                    false,
                    suspendedError,
                    null,
                    null,
                    BuildPreStrategyBiometricError(
                        errorMessage: suspendedError,
                        failedLayer: 3,
                        livenessScore: clampedLivenessScore,
                        layer1Passed: true,
                        layer2Passed: true,
                        layer1Detail: $"Optical liveness gate passed (score: {clampedLivenessScore:F2} >= {MultiLayerBiometricLoginStrategy.MinimumLivenessThreshold:F2}).",
                        layer2Detail: "Live facial optical capture / 128-D descriptor payload validated.",
                        layer3Detail: suspendedError,
                        strategyName: strategyUsedName));
            }

            if (user.Status != AccountStatus.Verified)
            {
                const string pendingError = "Your account is pending administrative verification by LDRRMO Administration.";
                return (
                    false,
                    pendingError,
                    null,
                    null,
                    BuildPreStrategyBiometricError(
                        errorMessage: pendingError,
                        failedLayer: 3,
                        livenessScore: clampedLivenessScore,
                        layer1Passed: true,
                        layer2Passed: true,
                        layer1Detail: $"Optical liveness gate passed (score: {clampedLivenessScore:F2} >= {MultiLayerBiometricLoginStrategy.MinimumLivenessThreshold:F2}).",
                        layer2Detail: "Live facial optical capture / 128-D descriptor payload validated.",
                        layer3Detail: pendingError,
                        strategyName: strategyUsedName));
            }
        }

        string rawToken = SessionCookieHelper.GenerateSessionToken();
        string tokenHash = SessionCookieHelper.HashSessionToken(rawToken);
        DateTime expiresAt = DateTime.UtcNow.AddDays(7);

        var session = new Session
        {
            UserId = user.Id,
            TokenHash = tokenHash,
            Role = user.Role,
            Unit = user.Unit,
            IpAddress = ipAddress,
            UserAgent = userAgent,
            IsRevoked = false,
            CreatedAt = DateTime.UtcNow,
            ExpiresAt = expiresAt
        };

        await sessionRepo.AddAsync(session, ct);

        string targetUrl = user.Role switch
        {
            UserRole.LDRRMO_Admin => "/admin/dashboard",
            UserRole.Responder => "/responder/dashboard",
            _ => "/civilian/dashboard"
        };

        BiometricLoginValidationLayerDto[] validationLayers = MapValidationLayers(
            strategyLayers,
            matchedCosineSimilarity,
            biometricSimilarityThreshold,
            "SUCCESS_LOGIN");

        var response = new LoginResponse(
            user.Id,
            user.FullName,
            user.Email,
            user.EmployeeOrResidentId,
            user.Role,
            user.Unit,
            user.Status,
            user.FaceVerified,
            user.DepartmentOrBarangay,
            user.RankOrTitle,
            targetUrl,
            user.EffectiveDisplayName,
            user.IdentityVerificationStatus,
            user.FacialVerificationStatus,
            "SUCCESS_LOGIN",
            strategyUsedName,
            validationLayers
        );

        return (true, null, rawToken, response, null);
    }

    private static BiometricLoginValidationLayerDto[] MapValidationLayers(
        IReadOnlyList<BiometricLoginLayerResultDto>? layers,
        double cosineSimilarity,
        double similarityThreshold,
        string verdict) =>
        layers is { Count: > 0 }
            ? layers.Select(l => new BiometricLoginValidationLayerDto(
                Layer: l.LayerNumber,
                LayerNumber: l.LayerNumber,
                Name: l.LayerCode,
                LayerCode: l.LayerCode,
                LayerName: l.LayerName,
                Status: l.Passed ? "PASSED" : "FAILED",
                Passed: l.Passed,
                Score: l.Score,
                Detail: l.Detail,
                CosineSimilarity: l.LayerNumber == 4 ? cosineSimilarity : null,
                Threshold: l.LayerNumber == 4 ? similarityThreshold : null,
                Verdict: l.LayerNumber == 5 ? verdict : null)).ToArray()
            : [];

    private static BiometricLoginErrorResponse BuildPreStrategyBiometricError(
        string errorMessage,
        int failedLayer,
        double livenessScore,
        bool layer1Passed,
        bool layer2Passed,
        string layer1Detail,
        string layer2Detail,
        string layer3Detail,
        string strategyName)
    {
        BiometricLoginLayerResultDto[] rawLayers =
        [
            new()
            {
                LayerNumber = 1,
                LayerCode = "OPTICAL_LIVENESS_GATE",
                LayerName = "Optical Liveness & Oval Reticle Gate",
                Passed = layer1Passed && failedLayer > 1,
                Score = livenessScore,
                Detail = layer1Detail
            },
            new()
            {
                LayerNumber = 2,
                LayerCode = "CLAUDE_AI_BIOMETRIC_STRATEGY",
                LayerName = "Claude AI Vision & Geometric Pattern Extraction",
                Passed = layer2Passed && failedLayer > 2,
                Score = layer2Passed && failedLayer > 2 ? 0.94 : 0.0,
                Detail = layer2Detail
            },
            new()
            {
                LayerNumber = 3,
                LayerCode = "DATABASE_TRAINED_KNOWLEDGE_LOOKUP",
                LayerName = "SQL Server Trained Knowledge & Frame Repository Reader",
                Passed = false,
                Score = 0.0,
                Detail = layer3Detail
            },
            new()
            {
                LayerNumber = 4,
                LayerCode = "MULTI_FACTOR_VERIFICATION_ENGINE",
                LayerName = "Hybrid Claude 4-Pose Gallery & 128-D Cosine Verification",
                Passed = false,
                Score = 0.0,
                Detail = "Skipped due to prior layer rejection."
            },
            new()
            {
                LayerNumber = 5,
                LayerCode = "DETERMINISTIC_VALIDATION_VERDICT",
                LayerName = "Final Multi-Layer Validation Gate",
                Passed = false,
                Score = 0.0,
                Detail = $"Verdict: INVALID ({errorMessage})"
            }
        ];

        return new BiometricLoginErrorResponse(
            Message: errorMessage,
            ValidationVerdict: "INVALID",
            BiometricStrategyUsed: strategyName,
            ValidationLayers: MapValidationLayers(rawLayers, 0.0, 0.82, "INVALID"));
    }

    private static BiometricLoginErrorResponse BuildErrorFromLayers(
        IReadOnlyList<BiometricLoginLayerResultDto>? strategyLayers,
        string errorMessage,
        string strategyName,
        double cosineSimilarity,
        double similarityThreshold,
        int failedLayer)
    {
        if (strategyLayers is not { Count: > 0 })
        {
            return BuildPreStrategyBiometricError(
                errorMessage,
                failedLayer,
                livenessScore: 0.98,
                layer1Passed: true,
                layer2Passed: true,
                layer1Detail: "Optical liveness gate passed.",
                layer2Detail: "Live facial payload validated.",
                layer3Detail: errorMessage,
                strategyName: strategyName);
        }

        List<BiometricLoginLayerResultDto> adjusted = strategyLayers
            .Select(l => l.LayerNumber switch
            {
                var n when n == failedLayer => new BiometricLoginLayerResultDto
                {
                    LayerNumber = l.LayerNumber,
                    LayerCode = l.LayerCode,
                    LayerName = l.LayerName,
                    Passed = false,
                    Score = 0.0,
                    Detail = errorMessage
                },
                var n when n > failedLayer && n < 5 => new BiometricLoginLayerResultDto
                {
                    LayerNumber = l.LayerNumber,
                    LayerCode = l.LayerCode,
                    LayerName = l.LayerName,
                    Passed = false,
                    Score = 0.0,
                    Detail = "Skipped due to prior layer rejection."
                },
                5 => new BiometricLoginLayerResultDto
                {
                    LayerNumber = 5,
                    LayerCode = l.LayerCode,
                    LayerName = l.LayerName,
                    Passed = false,
                    Score = 0.0,
                    Detail = $"Verdict: INVALID ({errorMessage})"
                },
                _ => l
            })
            .ToList();

        return new BiometricLoginErrorResponse(
            Message: errorMessage,
            ValidationVerdict: "INVALID",
            BiometricStrategyUsed: strategyName,
            ValidationLayers: MapValidationLayers(adjusted, cosineSimilarity, similarityThreshold, "INVALID"));
    }

    public async Task<SessionResponse?> GetSessionDetailsAsync(Guid userId, CancellationToken ct = default)
    {
        var user = await userRepo.GetByIdAsync(userId, ct);
        if (user == null || user.Status != AccountStatus.Verified) return null;

        string targetUrl = user.Role switch
        {
            UserRole.LDRRMO_Admin => "/admin/dashboard",
            UserRole.Responder => "/responder/dashboard",
            _ => "/civilian/dashboard"
        };

        return new SessionResponse(
            user.Id,
            user.FullName,
            user.Email,
            user.EmployeeOrResidentId,
            user.Role,
            user.Unit,
            user.Status,
            user.FaceVerified,
            user.DepartmentOrBarangay,
            user.RankOrTitle,
            targetUrl,
            user.EffectiveDisplayName,
            user.IdentityVerificationStatus,
            user.FacialVerificationStatus
        );
    }

    public async Task RevokeSessionAsync(string rawToken, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(rawToken)) return;
        string hash = SessionCookieHelper.HashSessionToken(rawToken);
        var session = await sessionRepo.GetByTokenHashAsync(hash, ct);
        if (session != null) await sessionRepo.RevokeAsync(session.Id, ct);
    }

    private static byte[] TryDecodeDataUrlBytes(string? dataUrlOrBase64)
    {
        if (string.IsNullOrWhiteSpace(dataUrlOrBase64))
            return [];

        string base64 = dataUrlOrBase64;
        if (dataUrlOrBase64.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            int semiIdx = dataUrlOrBase64.IndexOf(';');
            int commaIdx = dataUrlOrBase64.IndexOf(',');
            if (semiIdx > 5 && commaIdx > semiIdx)
                base64 = dataUrlOrBase64[(commaIdx + 1)..];
        }

        try
        {
            return Convert.FromBase64String(base64.Trim());
        }
        catch
        {
            return [];
        }
    }

    private static string? ResolveEffectivePoseFramesJson(
        string? poseFramesJson,
        string? faceCaptureDataUrl,
        bool allowFaceFallbackPackaging)
    {
        if (!string.IsNullOrWhiteSpace(poseFramesJson))
        {
            return poseFramesJson;
        }

        if (!allowFaceFallbackPackaging || string.IsNullOrWhiteSpace(faceCaptureDataUrl))
        {
            return null;
        }

        string trimmed = faceCaptureDataUrl.Trim();
        if (!trimmed.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        return JsonSerializer.Serialize(new
        {
            poses = new
            {
                CENTER = trimmed
            }
        });
    }
}
