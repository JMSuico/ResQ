// [Layer: Backend/Messaging]
// Responsibility: Strongly typed request and response contracts for responder-to-responder messaging.
// Zero emojis.

using Backend.Features.Data.Models;

namespace Backend.Features.Messaging;

public record ResponderMessageResponseDto(
    Guid Id,
    MessageChannelType ChannelType,
    string ChannelKey,
    Guid SenderId,
    string SenderName,
    string SenderUnit,
    Guid? RecipientUserId,
    Guid? IncidentId,
    string Body,
    Guid? ReplyToMessageId,
    IReadOnlyList<Guid> TaggedUserIds,
    DateTime CreatedAtUtc,
    string? ClientMessageId = null);

public record MessageChannelSummaryDto(
    string ChannelKey,
    MessageChannelType ChannelType,
    string Title,
    string Subtitle,
    int UnreadCount,
    string? LastMessagePreview,
    DateTime? LastMessageAtUtc,
    Guid? ParticipantUserId = null,
    Guid? IncidentId = null);

public record SendResponderMessageRequest(
    string ChannelKey,
    string Body,
    Guid? ReplyToMessageId = null,
    IReadOnlyList<Guid>? TaggedUserIds = null,
    string? ClientMessageId = null);

public record MarkChannelReadRequest(string ChannelKey);

public record MessagePageResponseDto(
    string ChannelKey,
    IReadOnlyList<ResponderMessageResponseDto> Items,
    bool HasMore,
    DateTime? NextBeforeUtc);
