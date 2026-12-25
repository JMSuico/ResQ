// [Layer: Backend/Data/Models]
// Responsibility: Represents responder-to-responder coordination messages and per-channel read cursors.
// Pure relational entity models with zero pollution of the Reports table. Zero emojis.

using System.ComponentModel.DataAnnotations;
using Microsoft.EntityFrameworkCore;

namespace Backend.Features.Data.Models;

public enum MessageChannelType
{
    UnitChannel = 0,
    Direct = 1,
    IncidentThread = 2,
    CommandAll = 3
}

public class ResponderMessage
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    public MessageChannelType ChannelType { get; set; }

    [Required, MaxLength(160)]
    public string ChannelKey { get; set; } = string.Empty;

    public Guid SenderId { get; set; }

    [Required, MaxLength(120)]
    public string SenderName { get; set; } = string.Empty;

    [MaxLength(40)]
    public string SenderUnit { get; set; } = string.Empty;

    public Guid? RecipientUserId { get; set; }

    public Guid? IncidentId { get; set; }

    [Required, MaxLength(2000)]
    public string Body { get; set; } = string.Empty;

    public Guid? ReplyToMessageId { get; set; }

    [MaxLength(1000)]
    public string? TaggedUserIdsJson { get; set; }

    public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;

    [MaxLength(80)]
    public string? ClientMessageId { get; set; }
}

[PrimaryKey(nameof(UserId), nameof(ChannelKey))]
public class ResponderMessageReadCursor
{
    public Guid UserId { get; set; }

    [Required, MaxLength(160)]
    public string ChannelKey { get; set; } = string.Empty;

    public DateTime LastReadAtUtc { get; set; } = DateTime.UtcNow;
}
