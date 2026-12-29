// [Layer: Endpoints]
// Responsibility: Base HTTP fetch client configuring credentials, headers, and error parsing.
// DO NOT hardcode external API URLs; rely on relative /api proxies or dynamic environment configuration.

export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export const getApiBaseUrl = (): string => {
  if (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) {
    return (import.meta.env.VITE_API_BASE_URL as string).replace(/\/$/, '');
  }
  return '';
};

const getPortalMode = (): string =>
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_PORTAL_MODE
    ? (import.meta.env.VITE_PORTAL_MODE as string).trim().toLowerCase()
    : 'all';

const getUnreachableErrorMessage = (status?: number): string => {
  const activeBaseUrl = getApiBaseUrl();
  const isLocalHost =
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1', '::1'].includes((window.location.hostname || '').toLowerCase());

  if (activeBaseUrl || !isLocalHost) {
    const targetLabel = activeBaseUrl || 'backend API';
    if (status === 502 || status === 503) {
      return `Unable to reach ${targetLabel} (HTTP ${status}). The backend service may be waking up or temporarily unavailable; please retry shortly.`;
    }
    return `Unable to reach ${targetLabel}. Please verify your connection and that the backend service is online.`;
  }

  if (status === 502 || status === 503) {
    return 'Backend API is unreachable on port 1999. Please launch the backend with ".\\start.ps1 start".';
  }
  return 'Backend API is unreachable. Ensure .NET backend is running on port 1999 (run ".\\start.ps1 start" or ".\\start.ps1 -Dev").';
};

export const getAuthToken = (): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    // 1. Tab-isolated session storage (100% Highest Priority)
    const sessionToken = sessionStorage.getItem('resqtrack_token');
    if (sessionToken && sessionToken.trim() !== '') {
      return sessionToken;
    }

    // 2. Active tab unit-specific token (RHU Medic, BFP Fire, PNP Police)
    const tabUnit = (sessionStorage.getItem('resqtrack_unit') || '').toLowerCase().trim();
    if (tabUnit && tabUnit !== 'none') {
      const unitToken = localStorage.getItem(`resqtrack_token_${tabUnit}`);
      if (unitToken && unitToken.trim() !== '') {
        return unitToken;
      }
    }

    // 3. Port-scoped local storage
    const port = window.location.port;
    const isAdminPortal = getPortalMode() === 'admin' || port === '1996';
    if (isAdminPortal) {
      const adminToken =
        (port ? localStorage.getItem(`resqtrack_token_${port}`) : null) ||
        localStorage.getItem('resqtrack_token_1996');
      if (adminToken && adminToken.trim() !== '') {
        return adminToken;
      }
    }

    if (port) {
      const portToken = localStorage.getItem(`resqtrack_token_${port}`);
      if (portToken && portToken.trim() !== '') {
        return portToken;
      }
      const localToken = localStorage.getItem('resqtrack_token');
      if (localToken && localToken.trim() !== '') {
        return localToken;
      }
    } else {
      // 4. Standard port (80/443 where window.location.port === ''):
      // Fallback across role-port keys and resqtrack_token only when unambiguous.
      const fallbackKeys = [
        'resqtrack_token_1998',
        'resqtrack_token_1997',
        'resqtrack_token_1996',
        'resqtrack_token'
      ];
      const candidates = fallbackKeys
        .map((key) => (localStorage.getItem(key) || '').trim())
        .filter((val) => val !== '');
      const uniqueCandidates = Array.from(new Set(candidates));
      if (uniqueCandidates.length === 1) {
        return uniqueCandidates[0];
      }
    }
  } catch {
    // Storage access safeguard
  }
  return null;
};

