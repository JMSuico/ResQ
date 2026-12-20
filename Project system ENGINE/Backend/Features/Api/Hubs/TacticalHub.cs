// [Layer: Backend/Api/Hubs]
// Responsibility: SignalR hub streaming real-time report, beacon, dispatch, alert, and duty-unit updates.
// DO NOT place business logic or direct EF queries inside hub methods.

using Microsoft.AspNetCore.SignalR;
using Backend.Features.Data.Enums;

namespace Backend.Features.Api.Hubs;

public class TacticalHub : Hub
{
    public override async Task OnConnectedAsync()
    {
        HttpContext? httpContext = Context.GetHttpContext();
        if (httpContext?.Items["UserId"] is not Guid userId ||
            httpContext.Items["UserRole"] is not UserRole role)
        {
            Context.Abort();
            return;
        }

        ResponderUnitType unit = httpContext.Items["UserUnit"] is ResponderUnitType u
            ? u
            : ResponderUnitType.None;

        await Groups.AddToGroupAsync(Context.ConnectionId, $"user:{userId}");
        await Groups.AddToGroupAsync(Context.ConnectionId, $"role:{role}");

        if (role == UserRole.LDRRMO_Admin)
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, "admin:command");
        }
        else if (role == UserRole.Responder && unit != ResponderUnitType.None)
        {
            string normalizedUnit = unit == ResponderUnitType.Security ? "PNP" : unit.ToString().ToUpperInvariant();
            await Groups.AddToGroupAsync(Context.ConnectionId, $"unit:{normalizedUnit}");
        }

        await base.OnConnectedAsync();
    }
}
