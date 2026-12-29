// [Layer: UserRoles/Features/Pages/RespondersPanel/Shared]
// Responsibility: Slide-over responder-to-responder messaging drawer for RHU, FIRE, PNP Responders and LDRRMO_Admin.
// Supports Command All, Unit Channels, Incident Threads, and Direct Messages with unread badges, pagination,
// colleague @tagging via ColleagueMentionPicker, idempotent clientMessageId retries, and 5s live polling while open.
// Official Cherry (#400014 / #670626) & Warm Ivory (#F7F1EA / #E9D9D0) Stitch design. Universal arrow lambdas (=>). ZERO 'any', ZERO emojis.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  AtSign,
  CheckCheck,
  ChevronLeft,
  ChevronUp,
  CornerDownLeft,
  Loader2,
  MessageSquare,
  Radio,
  RefreshCw,
  Search,
  Send,
  Shield,
  User,
  Users,
  X
} from 'lucide-react';
import {
  fetchChannelMessages,
  fetchMessageChannels,
  generateClientMessageId,
  markMessageChannelRead,
  MessageChannelSummary,
  MessageChannelType,
  ResponderMessageDto,
  sendResponderMessage
} from '@/Endpoints/messagesApi';
import { ColleagueResponderItem } from '@/Endpoints/responderOpsApi';
import { parseUtcTimestamp } from '@/Endpoints/analyticsApi';
import { ColleagueMentionPicker } from '@/Shared/ColleagueMentionPicker';

export interface ResponderMessagesDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  currentUserId?: string;
  currentUserRole: 'admin' | 'responder';
  currentUserUnit?: string;
  onUnreadCountChange?: (totalUnread: number) => void;
}

type ChannelFilterTab = 'ALL' | MessageChannelType;

const ACTIVE_POLL_INTERVAL_MS = 5000;
const PAGE_LIMIT = 50;
const MAX_MESSAGE_LENGTH = 2000;

const CHANNEL_FILTER_TABS: { key: ChannelFilterTab; label: string }[] = [
  { key: 'ALL', label: 'All' },
  { key: 'CommandAll', label: 'All Responders' },
  { key: 'UnitChannel', label: 'Unit' },
  { key: 'IncidentThread', label: 'Incidents' },
  { key: 'Direct', label: 'Direct' }
];

