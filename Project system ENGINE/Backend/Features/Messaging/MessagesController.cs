// [Layer: Backend/Messaging]
// Responsibility: Exposes responder-to-responder messaging REST endpoints with hard RBAC rejection of Civilian callers.
// Universal lambda expressions (=>). Injects Services ONLY. Zero emojis.

using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using Backend.Features.Data.Enums;

namespace Backend.Features.Messaging;

[ApiController]
[Route("api/messages")]
public class MessagesController(IMessagingService messagingService) : ControllerBase
{
    private const string CivilianForbiddenCode = "FORBIDDEN_CIVILIAN_MESSAGING";
    private const string ChannelForbiddenCode = "FORBIDDEN_CHANNEL_ACCESS";
    private const string CivilianForbiddenMessage = "Responder messaging is restricted to verified Responders and LDRRMO Administrators.";

    [HttpGet("channels")]
    public async Task<IActionResult> GetChannelsAsync(CancellationToken ct)
    {
        if (!TryResolveAuthorizedCaller(out Guid callerId, out IActionResult? errorResult))
            return errorResult!;

        try
        {
            return Ok(await messagingService.GetChannelsAsync(callerId, ct));
        }
        catch (UnauthorizedAccessException ex)
        {
            return BuildForbiddenResult(ex.Message);
        }
    }

    [HttpGet]
    public async Task<IActionResult> GetMessagesAsync(
        [FromQuery] string channelKey,
        [FromQuery] DateTime? before = null,
        [FromQuery] int limit = 50,
        CancellationToken ct = default)
    {
        if (!TryResolveAuthorizedCaller(out Guid callerId, out IActionResult? errorResult))
            return errorResult!;

        if (string.IsNullOrWhiteSpace(channelKey))
            return BadRequest(new { message = "Query parameter 'channelKey' is required." });

        try
        {
            return Ok(await messagingService.GetMessagesAsync(callerId, channelKey, before, limit, ct));
        }
        catch (UnauthorizedAccessException ex)
        {
            return BuildForbiddenResult(ex.Message);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPost]
    public async Task<IActionResult> SendMessageAsync([FromBody] SendResponderMessageRequest request, CancellationToken ct)
    {
        if (!TryResolveAuthorizedCaller(out Guid callerId, out IActionResult? errorResult))
            return errorResult!;

        if (request is null)
            return BadRequest(new { message = "Message payload is required." });

        try
        {
            ResponderMessageResponseDto created = await messagingService.SendMessageAsync(callerId, request, ct);
            return StatusCode(StatusCodes.Status201Created, created);
        }
        catch (UnauthorizedAccessException ex)
        {
            return BuildForbiddenResult(ex.Message);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPost("read")]
    public async Task<IActionResult> MarkChannelReadAsync([FromBody] MarkChannelReadRequest request, CancellationToken ct)
    {
        if (!TryResolveAuthorizedCaller(out Guid callerId, out IActionResult? errorResult))
            return errorResult!;

        if (request is null || string.IsNullOrWhiteSpace(request.ChannelKey))
            return BadRequest(new { message = "ChannelKey is required." });

        try
        {
            await messagingService.MarkChannelReadAsync(callerId, request.ChannelKey, ct);
            return Ok(new { marked = true, channelKey = request.ChannelKey.Trim() });
        }
        catch (UnauthorizedAccessException ex)
        {
            return BuildForbiddenResult(ex.Message);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    private bool TryResolveAuthorizedCaller(out Guid callerId, out IActionResult? errorResult)
    {
        callerId = ResolveCallerId();
        UserRole? role = ResolveCallerRole();
        errorResult = null;

        if (callerId == Guid.Empty || role is null)
        {
            errorResult = Unauthorized(new { message = "Authentication session required." });
            return false;
        }

        if (role.Value == UserRole.Civilian || role.Value is not (UserRole.Responder or UserRole.LDRRMO_Admin))
        {
            errorResult = StatusCode(StatusCodes.Status403Forbidden, new
            {
                code = CivilianForbiddenCode,
                message = CivilianForbiddenMessage
            });
            return false;
        }

        return true;
    }

    private Guid ResolveCallerId()
    {
        if (HttpContext?.Items["UserId"] is Guid itemUserId && itemUserId != Guid.Empty)
            return itemUserId;

        string? claimId = User?.FindFirstValue(ClaimTypes.NameIdentifier) ?? User?.FindFirstValue("sub");
        return Guid.TryParse(claimId, out Guid parsedId) ? parsedId : Guid.Empty;
    }

    private UserRole? ResolveCallerRole()
    {
        if (HttpContext?.Items["UserRole"] is UserRole itemRole)
            return itemRole;

        string? claimRole = User?.FindFirstValue(ClaimTypes.Role) ?? User?.FindFirstValue("role");
        return Enum.TryParse<UserRole>(claimRole, ignoreCase: true, out UserRole parsedRole)
            ? parsedRole
            : null;
    }

    private ObjectResult BuildForbiddenResult(string reason) =>
        string.Equals(reason, CivilianForbiddenCode, StringComparison.Ordinal)
            ? StatusCode(StatusCodes.Status403Forbidden, new { code = CivilianForbiddenCode, message = CivilianForbiddenMessage })
            : StatusCode(StatusCodes.Status403Forbidden, new { code = ChannelForbiddenCode, message = reason });
}
