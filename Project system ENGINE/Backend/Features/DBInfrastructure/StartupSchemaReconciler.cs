// [Layer: Backend/DBInfrastructure]
// Responsibility: Idempotent per-batch startup schema reconciler ensuring older SQL Server and PostgreSQL
// databases (from prior commits or other PCs) receive all required columns and tables without batch aborts.

using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Implementations;
using Microsoft.EntityFrameworkCore;

namespace Backend.Features.DBInfrastructure;

public static class StartupSchemaReconciler
{
    /// <summary>
    /// Prepares a database safely before EF Core MigrateAsync runs:
    /// (1) Stamps __EFMigrationsHistory when legacy baseline tables already exist.
    /// (2) Clears orphan post-baseline tables only when neither Users nor __EFMigrationsHistory exist
    ///     (self-healing a fresh PostgreSQL/SQL Server database whose baseline migration was blocked).
    /// </summary>
    public static async Task PreparePreMigrationAsync(AppDbContext db, ILogger logger)
    {
        if (db.Database.IsSqlServer())
        {
            string sqlServerPrep = """
                IF OBJECT_ID(N'dbo.AuditLogs', N'U') IS NOT NULL
                BEGIN
                    IF OBJECT_ID(N'dbo.__EFMigrationsHistory', N'U') IS NULL
                    BEGIN
                        CREATE TABLE [dbo].[__EFMigrationsHistory] (
                            [MigrationId] NVARCHAR(150) NOT NULL,
                            [ProductVersion] NVARCHAR(32) NOT NULL,
                            CONSTRAINT [PK___EFMigrationsHistory] PRIMARY KEY ([MigrationId])
                        );
                    END;

                    IF NOT EXISTS (SELECT 1 FROM [dbo].[__EFMigrationsHistory] WHERE [MigrationId] = N'20261120000001_InitialBaselineSchema')
                    BEGIN
                        INSERT INTO [dbo].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
                        VALUES (N'20261120000001_InitialBaselineSchema', N'10.0.12');
                    END;
                END
                ELSE IF OBJECT_ID(N'dbo.Users', N'U') IS NULL AND OBJECT_ID(N'dbo.__EFMigrationsHistory', N'U') IS NULL
                BEGIN
                    IF OBJECT_ID(N'dbo.ReportFeedbacks', N'U') IS NOT NULL DROP TABLE [dbo].[ReportFeedbacks];
                    IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL DROP TABLE [dbo].[ReportEvidences];
                    IF OBJECT_ID(N'dbo.ResponderMessageReadCursors', N'U') IS NOT NULL DROP TABLE [dbo].[ResponderMessageReadCursors];
                    IF OBJECT_ID(N'dbo.ResponderMessages', N'U') IS NOT NULL DROP TABLE [dbo].[ResponderMessages];
                    IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL DROP TABLE [dbo].[DispatchRequests];
                    IF OBJECT_ID(N'dbo.VerificationTokenRecords', N'U') IS NOT NULL DROP TABLE [dbo].[VerificationTokenRecords];
                    IF OBJECT_ID(N'dbo.LoginAttempts', N'U') IS NOT NULL DROP TABLE [dbo].[LoginAttempts];
                END;
                """;
            await ExecuteStepSafeAsync(db, sqlServerPrep, logger);
            return;
        }

        if (db.Database.IsNpgsql())
        {
            string pgPrep = """
                DO $$
                BEGIN
                    IF to_regclass('public."AuditLogs"') IS NOT NULL THEN
                        CREATE TABLE IF NOT EXISTS "__EFMigrationsHistory" (
                            "MigrationId" character varying(150) NOT NULL PRIMARY KEY,
                            "ProductVersion" character varying(32) NOT NULL
                        );
                        INSERT INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
                        VALUES ('20261120000001_InitialBaselineSchema', '10.0.12')
                        ON CONFLICT ("MigrationId") DO NOTHING;
                    ELSIF to_regclass('public."Users"') IS NULL AND to_regclass('public."__EFMigrationsHistory"') IS NULL THEN
                        DROP TABLE IF EXISTS "ReportFeedbacks";
                        DROP TABLE IF EXISTS "ReportEvidences";
                        DROP TABLE IF EXISTS "ResponderMessageReadCursors";
                        DROP TABLE IF EXISTS "ResponderMessages";
                        DROP TABLE IF EXISTS "DispatchRequests";
                        DROP TABLE IF EXISTS "VerificationTokenRecords";
                        DROP TABLE IF EXISTS "LoginAttempts";
                    END IF;
                END $$;
                """;
            await ExecuteStepSafeAsync(db, pgPrep, logger);
        }
    }

    /// <summary>
    /// Reconciles schema columns and auxiliary tables one independent SQL batch at a time so an index or
    /// pre-existing constraint mismatch on one statement never skips downstream table upgrades.
    /// </summary>
    public static async Task ReconcileAsync(AppDbContext db, ILogger logger)
    {
        if (db.Database.IsSqlServer())
        {
            await ReconcileSqlServerAsync(db, logger);
            await BackfillLegacyReportVisibilityScopesAsync(db, logger);
            return;
        }

        if (db.Database.IsNpgsql())
        {
            await ReconcilePostgreSqlAsync(db, logger);
            await BackfillLegacyReportVisibilityScopesAsync(db, logger);
        }
    }