export const clearStalePortTokens = (): void => {
  if (typeof window === 'undefined') return;
  try {
    const port = window.location.port || (getPortalMode() === 'admin' ? '1996' : '1998');
    const tabUnit = (sessionStorage.getItem('resqtrack_unit') || '').toLowerCase().trim();
    sessionStorage.removeItem('resqtrack_token');
    sessionStorage.removeItem('resqtrack_session');
    sessionStorage.removeItem('resqtrack_user');
    if (tabUnit && tabUnit !== 'none') {
      localStorage.removeItem(`resqtrack_token_${tabUnit}`);
      localStorage.removeItem(`resqtrack_session_${tabUnit}`);
      localStorage.removeItem(`resqtrack_user_${tabUnit}`);
    }
    localStorage.removeItem(`resqtrack_token_${port}`);
    localStorage.removeItem(`resqtrack_session_${port}`);
    localStorage.removeItem(`resqtrack_user_${port}`);
    localStorage.removeItem('resqtrack_token');
  } catch {
    // Storage cleanup safeguard
  }
};

export const requestJson = async <T>(url: string, options: RequestInit = {}): Promise<T> => {
  const executeFetch = async (overrideToken?: string | null): Promise<Response> => {
    const token = overrideToken !== undefined ? overrideToken : getAuthToken();
    const defaultHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(token
        ? {
            'Authorization': `Bearer ${token}`,
            'X-Session-Token': token
          }
        : {})
    };
    const baseUrl = getApiBaseUrl();
    const resolvedUrl = url.startsWith('/') && baseUrl ? `${baseUrl}${url}` : url;
    return fetch(resolvedUrl, {
      ...options,
      credentials: 'include',
      headers: { ...defaultHeaders, ...options.headers }
    });
  };

  let response: Response;
  try {
    response = await executeFetch();
    const isAuthAttempt =
      url.includes('/login') || url.includes('/biometric-login') || url.includes('/register') || url.includes('/logout');
    if (response.status === 401 && !isAuthAttempt) {
      clearStalePortTokens();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('resqtrack:auth-expired'));
      }
    }
  } catch (err: unknown) {
    const rawError = err instanceof Error ? err.message : String(err);
    throw new ApiError(getUnreachableErrorMessage(), 0, { raw: rawError });
  }

  const contentType = response.headers.get('content-type') || '';
  const isJsonResponse =
    contentType.includes('application/json') || contentType.includes('application/problem+json');
  const data = isJsonResponse ? await response.json().catch(() => null) : null;

  if (!response.ok) {
    const payload = data as {
      message?: string;
      error?: string;
      detail?: string;
      title?: string;
      errors?: Record<string, string[] | string>;
    } | null;

    const validationMessages: string[] = [];
    if (payload?.errors && typeof payload.errors === 'object') {
      for (const value of Object.values(payload.errors)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'string' && item.trim() !== '') {
              validationMessages.push(item.trim());
            }
          }
        } else if (typeof value === 'string' && value.trim() !== '') {
          validationMessages.push(value.trim());
        }
      }
    }

    const baseMessage = payload?.message || payload?.error || payload?.detail || payload?.title;
    let errorMsg: string | undefined;
    if (validationMessages.length > 0) {
      const joinedValidation = validationMessages.join('; ');
      errorMsg =
        baseMessage && !joinedValidation.includes(baseMessage)
          ? `${baseMessage}: ${joinedValidation}`
          : joinedValidation;
    } else {
      errorMsg = baseMessage;
    }

    if (!errorMsg) {
      if (response.status === 401) {
        errorMsg = 'Session expired or unauthorized. Please sign in again.';
      } else if (response.status === 502 || response.status === 503) {
        errorMsg = getUnreachableErrorMessage(response.status);
      } else {
        errorMsg = `HTTP error ${response.status}`;
      }
    } else if (
      import.meta.env?.DEV &&
      payload?.error &&
      payload?.message &&
      payload.error !== payload.message &&
      !payload.message.includes(payload.error)
    ) {
      errorMsg = `${payload.message} (${payload.error})`;
    }
    throw new ApiError(errorMsg, response.status, data);
  }

  return data as T;
};
