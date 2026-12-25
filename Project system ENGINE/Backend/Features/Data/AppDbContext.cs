// [Layer: Backend/Data]
// Responsibility: EF Core 10 Database Context configuring relational schemas, indexes, and cascades.
// DO NOT write raw, unsanitized SQL queries directly into this context.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Data.Models;

namespace Backend.Features.Data;

public class AppDbContext(DbContextOptions<AppDbContext> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<Session> Sessions => Set<Session>();
    public DbSet<Report> Reports => Set<Report>();
    public DbSet<IncidentFixture> IncidentFixtures => Set<IncidentFixture>();
    public DbSet<DutyUnit> DutyUnits => Set<DutyUnit>();
    public DbSet<Settings> Settings => Set<Settings>();
    public DbSet<AlertReadState> AlertReadStates => Set<AlertReadState>();
    public DbSet<AuditLog> AuditLogs => Set<AuditLog>();
    public DbSet<PoliceBlotterEntry> PoliceBlotterEntries => Set<PoliceBlotterEntry>();
    public DbSet<IdentityVerificationRecord> IdentityVerificationRecords => Set<IdentityVerificationRecord>();
    public DbSet<BiometricEnrollment> BiometricEnrollments => Set<BiometricEnrollment>();
    public DbSet<UserConsent> UserConsents => Set<UserConsent>();
    public DbSet<LoginAttempt> LoginAttempts => Set<LoginAttempt>();
    public DbSet<VerificationTokenRecord> VerificationTokenRecords => Set<VerificationTokenRecord>();
    public DbSet<DispatchRequestRecord> DispatchRequests => Set<DispatchRequestRecord>();
    public DbSet<ReportEvidenceRecord> ReportEvidences => Set<ReportEvidenceRecord>();
    public DbSet<ReportFeedbackRecord> ReportFeedbacks => Set<ReportFeedbackRecord>();
    public DbSet<UserDeviceToken> UserDeviceTokens => Set<UserDeviceToken>();
    public DbSet<ResponderMessage> ResponderMessages => Set<ResponderMessage>();
    public DbSet<ResponderMessageReadCursor> ResponderMessageReadCursors => Set<ResponderMessageReadCursor>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        // User indexes, defaults, and soft-delete global query filter
        modelBuilder.Entity<User>(entity =>
        {
            var emailIndex = entity.HasIndex(u => u.Email).IsUnique();
            var providerName = Database.ProviderName ?? string.Empty;
            if (providerName.Contains("SqlServer", StringComparison.OrdinalIgnoreCase))
            {
                emailIndex.HasFilter("[IsDeleted] = 0");
            }
            else if (providerName.Contains("Npgsql", StringComparison.OrdinalIgnoreCase))
            {
                emailIndex.HasFilter("\"IsDeleted\" = false");
            }
            entity.HasIndex(u => u.Role);
            entity.HasIndex(u => u.Status);
            entity.HasIndex(u => u.IsDeleted);
            entity.HasIndex(u => u.EmployeeOrResidentId);
            entity.HasIndex(u => u.PhoneNumber);
            entity.HasIndex(u => u.Barangay);
            entity.HasIndex(u => u.CityOrMunicipality);

            // Global query filter: excludes soft-deleted records by default
            entity.HasQueryFilter(u => !u.IsDeleted);

            entity.Property(u => u.Province).HasDefaultValue("Zamboanga del Norte");
            entity.Property(u => u.CityOrMunicipality).HasDefaultValue("Katipunan");
            entity.Property(u => u.IsDeleted).HasDefaultValue(false);
            entity.Property(u => u.DisplayName).HasDefaultValue(string.Empty);
            entity.Property(u => u.IdentityVerificationStatus).HasDefaultValue("PendingReview");
            entity.Property(u => u.FacialVerificationStatus).HasDefaultValue("PendingReview");
            entity.Property(u => u.IdentityVerificationProvider).HasDefaultValue("ManualIdentityVerificationProvider");
            entity.Property(u => u.FacialVerificationProvider).HasDefaultValue("ManualFacialReviewProvider");
        });

        // Session indexes and relationships
        modelBuilder.Entity<Session>(entity =>
        {
            entity.HasIndex(s => s.TokenHash).IsUnique();
            entity.HasIndex(s => s.UserId);
            entity.HasIndex(s => s.IsRevoked);

            entity.HasOne(s => s.User)
                  .WithMany(u => u.Sessions)
                  .HasForeignKey(s => s.UserId)
                  .IsRequired(false)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // Report indexes and relationships (DeleteBehavior.NoAction for SQL Server cascade cycles)
        modelBuilder.Entity<Report>(entity =>
        {
            entity.HasIndex(r => r.ReferenceCode).IsUnique();
            entity.HasIndex(r => r.Status);
            entity.HasIndex(r => r.Category);
            entity.HasIndex(r => r.CreatedAt);
            entity.HasIndex(r => r.InvestigationStatus);

            var clientRequestIdIndex = entity.HasIndex(r => r.ClientRequestId).IsUnique();
            var reportProviderName = Database.ProviderName ?? string.Empty;
            if (reportProviderName.Contains("SqlServer", StringComparison.OrdinalIgnoreCase))
            {
                clientRequestIdIndex.HasFilter("[ClientRequestId] IS NOT NULL");
            }
            else if (reportProviderName.Contains("Npgsql", StringComparison.OrdinalIgnoreCase))
            {
                clientRequestIdIndex.HasFilter("\"ClientRequestId\" IS NOT NULL");
            }

            entity.HasOne(r => r.Reporter)
                  .WithMany(u => u.Reports)
                  .HasForeignKey(r => r.ReporterId)
                  .IsRequired(false)
                  .OnDelete(DeleteBehavior.NoAction);
        });

        // AlertReadState unique composite index and relationships
        modelBuilder.Entity<AlertReadState>(entity =>
        {
            entity.HasIndex(a => new { a.UserId, a.ReportId }).IsUnique();

            entity.HasOne(a => a.User)
                  .WithMany(u => u.AlertReadStates)
                  .HasForeignKey(a => a.UserId)
                  .IsRequired(false)
                  .OnDelete(DeleteBehavior.NoAction);

            entity.HasOne(a => a.Report)
                  .WithMany()
                  .HasForeignKey(a => a.ReportId)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // DutyUnit index
        modelBuilder.Entity<DutyUnit>(entity =>
        {
            entity.HasIndex(d => d.UnitCode).IsUnique();
            entity.HasIndex(d => d.Agency);
            entity.HasIndex(d => d.Status);
        });

        // Settings index
        modelBuilder.Entity<Settings>(entity =>
        {
            entity.HasIndex(s => s.Key).IsUnique();
        });

        // AuditLog index
        modelBuilder.Entity<AuditLog>(entity =>
        {
            entity.HasIndex(a => a.Timestamp);
        });

        // PoliceBlotterEntry index
        modelBuilder.Entity<PoliceBlotterEntry>(entity =>
        {
            entity.HasIndex(b => b.BlotterNumber).IsUnique();
            entity.HasIndex(b => b.ReportId);
            entity.HasIndex(b => b.CreatedAt);
        });

        // IdentityVerificationRecord configuration
        modelBuilder.Entity<IdentityVerificationRecord>(entity =>
        {
            entity.HasIndex(v => v.UserId);
            entity.HasIndex(v => v.GovernmentIdType);
            entity.HasIndex(v => v.GovernmentIdNumber);
            entity.HasIndex(v => v.OverallVerificationStatus);
            entity.Property(v => v.FaceToIdMatchScore).HasPrecision(5, 4);

            entity.HasQueryFilter(v => v.User == null || !v.User.IsDeleted);

            entity.HasOne(v => v.User)
                  .WithMany(u => u.IdentityVerificationRecords)
                  .HasForeignKey(v => v.UserId)
                  .IsRequired(false)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // BiometricEnrollment configuration
        modelBuilder.Entity<BiometricEnrollment>(entity =>
        {
            entity.HasIndex(b => b.UserId);
            entity.HasIndex(b => b.EnrollmentStatus);

            entity.HasQueryFilter(b => b.User == null || !b.User.IsDeleted);

            entity.HasOne(b => b.User)
                  .WithMany(u => u.BiometricEnrollments)
                  .HasForeignKey(b => b.UserId)
                  .IsRequired(false)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // UserConsent configuration
        modelBuilder.Entity<UserConsent>(entity =>
        {
            entity.HasIndex(c => c.UserId);
            entity.HasIndex(c => c.NoticeVersion);

            entity.HasQueryFilter(c => c.User == null || !c.User.IsDeleted);

            entity.HasOne(c => c.User)
                  .WithMany(u => u.UserConsents)
                  .HasForeignKey(c => c.UserId)
                  .IsRequired(false)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // LoginAttempt configuration
        modelBuilder.Entity<LoginAttempt>(entity =>
        {
            entity.HasIndex(l => l.AccountIdentifier);
            entity.HasIndex(l => l.AttemptedAtUtc);
            entity.HasIndex(l => new { l.AccountIdentifier, l.AttemptedAtUtc, l.Success });
        });

        // VerificationTokenRecord configuration
        modelBuilder.Entity<VerificationTokenRecord>(entity =>
        {
            entity.HasIndex(e => e.TokenId).IsUnique();
            entity.HasIndex(e => new { e.ExpiresAtUtc, e.ConsumedAtUtc });
        });

        // DispatchRequestRecord configuration
        modelBuilder.Entity<DispatchRequestRecord>(entity =>
        {
            entity.HasIndex(d => d.RequestCode).IsUnique();
            entity.HasIndex(d => d.Status);
            entity.HasIndex(d => d.TargetUnit);
            entity.HasIndex(d => d.OriginUnit);
            entity.HasIndex(d => d.CreatedAtUtc);
            entity.HasIndex(d => d.IncidentId);
            entity.HasIndex(d => d.AllocatedUnitId);
            entity.HasIndex(d => new { d.IncidentId, d.AllocatedUnitId });
        });

        // ReportEvidenceRecord configuration
        modelBuilder.Entity<ReportEvidenceRecord>(entity =>
        {
            entity.HasIndex(e => e.ReportId);
            entity.HasIndex(e => e.CreatedAtUtc);

            entity.HasOne<Report>()
                  .WithMany()
                  .HasForeignKey(e => e.ReportId)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // ReportFeedbackRecord configuration
        modelBuilder.Entity<ReportFeedbackRecord>(entity =>
        {
            entity.HasIndex(f => f.ReportId);
            entity.HasIndex(f => f.UserId);
            entity.HasIndex(f => new { f.ReportId, f.UserId }).IsUnique();

            entity.HasOne<Report>()
                  .WithMany()
                  .HasForeignKey(f => f.ReportId)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // UserDeviceToken configuration
        modelBuilder.Entity<UserDeviceToken>(entity =>
        {
            entity.HasIndex(t => t.PushToken).IsUnique();
            entity.HasIndex(t => t.UserId);

            entity.HasQueryFilter(t => t.User == null || !t.User.IsDeleted);

            entity.HasOne(t => t.User)
                  .WithMany()
                  .HasForeignKey(t => t.UserId)
                  .IsRequired(false)
                  .OnDelete(DeleteBehavior.Cascade);
        });

        // ResponderMessage configuration (F4 Responder-to-Responder Messaging)
        modelBuilder.Entity<ResponderMessage>(entity =>
        {
            entity.HasIndex(m => m.ChannelKey);
            entity.HasIndex(m => m.CreatedAtUtc);
            entity.HasIndex(m => m.SenderId);
            entity.HasIndex(m => m.IncidentId);
            entity.HasIndex(m => new { m.ChannelKey, m.CreatedAtUtc });

            var clientMessageIdIndex = entity.HasIndex(m => new { m.SenderId, m.ClientMessageId }).IsUnique();
            var messageProviderName = Database.ProviderName ?? string.Empty;
            if (messageProviderName.Contains("SqlServer", StringComparison.OrdinalIgnoreCase))
            {
                clientMessageIdIndex.HasFilter("[ClientMessageId] IS NOT NULL");
            }
            else if (messageProviderName.Contains("Npgsql", StringComparison.OrdinalIgnoreCase))
            {
                clientMessageIdIndex.HasFilter("\"ClientMessageId\" IS NOT NULL");
            }
        });

        // ResponderMessageReadCursor configuration
        modelBuilder.Entity<ResponderMessageReadCursor>(entity =>
        {
            entity.HasKey(c => new { c.UserId, c.ChannelKey });
            entity.HasIndex(c => c.ChannelKey);
        });
    }
}
