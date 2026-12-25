// [Layer: Endpoints]
// Responsibility: Responder-to-responder messaging REST client (channels, paginated messages, idempotent send, read cursor sync).
// Strictly restricted to Responder and LDRRMO_Admin roles; Civilians receive 403 FORBIDDEN_CIVILIAN_MESSAGING from the backend.
// Universal arrow lambdas (=>). ZERO 'any', ZERO emojis.

import { requestJson } from './apiClient';

export type MessageChannelType = 'UnitChannel' | 'Direct' | 'IncidentThread' | 'CommandAll';

export interface MessageChannelSummary {
  channelKey: string;
  channelType: MessageChannelType;
  title: string;
  subtitle: string;
  unreadCount: number;
  lastMessagePreview?: string | null;
  lastMessageAtUtc?: string | null;
  participantUserId?: string | null;
  incidentId?: string | null;
}

export interface ResponderMessageDto {
  id: string;
  channelType: MessageChannelType;
  channelKey: string;
  senderId: string;
  senderName: string;
  senderUnit: string;
  recipientUserId?: string | null;
  incidentId?: string | null;
  body: string;
  replyToMessageId?: string | null;
  taggedUserIds: string[];
  createdAtUtc: string;
  clientMessageId?: string | null;
}

export interface MessagePageResponse {
  channelKey: string;
  items: ResponderMessageDto[];
  hasMore: boolean;
  nextBeforeUtc?: string | null;
}

export interface SendResponderMessagePayload {
  channelKey: string;
  body: string;
  replyToMessageId?: string | null;
  taggedUserIds?: string[];
  clientMessageId?: string;
}

export interface MarkChannelReadResponse {
  ok: true;
  marked?: boolean;
  channelKey?: string;
}

interface RawMarkChannelReadResponse {
  ok?: boolean;
  marked?: boolean;
  channelKey?: string;
}

export const generateClientMessageId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const normalizeMessageDto = (item: ResponderMessageDto): ResponderMessageDto => ({
  ...item,
  taggedUserIds: Array.isArray(item.taggedUserIds) ? item.taggedUserIds : []
});

export const fetchMessageChannels = async (): Promise<MessageChannelSummary[]> => {
  const response = await requestJson<MessageChannelSummary[]>('/api/messages/channels', {
    method: 'GET'
  });
  return Array.isArray(response) ? response : [];
};

export const fetchChannelMessages = async (
  channelKey: string,
  beforeUtc?: string | null,
  limit = 50
): Promise<MessagePageResponse> => {
  const params = new URLSearchParams();
  params.set('channelKey', channelKey);
  if (beforeUtc && beforeUtc.trim() !== '') {
    params.set('before', beforeUtc.trim());
  }
  params.set('limit', String(limit));

  const response = await requestJson<MessagePageResponse>(`/api/messages?${params.toString()}`, {
    method: 'GET'
  });

  return {
    channelKey: response?.channelKey || channelKey,
    items: Array.isArray(response?.items) ? response.items.map(normalizeMessageDto) : [],
    hasMore: Boolean(response?.hasMore),
    nextBeforeUtc: response?.nextBeforeUtc ?? null
  };
};

export const sendResponderMessage = async (
  payload: SendResponderMessagePayload
): Promise<ResponderMessageDto> => {
  const response = await requestJson<ResponderMessageDto>('/api/messages', {
    method: 'POST',
    body: JSON.stringify({
      channelKey: payload.channelKey,
      body: payload.body,
      replyToMessageId: payload.replyToMessageId ?? null,
      taggedUserIds:
        payload.taggedUserIds && payload.taggedUserIds.length > 0
          ? payload.taggedUserIds
          : undefined,
      clientMessageId: payload.clientMessageId || generateClientMessageId()
    })
  });
  return normalizeMessageDto(response);
};

export const markMessageChannelRead = async (
  channelKey: string
): Promise<MarkChannelReadResponse> => {
  const response = await requestJson<RawMarkChannelReadResponse | null>('/api/messages/read', {
    method: 'POST',
    body: JSON.stringify({ channelKey })
  });
  return {
    ok: true,
    marked: response?.marked ?? true,
    channelKey: response?.channelKey ?? channelKey
  };
};