const formatMessageTimestamp = (iso?: string | null): string => {
  if (!iso) return '';
  const parsed = parseUtcTimestamp(iso);
  if (!parsed) return iso;
  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - parsed.getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  const isSameDay = new Date(now).toDateString() === parsed.toDateString();
  if (isSameDay) {
    return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return parsed.toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const normalizeResponderUnit = (rawUnit?: string | null): string => {
  const cleaned = (rawUnit || '').trim().toUpperCase();
  if (!cleaned || cleaned === 'NONE' || cleaned === 'UNASSIGNED') return '';
  if (cleaned === 'RHU' || cleaned.includes('RHU') || cleaned.includes('MEDIC')) return 'RHU';
  if (cleaned === 'FIRE' || cleaned.includes('BFP') || cleaned.includes('FIRE')) return 'FIRE';
  if (cleaned === 'PNP' || cleaned.includes('PNP') || cleaned.includes('POLICE')) return 'PNP';
  if (cleaned === 'LDRRMO' || cleaned.includes('LDRRMO') || cleaned.includes('ADMIN')) return 'LDRRMO';
  return cleaned;
};

const extractUnitFromChannelKey = (channelKey?: string | null): string => {
  if (!channelKey) return '';
  const trimmed = channelKey.trim();
  if (!trimmed.toLowerCase().startsWith('unit:')) return '';
  return normalizeResponderUnit(trimmed.slice(5));
};

const getChannelIcon = (channelType: MessageChannelType) => {
  switch (channelType) {
    case 'CommandAll':
      return Radio;
    case 'UnitChannel':
      return Shield;
    case 'IncidentThread':
      return AlertTriangle;
    case 'Direct':
      return User;
  }
};

const getChannelTypeLabel = (channelType: MessageChannelType): string => {
  switch (channelType) {
    case 'CommandAll':
      return 'All Responders';
    case 'UnitChannel':
      return 'Unit Channel';
    case 'IncidentThread':
      return 'Incident Thread';
    case 'Direct':
      return 'Direct Message';
  }
};

const mergeChronologicalMessages = (
  existing: ResponderMessageDto[],
  incoming: ResponderMessageDto[]
): ResponderMessageDto[] => {
  const byId = new Map<string, ResponderMessageDto>();
  existing.forEach((msg) => byId.set(msg.id, msg));
  incoming.forEach((msg) => byId.set(msg.id, msg));
  return Array.from(byId.values()).sort((a, b) => {
    const rawTimeA = parseUtcTimestamp(a.createdAtUtc)?.getTime() ?? Date.parse(a.createdAtUtc);
    const rawTimeB = parseUtcTimestamp(b.createdAtUtc)?.getTime() ?? Date.parse(b.createdAtUtc);
    const timeA = Number.isNaN(rawTimeA) ? 0 : rawTimeA;
    const timeB = Number.isNaN(rawTimeB) ? 0 : rawTimeB;
    if (timeA !== timeB) return timeA - timeB;
    return a.id.localeCompare(b.id);
  });
};

export const ResponderMessagesDrawer: React.FC<ResponderMessagesDrawerProps> = ({
  isOpen,
  onClose,
  currentUserId = '',
  currentUserRole,
  currentUserUnit = '',
  onUnreadCountChange
}) => {
  const [channels, setChannels] = useState<MessageChannelSummary[]>([]);
  const [activeChannelKey, setActiveChannelKey] = useState<string>('');
  const [filterTab, setFilterTab] = useState<ChannelFilterTab>('ALL');
  const [channelSearch, setChannelSearch] = useState<string>('');
  const [mobileShowThread, setMobileShowThread] = useState<boolean>(false);

  const [messages, setMessages] = useState<ResponderMessageDto[]>([]);
  const [hasMoreOlder, setHasMoreOlder] = useState<boolean>(false);
  const [nextBeforeUtc, setNextBeforeUtc] = useState<string | null>(null);

  const [isLoadingChannels, setIsLoadingChannels] = useState<boolean>(false);
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState<boolean>(false);
  const [isSending, setIsSending] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [draftBody, setDraftBody] = useState<string>('');
  const [replyTarget, setReplyTarget] = useState<ResponderMessageDto | null>(null);
  const [selectedColleagues, setSelectedColleagues] = useState<ColleagueResponderItem[]>([]);
  const [showMentionPicker, setShowMentionPicker] = useState<boolean>(false);

  const pendingClientMessageIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeChannelKeyRef = useRef<string>('');
  const lastMarkedKeyRef = useRef<string>('');
  const isPollInFlightRef = useRef<boolean>(false);

  activeChannelKeyRef.current = activeChannelKey;

  useEffect(() => {
    if (!isOpen || !onUnreadCountChange) return;
    const total = channels.reduce(
      (sum, channel) => sum + Math.max(0, channel.unreadCount || 0),
      0
    );
    onUnreadCountChange(total);
  }, [channels, isOpen, onUnreadCountChange]);

  const acknowledgeChannelRead = useCallback(
    async (channelKey: string) => {
      if (!channelKey) return;
      try {
        await markMessageChannelRead(channelKey);
        setChannels((prev) =>
          prev.map((ch) =>
            ch.channelKey === channelKey ? { ...ch, unreadCount: 0 } : ch
          )
        );
      } catch {
        // Non-blocking read cursor update
      }
    },
    []
  );

  const loadChannels = useCallback(
    async (silent = false): Promise<MessageChannelSummary[]> => {
      if (!silent) {
        setIsLoadingChannels(true);
      }
      try {
        const fetched = await fetchMessageChannels();
        setChannels(fetched);
        setErrorMessage(null);

        if (fetched.length === 0) {
          if (activeChannelKeyRef.current) {
            setActiveChannelKey('');
          }
        } else if (
          !activeChannelKeyRef.current ||
          !fetched.some((c) => c.channelKey === activeChannelKeyRef.current)
        ) {
          const preferred =
            fetched.find((c) => c.channelKey.toLowerCase() === 'command:all') || fetched[0];
          setActiveChannelKey(preferred.channelKey);
        }
        return fetched;
      } catch (err: unknown) {
        if (!silent) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to load responder messaging channels.'
          );
        }
        return [];
      } finally {
        if (!silent) {
          setIsLoadingChannels(false);
        }
      }
    },
    []
  );

  const loadChannelThread = useCallback(
    async (channelKey: string, silent = false) => {
      if (!channelKey) return;
      if (!silent) {
        setIsLoadingMessages(true);
      }
      try {
        const page = await fetchChannelMessages(channelKey, null, PAGE_LIMIT);
        if (activeChannelKeyRef.current !== channelKey) return;

        setMessages((prev) =>
          silent ? mergeChronologicalMessages(prev, page.items) : page.items
        );
        if (!silent) {
          setHasMoreOlder(page.hasMore);
          setNextBeforeUtc(page.nextBeforeUtc ?? null);
        }
        setErrorMessage(null);

        const latestId = page.items.length > 0 ? page.items[page.items.length - 1].id : 'empty';
        const markSignature = `${channelKey}:${latestId}`;
        if (lastMarkedKeyRef.current !== markSignature) {
          lastMarkedKeyRef.current = markSignature;
          await acknowledgeChannelRead(channelKey);
        }
      } catch (err: unknown) {
        if (!silent) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to load messages for this channel.'
          );
        }
      } finally {
        if (!silent) {
          setIsLoadingMessages(false);
        }
      }
    },
    [acknowledgeChannelRead]
  );

  const handleLoadOlder = async (): Promise<void> => {
    if (!activeChannelKey || !hasMoreOlder || !nextBeforeUtc || isLoadingOlder) return;
    setIsLoadingOlder(true);
    try {
      const page = await fetchChannelMessages(activeChannelKey, nextBeforeUtc, PAGE_LIMIT);
      if (activeChannelKeyRef.current !== activeChannelKey) return;
      setMessages((prev) => mergeChronologicalMessages(page.items, prev));
      setHasMoreOlder(page.hasMore);
      setNextBeforeUtc(page.nextBeforeUtc ?? null);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to load older messages.');
    } finally {
      setIsLoadingOlder(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    void loadChannels(false);
  }, [isOpen, loadChannels]);

  useEffect(() => {
    if (!isOpen || !activeChannelKey) return;
    pendingClientMessageIdRef.current = null;
    setMessages([]);
    setHasMoreOlder(false);
    setNextBeforeUtc(null);
    setReplyTarget(null);
    setSelectedColleagues([]);
    setShowMentionPicker(false);
    setErrorMessage(null);
    lastMarkedKeyRef.current = '';
    void loadChannelThread(activeChannelKey, false);
  }, [isOpen, activeChannelKey, loadChannelThread]);

  useEffect(() => {
    if (!isOpen) return;
    let isCancelled = false;

    const runPoll = async () => {
      if (isPollInFlightRef.current) return;
      isPollInFlightRef.current = true;
      try {
        if (activeChannelKeyRef.current) {
          await loadChannelThread(activeChannelKeyRef.current, true);
        }
        if (!isCancelled) {
          await loadChannels(true);
        }
      } finally {
        isPollInFlightRef.current = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void runPoll();
    }, ACTIVE_POLL_INTERVAL_MS);

    return () => {
      isCancelled = true;
      window.clearInterval(intervalId);
    };
  }, [isOpen, loadChannels, loadChannelThread]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : '';
  useEffect(() => {
    if (!isOpen || !lastMessageId) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [isOpen, lastMessageId]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.channelKey === activeChannelKey) ?? null,
    [channels, activeChannelKey]
  );

  const totalUnreadCount = useMemo(
    () => channels.reduce((sum, ch) => sum + Math.max(0, ch.unreadCount || 0), 0),
    [channels]
  );

  const tabUnreadCounts = useMemo(() => {
    const counts: Record<ChannelFilterTab, number> = {
      ALL: 0,
      CommandAll: 0,
      UnitChannel: 0,
      IncidentThread: 0,
      Direct: 0
    };
    channels.forEach((ch) => {
      const u = Math.max(0, ch.unreadCount || 0);
      counts.ALL += u;
      counts[ch.channelType] = (counts[ch.channelType] || 0) + u;
    });
    return counts;
  }, [channels]);

  const filteredChannels = useMemo(() => {
    const query = channelSearch.trim().toLowerCase();
    return channels.filter((ch) => {
      if (filterTab !== 'ALL' && ch.channelType !== filterTab) return false;
      if (!query) return true;
      return (
        ch.title.toLowerCase().includes(query) ||
        ch.subtitle.toLowerCase().includes(query) ||
        ch.channelKey.toLowerCase().includes(query) ||
        (ch.lastMessagePreview || '').toLowerCase().includes(query)
      );
    });
  }, [channels, filterTab, channelSearch]);

  const messageByIdMap = useMemo(() => {
    const map = new Map<string, ResponderMessageDto>();
    messages.forEach((msg) => map.set(msg.id, msg));
    return map;
  }, [messages]);

  const participantNameMap = useMemo(() => {
    const map = new Map<string, string>();
    const selfId = currentUserId.trim().toLowerCase();
    if (selfId) {
      map.set(selfId, 'You');
    }
    channels.forEach((ch) => {
      if (ch.participantUserId && ch.title) {
        map.set(ch.participantUserId.trim().toLowerCase(), ch.title);
      }
    });
    return map;
  }, [channels, currentUserId]);

  const handleSelectChannel = (channelKey: string) => {
    pendingClientMessageIdRef.current = null;
    setSelectedColleagues([]);
    setShowMentionPicker(false);
    setReplyTarget(null);
    setActiveChannelKey(channelKey);
    setMobileShowThread(true);
    setErrorMessage(null);
  };

  const handleSendMessage = async (): Promise<void> => {
    const trimmed = draftBody.trim();
    if (!activeChannelKey || !trimmed || isSending) return;

    if (!pendingClientMessageIdRef.current) {
      pendingClientMessageIdRef.current = generateClientMessageId();
    }
    const clientMessageId = pendingClientMessageIdRef.current;

    setIsSending(true);
    setErrorMessage(null);
    try {
      const created = await sendResponderMessage({
        channelKey: activeChannelKey,
        body: trimmed,
        replyToMessageId: replyTarget?.id ?? null,
        taggedUserIds: selectedColleagues.map((c) => c.id),
        clientMessageId
      });

      pendingClientMessageIdRef.current = null;
      setDraftBody('');
      setReplyTarget(null);
      setSelectedColleagues([]);
      setShowMentionPicker(false);

      setMessages((prev) => mergeChronologicalMessages(prev, [created]));
      void loadChannels(true);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to send message. Press Send to retry safely.'
      );
    } finally {
      setIsSending(false);
    }
  };

  const handleComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleSendMessage();
    }
  };

  if (!isOpen || typeof document === 'undefined') {
    return null;
  }

  const normalizedCurrentUserId = currentUserId.trim().toLowerCase();
  const normalizedUserUnit =
    normalizeResponderUnit(currentUserUnit) ||
    extractUnitFromChannelKey(channels.find((ch) => ch.channelType === 'UnitChannel')?.channelKey);
  const activeChannelUnit =
    activeChannel?.channelType === 'UnitChannel'
      ? extractUnitFromChannelKey(activeChannel.channelKey)
      : '';
  const mentionUnitLabel =
    currentUserRole === 'admin'
      ? activeChannelUnit || 'LDRRMO'
      : normalizedUserUnit || undefined;

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[999998] bg-[#2B010E]/55 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Responder Tactical Messaging"
        className="fixed inset-y-0 right-0 z-[999999] w-full sm:w-[92vw] md:w-[780px] lg:w-[880px] max-w-full bg-[#F7F1EA] text-[#2B010E] shadow-[-16px_0_48px_rgba(43,1,14,0.5)] border-l border-[#670626]/25 flex flex-col overflow-hidden"
        onClick={(e: React.MouseEvent<HTMLElement>) => e.stopPropagation()}
      >
        {/* Top Drawer Header */}
        <header className="flex items-center justify-between gap-3 px-4 py-3.5 bg-[#400014] text-[#F7F1EA] border-b border-[#FFD9DD]/20 flex-shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#670626] border border-[#FFD9DD]/25 flex items-center justify-center flex-shrink-0">
              <MessageSquare className="w-4 h-4 text-[#FFD9DD]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h2 className="text-sm sm:text-base font-black tracking-wide text-[#F7F1EA]">
                  Responder Tactical Comms
                </h2>
                <span className="px-2 py-0.5 rounded-md bg-[#670626] border border-[#FFD9DD]/25 text-[11px] font-mono font-bold text-[#FFD9DD] flex-shrink-0">
                  {currentUserRole === 'admin' ? 'LDRRMO' : normalizedUserUnit || 'RESPONDER'}
                </span>
                {totalUnreadCount > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-[#F7F1EA] text-[#670626] text-[11px] font-mono font-extrabold flex-shrink-0">
                    {totalUnreadCount} Unread
                  </span>
                )}
              </div>
              <p className="text-xs text-[#FFD9DD]/85 truncate">
                Inter-agency coordination across Command, Unit Channels, Incident Threads &amp; Direct Comms
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                void loadChannels(false);
                if (activeChannelKey) {
                  void loadChannelThread(activeChannelKey, false);
                }
              }}
              aria-label="Refresh channels and messages"
              title="Refresh"
              className="p-2 rounded-lg text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${isLoadingChannels || isLoadingMessages ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close responder messaging drawer"
              className="p-2 rounded-lg text-[#FFD9DD] hover:text-[#F7F1EA] hover:bg-[#670626] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Main Split Layout */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Pane: Channel List */}
          <aside
            className={`${
              mobileShowThread ? 'hidden md:flex' : 'flex'
            } w-full md:w-72 lg:w-80 flex-col border-r border-[#670626]/15 bg-[#E9D9D0]/45 flex-shrink-0 min-h-0`}
            aria-label="Messaging Channels"
          >
            {/* Channel Search & Type Filter Tabs */}
            <div className="p-3 space-y-2.5 border-b border-[#670626]/15 bg-[#F7F1EA]/90">
              <div className="relative flex items-center">
                <Search
                  className="w-3.5 h-3.5 text-[#A83B4D] absolute left-3 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="responder-comms-channel-search"
                  name="channelSearch"
                  type="text"
                  value={channelSearch}
                  onChange={(e) => setChannelSearch(e.target.value)}
                  placeholder="Filter channels, units, responders..."
                  aria-label="Filter messaging channels"
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[#FFFBF7] border border-[#670626]/20 text-xs text-[#2B010E] placeholder-[#A83B4D]/70 focus:outline-none focus:border-[#670626]"
                />
              </div>

              <div className="flex flex-wrap gap-1">
                {CHANNEL_FILTER_TABS.map((tab) => {
                  const isActive = filterTab === tab.key;
                  const tabUnread = tabUnreadCounts[tab.key] || 0;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setFilterTab(tab.key)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold transition-colors cursor-pointer inline-flex items-center gap-1 ${
                        isActive
                          ? 'bg-[#670626] text-[#F7F1EA] shadow-sm'
                          : 'bg-[#E9D9D0] text-[#670626] hover:bg-[#670626]/15'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {tabUnread > 0 && (
                        <span
                          className={`px-1 rounded text-[10px] ${
                            isActive
                              ? 'bg-[#F7F1EA] text-[#670626]'
                              : 'bg-[#670626] text-[#F7F1EA]'
                          }`}
                        >
                          {tabUnread}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Channel Items */}
            <div className="flex-1 overflow-y-auto divide-y divide-[#670626]/10">
              {isLoadingChannels && channels.length === 0 ? (
                <div className="p-6 flex flex-col items-center justify-center gap-2 text-[#670626]">
                  <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
                  <span className="text-xs font-mono font-semibold">Loading channels...</span>
                </div>
              ) : filteredChannels.length === 0 ? (
                <div className="p-6 text-center text-xs font-mono text-[#A83B4D]">
                  No channels match your current filter.
                </div>
              ) : (
                filteredChannels.map((channel) => {
                  const Icon = getChannelIcon(channel.channelType);
                  const isSelected = channel.channelKey === activeChannelKey;
                  return (
                    <button
                      key={channel.channelKey}
                      type="button"
                      onClick={() => handleSelectChannel(channel.channelKey)}
                      className={`w-full text-left px-3 py-3 transition-colors cursor-pointer flex items-start gap-2.5 ${
                        isSelected
                          ? 'bg-[#670626] text-[#F7F1EA]'
                          : 'bg-transparent hover:bg-[#E9D9D0]/80 text-[#2B010E]'
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5 border ${
                          isSelected
                            ? 'bg-[#400014] border-[#FFD9DD]/30 text-[#FFD9DD]'
                            : 'bg-[#F7F1EA] border-[#670626]/20 text-[#670626]'
                        }`}
                      >
                        <Icon className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className={`text-xs font-extrabold truncate ${
                              isSelected ? 'text-[#F7F1EA]' : 'text-[#2B010E]'
                            }`}
                          >
                            {channel.title}
                          </span>
                          {channel.unreadCount > 0 && (
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-extrabold flex-shrink-0 ${
                                isSelected
                                  ? 'bg-[#F7F1EA] text-[#670626]'
                                  : 'bg-[#670626] text-[#F7F1EA]'
                              }`}
                            >
                              {channel.unreadCount}
                            </span>
                          )}
                        </div>
                        <p
                          className={`text-[11px] truncate mt-0.5 ${
                            isSelected ? 'text-[#FFD9DD]/90' : 'text-[#A83B4D]'
                          }`}
                        >
                          {channel.lastMessagePreview || channel.subtitle}
                        </p>
                        <div className="flex items-center justify-between gap-2 mt-1">
                          <span
                            className={`text-[10px] font-mono uppercase tracking-wider ${
                              isSelected ? 'text-[#FFD9DD]/75' : 'text-[#670626]/65'
                            }`}
                          >
                            {getChannelTypeLabel(channel.channelType)}
                          </span>
                          {channel.lastMessageAtUtc && (
                            <span
                              className={`text-[10px] font-mono flex-shrink-0 ${
                                isSelected ? 'text-[#FFD9DD]/80' : 'text-[#A83B4D]/80'
                              }`}
                            >
                              {formatMessageTimestamp(channel.lastMessageAtUtc)}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Pane: Active Channel Thread & Composer */}
          <div
            className={`${
              mobileShowThread ? 'flex' : 'hidden md:flex'
            } flex-1 flex-col min-w-0 min-h-0 bg-[#F7F1EA]`}
          >
            {/* Active Channel Header */}
            <div className="px-4 py-3 bg-[#E9D9D0]/75 border-b border-[#670626]/15 flex items-center justify-between gap-2 flex-shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileShowThread(false)}
                  aria-label="Back to channel list"
                  className="md:hidden p-1.5 rounded-lg bg-[#F7F1EA] text-[#670626] border border-[#670626]/20 cursor-pointer flex-shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-black text-[#670626] truncate">
                      {activeChannel?.title || 'Select a channel'}
                    </h3>
                    {activeChannel && (
                      <span className="px-2 py-0.5 rounded-md bg-[#F7F1EA] border border-[#670626]/20 text-[10px] font-mono font-bold text-[#670626] uppercase flex-shrink-0">
                        {getChannelTypeLabel(activeChannel.channelType)}
                      </span>
                    )}
                  </div>
                  {activeChannel && (
                    <p className="text-xs text-[#A83B4D] truncate">{activeChannel.subtitle}</p>
                  )}
                </div>
              </div>

              {activeChannel && (
                <button
                  type="button"
                  onClick={() => {
                    void acknowledgeChannelRead(activeChannel.channelKey);
                  }}
                  title="Mark channel read"
                  className="px-2.5 py-1 rounded-lg bg-[#F7F1EA] hover:bg-[#670626] text-[#670626] hover:text-[#F7F1EA] border border-[#670626]/20 text-[11px] font-mono font-bold inline-flex items-center gap-1 transition-colors cursor-pointer flex-shrink-0"
                >
                  <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Read</span>
                </button>
              )}
            </div>

            {/* Error Banner */}
            {errorMessage && (
              <div
                role="alert"
                className="mx-4 mt-3 px-3 py-2 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs font-mono flex items-center justify-between gap-2 flex-shrink-0"
              >
                <span>{errorMessage}</span>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  aria-label="Dismiss error"
                  className="p-0.5 rounded hover:bg-rose-200/70 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Thread Messages List */}
            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 min-h-0">
              {hasMoreOlder && (
                <div className="flex justify-center pb-1">
                  <button
                    type="button"
                    disabled={isLoadingOlder}
                    onClick={() => {
                      void handleLoadOlder();
                    }}
                    className="px-3 py-1.5 rounded-xl bg-[#E9D9D0] hover:bg-[#670626] text-[#670626] hover:text-[#F7F1EA] border border-[#670626]/20 text-xs font-mono font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isLoadingOlder ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{isLoadingOlder ? 'Loading older...' : 'Load older messages'}</span>
                  </button>
                </div>
              )}

              {isLoadingMessages && messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-[#670626] py-12">
                  <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
                  <span className="text-xs font-mono font-semibold">Syncing tactical thread...</span>
                </div>
              ) : !activeChannel ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-[#A83B4D] py-12 text-center">
                  <MessageSquare className="w-8 h-8 text-[#670626]/50" aria-hidden="true" />
                  <p className="text-sm font-bold text-[#670626]">Select a Channel</p>
                  <p className="text-xs max-w-xs">
                    Choose All Responders, your Unit channel, an Incident thread, or a Direct Message.
                  </p>
                </div>
              ) : messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-[#A83B4D] py-12 text-center">
                  <Radio className="w-8 h-8 text-[#670626]/45" aria-hidden="true" />
                  <p className="text-sm font-bold text-[#670626]">No messages in this channel yet</p>
                  <p className="text-xs max-w-xs">
                    Send the first coordination update to {activeChannel.title}.
                  </p>
                </div>
              ) : (
                messages.map((msg) => {
                  const isOwnMessage =
                    Boolean(normalizedCurrentUserId) &&
                    msg.senderId.trim().toLowerCase() === normalizedCurrentUserId;
                  const repliedMessage = msg.replyToMessageId
                    ? messageByIdMap.get(msg.replyToMessageId)
                    : undefined;

                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isOwnMessage ? 'items-end' : 'items-start'}`}
                    >
                      <div className="flex items-center gap-1.5 mb-1 px-1">
                        <span className="text-xs font-extrabold text-[#2B010E]">
                          {isOwnMessage ? 'You' : msg.senderName}
                        </span>
                        {msg.senderUnit && (
                          <span className="px-1.5 py-0.5 rounded bg-[#E9D9D0] border border-[#670626]/20 text-[10px] font-mono font-bold text-[#670626] uppercase">
                            {msg.senderUnit}
                          </span>
                        )}
                        <span className="text-[10px] font-mono text-[#A83B4D]">
                          {formatMessageTimestamp(msg.createdAtUtc)}
                        </span>
                      </div>

                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 shadow-sm border ${
                          isOwnMessage
                            ? 'bg-[#670626] text-[#F7F1EA] border-[#4A041A] rounded-tr-sm'
                            : 'bg-[#FFFBF7] text-[#2B010E] border-[#670626]/20 rounded-tl-sm'
                        }`}
                      >
                        {msg.replyToMessageId && (
                          <div
                            className={`mb-2 px-2.5 py-1.5 rounded-lg border-l-2 text-[11px] ${
                              isOwnMessage
                                ? 'bg-[#400014]/70 border-[#FFD9DD] text-[#FFD9DD]'
                                : 'bg-[#E9D9D0]/70 border-[#670626] text-[#670626]'
                            }`}
                          >
                            {repliedMessage ? (
                              <>
                                <span className="font-bold">{repliedMessage.senderName}: </span>
                                <span className="line-clamp-1">{repliedMessage.body}</span>
                              </>
                            ) : (
                              <span className="italic opacity-85">Replying to an earlier message</span>
                            )}
                          </div>
                        )}

                        <p className="text-sm whitespace-pre-wrap break-words leading-relaxed">
                          {msg.body}
                        </p>

                        <div className="mt-1.5 flex items-center justify-between gap-3">
                          {msg.taggedUserIds.length > 0 ? (() => {
                            const resolvedNames = msg.taggedUserIds
                              .map((uid) => participantNameMap.get(uid.trim().toLowerCase()))
                              .filter((n): n is string => Boolean(n));
                            const summaryText =
                              resolvedNames.length > 0
                                ? `${resolvedNames.slice(0, 3).map((n) => `@${n}`).join(', ')}${
                                    msg.taggedUserIds.length > 3
                                      ? ` +${msg.taggedUserIds.length - 3}`
                                      : ''
                                  }`
                                : `${msg.taggedUserIds.length} ${
                                    msg.taggedUserIds.length === 1 ? 'colleague tagged' : 'colleagues tagged'
                                  }`;
                            return (
                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-mono font-bold ${
                                  isOwnMessage ? 'text-[#FFD9DD]' : 'text-[#A83B4D]'
                                }`}
                              >
                                <Users className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                                <span className="truncate max-w-[220px]">{summaryText}</span>
                              </span>
                            );
                          })() : (
                            <span />
                          )}

                          <button
                            type="button"
                            onClick={() => setReplyTarget(msg)}
                            className={`inline-flex items-center gap-1 text-[10px] font-mono font-bold cursor-pointer transition-opacity opacity-75 hover:opacity-100 ${
                              isOwnMessage ? 'text-[#FFD9DD]' : 'text-[#670626]'
                            }`}
                          >
                            <CornerDownLeft className="w-3 h-3" aria-hidden="true" />
                            <span>Reply</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer Area */}
            <div className="p-3 bg-[#E9D9D0]/65 border-t border-[#670626]/15 space-y-2 flex-shrink-0">
              {replyTarget && (
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#F7F1EA] border border-[#670626]/20 text-xs">
                  <div className="min-w-0 truncate">
                    <span className="font-mono font-bold text-[#670626]">
                      Replying to {replyTarget.senderName}:{' '}
                    </span>
                    <span className="text-[#A83B4D]">{replyTarget.body}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTarget(null)}
                    aria-label="Cancel reply"
                    className="p-0.5 rounded hover:bg-[#E9D9D0] text-[#670626] cursor-pointer flex-shrink-0"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {showMentionPicker && (
                <div className="p-2.5 rounded-xl bg-[#F7F1EA] border border-[#670626]/20 max-h-[140px] sm:max-h-[155px] overflow-y-auto">
                  <ColleagueMentionPicker
                    unitLabel={mentionUnitLabel}
                    currentUserId={currentUserId}
                    defaultOpen
                    selectedColleagues={selectedColleagues}
                    onChange={setSelectedColleagues}
                    disabled={isSending || !activeChannelKey}
                    label="Tag Colleagues in Message"
                  />
                </div>
              )}

              <div className="flex items-end gap-2">
                <div className="flex-1 flex flex-col gap-1.5">
                  <textarea
                    id="responder-comms-composer-input"
                    name="messageBody"
                    rows={2}
                    maxLength={MAX_MESSAGE_LENGTH}
                    value={draftBody}
                    disabled={isSending || !activeChannelKey}
                    onChange={(e) => {
                      setDraftBody(e.target.value);
                      if (!e.target.value.trim()) {
                        pendingClientMessageIdRef.current = null;
                      }
                    }}
                    onKeyDown={handleComposerKeyDown}
                    placeholder={
                      activeChannel
                        ? `Message ${activeChannel.title}... (Enter to send, Shift+Enter for new line)`
                        : 'Select a channel to compose a message...'
                    }
                    aria-label="Compose responder message"
                    className="w-full resize-none px-3 py-2 rounded-xl bg-[#FFFBF7] border border-[#670626]/25 text-sm text-[#2B010E] placeholder-[#A83B4D]/70 focus:outline-none focus:border-[#670626] focus:ring-2 focus:ring-[#A83B4D]/25 disabled:opacity-55"
                  />
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <button
                      type="button"
                      disabled={isSending || !activeChannelKey}
                      onClick={() => setShowMentionPicker((prev) => !prev)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 ${
                        showMentionPicker || selectedColleagues.length > 0
                          ? 'bg-[#670626] text-[#F7F1EA] border-[#670626]'
                          : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:bg-[#E9D9D0]'
                      }`}
                    >
                      <AtSign className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {selectedColleagues.length > 0
                          ? `Tagged (${selectedColleagues.length})`
                          : 'Tag Colleagues'}
                      </span>
                    </button>

                    <span className="text-[11px] font-mono text-[#A83B4D]">
                      {draftBody.length}/{MAX_MESSAGE_LENGTH}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isSending || !activeChannelKey || draftBody.trim().length === 0}
                  onClick={() => {
                    void handleSendMessage();
                  }}
                  aria-label="Send message"
                  className="px-4 py-2.5 rounded-xl bg-[#670626] hover:bg-[#4A041A] text-[#F7F1EA] font-bold text-xs font-mono inline-flex items-center gap-1.5 shadow-md transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed self-start"
                >
                  {isSending ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="w-4 h-4" aria-hidden="true" />
                  )}
                  <span>Send</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>,
    document.body
  );
};

export default ResponderMessagesDrawer;