    private static async Task ReconcileSqlServerAsync(AppDbContext db, ILogger logger)
    {
        string[] steps =
        [
            """
            IF OBJECT_ID(N'dbo.AuditLogs', N'U') IS NOT NULL
            BEGIN
                IF OBJECT_ID(N'dbo.__EFMigrationsHistory', N'U') IS NULL
                BEGIN
                    CREATE TABLE [dbo].[__EFMigrationsHistory] (
                        [MigrationId] NVARCHAR(150) NOT NULL,
                        [ProductVersion] NVARCHAR(32) NOT NULL,
                        CONSTRAINT [PK___EFMigrationsHistory] PRIMARY KEY ([MigrationId])
                    );
                END;

                IF NOT EXISTS (SELECT 1 FROM [dbo].[__EFMigrationsHistory] WHERE [MigrationId] = N'20261120000001_InitialBaselineSchema')
                BEGIN
                    INSERT INTO [dbo].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
                    VALUES (N'20261120000001_InitialBaselineSchema', N'10.0.12');
                END;
            END
            """,
            """
            IF EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='AuditLogs' AND COLUMN_NAME='PreviousHash')
            BEGIN
                ALTER TABLE [AuditLogs] ALTER COLUMN [PreviousHash] NVARCHAR(128) NOT NULL;
                ALTER TABLE [AuditLogs] ALTER COLUMN [CurrentHash] NVARCHAR(128) NOT NULL;
            END
            """,
            """
            IF OBJECT_ID('Reports') IS NOT NULL AND COL_LENGTH('Reports', 'BeaconCount') IS NULL
            BEGIN
                ALTER TABLE [Reports] ADD [CurrentLatitude] FLOAT NULL;
                ALTER TABLE [Reports] ADD [CurrentLongitude] FLOAT NULL;
                ALTER TABLE [Reports] ADD [LastBeaconAt] DATETIME2 NULL;
                ALTER TABLE [Reports] ADD [BeaconCount] INT NOT NULL CONSTRAINT [DF_Reports_BeaconCount] DEFAULT 0;
            END
            """,
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'IdBackCapturePath') IS NULL ALTER TABLE [Users] ADD [IdBackCapturePath] NVARCHAR(500) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'Weight') IS NULL ALTER TABLE [Users] ADD [Weight] NVARCHAR(20) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'Height') IS NULL ALTER TABLE [Users] ADD [Height] NVARCHAR(20) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'DisplayName') IS NULL ALTER TABLE [Users] ADD [DisplayName] NVARCHAR(100) NOT NULL CONSTRAINT [DF_Users_DisplayName] DEFAULT '';",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'IdentityVerificationStatus') IS NULL ALTER TABLE [Users] ADD [IdentityVerificationStatus] NVARCHAR(40) NOT NULL CONSTRAINT [DF_Users_IdentityVerifStatus] DEFAULT 'PendingReview';",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'FacialVerificationStatus') IS NULL ALTER TABLE [Users] ADD [FacialVerificationStatus] NVARCHAR(40) NOT NULL CONSTRAINT [DF_Users_FacialVerifStatus] DEFAULT 'PendingReview';",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'IdentityVerificationProvider') IS NULL ALTER TABLE [Users] ADD [IdentityVerificationProvider] NVARCHAR(60) NOT NULL CONSTRAINT [DF_Users_IdentityVerifProvider] DEFAULT 'ManualIdentityVerificationProvider';",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'FacialVerificationProvider') IS NULL ALTER TABLE [Users] ADD [FacialVerificationProvider] NVARCHAR(60) NOT NULL CONSTRAINT [DF_Users_FacialVerifProvider] DEFAULT 'ManualFacialReviewProvider';",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'IdVerificationTokenId') IS NULL ALTER TABLE [Users] ADD [IdVerificationTokenId] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'FacialVerificationTokenId') IS NULL ALTER TABLE [Users] ADD [FacialVerificationTokenId] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'AutoApprovedByAi') IS NULL ALTER TABLE [Users] ADD [AutoApprovedByAi] BIT NOT NULL CONSTRAINT [DF_Users_AutoApprovedByAi] DEFAULT 0;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'AutoApprovedAtUtc') IS NULL ALTER TABLE [Users] ADD [AutoApprovedAtUtc] DATETIME2 NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'Allergies') IS NULL ALTER TABLE [Users] ADD [Allergies] NVARCHAR(250) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'MedicalConditions') IS NULL ALTER TABLE [Users] ADD [MedicalConditions] NVARCHAR(300) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'IsOrganDonor') IS NULL ALTER TABLE [Users] ADD [IsOrganDonor] BIT NOT NULL CONSTRAINT [DF_Users_IsOrganDonor] DEFAULT 0;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'SecondaryContactName') IS NULL ALTER TABLE [Users] ADD [SecondaryContactName] NVARCHAR(150) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'SecondaryContactPhone') IS NULL ALTER TABLE [Users] ADD [SecondaryContactPhone] NVARCHAR(30) NULL;",
            "IF OBJECT_ID('Users') IS NOT NULL AND COL_LENGTH('Users', 'AvatarCapturePath') IS NULL ALTER TABLE [Users] ADD [AvatarCapturePath] NVARCHAR(500) NULL;",
            "IF OBJECT_ID(N'dbo.Alerts', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.Alerts', N'ImageCapturePath') IS NULL ALTER TABLE [dbo].[Alerts] ADD [ImageCapturePath] NVARCHAR(500) NULL;",
            """
            IF EXISTS (
                SELECT 1 FROM sys.indexes
                WHERE name = 'IX_Users_Email'
                  AND object_id = OBJECT_ID('Users')
                  AND filter_definition IS NULL
            )
            BEGIN
                DROP INDEX [IX_Users_Email] ON [Users];
                CREATE UNIQUE INDEX [IX_Users_Email] ON [Users]([Email]) WHERE [IsDeleted] = 0;
            END
            """,
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'GeometricSignatureJson') IS NULL ALTER TABLE [BiometricEnrollments] ADD [GeometricSignatureJson] NVARCHAR(MAX) NULL;",
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'PoseFramesJson') IS NULL ALTER TABLE [BiometricEnrollments] ADD [PoseFramesJson] NVARCHAR(MAX) NULL;",
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'TrainingStatus') IS NULL ALTER TABLE [BiometricEnrollments] ADD [TrainingStatus] NVARCHAR(32) NOT NULL CONSTRAINT [DF_BiometricEnrollments_TrainingStatus] DEFAULT 'READY';",
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'TrainingStartedAtUtc') IS NULL ALTER TABLE [BiometricEnrollments] ADD [TrainingStartedAtUtc] DATETIME2 NULL;",
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'TrainingReadyTargetUtc') IS NULL ALTER TABLE [BiometricEnrollments] ADD [TrainingReadyTargetUtc] DATETIME2 NULL;",
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'TrainingCompletedAtUtc') IS NULL ALTER TABLE [BiometricEnrollments] ADD [TrainingCompletedAtUtc] DATETIME2 NULL;",
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'TrainingNotes') IS NULL ALTER TABLE [BiometricEnrollments] ADD [TrainingNotes] NVARCHAR(MAX) NULL;",
            "IF OBJECT_ID('BiometricEnrollments') IS NOT NULL AND COL_LENGTH('BiometricEnrollments', 'TrainedFrameCount') IS NULL ALTER TABLE [BiometricEnrollments] ADD [TrainedFrameCount] INT NOT NULL CONSTRAINT [DF_BiometricEnrollments_TrainedFrameCount] DEFAULT 0;",
            "IF OBJECT_ID('Reports') IS NOT NULL AND COL_LENGTH('Reports', 'SubmittedIpAddress') IS NULL ALTER TABLE [Reports] ADD [SubmittedIpAddress] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('Reports') IS NOT NULL AND COL_LENGTH('Reports', 'ReporterContactNumber') IS NULL ALTER TABLE [Reports] ADD [ReporterContactNumber] NVARCHAR(40) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'RoboflowModelId') IS NULL ALTER TABLE [dbo].[Reports] ADD [RoboflowModelId] NVARCHAR(120) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'RoboflowPrediction') IS NULL ALTER TABLE [dbo].[Reports] ADD [RoboflowPrediction] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'RoboflowConfidence') IS NULL ALTER TABLE [dbo].[Reports] ADD [RoboflowConfidence] FLOAT NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'RoboflowNeedsReview') IS NULL ALTER TABLE [dbo].[Reports] ADD [RoboflowNeedsReview] BIT NOT NULL CONSTRAINT [DF_Reports_RoboflowNeedsReview] DEFAULT 1;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClaudeModelUsed') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClaudeModelUsed] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClaudeIncidentCategory') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClaudeIncidentCategory] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClaudeSituationSummary') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClaudeSituationSummary] NVARCHAR(1000) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClaudeVisibleHazards') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClaudeVisibleHazards] NVARCHAR(600) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClaudeUncertaintyNotes') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClaudeUncertaintyNotes] NVARCHAR(600) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'PointerIconType') IS NULL ALTER TABLE [dbo].[Reports] ADD [PointerIconType] NVARCHAR(40) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'AiAnalysisJson') IS NULL ALTER TABLE [dbo].[Reports] ADD [AiAnalysisJson] NVARCHAR(MAX) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClosedAt') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClosedAt] DATETIME2 NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClosureSummary') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClosureSummary] NVARCHAR(1000) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClosureApprovalMode') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClosureApprovalMode] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('dbo.Reports') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'TaggedColleaguesJson') IS NULL ALTER TABLE [dbo].[Reports] ADD [TaggedColleaguesJson] NVARCHAR(MAX) NULL;",
            "IF OBJECT_ID('Reports') IS NOT NULL AND COL_LENGTH('Reports', 'CaptureSource') IS NULL ALTER TABLE [Reports] ADD [CaptureSource] NVARCHAR(32) NULL;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('Reports', 'VisibilityScope') IS NULL ALTER TABLE [dbo].[Reports] ADD [VisibilityScope] INT NOT NULL CONSTRAINT [DF_Reports_VisibilityScope] DEFAULT 0;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('Reports', 'InvestigationStatus') IS NULL ALTER TABLE [dbo].[Reports] ADD [InvestigationStatus] INT NOT NULL CONSTRAINT [DF_Reports_InvestigationStatus] DEFAULT 0;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('Reports', 'InvestigationStatusUpdatedAt') IS NULL ALTER TABLE [dbo].[Reports] ADD [InvestigationStatusUpdatedAt] DATETIME2 NULL;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'ClientRequestId') IS NULL ALTER TABLE [dbo].[Reports] ADD [ClientRequestId] UNIQUEIDENTIFIER NULL;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'LastEditedAtUtc') IS NULL ALTER TABLE [dbo].[Reports] ADD [LastEditedAtUtc] DATETIME2 NULL;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'EditCount') IS NULL ALTER TABLE [dbo].[Reports] ADD [EditCount] INT NOT NULL CONSTRAINT [DF_Reports_EditCount] DEFAULT 0;",
            """
            IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL
               AND COL_LENGTH('dbo.Reports', 'ClientRequestId') IS NOT NULL
               AND NOT EXISTS (
                   SELECT 1 FROM sys.indexes
                   WHERE name = N'IX_Reports_ClientRequestId'
                     AND object_id = OBJECT_ID(N'dbo.Reports')
               )
            BEGIN
                CREATE UNIQUE INDEX [IX_Reports_ClientRequestId] ON [dbo].[Reports]([ClientRequestId]) WHERE [ClientRequestId] IS NOT NULL;
            END
            """,
            """
            IF OBJECT_ID(N'dbo.UserDeviceTokens', N'U') IS NULL AND OBJECT_ID(N'dbo.Users', N'U') IS NOT NULL
            BEGIN
                CREATE TABLE [dbo].[UserDeviceTokens] (
                    [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_UserDeviceTokens] PRIMARY KEY,
                    [UserId] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [FK_UserDeviceTokens_Users_UserId] FOREIGN KEY REFERENCES [dbo].[Users]([Id]) ON DELETE CASCADE,
                    [PushToken] NVARCHAR(512) NOT NULL,
                    [Platform] NVARCHAR(16) NOT NULL CONSTRAINT [DF_UserDeviceTokens_Platform] DEFAULT N'android',
                    [AppVersion] NVARCHAR(32) NOT NULL CONSTRAINT [DF_UserDeviceTokens_AppVersion] DEFAULT N'',
                    [IsActive] BIT NOT NULL CONSTRAINT [DF_UserDeviceTokens_IsActive] DEFAULT 1,
                    [RegisteredAtUtc] DATETIME2 NOT NULL,
                    [LastSeenAtUtc] DATETIME2 NOT NULL
                );
                CREATE UNIQUE INDEX [IX_UserDeviceTokens_PushToken] ON [dbo].[UserDeviceTokens]([PushToken]);
                CREATE INDEX [IX_UserDeviceTokens_UserId] ON [dbo].[UserDeviceTokens]([UserId]);
            END
            """,
            """
            IF OBJECT_ID(N'dbo.UserDeviceTokens', N'U') IS NOT NULL
               AND NOT EXISTS (
                   SELECT 1 FROM sys.indexes
                   WHERE name = N'IX_UserDeviceTokens_PushToken'
                     AND object_id = OBJECT_ID(N'dbo.UserDeviceTokens')
               )
            BEGIN
                CREATE UNIQUE INDEX [IX_UserDeviceTokens_PushToken] ON [dbo].[UserDeviceTokens]([PushToken]);
            END
            """,
            """
            IF OBJECT_ID(N'dbo.UserDeviceTokens', N'U') IS NOT NULL
               AND NOT EXISTS (
                   SELECT 1 FROM sys.indexes
                   WHERE name = N'IX_UserDeviceTokens_UserId'
                     AND object_id = OBJECT_ID(N'dbo.UserDeviceTokens')
               )
            BEGIN
                CREATE INDEX [IX_UserDeviceTokens_UserId] ON [dbo].[UserDeviceTokens]([UserId]);
            END
            """,
            """
            IF OBJECT_ID('BiometricEnrollments') IS NOT NULL
            BEGIN
                UPDATE be
                SET [EnrollmentStatus] = 'REVOKED',
                    [RevokedAtUtc] = COALESCE(be.[RevokedAtUtc], GETUTCDATE())
                FROM [BiometricEnrollments] be
                INNER JOIN [Users] u ON u.[Id] = be.[UserId]
                WHERE u.[IsDeleted] = 1
                  AND (be.[RevokedAtUtc] IS NULL OR be.[EnrollmentStatus] <> 'REVOKED');
            END
            """,
            "IF OBJECT_ID('IdentityVerificationRecords') IS NOT NULL AND COL_LENGTH('IdentityVerificationRecords', 'VerificationTokenId') IS NULL ALTER TABLE [IdentityVerificationRecords] ADD [VerificationTokenId] NVARCHAR(64) NULL;",
            "IF OBJECT_ID('IdentityVerificationRecords') IS NOT NULL AND COL_LENGTH('IdentityVerificationRecords', 'AuthenticityVerdict') IS NULL ALTER TABLE [IdentityVerificationRecords] ADD [AuthenticityVerdict] NVARCHAR(40) NULL;",
            "IF OBJECT_ID('IdentityVerificationRecords') IS NOT NULL AND COL_LENGTH('IdentityVerificationRecords', 'FaceToIdMatchScore') IS NULL ALTER TABLE [IdentityVerificationRecords] ADD [FaceToIdMatchScore] DECIMAL(5,4) NULL;",
            "IF OBJECT_ID('IdentityVerificationRecords') IS NOT NULL AND COL_LENGTH('IdentityVerificationRecords', 'AutoApproved') IS NULL ALTER TABLE [IdentityVerificationRecords] ADD [AutoApproved] BIT NOT NULL CONSTRAINT [DF_IdentityVerif_AutoApproved] DEFAULT 0;",
            """
            IF OBJECT_ID('VerificationTokenRecords') IS NULL
            BEGIN
                CREATE TABLE [VerificationTokenRecords] (
                    [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_VerificationTokenRecords] PRIMARY KEY,
                    [TokenId] NVARCHAR(64) NOT NULL,
                    [TokenType] NVARCHAR(16) NOT NULL,
                    [ImagePairSha256] NVARCHAR(128) NOT NULL,
                    [Verdict] NVARCHAR(40) NOT NULL,
                    [ProviderUsed] NVARCHAR(64) NOT NULL,
                    [ModelUsed] NVARCHAR(64) NOT NULL,
                    [PayloadJson] NVARCHAR(MAX) NOT NULL,
                    [HmacSignature] NVARCHAR(128) NOT NULL,
                    [PairedIdTokenId] UNIQUEIDENTIFIER NULL,
                    [IssuedAtUtc] DATETIME2 NOT NULL,
                    [ExpiresAtUtc] DATETIME2 NOT NULL,
                    [ConsumedAtUtc] DATETIME2 NULL,
                    [ConsumedByUserId] UNIQUEIDENTIFIER NULL,
                    [IsSyntheticTestToken] BIT NOT NULL CONSTRAINT [DF_VerifToken_Synthetic] DEFAULT 0
                );
                CREATE UNIQUE INDEX [IX_VerificationTokenRecords_TokenId] ON [VerificationTokenRecords]([TokenId]);
                CREATE INDEX [IX_VerificationTokenRecords_ExpiresAtUtc_ConsumedAtUtc] ON [VerificationTokenRecords]([ExpiresAtUtc], [ConsumedAtUtc]);
            END
            """,
            """
            IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NULL
            BEGIN
                CREATE TABLE [dbo].[DispatchRequests] (
                    [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_DispatchRequests] PRIMARY KEY,
                    [RequestCode] NVARCHAR(50) NOT NULL,
                    [Direction] NVARCHAR(40) NOT NULL,
                    [TargetUnit] NVARCHAR(50) NOT NULL,
                    [OriginUnit] NVARCHAR(50) NOT NULL,
                    [Title] NVARCHAR(200) NOT NULL,
                    [Description] NVARCHAR(2000) NOT NULL CONSTRAINT [DF_DispatchRequests_Description] DEFAULT N'',
                    [Severity] NVARCHAR(32) NOT NULL,
                    [Status] NVARCHAR(32) NOT NULL CONSTRAINT [DF_DispatchRequests_Status] DEFAULT N'PENDING',
                    [LocationLabel] NVARCHAR(255) NOT NULL CONSTRAINT [DF_DispatchRequests_LocationLabel] DEFAULT N'',
                    [Latitude] FLOAT NOT NULL,
                    [Longitude] FLOAT NOT NULL,
                    [IpAddress] NVARCHAR(64) NULL,
                    [RequestedByUserId] UNIQUEIDENTIFIER NULL,
                    [RequestedByName] NVARCHAR(150) NOT NULL,
                    [RespondedByName] NVARCHAR(150) NULL,
                    [IncidentId] UNIQUEIDENTIFIER NULL,
                    [Category] NVARCHAR(64) NULL,
                    [EvidenceUrl] NVARCHAR(500) NULL,
                    [AllocatedUnitId] UNIQUEIDENTIFIER NULL,
                    [RequestedResponderCount] INT NOT NULL CONSTRAINT [DF_DispatchRequests_RequestedResponderCount] DEFAULT 1,
                    [CreatedAtUtc] DATETIME2 NOT NULL,
                    [UpdatedAtUtc] DATETIME2 NOT NULL
                );
                CREATE UNIQUE INDEX [IX_DispatchRequests_RequestCode] ON [dbo].[DispatchRequests]([RequestCode]);
                CREATE INDEX [IX_DispatchRequests_Status] ON [dbo].[DispatchRequests]([Status]);
                CREATE INDEX [IX_DispatchRequests_TargetUnit] ON [dbo].[DispatchRequests]([TargetUnit]);
                CREATE INDEX [IX_DispatchRequests_OriginUnit] ON [dbo].[DispatchRequests]([OriginUnit]);
                CREATE INDEX [IX_DispatchRequests_CreatedAtUtc] ON [dbo].[DispatchRequests]([CreatedAtUtc]);
            END
            """,
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'IncidentId') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [IncidentId] UNIQUEIDENTIFIER NULL;",
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'Category') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [Category] NVARCHAR(64) NULL;",
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'EvidenceUrl') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [EvidenceUrl] NVARCHAR(500) NULL;",
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'AllocatedUnitId') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [AllocatedUnitId] UNIQUEIDENTIFIER NULL;",
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'DeclineReason') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [DeclineReason] NVARCHAR(500) NULL;",
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'DeclinedAtUtc') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [DeclinedAtUtc] DATETIME2 NULL;",
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'IsAutoDeclined') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [IsAutoDeclined] BIT NOT NULL CONSTRAINT [DF_DispatchRequests_IsAutoDeclined] DEFAULT 0;",
            "IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL AND COL_LENGTH('dbo.DispatchRequests', 'RequestedResponderCount') IS NULL ALTER TABLE [dbo].[DispatchRequests] ADD [RequestedResponderCount] INT NOT NULL CONSTRAINT [DF_DispatchRequests_RequestedResponderCount] DEFAULT 1;",
            """
            IF OBJECT_ID(N'dbo.ResponderMessages', N'U') IS NULL
            BEGIN
                CREATE TABLE [dbo].[ResponderMessages] (
                    [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_ResponderMessages] PRIMARY KEY,
                    [ChannelType] INT NOT NULL,
                    [ChannelKey] NVARCHAR(160) NOT NULL,
                    [SenderId] UNIQUEIDENTIFIER NOT NULL,
                    [SenderName] NVARCHAR(120) NOT NULL CONSTRAINT [DF_ResponderMessages_SenderName] DEFAULT N'',
                    [SenderUnit] NVARCHAR(40) NOT NULL CONSTRAINT [DF_ResponderMessages_SenderUnit] DEFAULT N'',
                    [RecipientUserId] UNIQUEIDENTIFIER NULL,
                    [IncidentId] UNIQUEIDENTIFIER NULL,
                    [Body] NVARCHAR(2000) NOT NULL,
                    [ReplyToMessageId] UNIQUEIDENTIFIER NULL,
                    [TaggedUserIdsJson] NVARCHAR(1000) NULL,
                    [CreatedAtUtc] DATETIME2 NOT NULL,
                    [ClientMessageId] NVARCHAR(80) NULL
                );
                CREATE INDEX [IX_ResponderMessages_ChannelKey] ON [dbo].[ResponderMessages]([ChannelKey]);
                CREATE INDEX [IX_ResponderMessages_CreatedAtUtc] ON [dbo].[ResponderMessages]([CreatedAtUtc]);
                CREATE INDEX [IX_ResponderMessages_SenderId] ON [dbo].[ResponderMessages]([SenderId]);
                CREATE INDEX [IX_ResponderMessages_IncidentId] ON [dbo].[ResponderMessages]([IncidentId]);
                CREATE INDEX [IX_ResponderMessages_ChannelKey_CreatedAtUtc] ON [dbo].[ResponderMessages]([ChannelKey], [CreatedAtUtc]);
                CREATE UNIQUE INDEX [IX_ResponderMessages_SenderId_ClientMessageId] ON [dbo].[ResponderMessages]([SenderId], [ClientMessageId]) WHERE [ClientMessageId] IS NOT NULL;
            END
            """,
            """
            IF OBJECT_ID(N'dbo.ResponderMessageReadCursors', N'U') IS NULL
            BEGIN
                CREATE TABLE [dbo].[ResponderMessageReadCursors] (
                    [UserId] UNIQUEIDENTIFIER NOT NULL,
                    [ChannelKey] NVARCHAR(160) NOT NULL,
                    [LastReadAtUtc] DATETIME2 NOT NULL,
                    CONSTRAINT [PK_ResponderMessageReadCursors] PRIMARY KEY ([UserId], [ChannelKey])
                );
                CREATE INDEX [IX_ResponderMessageReadCursors_ChannelKey] ON [dbo].[ResponderMessageReadCursors]([ChannelKey]);
            END
            """,
            """
            IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL
               AND NOT EXISTS (
                   SELECT 1 FROM sys.indexes
                   WHERE name = N'IX_DispatchRequests_AllocatedUnitId'
                     AND object_id = OBJECT_ID(N'dbo.DispatchRequests')
               )
            BEGIN
                CREATE INDEX [IX_DispatchRequests_AllocatedUnitId] ON [dbo].[DispatchRequests]([AllocatedUnitId]);
            END
            """,
            """
            IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL
               AND NOT EXISTS (
                   SELECT 1 FROM sys.indexes
                   WHERE name = N'IX_DispatchRequests_IncidentId_AllocatedUnitId'
                     AND object_id = OBJECT_ID(N'dbo.DispatchRequests')
               )
            BEGIN
                CREATE INDEX [IX_DispatchRequests_IncidentId_AllocatedUnitId] ON [dbo].[DispatchRequests]([IncidentId], [AllocatedUnitId]);
            END
            """,
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'GpsAccuracyMeters') IS NULL ALTER TABLE [dbo].[Reports] ADD [GpsAccuracyMeters] FLOAT NULL;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'IsHardwareGeolocated') IS NULL ALTER TABLE [dbo].[Reports] ADD [IsHardwareGeolocated] BIT NOT NULL CONSTRAINT [DF_Reports_IsHardwareGeolocated] DEFAULT 0;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'IsBlurry') IS NULL ALTER TABLE [dbo].[Reports] ADD [IsBlurry] BIT NOT NULL CONSTRAINT [DF_Reports_IsBlurry] DEFAULT 0;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'RequiresManualVerification') IS NULL ALTER TABLE [dbo].[Reports] ADD [RequiresManualVerification] BIT NOT NULL CONSTRAINT [DF_Reports_RequiresManualVerification] DEFAULT 0;",
            "IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL AND COL_LENGTH('dbo.Reports', 'RecommendedAgencyUnit') IS NULL ALTER TABLE [dbo].[Reports] ADD [RecommendedAgencyUnit] NVARCHAR(50) NULL;",
            """
            IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NULL
            BEGIN
                CREATE TABLE [dbo].[ReportEvidences] (
                    [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_ReportEvidences] PRIMARY KEY,
                    [ReportId] UNIQUEIDENTIFIER NOT NULL,
                    [FilePath] NVARCHAR(500) NOT NULL,
                    [MediaType] NVARCHAR(32) NOT NULL CONSTRAINT [DF_ReportEvidences_MediaType] DEFAULT N'image',
                    [Caption] NVARCHAR(500) NOT NULL CONSTRAINT [DF_ReportEvidences_Caption] DEFAULT N'',
                    [UploadedByUserId] UNIQUEIDENTIFIER NULL,
                    [UploadedByName] NVARCHAR(150) NOT NULL CONSTRAINT [DF_ReportEvidences_UploadedByName] DEFAULT N'',
                    [CreatedAtUtc] DATETIME2 NOT NULL,
                    [ClosureOutcome] NVARCHAR(40) NOT NULL CONSTRAINT [DF_ReportEvidences_ClosureOutcome] DEFAULT N'',
                    [AiVerdict] NVARCHAR(40) NOT NULL CONSTRAINT [DF_ReportEvidences_AiVerdict] DEFAULT N'',
                    [AiReasoning] NVARCHAR(1000) NOT NULL CONSTRAINT [DF_ReportEvidences_AiReasoning] DEFAULT N'',
                    [TaggedColleagueUserIdsJson] NVARCHAR(MAX) NULL,
                    [TaggedColleagueNamesJson] NVARCHAR(MAX) NULL,
                    [ApprovedByUserId] UNIQUEIDENTIFIER NULL,
                    [ApprovedAtUtc] DATETIME2 NULL
                );
                CREATE INDEX [IX_ReportEvidences_ReportId] ON [dbo].[ReportEvidences]([ReportId]);
                CREATE INDEX [IX_ReportEvidences_CreatedAtUtc] ON [dbo].[ReportEvidences]([CreatedAtUtc]);
            END
            """,
            "IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL AND COL_LENGTH('dbo.ReportEvidences', 'ClosureOutcome') IS NULL ALTER TABLE [dbo].[ReportEvidences] ADD [ClosureOutcome] NVARCHAR(40) NOT NULL CONSTRAINT [DF_ReportEvidences_ClosureOutcome] DEFAULT N'';",
            "IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL AND COL_LENGTH('dbo.ReportEvidences', 'AiVerdict') IS NULL ALTER TABLE [dbo].[ReportEvidences] ADD [AiVerdict] NVARCHAR(40) NOT NULL CONSTRAINT [DF_ReportEvidences_AiVerdict] DEFAULT N'';",
            "IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL AND COL_LENGTH('dbo.ReportEvidences', 'AiReasoning') IS NULL ALTER TABLE [dbo].[ReportEvidences] ADD [AiReasoning] NVARCHAR(1000) NOT NULL CONSTRAINT [DF_ReportEvidences_AiReasoning] DEFAULT N'';",
            "IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL AND COL_LENGTH('dbo.ReportEvidences', 'TaggedColleagueUserIdsJson') IS NULL ALTER TABLE [dbo].[ReportEvidences] ADD [TaggedColleagueUserIdsJson] NVARCHAR(MAX) NULL;",
            "IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL AND COL_LENGTH('dbo.ReportEvidences', 'TaggedColleagueNamesJson') IS NULL ALTER TABLE [dbo].[ReportEvidences] ADD [TaggedColleagueNamesJson] NVARCHAR(MAX) NULL;",
            "IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL AND COL_LENGTH('dbo.ReportEvidences', 'ApprovedByUserId') IS NULL ALTER TABLE [dbo].[ReportEvidences] ADD [ApprovedByUserId] UNIQUEIDENTIFIER NULL;",
            "IF OBJECT_ID(N'dbo.ReportEvidences', N'U') IS NOT NULL AND COL_LENGTH('dbo.ReportEvidences', 'ApprovedAtUtc') IS NULL ALTER TABLE [dbo].[ReportEvidences] ADD [ApprovedAtUtc] DATETIME2 NULL;",
            """
            IF OBJECT_ID(N'dbo.ReportFeedbacks', N'U') IS NULL
            BEGIN
                CREATE TABLE [dbo].[ReportFeedbacks] (
                    [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_ReportFeedbacks] PRIMARY KEY,
                    [ReportId] UNIQUEIDENTIFIER NOT NULL,
                    [UserId] UNIQUEIDENTIFIER NOT NULL,
                    [Rating] INT NOT NULL,
                    [Comment] NVARCHAR(1000) NOT NULL CONSTRAINT [DF_ReportFeedbacks_Comment] DEFAULT N'',
                    [CreatedAtUtc] DATETIME2 NOT NULL
                );
                CREATE INDEX [IX_ReportFeedbacks_ReportId] ON [dbo].[ReportFeedbacks]([ReportId]);
                CREATE INDEX [IX_ReportFeedbacks_UserId] ON [dbo].[ReportFeedbacks]([UserId]);
                CREATE UNIQUE INDEX [IX_ReportFeedbacks_ReportId_UserId] ON [dbo].[ReportFeedbacks]([ReportId], [UserId]);
            END
            """,
            """
            IF EXISTS (
                SELECT 1 FROM sys.indexes
                WHERE name = N'IX_ReportFeedbacks_ReportId_UserId'
                  AND object_id = OBJECT_ID(N'dbo.ReportFeedbacks')
                  AND is_unique = 0
            )
            BEGIN
                DROP INDEX [IX_ReportFeedbacks_ReportId_UserId] ON [dbo].[ReportFeedbacks];
                CREATE UNIQUE INDEX [IX_ReportFeedbacks_ReportId_UserId] ON [dbo].[ReportFeedbacks]([ReportId], [UserId]);
            END
            """,
            """
            IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL
            BEGIN
                UPDATE [dbo].[Reports] SET [Category] = 1 WHERE [Category] < 1 OR [Category] > 4;
                UPDATE [dbo].[Reports] SET [Severity] = 2 WHERE [Severity] < 1 OR [Severity] > 4;
                UPDATE [dbo].[Reports] SET [Status] = 1 WHERE [Status] < 1 OR [Status] > 10;
                UPDATE [dbo].[Reports] SET [Latitude] = 8.5147, [Longitude] = 123.2842 WHERE [Latitude] > 13.0;
            END;
            IF OBJECT_ID(N'dbo.DutyUnits', N'U') IS NOT NULL
            BEGIN
                UPDATE [dbo].[DutyUnits] SET [BaseLatitude] = 8.5136, [BaseLongitude] = 123.2856, [ContactHotline] = N'' WHERE [UnitCode] = N'LDRRMO-HQ' AND ([BaseLatitude] > 13.0 OR [ContactHotline] <> N'');
                UPDATE [dbo].[DutyUnits] SET [BaseLatitude] = 8.5142, [BaseLongitude] = 123.2862, [ContactHotline] = N'' WHERE [UnitCode] = N'RHU-ALPHA' AND ([BaseLatitude] > 13.0 OR [ContactHotline] <> N'');
                UPDATE [dbo].[DutyUnits] SET [BaseLatitude] = 8.5128, [BaseLongitude] = 123.2848, [ContactHotline] = N'' WHERE [UnitCode] = N'BFP-ENGINE-01' AND ([BaseLatitude] > 13.0 OR [ContactHotline] <> N'');
                UPDATE [dbo].[DutyUnits] SET [BaseLatitude] = 8.5160, [BaseLongitude] = 123.2835, [ContactHotline] = N'' WHERE [UnitCode] = N'PNP-SECTOR-01' AND ([BaseLatitude] > 13.0 OR [ContactHotline] <> N'');
                UPDATE [dbo].[DutyUnits] SET [ContactHotline] = N'' WHERE [ContactHotline] <> N'';
            END;
            IF OBJECT_ID(N'dbo.IncidentFixtures', N'U') IS NOT NULL
            BEGIN
                UPDATE [dbo].[IncidentFixtures] SET [Latitude] = 8.5145, [Longitude] = 123.2850 WHERE [Latitude] > 13.0;
                UPDATE [dbo].[IncidentFixtures] SET [Category] = 3 WHERE [FixtureCode] LIKE N'HYD-%' OR [Category] < 1 OR [Category] > 4;
                UPDATE [dbo].[IncidentFixtures] SET [IsActive] = 0 WHERE [FixtureCode] IN (N'EVAC-001', N'FLOOD-ZONE-A', N'HYD-001');
            END;
            IF OBJECT_ID(N'dbo.Reports', N'U') IS NOT NULL
            BEGIN
                DELETE FROM [dbo].[Reports] WHERE [ReferenceCode] = N'RESQ-20261020-001';
            END;
            IF OBJECT_ID(N'dbo.DispatchRequests', N'U') IS NOT NULL
            BEGIN
                DELETE FROM [dbo].[DispatchRequests] WHERE [RequestCode] IN (N'DRQ-20261122-001', N'DRQ-20261122-002');
            END;
            IF OBJECT_ID(N'dbo.Users', N'U') IS NOT NULL
            BEGIN
                UPDATE [dbo].[Users] SET [CityOrMunicipality] = N'Katipunan' WHERE [CityOrMunicipality] = N'Dipolog City';
            END;
            """,
            "IF OBJECT_ID(N'dbo.FireAlarmStatuses', N'U') IS NOT NULL DROP TABLE [dbo].[FireAlarmStatuses];"
        ];

        foreach (string sql in steps)
        {
            await ExecuteStepSafeAsync(db, sql, logger);
        }
    }

    private static async Task ReconcilePostgreSqlAsync(AppDbContext db, ILogger logger)
    {
        string[] steps =
        [
            """
            DO $$
            BEGIN
                IF to_regclass('public."AuditLogs"') IS NOT NULL THEN
                    CREATE TABLE IF NOT EXISTS "__EFMigrationsHistory" (
                        "MigrationId" character varying(150) NOT NULL PRIMARY KEY,
                        "ProductVersion" character varying(32) NOT NULL
                    );
                    INSERT INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
                    VALUES ('20261120000001_InitialBaselineSchema', '10.0.12')
                    ON CONFLICT ("MigrationId") DO NOTHING;
                END IF;
            END $$;
            """,
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"CurrentLatitude\" double precision;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"CurrentLongitude\" double precision;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"LastBeaconAt\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"BeaconCount\" integer NOT NULL DEFAULT 0;",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"IdBackCapturePath\" character varying(500);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"Weight\" character varying(20);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"Height\" character varying(20);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"DisplayName\" character varying(100) NOT NULL DEFAULT '';",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"IdentityVerificationStatus\" character varying(40) NOT NULL DEFAULT 'PendingReview';",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"FacialVerificationStatus\" character varying(40) NOT NULL DEFAULT 'PendingReview';",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"IdentityVerificationProvider\" character varying(60) NOT NULL DEFAULT 'ManualIdentityVerificationProvider';",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"FacialVerificationProvider\" character varying(60) NOT NULL DEFAULT 'ManualFacialReviewProvider';",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"IdVerificationTokenId\" character varying(64);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"FacialVerificationTokenId\" character varying(64);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"AutoApprovedByAi\" boolean NOT NULL DEFAULT false;",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"AutoApprovedAtUtc\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"Allergies\" character varying(250);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"MedicalConditions\" character varying(300);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"IsOrganDonor\" boolean NOT NULL DEFAULT false;",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"SecondaryContactName\" character varying(150);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"SecondaryContactPhone\" character varying(30);",
            "ALTER TABLE IF EXISTS \"Users\" ADD COLUMN IF NOT EXISTS \"AvatarCapturePath\" character varying(500);",
            "ALTER TABLE IF EXISTS \"Alerts\" ADD COLUMN IF NOT EXISTS \"ImageCapturePath\" character varying(500);",
            """
            CREATE TABLE IF NOT EXISTS "BiometricEnrollments" (
                "Id" uuid PRIMARY KEY,
                "UserId" uuid NOT NULL REFERENCES "Users"("Id") ON DELETE CASCADE,
                "EncryptedTemplateData" bytea NOT NULL,
                "GeometricSignatureJson" text NULL,
                "PoseFramesJson" text NULL,
                "TemplateFormat" character varying(50) NOT NULL,
                "ModelIdentifier" character varying(80) NOT NULL,
                "ModelVersion" character varying(30) NOT NULL,
                "EnrollmentQualityScore" double precision NOT NULL,
                "LivenessSummary" character varying(100) NOT NULL,
                "EnrollmentStatus" character varying(50) NOT NULL,
                "EnrolledAtUtc" timestamp with time zone NOT NULL,
                "RevokedAtUtc" timestamp with time zone NULL,
                "RevokedBy" character varying(180) NULL,
                "TrainingStatus" character varying(32) NOT NULL DEFAULT 'READY',
                "TrainingStartedAtUtc" timestamp with time zone NULL,
                "TrainingReadyTargetUtc" timestamp with time zone NULL,
                "TrainingCompletedAtUtc" timestamp with time zone NULL,
                "TrainingNotes" text NULL,
                "TrainedFrameCount" integer NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS "IX_BiometricEnrollments_UserId" ON "BiometricEnrollments"("UserId");
            CREATE INDEX IF NOT EXISTS "IX_BiometricEnrollments_EnrollmentStatus" ON "BiometricEnrollments"("EnrollmentStatus");
            """,
            """
            CREATE TABLE IF NOT EXISTS "IdentityVerificationRecords" (
                "Id" uuid PRIMARY KEY,
                "UserId" uuid NOT NULL REFERENCES "Users"("Id") ON DELETE CASCADE,
                "GovernmentIdType" character varying(60) NOT NULL,
                "GovernmentIdNumber" character varying(80) NULL,
                "Issuer" character varying(80) NULL,
                "IdSpecVersion" character varying(30) NULL,
                "ExtractionEngine" character varying(60) NOT NULL,
                "ExtractionEngineVersion" character varying(30) NOT NULL,
                "ConfidenceScore" double precision NOT NULL,
                "NormalizedFieldsJson" text NOT NULL,
                "UserCorrectedFieldsJson" text NOT NULL,
                "DocumentCheckStatus" character varying(50) NOT NULL,
                "FaceMatchStatus" character varying(50) NOT NULL,
                "LivenessStatus" character varying(50) NOT NULL,
                "OverallVerificationStatus" character varying(50) NOT NULL,
                "FrontIdEncryptedPath" character varying(500) NULL,
                "BackIdEncryptedPath" character varying(500) NULL,
                "VerifiedAtUtc" timestamp with time zone NOT NULL,
                "CreatedAtUtc" timestamp with time zone NOT NULL,
                "VerificationTokenId" character varying(64) NULL,
                "AuthenticityVerdict" character varying(40) NULL,
                "FaceToIdMatchScore" numeric(5,4) NULL,
                "AutoApproved" boolean NOT NULL DEFAULT false
            );
            CREATE INDEX IF NOT EXISTS "IX_IdentityVerificationRecords_UserId" ON "IdentityVerificationRecords"("UserId");
            CREATE INDEX IF NOT EXISTS "IX_IdentityVerificationRecords_GovernmentIdType" ON "IdentityVerificationRecords"("GovernmentIdType");
            CREATE INDEX IF NOT EXISTS "IX_IdentityVerificationRecords_GovernmentIdNumber" ON "IdentityVerificationRecords"("GovernmentIdNumber");
            CREATE INDEX IF NOT EXISTS "IX_IdentityVerificationRecords_OverallVerificationStatus" ON "IdentityVerificationRecords"("OverallVerificationStatus");
            """,
            """
            CREATE TABLE IF NOT EXISTS "LoginAttempts" (
                "Id" uuid PRIMARY KEY,
                "AccountIdentifier" character varying(180) NOT NULL,
                "AttemptType" character varying(30) NOT NULL,
                "Success" boolean NOT NULL,
                "FailureReason" character varying(100) NULL,
                "IpAddress" character varying(60) NOT NULL,
                "UserAgent" character varying(300) NULL,
                "AttemptedAtUtc" timestamp with time zone NOT NULL
            );
            CREATE INDEX IF NOT EXISTS "IX_LoginAttempts_AccountIdentifier" ON "LoginAttempts"("AccountIdentifier");
            CREATE INDEX IF NOT EXISTS "IX_LoginAttempts_AttemptedAtUtc" ON "LoginAttempts"("AttemptedAtUtc");
            CREATE INDEX IF NOT EXISTS "IX_LoginAttempts_AccountIdentifier_AttemptedAtUtc_Success" ON "LoginAttempts"("AccountIdentifier", "AttemptedAtUtc", "Success");
            """,
            """
            CREATE TABLE IF NOT EXISTS "UserConsents" (
                "Id" uuid PRIMARY KEY,
                "UserId" uuid NOT NULL REFERENCES "Users"("Id") ON DELETE CASCADE,
                "NoticeVersion" character varying(30) NOT NULL,
                "PurposeCategory" character varying(100) NOT NULL,
                "UserAction" character varying(50) NOT NULL,
                "LegalBasis" character varying(80) NOT NULL,
                "ClientIpAddress" character varying(60) NOT NULL,
                "ConsentedAtUtc" timestamp with time zone NOT NULL,
                "WithdrawnAtUtc" timestamp with time zone NULL
            );
            CREATE INDEX IF NOT EXISTS "IX_UserConsents_UserId" ON "UserConsents"("UserId");
            CREATE INDEX IF NOT EXISTS "IX_UserConsents_NoticeVersion" ON "UserConsents"("NoticeVersion");
            """,
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"GeometricSignatureJson\" text;",
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"PoseFramesJson\" text;",
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"TrainingStatus\" character varying(32) NOT NULL DEFAULT 'READY';",
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"TrainingStartedAtUtc\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"TrainingReadyTargetUtc\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"TrainingCompletedAtUtc\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"TrainingNotes\" text;",
            "ALTER TABLE IF EXISTS \"BiometricEnrollments\" ADD COLUMN IF NOT EXISTS \"TrainedFrameCount\" integer NOT NULL DEFAULT 0;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"GpsAccuracyMeters\" double precision;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"IsHardwareGeolocated\" boolean NOT NULL DEFAULT false;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"IsBlurry\" boolean NOT NULL DEFAULT false;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"RequiresManualVerification\" boolean NOT NULL DEFAULT false;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"RecommendedAgencyUnit\" character varying(50);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"SubmittedIpAddress\" character varying(64);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ReporterContactNumber\" character varying(40);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"RoboflowModelId\" character varying(120);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"RoboflowPrediction\" character varying(64);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"RoboflowConfidence\" double precision;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"RoboflowNeedsReview\" boolean NOT NULL DEFAULT true;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClaudeModelUsed\" character varying(64);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClaudeIncidentCategory\" character varying(64);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClaudeSituationSummary\" character varying(1000);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClaudeVisibleHazards\" character varying(600);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClaudeUncertaintyNotes\" character varying(600);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"PointerIconType\" character varying(40);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"AiAnalysisJson\" text;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClosedAt\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClosureSummary\" character varying(1000);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClosureApprovalMode\" character varying(64);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"TaggedColleaguesJson\" text;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"CaptureSource\" character varying(32);",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"VisibilityScope\" integer NOT NULL DEFAULT 0;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"InvestigationStatus\" integer NOT NULL DEFAULT 0;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"InvestigationStatusUpdatedAt\" timestamp with time zone NULL;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"ClientRequestId\" uuid;",
            """
            DO $$
            BEGIN
                IF COALESCE(to_regclass('"Reports"'), to_regclass('public."Reports"')) IS NOT NULL THEN
                    CREATE UNIQUE INDEX IF NOT EXISTS "IX_Reports_ClientRequestId" ON "Reports"("ClientRequestId") WHERE "ClientRequestId" IS NOT NULL;
                END IF;
            END $$;
            """,
            """
            DO $$
            BEGIN
                IF COALESCE(to_regclass('"Users"'), to_regclass('public."Users"')) IS NOT NULL THEN
                    CREATE TABLE IF NOT EXISTS "UserDeviceTokens" (
                        "Id" uuid PRIMARY KEY,
                        "UserId" uuid NOT NULL REFERENCES "Users"("Id") ON DELETE CASCADE,
                        "PushToken" character varying(512) NOT NULL,
                        "Platform" character varying(16) NOT NULL DEFAULT 'android',
                        "AppVersion" character varying(32) NOT NULL DEFAULT '',
                        "IsActive" boolean NOT NULL DEFAULT true,
                        "RegisteredAtUtc" timestamp with time zone NOT NULL,
                        "LastSeenAtUtc" timestamp with time zone NOT NULL
                    );
                    CREATE UNIQUE INDEX IF NOT EXISTS "IX_UserDeviceTokens_PushToken" ON "UserDeviceTokens"("PushToken");
                    CREATE INDEX IF NOT EXISTS "IX_UserDeviceTokens_UserId" ON "UserDeviceTokens"("UserId");
                END IF;
            END $$;
            """,
            "ALTER TABLE IF EXISTS \"IdentityVerificationRecords\" ADD COLUMN IF NOT EXISTS \"VerificationTokenId\" character varying(64);",
            "ALTER TABLE IF EXISTS \"IdentityVerificationRecords\" ADD COLUMN IF NOT EXISTS \"AuthenticityVerdict\" character varying(40);",
            "ALTER TABLE IF EXISTS \"IdentityVerificationRecords\" ADD COLUMN IF NOT EXISTS \"FaceToIdMatchScore\" numeric(5,4);",
            "ALTER TABLE IF EXISTS \"IdentityVerificationRecords\" ADD COLUMN IF NOT EXISTS \"AutoApproved\" boolean NOT NULL DEFAULT false;",
            """
            CREATE TABLE IF NOT EXISTS "VerificationTokenRecords" (
                "Id" uuid PRIMARY KEY,
                "TokenId" character varying(64) NOT NULL,
                "TokenType" character varying(16) NOT NULL,
                "ImagePairSha256" character varying(128) NOT NULL,
                "Verdict" character varying(40) NOT NULL,
                "ProviderUsed" character varying(64) NOT NULL,
                "ModelUsed" character varying(64) NOT NULL,
                "PayloadJson" text NOT NULL,
                "HmacSignature" character varying(128) NOT NULL,
                "PairedIdTokenId" uuid NULL,
                "IssuedAtUtc" timestamp with time zone NOT NULL,
                "ExpiresAtUtc" timestamp with time zone NOT NULL,
                "ConsumedAtUtc" timestamp with time zone NULL,
                "ConsumedByUserId" uuid NULL,
                "IsSyntheticTestToken" boolean NOT NULL DEFAULT false
            );
            CREATE UNIQUE INDEX IF NOT EXISTS "IX_VerificationTokenRecords_TokenId" ON "VerificationTokenRecords"("TokenId");
            CREATE INDEX IF NOT EXISTS "IX_VerificationTokenRecords_ExpiresAtUtc_ConsumedAtUtc" ON "VerificationTokenRecords"("ExpiresAtUtc", "ConsumedAtUtc");
            """,
            """
            CREATE TABLE IF NOT EXISTS "DispatchRequests" (
                "Id" uuid PRIMARY KEY,
                "RequestCode" character varying(50) NOT NULL,
                "Direction" character varying(40) NOT NULL,
                "TargetUnit" character varying(50) NOT NULL,
                "OriginUnit" character varying(50) NOT NULL,
                "Title" character varying(200) NOT NULL,
                "Description" character varying(2000) NOT NULL DEFAULT '',
                "Severity" character varying(32) NOT NULL,
                "Status" character varying(32) NOT NULL DEFAULT 'PENDING',
                "LocationLabel" character varying(255) NOT NULL DEFAULT '',
                "Latitude" double precision NOT NULL,
                "Longitude" double precision NOT NULL,
                "IpAddress" character varying(64) NULL,
                "RequestedByUserId" uuid NULL,
                "RequestedByName" character varying(150) NOT NULL,
                "RespondedByName" character varying(150) NULL,
                "IncidentId" uuid NULL,
                "Category" character varying(64) NULL,
                "EvidenceUrl" character varying(500) NULL,
                "AllocatedUnitId" uuid NULL,
                "CreatedAtUtc" timestamp with time zone NOT NULL,
                "UpdatedAtUtc" timestamp with time zone NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS "IX_DispatchRequests_RequestCode" ON "DispatchRequests"("RequestCode");
            CREATE INDEX IF NOT EXISTS "IX_DispatchRequests_Status" ON "DispatchRequests"("Status");
            CREATE INDEX IF NOT EXISTS "IX_DispatchRequests_TargetUnit" ON "DispatchRequests"("TargetUnit");
            CREATE INDEX IF NOT EXISTS "IX_DispatchRequests_OriginUnit" ON "DispatchRequests"("OriginUnit");
            CREATE INDEX IF NOT EXISTS "IX_DispatchRequests_CreatedAtUtc" ON "DispatchRequests"("CreatedAtUtc");
            """,
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"IncidentId\" uuid;",
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"Category\" character varying(64);",
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"EvidenceUrl\" character varying(500);",
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"AllocatedUnitId\" uuid;",
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"DeclineReason\" character varying(500);",
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"DeclinedAtUtc\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"IsAutoDeclined\" boolean NOT NULL DEFAULT false;",
            "ALTER TABLE IF EXISTS \"DispatchRequests\" ADD COLUMN IF NOT EXISTS \"RequestedResponderCount\" integer NOT NULL DEFAULT 1;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"LastEditedAtUtc\" timestamp with time zone;",
            "ALTER TABLE IF EXISTS \"Reports\" ADD COLUMN IF NOT EXISTS \"EditCount\" integer NOT NULL DEFAULT 0;",
            """
            CREATE TABLE IF NOT EXISTS "ResponderMessages" (
                "Id" uuid PRIMARY KEY,
                "ChannelType" integer NOT NULL,
                "ChannelKey" character varying(160) NOT NULL,
                "SenderId" uuid NOT NULL,
                "SenderName" character varying(120) NOT NULL DEFAULT '',
                "SenderUnit" character varying(40) NOT NULL DEFAULT '',
                "RecipientUserId" uuid NULL,
                "IncidentId" uuid NULL,
                "Body" character varying(2000) NOT NULL,
                "ReplyToMessageId" uuid NULL,
                "TaggedUserIdsJson" character varying(1000) NULL,
                "CreatedAtUtc" timestamp with time zone NOT NULL,
                "ClientMessageId" character varying(80) NULL
            );
            CREATE INDEX IF NOT EXISTS "IX_ResponderMessages_ChannelKey" ON "ResponderMessages"("ChannelKey");
            CREATE INDEX IF NOT EXISTS "IX_ResponderMessages_CreatedAtUtc" ON "ResponderMessages"("CreatedAtUtc");
            CREATE INDEX IF NOT EXISTS "IX_ResponderMessages_SenderId" ON "ResponderMessages"("SenderId");
            CREATE INDEX IF NOT EXISTS "IX_ResponderMessages_IncidentId" ON "ResponderMessages"("IncidentId");
            CREATE INDEX IF NOT EXISTS "IX_ResponderMessages_ChannelKey_CreatedAtUtc" ON "ResponderMessages"("ChannelKey", "CreatedAtUtc");
            CREATE UNIQUE INDEX IF NOT EXISTS "IX_ResponderMessages_SenderId_ClientMessageId" ON "ResponderMessages"("SenderId", "ClientMessageId") WHERE "ClientMessageId" IS NOT NULL;
            """,
            """
            CREATE TABLE IF NOT EXISTS "ResponderMessageReadCursors" (
                "UserId" uuid NOT NULL,
                "ChannelKey" character varying(160) NOT NULL,
                "LastReadAtUtc" timestamp with time zone NOT NULL,
                PRIMARY KEY ("UserId", "ChannelKey")
            );
            CREATE INDEX IF NOT EXISTS "IX_ResponderMessageReadCursors_ChannelKey" ON "ResponderMessageReadCursors"("ChannelKey");
            """,
            """
            DO $$
            BEGIN
                IF COALESCE(to_regclass('"DispatchRequests"'), to_regclass('public."DispatchRequests"')) IS NOT NULL THEN
                    CREATE INDEX IF NOT EXISTS "IX_DispatchRequests_AllocatedUnitId" ON "DispatchRequests"("AllocatedUnitId");
                    CREATE INDEX IF NOT EXISTS "IX_DispatchRequests_IncidentId_AllocatedUnitId" ON "DispatchRequests"("IncidentId", "AllocatedUnitId");
                END IF;
            END $$;
            """,
            """
            CREATE TABLE IF NOT EXISTS "ReportEvidences" (
                "Id" uuid PRIMARY KEY,
                "ReportId" uuid NOT NULL,
                "FilePath" character varying(500) NOT NULL,
                "MediaType" character varying(32) NOT NULL DEFAULT 'image',
                "Caption" character varying(500) NOT NULL DEFAULT '',
                "UploadedByUserId" uuid NULL,
                "UploadedByName" character varying(150) NOT NULL DEFAULT '',
                "CreatedAtUtc" timestamp with time zone NOT NULL,
                "ClosureOutcome" character varying(40) NOT NULL DEFAULT '',
                "AiVerdict" character varying(40) NOT NULL DEFAULT '',
                "AiReasoning" character varying(1000) NOT NULL DEFAULT '',
                "TaggedColleagueUserIdsJson" text NULL,
                "TaggedColleagueNamesJson" text NULL,
                "ApprovedByUserId" uuid NULL,
                "ApprovedAtUtc" timestamp with time zone NULL
            );
            CREATE INDEX IF NOT EXISTS "IX_ReportEvidences_ReportId" ON "ReportEvidences"("ReportId");
            CREATE INDEX IF NOT EXISTS "IX_ReportEvidences_CreatedAtUtc" ON "ReportEvidences"("CreatedAtUtc");
            """,
            "ALTER TABLE IF EXISTS \"ReportEvidences\" ADD COLUMN IF NOT EXISTS \"ClosureOutcome\" character varying(40) NOT NULL DEFAULT '';",
            "ALTER TABLE IF EXISTS \"ReportEvidences\" ADD COLUMN IF NOT EXISTS \"AiVerdict\" character varying(40) NOT NULL DEFAULT '';",
            "ALTER TABLE IF EXISTS \"ReportEvidences\" ADD COLUMN IF NOT EXISTS \"AiReasoning\" character varying(1000) NOT NULL DEFAULT '';",
            "ALTER TABLE IF EXISTS \"ReportEvidences\" ADD COLUMN IF NOT EXISTS \"TaggedColleagueUserIdsJson\" text;",
            "ALTER TABLE IF EXISTS \"ReportEvidences\" ADD COLUMN IF NOT EXISTS \"TaggedColleagueNamesJson\" text;",
            "ALTER TABLE IF EXISTS \"ReportEvidences\" ADD COLUMN IF NOT EXISTS \"ApprovedByUserId\" uuid;",
            "ALTER TABLE IF EXISTS \"ReportEvidences\" ADD COLUMN IF NOT EXISTS \"ApprovedAtUtc\" timestamp with time zone;",
            """
            CREATE TABLE IF NOT EXISTS "ReportFeedbacks" (
                "Id" uuid PRIMARY KEY,
                "ReportId" uuid NOT NULL,
                "UserId" uuid NOT NULL,
                "Rating" integer NOT NULL,
                "Comment" character varying(1000) NOT NULL DEFAULT '',
                "CreatedAtUtc" timestamp with time zone NOT NULL
            );
            CREATE INDEX IF NOT EXISTS "IX_ReportFeedbacks_ReportId" ON "ReportFeedbacks"("ReportId");
            CREATE INDEX IF NOT EXISTS "IX_ReportFeedbacks_UserId" ON "ReportFeedbacks"("UserId");
            DROP INDEX IF EXISTS "IX_ReportFeedbacks_ReportId_UserId";
            CREATE UNIQUE INDEX IF NOT EXISTS "IX_ReportFeedbacks_ReportId_UserId" ON "ReportFeedbacks"("ReportId", "UserId");
            """,
            "UPDATE \"Reports\" SET \"Category\" = 1 WHERE \"Category\" < 1 OR \"Category\" > 4;",
            "UPDATE \"Reports\" SET \"Severity\" = 2 WHERE \"Severity\" < 1 OR \"Severity\" > 4;",
            "UPDATE \"Reports\" SET \"Status\" = 1 WHERE \"Status\" < 1 OR \"Status\" > 10;",
            "UPDATE \"Reports\" SET \"Latitude\" = 8.5147, \"Longitude\" = 123.2842 WHERE \"Latitude\" > 13.0;",
            "UPDATE \"DutyUnits\" SET \"BaseLatitude\" = 8.5136, \"BaseLongitude\" = 123.2856, \"ContactHotline\" = '' WHERE \"UnitCode\" = 'LDRRMO-HQ' AND (\"BaseLatitude\" > 13.0 OR \"ContactHotline\" <> '');",
            "UPDATE \"DutyUnits\" SET \"BaseLatitude\" = 8.5142, \"BaseLongitude\" = 123.2862, \"ContactHotline\" = '' WHERE \"UnitCode\" = 'RHU-ALPHA' AND (\"BaseLatitude\" > 13.0 OR \"ContactHotline\" <> '');",
            "UPDATE \"DutyUnits\" SET \"BaseLatitude\" = 8.5128, \"BaseLongitude\" = 123.2848, \"ContactHotline\" = '' WHERE \"UnitCode\" = 'BFP-ENGINE-01' AND (\"BaseLatitude\" > 13.0 OR \"ContactHotline\" <> '');",
            "UPDATE \"DutyUnits\" SET \"BaseLatitude\" = 8.5160, \"BaseLongitude\" = 123.2835, \"ContactHotline\" = '' WHERE \"UnitCode\" = 'PNP-SECTOR-01' AND (\"BaseLatitude\" > 13.0 OR \"ContactHotline\" <> '');",
            "UPDATE \"DutyUnits\" SET \"ContactHotline\" = '' WHERE \"ContactHotline\" <> '';",
            "UPDATE \"IncidentFixtures\" SET \"Latitude\" = 8.5145, \"Longitude\" = 123.2850 WHERE \"Latitude\" > 13.0;",
            "UPDATE \"IncidentFixtures\" SET \"Category\" = 3 WHERE \"FixtureCode\" LIKE 'HYD-%' OR \"Category\" < 1 OR \"Category\" > 4;",
            "UPDATE \"IncidentFixtures\" SET \"IsActive\" = false WHERE \"FixtureCode\" IN ('EVAC-001', 'FLOOD-ZONE-A', 'HYD-001');",
            "DELETE FROM \"Reports\" WHERE \"ReferenceCode\" = 'RESQ-20261020-001';",
            "DELETE FROM \"DispatchRequests\" WHERE \"RequestCode\" IN ('DRQ-20261122-001', 'DRQ-20261122-002');",
            "UPDATE \"Users\" SET \"CityOrMunicipality\" = 'Katipunan' WHERE \"CityOrMunicipality\" = 'Dipolog City';",
            "DROP TABLE IF EXISTS \"FireAlarmStatuses\";"
        ];

        foreach (string sql in steps)
        {
            await ExecuteStepSafeAsync(db, sql, logger);
        }
    }

    private static async Task BackfillLegacyReportVisibilityScopesAsync(AppDbContext db, ILogger logger)
    {
        try
        {
            List<Report> legacyReports = await db.Reports
                .Include(r => r.AllocatedUnit)
                .Where(r => r.VisibilityScope == ResponderVisibilityScope.UnassignedOrAdminOnly)
                .ToListAsync();

            if (legacyReports.Count == 0)
            {
                return;
            }

            int updatedCount = 0;
            foreach (Report report in legacyReports)
            {
                ResponderVisibilityScope resolved = ReportRepository.ResolveEffectiveVisibilityScope(report);
                if (resolved != ResponderVisibilityScope.UnassignedOrAdminOnly)
                {
                    report.VisibilityScope = resolved;
                    updatedCount++;
                }
            }

            if (updatedCount > 0)
            {
                await db.SaveChangesAsync();
                logger.LogInformation("Backfilled VisibilityScope for {Count} legacy report(s).", updatedCount);
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Legacy report VisibilityScope backfill skipped due to non-fatal condition.");
        }
    }

    private static async Task ExecuteStepSafeAsync(AppDbContext db, string sql, ILogger logger)
    {
        try
        {
            await db.Database.ExecuteSqlRawAsync(sql);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Startup schema reconciliation step skipped due to non-fatal condition.");
        }
    }
}
