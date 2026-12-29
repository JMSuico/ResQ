// [Layer: Backend/Services/Implementations]
// Responsibility: Implements user governance, account administration, RBAC mutations, and profile editing using Universal Lambdas (=>).
// Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;
using Microsoft.EntityFrameworkCore;

namespace Backend.Features.Services.Implementations;

public class UserGovernanceService(
    IUserRepository userRepo,
    ISessionRepository sessionRepo,
    IAuditLogRepository auditRepo,
    AppDbContext? db = null) : IUserGovernanceService
{
    public async Task<List<UserResponse>> GetAllUsersAsync(CancellationToken ct = default) =>
        (await userRepo.GetAllAsync(ct)).Select(MapToUserResponse).ToList();

    public async Task<PagedResult<UserResponse>> GetPagedUsersAsync(UserFilterParams filter, CancellationToken ct = default)
    {
        var users = await userRepo.SearchUsersAsync(filter.Query, filter.Role, filter.Unit, filter.Status, filter.Page, filter.PageSize, ct);
        var total = await userRepo.CountUsersAsync(filter.Query, filter.Role, filter.Unit, filter.Status, ct);
        var totalPages = (int)Math.Ceiling((double)total / Math.Max(1, filter.PageSize));
        return new PagedResult<UserResponse>(users.Select(MapToUserResponse).ToList(), total, filter.Page, filter.PageSize, totalPages);
    }

    public async Task<UserDetailResponse?> GetUserDetailAsync(Guid id, CancellationToken ct = default) =>
        await userRepo.GetByIdWithDeletedAsync(id, ct) is { } user
            ? MapToUserDetailResponse(user)
            : null;

    public async Task<(bool Success, string? Error, UserResponse? User)> CreateUserAsync(CreateUserRequest request, Guid adminId, CancellationToken ct = default)
    {
        if (await userRepo.ExistsEmailAsync(request.Email, ct))
            return (false, "An account with this email address already exists.", null);

        if (string.IsNullOrWhiteSpace(request.Password) || request.Password.Length < 12)
            return (false, "Password must be at least 12 characters long.", null);

        var (hash, salt) = ScryptPasswordHelper.HashPassword(request.Password);

        var computedName = string.Join(" ", new[] { request.FirstName, request.MiddleName, request.Surname, request.Suffix }.Where(s => !string.IsNullOrWhiteSpace(s)));
        var fullName = InputSanitizer.Sanitize(string.IsNullOrWhiteSpace(computedName) ? $"{request.FirstName} {request.Surname}".Trim() : computedName);

        var province = string.IsNullOrWhiteSpace(request.Province) ? "Zamboanga del Norte" : InputSanitizer.Sanitize(request.Province);
        var city = string.IsNullOrWhiteSpace(request.CityOrMunicipality) ? "Katipunan" : InputSanitizer.Sanitize(request.CityOrMunicipality);

        var user = new User
        {
            Email = InputSanitizer.Sanitize(request.Email).ToLowerInvariant(),
            DisplayName = !string.IsNullOrWhiteSpace(request.DisplayName) ? InputSanitizer.Sanitize(request.DisplayName) : fullName,
            FullName = fullName,
            FirstName = InputSanitizer.Sanitize(request.FirstName),
            MiddleName = InputSanitizer.Sanitize(request.MiddleName),
            Surname = InputSanitizer.Sanitize(request.Surname),
            Suffix = InputSanitizer.Sanitize(request.Suffix),
            DateOfBirth = NormalizeUtcDateTime(request.DateOfBirth),
            Sex = InputSanitizer.Sanitize(request.Sex),
            BloodType = InputSanitizer.Sanitize(request.BloodType),
            Province = province,
            CityOrMunicipality = city,
            Barangay = InputSanitizer.Sanitize(request.Barangay ?? string.Empty),
            StreetOrPurok = InputSanitizer.Sanitize(request.StreetOrPurok ?? string.Empty),
            PhoneNumber = InputSanitizer.Sanitize(request.PhoneNumber ?? string.Empty),
            EmergencyContactName = InputSanitizer.Sanitize(request.EmergencyContactName),
            EmergencyContactPhone = InputSanitizer.Sanitize(request.EmergencyContactPhone),
            EmergencyContactRelationship = InputSanitizer.Sanitize(request.EmergencyContactRelationship),
            Role = request.Role,
            Unit = request.Unit,
            Status = AccountStatus.Verified,
            FaceVerified = false,
            IdentityVerificationStatus = "Verified",
            FacialVerificationStatus = "Verified",
            IdentityVerificationProvider = "AdminProvisioned",
            FacialVerificationProvider = "AdminProvisioned",
            DepartmentOrBarangay = string.IsNullOrWhiteSpace(request.DepartmentOrBarangay) ? null : InputSanitizer.Sanitize(request.DepartmentOrBarangay),
            RankOrTitle = InputSanitizer.Sanitize(request.RankOrTitle ?? string.Empty),
            EmployeeOrResidentId = InputSanitizer.Sanitize(request.EmployeeOrResidentId ?? string.Empty),
            PasswordHash = hash,
            PasswordSalt = salt,
            GovernmentIdType = InputSanitizer.Sanitize(request.GovernmentIdType),
            GovernmentIdNumber = InputSanitizer.Sanitize(request.GovernmentIdNumber),
            ResidencyCategory = InputSanitizer.Sanitize(request.ResidencyCategory),
            VulnerabilityFlags = InputSanitizer.Sanitize(request.VulnerabilityFlags),
            MedicalLicenseNumber = InputSanitizer.Sanitize(request.MedicalLicenseNumber),
            MedicalCadre = InputSanitizer.Sanitize(request.MedicalCadre),
            StationHealthCenter = InputSanitizer.Sanitize(request.StationHealthCenter),
            MedicalCertifications = InputSanitizer.Sanitize(request.MedicalCertifications),
            AmbulanceCallSign = InputSanitizer.Sanitize(request.AmbulanceCallSign),
            FirefighterRank = InputSanitizer.Sanitize(request.FirefighterRank),
            BfpBadgeNumber = InputSanitizer.Sanitize(request.BfpBadgeNumber),
            FireStation = InputSanitizer.Sanitize(request.FireStation),
            FireSpecialization = InputSanitizer.Sanitize(request.FireSpecialization),
            ApparatusCallSign = InputSanitizer.Sanitize(request.ApparatusCallSign),
            PoliceRank = InputSanitizer.Sanitize(request.PoliceRank),
            PnpBadgeNumber = InputSanitizer.Sanitize(request.PnpBadgeNumber),
            PrecinctOrStation = InputSanitizer.Sanitize(request.PrecinctOrStation),
            PoliceAssignment = InputSanitizer.Sanitize(request.PoliceAssignment),
            SidearmSerial = InputSanitizer.Sanitize(request.SidearmSerial),
            PlantillaNumber = InputSanitizer.Sanitize(request.PlantillaNumber),
            ExecutiveDesignation = InputSanitizer.Sanitize(request.ExecutiveDesignation),
            ClearanceLevel = InputSanitizer.Sanitize(request.ClearanceLevel),
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };

        try
        {
            await userRepo.AddAsync(user, ct);
        }
        catch (DbUpdateException)
        {
            return (false, "An account with this email address already exists.", null);
        }

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "USER_CREATED_BY_ADMIN";
        string payload = $"User: {user.Email}, Role: {user.Role}, Unit: {user.Unit}, AdminId: {adminId}";
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, adminId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = adminId,
            Action = action,
            TargetEntity = nameof(User),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);

        return (true, null, MapToUserResponse(user));
    }

    public async Task<(bool Success, string? Error)> UpdateUserAsync(Guid id, UpdateUserRequest request, Guid adminId, CancellationToken ct = default)
    {
        var user = await userRepo.GetByIdAsync(id, ct);
        if (user == null) return (false, "User not found.");
        if (IsCliCreatedSuperAdmin(user))
            return (false, "CLI-created Superadmin accounts cannot be edited from the Frontend/UI. Use Docker CLI (useredit).");

        if (adminId != Guid.Empty && user.Id == adminId)
        {
            if (request.Status != AccountStatus.Verified)
                return (false, "Administrators cannot suspend or restrict their own account.");
            if (request.Role != UserRole.LDRRMO_Admin)
                return (false, "Administrators cannot demote their own LDRRMO_Admin role.");
        }

        user.FirstName = InputSanitizer.Sanitize(request.FirstName);
        user.MiddleName = InputSanitizer.Sanitize(request.MiddleName);
        user.Surname = InputSanitizer.Sanitize(request.Surname);
        user.Suffix = InputSanitizer.Sanitize(request.Suffix);
        var computedName = string.Join(" ", new[] { user.FirstName, user.MiddleName, user.Surname, user.Suffix }.Where(s => !string.IsNullOrWhiteSpace(s)));
        user.FullName = string.IsNullOrWhiteSpace(computedName) ? $"{user.FirstName} {user.Surname}".Trim() : computedName;

        if (request.DateOfBirth.HasValue) user.DateOfBirth = NormalizeUtcDateTime(request.DateOfBirth);
        if (request.Sex != null) user.Sex = InputSanitizer.Sanitize(request.Sex);
        if (request.BloodType != null) user.BloodType = InputSanitizer.Sanitize(request.BloodType);
        user.PhoneNumber = InputSanitizer.Sanitize(request.PhoneNumber ?? user.PhoneNumber);
        if (!string.IsNullOrWhiteSpace(request.Province)) user.Province = InputSanitizer.Sanitize(request.Province);
        if (!string.IsNullOrWhiteSpace(request.CityOrMunicipality)) user.CityOrMunicipality = InputSanitizer.Sanitize(request.CityOrMunicipality);
        if (request.Barangay != null) user.Barangay = InputSanitizer.Sanitize(request.Barangay);
        if (request.StreetOrPurok != null) user.StreetOrPurok = InputSanitizer.Sanitize(request.StreetOrPurok);

        if (request.EmergencyContactName != null) user.EmergencyContactName = InputSanitizer.Sanitize(request.EmergencyContactName);
        if (request.EmergencyContactPhone != null) user.EmergencyContactPhone = InputSanitizer.Sanitize(request.EmergencyContactPhone);
        if (request.EmergencyContactRelationship != null) user.EmergencyContactRelationship = InputSanitizer.Sanitize(request.EmergencyContactRelationship);

        user.Role = request.Role;
        if (request.Role == UserRole.LDRRMO_Admin &&
            !string.Equals(user.IdentityVerificationProvider, "CliSuperAdminProvisioned", StringComparison.OrdinalIgnoreCase))
        {
            user.IdentityVerificationProvider = "AdminProvisioned";
        }
        user.Unit = request.Unit;
        var previousStatus = user.Status;
        user.Status = request.Status;

        if (request.DepartmentOrBarangay != null) user.DepartmentOrBarangay = string.IsNullOrWhiteSpace(request.DepartmentOrBarangay) ? null : InputSanitizer.Sanitize(request.DepartmentOrBarangay);
        if (request.RankOrTitle != null) user.RankOrTitle = InputSanitizer.Sanitize(request.RankOrTitle);
        if (request.EmployeeOrResidentId != null) user.EmployeeOrResidentId = InputSanitizer.Sanitize(request.EmployeeOrResidentId);

        // Role-specific (preserve existing values when omitted / null)
        if (request.GovernmentIdType != null) user.GovernmentIdType = InputSanitizer.Sanitize(request.GovernmentIdType);
        if (request.GovernmentIdNumber != null) user.GovernmentIdNumber = InputSanitizer.Sanitize(request.GovernmentIdNumber);
        if (request.ResidencyCategory != null) user.ResidencyCategory = InputSanitizer.Sanitize(request.ResidencyCategory);
        if (request.VulnerabilityFlags != null) user.VulnerabilityFlags = InputSanitizer.Sanitize(request.VulnerabilityFlags);
        if (request.MedicalLicenseNumber != null) user.MedicalLicenseNumber = InputSanitizer.Sanitize(request.MedicalLicenseNumber);
        if (request.MedicalCadre != null) user.MedicalCadre = InputSanitizer.Sanitize(request.MedicalCadre);
        if (request.StationHealthCenter != null) user.StationHealthCenter = InputSanitizer.Sanitize(request.StationHealthCenter);
        if (request.MedicalCertifications != null) user.MedicalCertifications = InputSanitizer.Sanitize(request.MedicalCertifications);
        if (request.AmbulanceCallSign != null) user.AmbulanceCallSign = InputSanitizer.Sanitize(request.AmbulanceCallSign);
        if (request.FirefighterRank != null) user.FirefighterRank = InputSanitizer.Sanitize(request.FirefighterRank);
        if (request.BfpBadgeNumber != null) user.BfpBadgeNumber = InputSanitizer.Sanitize(request.BfpBadgeNumber);
        if (request.FireStation != null) user.FireStation = InputSanitizer.Sanitize(request.FireStation);
        if (request.FireSpecialization != null) user.FireSpecialization = InputSanitizer.Sanitize(request.FireSpecialization);
        if (request.ApparatusCallSign != null) user.ApparatusCallSign = InputSanitizer.Sanitize(request.ApparatusCallSign);
        if (request.PoliceRank != null) user.PoliceRank = InputSanitizer.Sanitize(request.PoliceRank);
        if (request.PnpBadgeNumber != null) user.PnpBadgeNumber = InputSanitizer.Sanitize(request.PnpBadgeNumber);
        if (request.PrecinctOrStation != null) user.PrecinctOrStation = InputSanitizer.Sanitize(request.PrecinctOrStation);
        if (request.PoliceAssignment != null) user.PoliceAssignment = InputSanitizer.Sanitize(request.PoliceAssignment);
        if (request.SidearmSerial != null) user.SidearmSerial = InputSanitizer.Sanitize(request.SidearmSerial);
        if (request.PlantillaNumber != null) user.PlantillaNumber = InputSanitizer.Sanitize(request.PlantillaNumber);
        if (request.ExecutiveDesignation != null) user.ExecutiveDesignation = InputSanitizer.Sanitize(request.ExecutiveDesignation);
        if (request.ClearanceLevel != null) user.ClearanceLevel = InputSanitizer.Sanitize(request.ClearanceLevel);
        if (!string.IsNullOrWhiteSpace(request.DisplayName))
            user.DisplayName = InputSanitizer.Sanitize(request.DisplayName);
        if (!string.IsNullOrWhiteSpace(request.IdentityVerificationStatus))
            user.IdentityVerificationStatus = InputSanitizer.Sanitize(request.IdentityVerificationStatus);
        if (!string.IsNullOrWhiteSpace(request.FacialVerificationStatus))
            user.FacialVerificationStatus = InputSanitizer.Sanitize(request.FacialVerificationStatus);
        if (request.Status == AccountStatus.Verified)
            user.FaceVerified = true;
        else if (request.Status is AccountStatus.Suspended or AccountStatus.Pending)
            user.FaceVerified = false;

        user.UpdatedAt = DateTime.UtcNow;
        await userRepo.UpdateAsync(user, ct);

        // Immediate session revocation if status changed to Suspended or Pending (Restricted)
        if (user.Status is AccountStatus.Suspended or AccountStatus.Pending && previousStatus != user.Status)
            await sessionRepo.RevokeAllForUserAsync(id, ct);

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "USER_UPDATED_BY_ADMIN";
        string payload = $"User: {user.Email}, Role: {user.Role}, Unit: {user.Unit}, Status: {user.Status}, AdminId: {adminId}";
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, adminId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = adminId,
            Action = action,
            TargetEntity = nameof(User),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);

        return (true, null);
    }

    public async Task<(bool Success, string? Error)> UpdateProfileAsync(Guid userId, UpdateProfileRequest request, CancellationToken ct = default, string? capturesRootPath = null)
    {
        var user = await userRepo.GetByIdAsync(userId, ct);
        if (user == null) return (false, "User not found.");
        if (IsCliCreatedSuperAdmin(user))
            return (false, "CLI-created Superadmin accounts cannot be edited from the Frontend/UI. Use Docker CLI (useredit).");

        if (!string.IsNullOrWhiteSpace(request.FirstName)) user.FirstName = InputSanitizer.Sanitize(request.FirstName);
        if (request.MiddleName != null) user.MiddleName = InputSanitizer.Sanitize(request.MiddleName);
        if (!string.IsNullOrWhiteSpace(request.Surname)) user.Surname = InputSanitizer.Sanitize(request.Surname);
        if (request.Suffix != null) user.Suffix = InputSanitizer.Sanitize(request.Suffix);

        if (!string.IsNullOrWhiteSpace(request.FullName))
            user.FullName = InputSanitizer.Sanitize(request.FullName);
        else if (!string.IsNullOrWhiteSpace(user.FirstName) && !string.IsNullOrWhiteSpace(user.Surname))
            user.FullName = user.ComputedFullName;

        if (request.PhoneNumber != null) user.PhoneNumber = InputSanitizer.Sanitize(request.PhoneNumber);
        if (!string.IsNullOrWhiteSpace(request.Province)) user.Province = InputSanitizer.Sanitize(request.Province);
        if (!string.IsNullOrWhiteSpace(request.CityOrMunicipality)) user.CityOrMunicipality = InputSanitizer.Sanitize(request.CityOrMunicipality);
        if (request.Barangay != null) user.Barangay = InputSanitizer.Sanitize(request.Barangay);
        if (request.StreetOrPurok != null) user.StreetOrPurok = InputSanitizer.Sanitize(request.StreetOrPurok);

        if (request.EmergencyContactName != null) user.EmergencyContactName = InputSanitizer.Sanitize(request.EmergencyContactName);
        if (request.EmergencyContactPhone != null) user.EmergencyContactPhone = InputSanitizer.Sanitize(request.EmergencyContactPhone);
        if (request.EmergencyContactRelationship != null) user.EmergencyContactRelationship = InputSanitizer.Sanitize(request.EmergencyContactRelationship);

        if (request.Sex != null) user.Sex = InputSanitizer.Sanitize(request.Sex);
        if (request.BloodType != null) user.BloodType = InputSanitizer.Sanitize(request.BloodType);
        if (request.DateOfBirth.HasValue) user.DateOfBirth = NormalizeUtcDateTime(request.DateOfBirth);
        if (request.DepartmentOrBarangay != null) user.DepartmentOrBarangay = InputSanitizer.Sanitize(request.DepartmentOrBarangay);
        if (request.RankOrTitle != null) user.RankOrTitle = InputSanitizer.Sanitize(request.RankOrTitle);
        if (request.EmployeeOrResidentId != null) user.EmployeeOrResidentId = InputSanitizer.Sanitize(request.EmployeeOrResidentId);
        if (request.GovernmentIdType != null) user.GovernmentIdType = InputSanitizer.Sanitize(request.GovernmentIdType);
        if (request.GovernmentIdNumber != null) user.GovernmentIdNumber = InputSanitizer.Sanitize(request.GovernmentIdNumber);
        if (!string.IsNullOrWhiteSpace(request.DisplayName)) user.DisplayName = InputSanitizer.Sanitize(request.DisplayName);

        if (request.Allergies != null) user.Allergies = InputSanitizer.Sanitize(request.Allergies);
        if (request.MedicalConditions != null) user.MedicalConditions = InputSanitizer.Sanitize(request.MedicalConditions);
        if (request.IsOrganDonor.HasValue) user.IsOrganDonor = request.IsOrganDonor.Value;
        if (request.SecondaryContactName != null) user.SecondaryContactName = InputSanitizer.Sanitize(request.SecondaryContactName);
        if (request.SecondaryContactPhone != null) user.SecondaryContactPhone = InputSanitizer.Sanitize(request.SecondaryContactPhone);

        if (request.ClearAvatar == true || string.Equals(request.AvatarDataUrl, string.Empty, StringComparison.Ordinal))
        {
            user.AvatarCapturePath = null;
        }
        else if (!string.IsNullOrWhiteSpace(request.AvatarDataUrl) &&
                 !request.AvatarDataUrl.Trim().StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
        {
            string effectiveCapturesRoot = string.IsNullOrWhiteSpace(capturesRootPath)
                ? Path.Combine(Directory.GetCurrentDirectory(), "server-data", "uploads", "captures")
                : capturesRootPath;
            string? savedAvatarPath = await CaptureStorageHelper.SaveCaptureDataUrlAsync(
                request.AvatarDataUrl,
                effectiveCapturesRoot,
                $"AVATAR_{user.Id:N}",
                ct);
            if (savedAvatarPath == null)
                return (false, "Invalid avatar image format. Only PNG, JPEG, or WebP images up to 5 MB are allowed.");
            user.AvatarCapturePath = savedAvatarPath;
        }

        user.UpdatedAt = DateTime.UtcNow;
        await userRepo.UpdateAsync(user, ct);

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "USER_PROFILE_UPDATED";
        string payload = $"User: {user.Email}, Name: {user.FullName}, Role: {user.Role}";
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, userId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = userId,
            Action = action,
            TargetEntity = nameof(User),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);

        return (true, null);
    }

    public async Task<(bool Success, string? Error)> DeleteUserAsync(Guid id, Guid adminId, string adminEmail, CancellationToken ct = default)
    {
        var user = await userRepo.GetByIdAsync(id, ct);
        if (user == null) return (false, "User not found.");
        if (IsCliCreatedSuperAdmin(user))
            return (false, "CLI-created Superadmin accounts cannot be deleted from the Frontend/UI. Use Docker CLI (userdelete).");

        if (id == adminId) return (false, "Administrators cannot delete their own account.");

        await userRepo.SoftDeleteAsync(id, adminEmail, ct);
        await sessionRepo.RevokeAllForUserAsync(id, ct);

        if (db != null)
        {
            var activeEnrollments = await db.BiometricEnrollments
                .Where(b => b.UserId == id && (b.RevokedAtUtc == null || b.EnrollmentStatus != "REVOKED"))
                .ToListAsync(ct);
            if (activeEnrollments.Count > 0)
            {
                DateTime revokeTime = DateTime.UtcNow;
                foreach (var enrollment in activeEnrollments)
                {
                    enrollment.EnrollmentStatus = "REVOKED";
                    enrollment.RevokedAtUtc ??= revokeTime;
                }
                await db.SaveChangesAsync(ct);
            }
        }

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "USER_SOFT_DELETED";
        string payload = $"TargetUser: {user.Email}, AdminEmail: {adminEmail}, AdminId: {adminId}";
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, adminId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = adminId,
            Action = action,
            TargetEntity = nameof(User),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);

        return (true, null);
    }

    public async Task<(bool Success, string? Error)> UpdateUserStatusAsync(Guid targetUserId, Guid adminId, AccountStatus status, CancellationToken ct = default)
    {
        var targetUser = await userRepo.GetByIdAsync(targetUserId, ct);
        if (targetUser == null) return (false, "User not found.");
        if (IsCliCreatedSuperAdmin(targetUser))
            return (false, "CLI-created Superadmin accounts cannot be suspended, restricted, or modified from the Frontend/UI. Use Docker CLI (useredit / userdelete).");

        if (adminId != Guid.Empty && targetUser.Id == adminId && status != AccountStatus.Verified)
            return (false, "Administrators cannot suspend or restrict their own account.");

        targetUser.Status = status;
        if (status == AccountStatus.Verified)
        {
            targetUser.FaceVerified = true;
            targetUser.IdentityVerificationStatus = "Verified";
            targetUser.FacialVerificationStatus = "Verified";
        }
        else if (status == AccountStatus.Suspended)
        {
            targetUser.FaceVerified = false;
            targetUser.IdentityVerificationStatus = "Rejected";
            targetUser.FacialVerificationStatus = "Rejected";
        }
        targetUser.UpdatedAt = DateTime.UtcNow;
        await userRepo.UpdateAsync(targetUser, ct);

        // Immediate revocation: if suspended or restricted (pending), terminate all sessions
        if (status is AccountStatus.Suspended or AccountStatus.Pending)
            await sessionRepo.RevokeAllForUserAsync(targetUserId, ct);

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "USER_STATUS_UPDATED";
        string payload = $"TargetUser: {targetUser.Email}, NewStatus: {status}, AdminId: {adminId}";
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, adminId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = adminId,
            Action = action,
            TargetEntity = nameof(User),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);

        return (true, null);
    }

    public async Task<string?> GetUserCapturePathAsync(Guid userId, CaptureKind kind, CancellationToken ct = default) =>
        (await userRepo.GetByIdWithDeletedAsync(userId, ct)) switch
        {
            { } u when kind == CaptureKind.Id => u.IdCapturePath,
            { } u when kind == CaptureKind.IdBack => u.IdBackCapturePath,
            { } u when kind == CaptureKind.Face => u.FaceCapturePath,
            _ => null
        };

    public async Task<string?> GetUserAvatarCapturePathAsync(Guid userId, CancellationToken ct = default) =>
        (await userRepo.GetByIdWithDeletedAsync(userId, ct))?.AvatarCapturePath;

    private static DateTime? NormalizeUtcDateTime(DateTime? value) =>
        value.HasValue
            ? (value.Value.Kind switch
            {
                DateTimeKind.Utc => value.Value,
                DateTimeKind.Local => value.Value.ToUniversalTime(),
                _ => DateTime.SpecifyKind(value.Value, DateTimeKind.Utc)
            })
            : null;

    public static bool IsCliCreatedSuperAdmin(User u) =>
        u.Role == UserRole.LDRRMO_Admin &&
        !string.Equals(u.IdentityVerificationProvider, "AdminProvisioned", StringComparison.OrdinalIgnoreCase);

    private static UserResponse MapToUserResponse(User u) => new(
        u.Id,
        u.FullName,
        u.Email,
        u.EmployeeOrResidentId,
        u.Role,
        u.Unit,
        u.Status,
        u.FaceVerified,
        !string.IsNullOrWhiteSpace(u.IdCapturePath),
        !string.IsNullOrWhiteSpace(u.FaceCapturePath),
        u.DepartmentOrBarangay,
        u.RankOrTitle,
        u.CreatedAt,
        u.FullAddress,
        u.PhoneNumber,
        u.EffectiveDisplayName,
        u.IdentityVerificationStatus,
        u.FacialVerificationStatus,
        !string.IsNullOrWhiteSpace(u.IdBackCapturePath),
        IsCliCreatedSuperAdmin(u)
    );

    private static UserDetailResponse MapToUserDetailResponse(User u) => new(
        u.Id,
        u.Email,
        u.FullName,
        u.FirstName,
        u.MiddleName,
        u.Surname,
        u.Suffix,
        u.DateOfBirth,
        u.Sex,
        u.BloodType,
        u.PhoneNumber,
        u.Province,
        u.CityOrMunicipality,
        u.Barangay,
        u.StreetOrPurok,
        u.FullAddress,
        u.EmergencyContactName,
        u.EmergencyContactPhone,
        u.EmergencyContactRelationship,
        u.Role,
        u.Unit,
        u.Status,
        u.FaceVerified,
        u.ValidIdType,
        !string.IsNullOrWhiteSpace(u.IdCapturePath),
        !string.IsNullOrWhiteSpace(u.FaceCapturePath),
        u.IdCapturePath,
        u.FaceCapturePath,
        u.DepartmentOrBarangay,
        u.RankOrTitle,
        u.EmployeeOrResidentId,
        u.GovernmentIdType,
        u.GovernmentIdNumber,
        u.ResidencyCategory,
        u.VulnerabilityFlags,
        u.MedicalLicenseNumber,
        u.MedicalCadre,
        u.StationHealthCenter,
        u.MedicalCertifications,
        u.AmbulanceCallSign,
        u.FirefighterRank,
        u.BfpBadgeNumber,
        u.FireStation,
        u.FireSpecialization,
        u.ApparatusCallSign,
        u.PoliceRank,
        u.PnpBadgeNumber,
        u.PrecinctOrStation,
        u.PoliceAssignment,
        u.SidearmSerial,
        u.PlantillaNumber,
        u.ExecutiveDesignation,
        u.ClearanceLevel,
        u.IsDeleted,
        u.DeletedAt,
        u.DeletedBy,
        u.CreatedAt,
        u.UpdatedAt,
        u.EffectiveDisplayName,
        u.IdentityVerificationStatus,
        u.FacialVerificationStatus,
        !string.IsNullOrWhiteSpace(u.IdBackCapturePath),
        u.Allergies,
        u.MedicalConditions,
        u.IsOrganDonor,
        u.SecondaryContactName,
        u.SecondaryContactPhone,
        !string.IsNullOrWhiteSpace(u.AvatarCapturePath) ? $"/api/users/{u.Id}/captures/avatar" : null,
        IsCliCreatedSuperAdmin(u)
    );
}
