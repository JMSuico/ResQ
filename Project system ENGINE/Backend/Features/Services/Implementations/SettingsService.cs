// [Layer: Backend/Services/Implementations]
// Responsibility: Implements system settings updates, reads, and audit trail retrieval.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class SettingsService(ISettingsRepository settingsRepo, IAuditLogRepository auditRepo) : ISettingsService
{
    private static readonly SemaphoreSlim AuditChainLock = new(1, 1);

    public async Task<List<SettingResponse>> GetAllSettingsAsync(CancellationToken ct = default) =>
        (await settingsRepo.GetAllAsync(ct)).Select(s => new SettingResponse(
            s.Id, s.Key, s.Value, s.Category, s.Description, s.UpdatedAt
        )).ToList();

    public async Task<bool> UpdateSettingAsync(string key, string value, Guid adminId, CancellationToken ct = default) =>
        await ExecuteUpdateSettingAsync(key, value, adminId, ct);

    public async Task<List<AuditLog>> GetRecentAuditLogsAsync(int count = 50, CancellationToken ct = default) =>
        await auditRepo.GetRecentAsync(count, ct);

    private async Task<bool> ExecuteUpdateSettingAsync(string key, string value, Guid adminId, CancellationToken ct)
    {
        await AuditChainLock.WaitAsync(ct);
        try
        {
            var setting = await settingsRepo.GetByKeyAsync(key, ct);
            if (setting == null)
            {
                setting = new Settings
                {
                    Id = Guid.NewGuid(),
                    Key = key.Trim(),
                    Value = value,
                    Category = "Platform",
                    Description = $"Platform setting for {key}",
                    UpdatedByUserId = adminId == Guid.Empty ? null : adminId,
                    UpdatedAt = DateTime.UtcNow
                };
            }
            else
            {
                setting.Value = value;
                setting.UpdatedByUserId = adminId == Guid.Empty ? null : adminId;
                setting.UpdatedAt = DateTime.UtcNow;
            }

            await settingsRepo.UpdateAsync(setting, ct);

            string prevHash = await auditRepo.GetLatestHashAsync(ct);
            DateTime now = DateTime.UtcNow;
            string action = "SETTINGS_UPDATED";
            string payload = $"Key: {setting.Key}, Value: {setting.Value}, AdminId: {adminId}";
            string newHash = AuditHelper.ComputeChainedHash(prevHash, now, adminId, action, payload);
            await auditRepo.AddAsync(new AuditLog
            {
                ActorUserId = adminId == Guid.Empty ? null : adminId,
                Action = action,
                TargetEntity = nameof(Settings),
                Payload = payload,
                PreviousHash = prevHash,
                CurrentHash = newHash,
                Timestamp = now
            }, ct);

            return true;
        }
        finally
        {
            AuditChainLock.Release();
        }
    }
}
