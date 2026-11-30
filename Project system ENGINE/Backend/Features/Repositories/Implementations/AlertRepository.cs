// [Layer: Backend/Repositories/Implementations]
// Responsibility: Implements EF Core data access for alert read tracking using Universal Lambdas (=>).
// Zero emojis.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Data;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Interfaces;

namespace Backend.Features.Repositories.Implementations;

public class AlertRepository(AppDbContext db) : IAlertRepository
{
    public Task<List<AlertReadState>> GetUserAlertsAsync(Guid userId, CancellationToken ct = default) =>
        db.AlertReadStates.Include(a => a.Report).Where(a => a.UserId == userId).ToListAsync(ct);

    public async Task MarkAsReadAsync(Guid userId, Guid reportId, CancellationToken ct = default)
    {
        if (userId == Guid.Empty) return;

        bool reportExists = await db.Reports.AnyAsync(r => r.Id == reportId, ct);
        if (!reportExists) return;

        var state = await db.AlertReadStates.FirstOrDefaultAsync(a => a.UserId == userId && a.ReportId == reportId, ct);
        if (state != null)
        {
            state.IsRead = true;
            state.ReadAt = DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
        }
        else
        {
            var entry = new AlertReadState
            {
                UserId = userId,
                ReportId = reportId,
                IsRead = true,
                ReadAt = DateTime.UtcNow
            };
            await db.AlertReadStates.AddAsync(entry, ct);
            try
            {
                await db.SaveChangesAsync(ct);
            }
            catch (DbUpdateException)
            {
                db.Entry(entry).State = EntityState.Detached;
                var concurrent = await db.AlertReadStates.FirstOrDefaultAsync(a => a.UserId == userId && a.ReportId == reportId, ct);
                if (concurrent != null && !concurrent.IsRead)
                {
                    concurrent.IsRead = true;
                    concurrent.ReadAt = DateTime.UtcNow;
                    await db.SaveChangesAsync(ct);
                }
            }
        }
    }

    public async Task<int> MarkAllAsReadAsync(Guid userId, IEnumerable<Guid> reportIds, CancellationToken ct = default)
    {
        if (userId == Guid.Empty) return 0;

        List<Guid> requestedIds = reportIds.Distinct().ToList();
        if (requestedIds.Count == 0) return 0;

        List<Guid> targetIds = await db.Reports
            .Where(r => requestedIds.Contains(r.Id))
            .Select(r => r.Id)
            .ToListAsync(ct);
        if (targetIds.Count == 0) return 0;

        DateTime now = DateTime.UtcNow;
        List<AlertReadState> existingStates = await db.AlertReadStates
            .Where(a => a.UserId == userId && targetIds.Contains(a.ReportId))
            .ToListAsync(ct);

        HashSet<Guid> existingIds = [];
        foreach (AlertReadState state in existingStates)
        {
            existingIds.Add(state.ReportId);
            if (!state.IsRead)
            {
                state.IsRead = true;
                state.ReadAt = now;
            }
        }

        List<AlertReadState> newStates = targetIds
            .Where(rid => !existingIds.Contains(rid))
            .Select(rid => new AlertReadState
            {
                UserId = userId,
                ReportId = rid,
                IsRead = true,
                ReadAt = now
            })
            .ToList();

        if (newStates.Count > 0)
        {
            await db.AlertReadStates.AddRangeAsync(newStates, ct);
        }

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException)
        {
            foreach (AlertReadState orphan in newStates)
            {
                db.Entry(orphan).State = EntityState.Detached;
            }
            List<AlertReadState> reloaded = await db.AlertReadStates
                .Where(a => a.UserId == userId && targetIds.Contains(a.ReportId) && !a.IsRead)
                .ToListAsync(ct);
            foreach (AlertReadState row in reloaded)
            {
                row.IsRead = true;
                row.ReadAt = now;
            }
            if (reloaded.Count > 0)
            {
                await db.SaveChangesAsync(ct);
            }
        }
        return targetIds.Count;
    }

    public async Task ResetReadStatesForReportAsync(Guid reportId, CancellationToken ct = default)
    {
        List<AlertReadState> states = await db.AlertReadStates
            .Where(a => a.ReportId == reportId && a.IsRead)
            .ToListAsync(ct);

        if (states.Count == 0)
        {
            return;
        }

        foreach (AlertReadState state in states)
        {
            state.IsRead = false;
            state.ReadAt = null;
        }

        await db.SaveChangesAsync(ct);
    }
}
