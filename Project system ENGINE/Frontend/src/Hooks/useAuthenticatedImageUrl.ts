// [Layer: Hooks]
// Responsibility: Resolves protected backend image URLs (such as /api/users/{id}/captures/avatar)
// via authenticated fetch + Blob object URLs with automatic AbortController and URL.revokeObjectURL cleanup.
// Strictly 100% arrow functions (=>), ZERO 'any'.

import { useEffect, useState } from 'react';
import { getApiBaseUrl, getAuthToken } from '@/Endpoints/apiClient';

interface CachedObjectUrl {
  requestKey: string;
  objectUrl: string;
}

export const getAuthenticatedMediaHeaders = (): Record<string, string> => {
  const token = getAuthToken();
  return token
    ? {
        Authorization: `Bearer ${token}`,
        'X-Session-Token': token
      }
    : {};
};

const isDirectPassthroughUrl = (url: string): boolean =>
  url.startsWith('data:') ||
  url.startsWith('blob:') ||
  ((url.startsWith('http://') || url.startsWith('https://')) && !url.includes('/api/'));

export const buildAuthenticatedMediaUrl = (rawUrl: string, cacheKey?: number | string): string => {
  const baseUrl = getApiBaseUrl();
  const resolvedBase = rawUrl.startsWith('/') && baseUrl ? `${baseUrl}${rawUrl}` : rawUrl;
  if (cacheKey === undefined || cacheKey === '') {
    return resolvedBase;
  }
  const separator = resolvedBase.includes('?') ? '&' : '?';
  return `${resolvedBase}${separator}v=${encodeURIComponent(String(cacheKey))}`;
};

export const useAuthenticatedImageUrl = (
  rawUrl: string | null | undefined,
  cacheKey?: number | string
): string | null => {
  const trimmedUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const shouldPassthrough = Boolean(trimmedUrl && isDirectPassthroughUrl(trimmedUrl));
  const shouldFetchAuthenticated = Boolean(
    trimmedUrl && !shouldPassthrough && (trimmedUrl.includes('/api/') || trimmedUrl.startsWith('/'))
  );
  const requestKey = shouldFetchAuthenticated ? `${trimmedUrl}::${cacheKey ?? ''}` : '';

  const [cachedObjectUrl, setCachedObjectUrl] = useState<CachedObjectUrl | null>(null);

  useEffect(() => {
    if (!shouldFetchAuthenticated || !trimmedUrl) {
      setCachedObjectUrl(null);
      return;
    }

    const controller = new AbortController();
    let activeObjectUrl: string | null = null;
    const fetchUrl = buildAuthenticatedMediaUrl(trimmedUrl, cacheKey);

    const loadAuthenticatedImage = async (): Promise<void> => {
      try {
        const response = await fetch(fetchUrl, {
          method: 'GET',
          credentials: 'include',
          headers: getAuthenticatedMediaHeaders(),
          signal: controller.signal
        });

        if (!response.ok) {
          if (!controller.signal.aborted) {
            setCachedObjectUrl(null);
          }
          return;
        }

        const blob = await response.blob();
        if (controller.signal.aborted || blob.size === 0) {
          if (!controller.signal.aborted) {
            setCachedObjectUrl(null);
          }
          return;
        }

        const objectUrl = URL.createObjectURL(blob);
        if (controller.signal.aborted) {
          URL.revokeObjectURL(objectUrl);
          return;
        }

        activeObjectUrl = objectUrl;
        setCachedObjectUrl({ requestKey, objectUrl });
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (!controller.signal.aborted) {
          setCachedObjectUrl(null);
        }
      }
    };

    void loadAuthenticatedImage();

    return () => {
      controller.abort();
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
        activeObjectUrl = null;
      }
    };
  }, [shouldFetchAuthenticated, trimmedUrl, cacheKey, requestKey]);

  if (!trimmedUrl) {
    return null;
  }

  if (shouldPassthrough) {
    return trimmedUrl;
  }

  if (shouldFetchAuthenticated) {
    return cachedObjectUrl && cachedObjectUrl.requestKey === requestKey
      ? cachedObjectUrl.objectUrl
      : null;
  }

  return trimmedUrl;
};

export default useAuthenticatedImageUrl;
