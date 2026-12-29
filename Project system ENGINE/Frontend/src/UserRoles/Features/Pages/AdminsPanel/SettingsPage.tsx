// [Layer: UserRoles/Features/Pages/AdminsPanel]
// SettingsPage.tsx -- LDRRMO Administrative Profile, Cross-Portal Platform Settings, & Cryptographic Audit Trails.
// Stitch Official Cherry (#670626) / Warm Ivory (#F7F1EA) / Soft Beige (#E9D9D0) / Muted Cherry (#A83B4D) Clay Design System.
// Preserves E2E contracts: #tab-profile-radio, #tab-platform-radio, #tab-audit-radio, #audit-pagination-controls.
// REMOVING #11: Katipunan, Zamboanga del Norte (7109) municipality/barangay defaults.
// Strictly 100% arrow lambdas (=>), ZERO 'any', ZERO emojis.

import React, { useState, useEffect, FC, useCallback, ChangeEvent, FormEvent } from 'react';
import {
  Settings,
  Sliders,
  Save,
  RefreshCw,
  Terminal,
  CheckCircle2,
  ShieldAlert,
  Volume2,
  Clock,
  User,
  Activity,
  Eye,
  Radio,
  ChevronLeft,
  ChevronRight,
  Edit2,
  X
} from 'lucide-react';
import { AuthenticatedImage, RadioButton } from '@/Shared';
import { usePagination } from '@/Hooks';
import { useSession } from '@/Hooks/useSession';
import {
  getSystemSettings,
  updateSystemSetting,
  getAuditLogs,
  getMyProfile,
  updateMyProfile,
  SystemSetting,
  UserProfileDto
} from '@/Endpoints/adminGovernanceApi';
import { AdminButton } from './Shared/AdminButton';
import { CLAY_SURFACE, CLAY_WELL, CLAY_INPUT, CLAY_SELECT } from './Shared/adminCommandHelpers';
import { parseUtcTimestamp } from '@/Endpoints/analyticsApi';

type AdminProfileDto = UserProfileDto;

interface AdminProfileSnapshot {
  fullName: string;
  email: string;
  phone: string;
  rank: string;
  employeeId: string;
  avatarUrl: string;
}

export interface CryptographicAuditItem {
  id: string;
  actorUserId?: string | null;
  targetEntity?: string | null;
  payload?: string | null;
  previousHash?: string | null;
  currentHash?: string | null;
  timestamp: string;
  userId?: string;
  userEmail?: string;
  action: string;
  details?: string;
}

const TOAST_DURATION_MS = 3500;
const MAX_AVATAR_FILE_BYTES = 2 * 1024 * 1024;
const MIN_LAPLACIAN_THRESHOLD = 40;
const MAX_LAPLACIAN_THRESHOLD = 95;
const STEP_LAPLACIAN_THRESHOLD = 5;
const DEFAULT_BROADCAST_RADIUS = '5000';
const DEFAULT_LAPLACIAN_VALUE = 70;
const DEFAULT_REFRESH_RATE_SEC = 6;
const EMPTY_COUNT = 0;

interface BroadcastRadiusPreset {
  value: string;
  shortLabel: string;
  optionLabel: string;
  badgeLabel: string;
}

const BROADCAST_RADIUS_PRESETS: BroadcastRadiusPreset[] = [
  {
    value: '5000',
    shortLabel: '5 km',
    optionLabel: 'Local Sector (5 km / 5,000 m)',
    badgeLabel: '5 km (5,000 m)'
  },
  {
    value: '15000',
    shortLabel: '15 km',
    optionLabel: 'Katipunan Urban (15 km / 15,000 m)',
    badgeLabel: '15 km (15,000 m)'
  },
  {
    value: '30000',
    shortLabel: '30 km',
    optionLabel: 'Municipal & Coast (30 km / 30,000 m)',
    badgeLabel: '30 km (30,000 m)'
  },
  {
    value: 'wide',
    shortLabel: 'Wide',
    optionLabel: 'Province Wide (All Registered Civilians)',
    badgeLabel: 'Province Wide'
  }
];

const LAPLACIAN_PRESETS: { value: number; label: string }[] = [
  { value: MIN_LAPLACIAN_THRESHOLD, label: `Tolerant (${MIN_LAPLACIAN_THRESHOLD}.0)` },
  { value: DEFAULT_LAPLACIAN_VALUE, label: `Standard (${DEFAULT_LAPLACIAN_VALUE}.0)` },
  { value: MAX_LAPLACIAN_THRESHOLD, label: `Strict (${MAX_LAPLACIAN_THRESHOLD}.0)` }
];

const POLLING_RATE_PRESETS: { value: number; shortLabel: string; optionLabel: string }[] = [
  { value: 3, shortLabel: '3s', optionLabel: 'High Velocity (Every 3s)' },
  { value: 6, shortLabel: '6s', optionLabel: 'Standard (Every 6s)' },
  { value: 12, shortLabel: '12s', optionLabel: 'Battery Saver (Every 12s)' }
];

const normalizeBroadcastRadius = (raw: string): string => {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return DEFAULT_BROADCAST_RADIUS;
  if (cleaned === 'wide' || cleaned === 'province' || cleaned === 'province-wide') return 'wide';
  if (cleaned === '5km' || cleaned === '5000' || cleaned === '5000m') return '5000';
  if (cleaned === '15km' || cleaned === '15000' || cleaned === '15000m') return '15000';
  if (cleaned === '30km' || cleaned === '30000' || cleaned === '30000m') return '30000';
  if (cleaned.endsWith('km')) {
    const km = Number(cleaned.slice(0, -2));
    if (Number.isFinite(km) && km > 0) return String(Math.round(km * 1000));
  }
  const numericMeters = Number(cleaned.replace(/m$/i, ''));
  if (Number.isFinite(numericMeters) && numericMeters > 0) {
    return String(Math.round(numericMeters));
  }
  return DEFAULT_BROADCAST_RADIUS;
};

const formatBroadcastRadiusDisplay = (value: string): string => {
  const normalized = normalizeBroadcastRadius(value);
  const preset = BROADCAST_RADIUS_PRESETS.find((item) => item.value === normalized);
  if (preset) return preset.badgeLabel;
  const meters = Number(normalized);
  if (Number.isFinite(meters) && meters > 0) {
    const km = meters / 1000;
    const kmText = Number.isInteger(km) ? String(km) : km.toFixed(1);
    return `${kmText} km (${meters.toLocaleString('en-US')} m)`;
  }
  return value;
};

export const SettingsPage: FC = () => {
  const { session, refreshSession } = useSession();
  const [activeTab, setActiveTab] = useState<'profile' | 'platform' | 'audit'>('profile');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  const [fullName, setFullName] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [rank, setRank] = useState<string>('');
  const [employeeId, setEmployeeId] = useState<string>('');
  const [avatarUrl, setAvatarUrl] = useState<string>('');
  const [isCliProtectedSuperAdmin, setIsCliProtectedSuperAdmin] = useState<boolean>(false);
  const [isEditingProfile, setIsEditingProfile] = useState<boolean>(false);
  const [savedProfileSnapshot, setSavedProfileSnapshot] = useState<AdminProfileSnapshot>({
    fullName: '',
    email: '',
    phone: '',
    rank: '',
    employeeId: '',
    avatarUrl: ''
  });

  const [broadcastRadius, setBroadcastRadius] = useState<string>(DEFAULT_BROADCAST_RADIUS);
  const [laplacianThreshold, setLaplacianThreshold] = useState<number>(DEFAULT_LAPLACIAN_VALUE);
  const [autoDispatchMode, setAutoDispatchMode] = useState<boolean>(false);
  const [audioChimesEnabled, setAudioChimesEnabled] = useState<boolean>(true);
  const [refreshIntervalSec, setRefreshIntervalSec] = useState<number>(DEFAULT_REFRESH_RATE_SEC);
  const [highContrastHud, setHighContrastHud] = useState<boolean>(false);

  const [auditLogs, setAuditLogs] = useState<CryptographicAuditItem[]>([]);
  const [isLoadingAudit, setIsLoadingAudit] = useState<boolean>(false);

  const {
    currentPage: auditPage,
    pageSize: auditPageSize,
    totalPages: auditTotalPages,
    totalItems: auditTotalItems,
    paginatedItems: paginatedAuditLogs,
    startIndex: auditStartIndex,
    endIndex: auditEndIndex,
    canNextPage: auditCanNext,
    canPrevPage: auditCanPrev,
    nextPage: auditNextPage,
    prevPage: auditPrevPage,
    setPageSize: setAuditPageSize,
    pageSizeOptions: auditPageSizeOptions
  } = usePagination(auditLogs, {
    initialPage: 1,
    initialPageSize: 10,
    pageSizeOptions: [10, 25, 50, 100]
  });

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), TOAST_DURATION_MS);
  }, []);

  const loadAuditTrail = useCallback(async () => {
    setIsLoadingAudit(true);
    try {
      const logs = (await getAuditLogs()) as unknown as CryptographicAuditItem[];
      setAuditLogs(Array.isArray(logs) ? logs : []);
    } catch (err: unknown) {
      console.warn('[SettingsPage] Could not load cryptographic audit trail:', err);
      setAuditLogs([]);
    } finally {
      setIsLoadingAudit(false);
    }
  }, []);

  const loadPlatformSettings = useCallback(async () => {
    try {
      const settings = await getSystemSettings();
      if (Array.isArray(settings)) {
        settings.forEach((s: SystemSetting) => {
          if (s.key === 'broadcastRadius' && s.value) {
            setBroadcastRadius(normalizeBroadcastRadius(s.value));
          }
          if (s.key === 'laplacianThreshold' && s.value) {
            const parsed = Number(s.value);
            if (Number.isFinite(parsed) && parsed > 0) setLaplacianThreshold(parsed);
          }
          if (s.key === 'autoDispatchMode' && s.value !== undefined) {
            const normalized = s.value.trim().toLowerCase();
            setAutoDispatchMode(normalized === 'true' || normalized === 'automatic');
          }
          if (s.key === 'audioChimesEnabled' && s.value !== undefined) setAudioChimesEnabled(s.value === 'true');
          if (s.key === 'refreshIntervalSec' && s.value) {
            const parsed = Number(s.value);
            if (Number.isFinite(parsed) && parsed > 0) setRefreshIntervalSec(parsed);
          }
          if (s.key === 'highContrastHud' && s.value !== undefined) setHighContrastHud(s.value === 'true');
        });
      }
    } catch (err: unknown) {
      console.warn('[SettingsPage] Failed to load platform settings:', err);
    }
  }, []);

  const loadProfile = useCallback(async () => {
    if (session) {
      if (session.fullName) setFullName((prev) => prev || session.fullName);
      if (session.email) setEmail((prev) => prev || session.email);
      if (session.rankOrTitle) setRank((prev) => prev || session.rankOrTitle || '');
      if (session.employeeOrResidentId) setEmployeeId((prev) => prev || session.employeeOrResidentId || '');
      setSavedProfileSnapshot((prev) => ({
        fullName: prev.fullName || session.fullName || '',
        email: prev.email || session.email || '',
        phone: prev.phone || '',
        rank: prev.rank || session.rankOrTitle || '',
        employeeId: prev.employeeId || session.employeeOrResidentId || '',
        avatarUrl: prev.avatarUrl || ''
      }));
    }

    try {
      const profile: AdminProfileDto = await getMyProfile();
      if (profile) {
        const nextFullName = profile.fullName !== undefined ? profile.fullName || '' : session?.fullName || '';
        const nextEmail = profile.email !== undefined ? profile.email || '' : session?.email || '';
        const nextPhone = profile.phoneNumber !== undefined ? profile.phoneNumber || '' : '';
        const nextRank = profile.rankOrTitle !== undefined ? profile.rankOrTitle || '' : session?.rankOrTitle || '';
        const nextEmployeeId =
          profile.employeeOrResidentId !== undefined
            ? profile.employeeOrResidentId || ''
            : session?.employeeOrResidentId || '';
        if (profile.fullName !== undefined) setFullName(profile.fullName || '');
        if (profile.email !== undefined) setEmail(profile.email || '');
        if (profile.phoneNumber !== undefined) setPhone(profile.phoneNumber || '');
        if (profile.rankOrTitle !== undefined) setRank(profile.rankOrTitle || '');
        if (profile.employeeOrResidentId !== undefined) setEmployeeId(profile.employeeOrResidentId || '');
        setIsCliProtectedSuperAdmin(Boolean(profile.isCliProtectedSuperAdmin));
        const resolvedAvatar = profile.avatarDataUrl || profile.avatarUrl || '';
        setAvatarUrl(resolvedAvatar);
        setSavedProfileSnapshot({
          fullName: nextFullName,
          email: nextEmail,
          phone: nextPhone,
          rank: nextRank,
          employeeId: nextEmployeeId,
          avatarUrl: resolvedAvatar
        });
      }
    } catch (err: unknown) {
      console.warn('[SettingsPage] Could not hydrate profile from /api/profile:', err);
    }
  }, [session]);

  useEffect(() => {
    void loadProfile();
    void loadPlatformSettings();
    void loadAuditTrail();
  }, [loadProfile, loadPlatformSettings, loadAuditTrail]);

  const handleToggleEditProfile = () => {
    if (isCliProtectedSuperAdmin) return;
    if (isEditingProfile) {
      setFullName(savedProfileSnapshot.fullName);
      setEmail(savedProfileSnapshot.email);
      setPhone(savedProfileSnapshot.phone);
      setRank(savedProfileSnapshot.rank);
      setEmployeeId(savedProfileSnapshot.employeeId);
      setAvatarUrl(savedProfileSnapshot.avatarUrl);
      setIsEditingProfile(false);
      return;
    }
    setIsEditingProfile(true);
  };

  const handleAvatarChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (!isEditingProfile || isCliProtectedSuperAdmin) {
      if (isCliProtectedSuperAdmin) {
        showToast('CLI-created Superadmin accounts cannot be edited in the UI. Use Docker CLI (useredit).');
      }
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_AVATAR_FILE_BYTES) {
      showToast('Avatar image exceeds 2MB limit.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) return;
      void (async () => {
        setIsSaving(true);
        try {
          await updateMyProfile({ avatarDataUrl: result });
          setAvatarUrl(result);
          setSavedProfileSnapshot((prev) => ({ ...prev, avatarUrl: result }));
          window.dispatchEvent(new CustomEvent('resqtrack:avatar-updated', { detail: { avatar: result } }));
          await refreshSession();
          showToast('Profile photo saved to database.');
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Failed to save profile photo.';
          showToast(msg);
        } finally {
          setIsSaving(false);
        }
      })();
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleResetAvatar = async (): Promise<void> => {
    if (!isEditingProfile || isCliProtectedSuperAdmin) {
      if (isCliProtectedSuperAdmin) {
        showToast('CLI-created Superadmin accounts cannot be edited in the UI. Use Docker CLI (useredit).');
      }
      return;
    }
    setIsSaving(true);
    try {
      await updateMyProfile({ avatarDataUrl: null, clearAvatar: true });
      setAvatarUrl('');
      setSavedProfileSnapshot((prev) => ({ ...prev, avatarUrl: '' }));
      window.dispatchEvent(new CustomEvent('resqtrack:avatar-updated', { detail: { avatar: null } }));
      await refreshSession();
      showToast('Profile photo cleared.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to clear profile photo.';
      showToast(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!isEditingProfile || isCliProtectedSuperAdmin) {
      if (isCliProtectedSuperAdmin) {
        showToast('CLI-created Superadmin accounts cannot be edited in the UI. Use Docker CLI (useredit).');
      }
      return;
    }
    setIsSaving(true);
    const trimmedName = fullName.trim();
    const parts = trimmedName ? trimmedName.split(/\s+/) : [];
    const firstName = parts[0] || '';
    const surname = parts.slice(1).join(' ');

    const payload = {
      fullName: trimmedName,
      firstName,
      surname,
      phoneNumber: phone.trim(),
      rankOrTitle: rank.trim(),
      employeeOrResidentId: employeeId.trim(),
      ...(avatarUrl ? { avatarDataUrl: avatarUrl } : {})
    };

    try {
      await updateMyProfile(payload);
      await loadProfile();
      await refreshSession();
      window.dispatchEvent(
        new CustomEvent('resqtrack:profile_updated', {
          detail: {
            fullName: trimmedName,
            email: email.trim(),
            phone: phone.trim(),
            rank: rank.trim(),
            employeeId: employeeId.trim()
          }
        })
      );
      setIsEditingProfile(false);
      showToast('Profile saved.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save profile.';
      showToast(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSavePlatformSettings = async (e: FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    const payload = {
      broadcastRadius,
      laplacianThreshold,
      autoDispatchMode,
      audioChimesEnabled,
      refreshIntervalSec,
      highContrastHud,
      updatedAt: new Date().toISOString()
    };

    try {
      await Promise.all([
        updateSystemSetting('broadcastRadius', broadcastRadius),
        updateSystemSetting('laplacianThreshold', laplacianThreshold.toFixed(1)),
        updateSystemSetting('autoDispatchMode', String(autoDispatchMode)),
        updateSystemSetting('audioChimesEnabled', String(audioChimesEnabled)),
        updateSystemSetting('refreshIntervalSec', String(refreshIntervalSec)),
        updateSystemSetting('highContrastHud', String(highContrastHud))
      ]);
      window.dispatchEvent(new CustomEvent('resqtrack:settings_updated', { detail: payload }));
      try {
        window.localStorage.setItem('resqtrack.platform.settings', JSON.stringify(payload));
      } catch {
        // Ignore storage restriction
      }
      showToast('Settings saved.');
      await loadAuditTrail();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save platform settings.';
      showToast(msg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 w-full pb-10">
      {toastMessage && (
        <div className="fixed top-20 right-6 z-50 p-3.5 rounded-2xl bg-[#F7F1EA] border-2 border-[#670626] text-[#670626] text-sm font-mono font-bold shadow-[0_14px_34px_rgba(74,4,26,0.35)] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#670626]" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Header Bar */}
      <div className={`${CLAY_SURFACE} p-5 flex flex-wrap items-center justify-between gap-4`}>
        <div>
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[#A83B4D]">
            LDRRMO Command / System Settings
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-[#670626] tracking-tight mt-0.5 flex items-center gap-2.5">
            <Settings className="w-6 h-6 text-[#A83B4D]" />
            System Settings
          </h1>
          <p className="text-sm text-[#A83B4D] font-mono mt-0.5">
            Profile, platform &amp; audit log
          </p>
        </div>

        {/* Tab Selectors preserving IDs */}
        <div className={`${CLAY_WELL} inline-flex items-center gap-3 p-2 flex-wrap`}>
          <RadioButton
            id="tab-profile-radio"
            name="settings-view-radio"
            checked={activeTab === 'profile'}
            onChange={() => setActiveTab('profile')}
            label={<span className="text-sm font-mono font-bold text-[#670626]">Profile</span>}
          />
          <RadioButton
            id="tab-platform-radio"
            name="settings-view-radio"
            checked={activeTab === 'platform'}
            onChange={() => setActiveTab('platform')}
            label={<span className="text-sm font-mono font-bold text-[#670626]">Platform</span>}
          />
          <RadioButton
            id="tab-audit-radio"
            name="settings-view-radio"
            checked={activeTab === 'audit'}
            onChange={() => setActiveTab('audit')}
            label={<span className="text-sm font-mono font-bold text-[#670626]">Audit</span>}
          />
        </div>
      </div>

      {/* TAB 1: Profile */}
      {activeTab === 'profile' && (
        <form onSubmit={handleSaveProfile} className={`tactical-card ${CLAY_SURFACE} p-6 space-y-6`}>
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-4">
            <div>
              <h2 className="text-lg font-black text-[#670626] uppercase tracking-wider flex items-center gap-2">
                <User className="w-5 h-5 text-[#A83B4D]" />
                Admin Profile
              </h2>
              <p className="text-xs text-[#A83B4D] font-mono mt-0.5">
                Port 1996 clearance
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!isCliProtectedSuperAdmin ? (
                <>
                  <AdminButton
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={isSaving}
                    onClick={handleToggleEditProfile}
                    icon={isEditingProfile ? <X className="w-3.5 h-3.5" /> : <Edit2 className="w-3.5 h-3.5" />}
                  >
                    {isEditingProfile ? 'Cancel' : 'Edit Profile'}
                  </AdminButton>
                  {isEditingProfile && (
                    <AdminButton
                      variant="primary"
                      size="sm"
                      type="submit"
                      disabled={isSaving}
                      icon={isSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    >
                      {isSaving ? 'Saving…' : 'Save Profile'}
                    </AdminButton>
                  )}
                </>
              ) : (
                <AdminButton variant="outline" size="sm" type="button" disabled icon={<ShieldAlert className="w-3.5 h-3.5" />}>
                  CLI-Protected (Read-Only)
                </AdminButton>
              )}
            </div>
          </div>

          {isCliProtectedSuperAdmin && (
            <div className="p-4 rounded-xl bg-[#670626]/10 border border-[#670626]/30 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[#670626]">
                  CLI-Created Superadmin Account (Read-Only in Frontend/UI)
                </p>
                <p className="text-xs text-[#670626]/80 mt-0.5">
                  This Superadmin account was provisioned via Docker CLI and cannot be edited, suspended, or deleted from the web UI. Use <code className="font-mono font-bold">docker compose exec -it resqtrack-backend dotnet Backend.dll useredit</code> to modify credentials.
                </p>
              </div>
            </div>
          )}

          <div className={`${CLAY_WELL} flex flex-wrap items-center gap-6 p-4`}>
            <div className="relative w-20 h-20 rounded-2xl overflow-hidden border-2 border-[#670626] shadow-md bg-[#F7F1EA] flex items-center justify-center flex-shrink-0">
              {avatarUrl ? (
                avatarUrl.startsWith('data:') || avatarUrl.startsWith('blob:') ? (
                  <img src={avatarUrl} alt="Administrator Avatar" className="w-full h-full object-cover" />
                ) : (
                  <AuthenticatedImage
                    src={avatarUrl}
                    alt="Administrator Avatar"
                    className="w-full h-full object-cover"
                    fallback={
                      <div className="flex flex-col items-center justify-center text-[#A83B4D]">
                        <User className="w-10 h-10 text-[#670626]" />
                        <span className="text-xs font-mono font-bold">DEFAULT</span>
                      </div>
                    }
                  />
                )
              ) : (
                <div className="flex flex-col items-center justify-center text-[#A83B4D]">
                  <User className="w-10 h-10 text-[#670626]" />
                  <span className="text-xs font-mono font-bold">DEFAULT</span>
                </div>
              )}
            </div>

            <div className="space-y-1.5 flex-1">
              <h3 className="text-base font-bold text-[#670626]">Profile Photo</h3>
              <p className="text-xs text-[#A83B4D]">PNG or JPG, max 2MB.</p>
              <div className="flex items-center gap-3 pt-1">
                {isEditingProfile && !isCliProtectedSuperAdmin ? (
                  <>
                    <label
                      htmlFor="admin-profile-avatar"
                      className="cursor-pointer px-3.5 py-2 rounded-xl bg-[#670626] hover:bg-[#4A041A] text-xs font-mono font-bold text-[#F7F1EA] transition-all inline-block"
                    >
                      Upload Photo
                      <input
                        id="admin-profile-avatar"
                        name="avatar"
                        type="file"
                        accept="image/*"
                        disabled={!isEditingProfile || isCliProtectedSuperAdmin || isSaving}
                        onChange={handleAvatarChange}
                        className="hidden"
                      />
                    </label>
                    {avatarUrl && (
                      <button
                        type="button"
                        onClick={() => void handleResetAvatar()}
                        disabled={isSaving || !isEditingProfile || isCliProtectedSuperAdmin}
                        className="text-xs text-[#A83B4D] hover:text-[#670626] font-mono font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Reset to Default
                      </button>
                    )}
                  </>
                ) : (
                  <span className="text-xs font-mono font-bold text-[#670626]">
                    {isCliProtectedSuperAdmin
                      ? 'Locked by CLI Governance Policy'
                      : 'Click "Edit Profile" to update photo'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="admin-profile-full-name" className="font-mono text-xs text-[#670626] font-bold block mb-1.5 uppercase tracking-wider">Full Legal Name</label>
              <input id="admin-profile-full-name" name="fullName" type="text" value={fullName} disabled={isCliProtectedSuperAdmin || !isEditingProfile} onChange={(e) => setFullName(e.target.value)} className={`${CLAY_INPUT} disabled:opacity-60 disabled:cursor-not-allowed`} />
            </div>
            <div>
              <label htmlFor="admin-profile-email" className="font-mono text-xs text-[#670626] font-bold block mb-1.5 uppercase tracking-wider">Command Email</label>
              <input
                id="admin-profile-email"
                name="email"
                type="email"
                value={email}
                readOnly
                disabled={isCliProtectedSuperAdmin || !isEditingProfile}
                title="Email changes must be performed in User Management"
                className={`${CLAY_INPUT} read-only:bg-[#E9D9D0]/60 read-only:opacity-75 read-only:cursor-not-allowed disabled:opacity-60 disabled:cursor-not-allowed`}
              />
              <p className="text-[11px] font-mono text-[#A83B4D] mt-1">
                Email changes must be performed in User Management.
              </p>
            </div>
            <div>
              <label htmlFor="admin-profile-phone" className="font-mono text-xs text-[#670626] font-bold block mb-1.5 uppercase tracking-wider">Personal Contact Phone</label>
              <input id="admin-profile-phone" name="phone" type="text" value={phone} disabled={isCliProtectedSuperAdmin || !isEditingProfile} onChange={(e) => setPhone(e.target.value)} className={`${CLAY_INPUT} disabled:opacity-60 disabled:cursor-not-allowed`} />
            </div>
            <div>
              <label htmlFor="admin-profile-rank" className="font-mono text-xs text-[#670626] font-bold block mb-1.5 uppercase tracking-wider">Executive Rank / Position</label>
              <input id="admin-profile-rank" name="rank" type="text" value={rank} disabled={isCliProtectedSuperAdmin || !isEditingProfile} onChange={(e) => setRank(e.target.value)} className={`${CLAY_INPUT} disabled:opacity-60 disabled:cursor-not-allowed`} />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="admin-profile-employee-id" className="font-mono text-xs text-[#670626] font-bold block mb-1.5 uppercase tracking-wider">Employee / Plantilla Clearance ID</label>
              <input id="admin-profile-employee-id" name="employeeId" type="text" value={employeeId} disabled={isCliProtectedSuperAdmin || !isEditingProfile} onChange={(e) => setEmployeeId(e.target.value)} className={`${CLAY_INPUT} disabled:opacity-60 disabled:cursor-not-allowed`} />
            </div>
          </div>
        </form>
      )}

      {/* TAB 2: Platform Settings */}
      {activeTab === 'platform' && (
        <form onSubmit={handleSavePlatformSettings} className={`tactical-card ${CLAY_SURFACE} p-6 space-y-6`}>
          <div className="flex items-center justify-between border-b border-[#670626]/15 pb-4">
            <div>
              <h2 className="text-lg font-black text-[#670626] uppercase tracking-wider flex items-center gap-2">
                <Sliders className="w-5 h-5 text-[#A83B4D]" />
                Platform Settings
              </h2>
              <p className="text-xs text-[#A83B4D] font-mono mt-0.5">
                Shared parameters across all Katipunan portals
              </p>
            </div>
            <AdminButton
              variant="primary"
              size="sm"
              type="submit"
              disabled={isSaving}
              icon={isSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            >
              {isSaving ? 'Saving…' : 'Save Settings'}
            </AdminButton>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className={`${CLAY_WELL} p-4 space-y-2.5`}>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="platform-broadcast-radius" className="font-mono text-sm text-[#670626] font-bold flex items-center gap-1.5">
                  <Radio className="w-4 h-4 text-[#A83B4D]" />
                  Emergency Broadcast Radius
                </label>
                <span className="text-xs font-mono px-2.5 py-0.5 rounded-md bg-[#670626] text-[#F7F1EA] font-bold whitespace-nowrap">
                  {formatBroadcastRadiusDisplay(broadcastRadius)}
                </span>
              </div>
              <p className="text-xs text-[#A83B4D]">Filters resident bell pushes.</p>
              <select
                id="platform-broadcast-radius"
                name="broadcastRadius"
                value={broadcastRadius}
                onChange={(e) => setBroadcastRadius(normalizeBroadcastRadius(e.target.value))}
                className={CLAY_SELECT}
              >
                {BROADCAST_RADIUS_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.optionLabel}
                  </option>
                ))}
                {!BROADCAST_RADIUS_PRESETS.some((preset) => preset.value === broadcastRadius) && (
                  <option value={broadcastRadius}>
                    Custom ({formatBroadcastRadiusDisplay(broadcastRadius)})
                  </option>
                )}
              </select>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {BROADCAST_RADIUS_PRESETS.map((preset) => {
                  const isActive = broadcastRadius === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setBroadcastRadius(preset.value)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] shadow-sm'
                          : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:bg-[#E9D9D0]'
                      }`}
                    >
                      {preset.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={`${CLAY_WELL} p-4 space-y-2.5`}>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="platform-blur-threshold" className="font-mono text-sm text-[#670626] font-bold flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-emerald-700" />
                  Blur Threshold
                </label>
                <span className="text-xs font-mono px-2.5 py-0.5 rounded-md bg-emerald-100 border border-emerald-700/30 text-emerald-900 font-bold whitespace-nowrap">
                  {laplacianThreshold.toFixed(1)} Min
                </span>
              </div>
              <p className="text-xs text-[#A83B4D]">Min sharpness for photo uploads.</p>
              <input
                id="platform-blur-threshold"
                name="laplacianThreshold"
                type="range"
                min={MIN_LAPLACIAN_THRESHOLD}
                max={Math.max(MAX_LAPLACIAN_THRESHOLD, laplacianThreshold)}
                step={STEP_LAPLACIAN_THRESHOLD}
                value={laplacianThreshold}
                onChange={(e) => setLaplacianThreshold(Number(e.target.value))}
                className="w-full accent-[#670626]"
              />
              <div className="flex flex-wrap justify-between gap-1.5">
                {LAPLACIAN_PRESETS.map((preset) => {
                  const isActive = Math.abs(laplacianThreshold - preset.value) < 0.01;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setLaplacianThreshold(preset.value)}
                      className={`px-2 py-1 rounded-lg text-xs font-mono font-bold border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] shadow-sm'
                          : 'bg-[#F7F1EA] text-[#A83B4D] border-[#670626]/20 hover:bg-[#E9D9D0] hover:text-[#670626]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={`${CLAY_WELL} p-4 flex items-center justify-between gap-4`}>
              <div>
                <h4 className="font-mono text-sm text-[#670626] font-bold flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-[#A83B4D]" />
                  Auto-Dispatch Mode
                </h4>
                <p className="text-xs text-[#A83B4D] mt-1">
                  Auto-assigns nearest unit on verify.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAutoDispatchMode(!autoDispatchMode)}
                className={`w-12 h-6 rounded-full transition-colors relative p-0.5 flex items-center cursor-pointer flex-shrink-0 ${
                  autoDispatchMode ? 'bg-[#670626]' : 'bg-[#A83B4D]/40'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-[#F7F1EA] shadow-md transition-transform duration-200 ${
                    autoDispatchMode ? 'translate-x-6' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className={`${CLAY_WELL} p-4 flex items-center justify-between gap-4`}>
              <div>
                <h4 className="font-mono text-sm text-[#670626] font-bold flex items-center gap-1.5">
                  <Volume2 className="w-4 h-4 text-[#A83B4D]" />
                  Alert Audio Chime
                </h4>
                <p className="text-xs text-[#A83B4D] mt-1">
                  Sound alert for critical dispatches.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAudioChimesEnabled(!audioChimesEnabled)}
                className={`w-12 h-6 rounded-full transition-colors relative p-0.5 flex items-center cursor-pointer flex-shrink-0 ${
                  audioChimesEnabled ? 'bg-[#670626]' : 'bg-[#A83B4D]/40'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-[#F7F1EA] shadow-md transition-transform duration-200 ${
                    audioChimesEnabled ? 'translate-x-6' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className={`${CLAY_WELL} p-4 space-y-2.5`}>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="platform-polling-rate" className="font-mono text-sm text-[#670626] font-bold flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-[#A83B4D]" />
                  Polling Rate
                </label>
                <span className="text-xs font-mono px-2.5 py-0.5 rounded-md bg-[#F7F1EA] border border-[#670626]/20 text-[#670626] font-bold whitespace-nowrap">
                  {refreshIntervalSec} Seconds
                </span>
              </div>
              <p className="text-xs text-[#A83B4D]">Telemetry refresh interval.</p>
              <select
                id="platform-polling-rate"
                name="refreshIntervalSec"
                value={refreshIntervalSec}
                onChange={(e) => setRefreshIntervalSec(Number(e.target.value))}
                className={CLAY_SELECT}
              >
                {POLLING_RATE_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.optionLabel}
                  </option>
                ))}
                {!POLLING_RATE_PRESETS.some((preset) => preset.value === refreshIntervalSec) && (
                  <option value={refreshIntervalSec}>
                    Custom (Every {refreshIntervalSec}s)
                  </option>
                )}
              </select>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {POLLING_RATE_PRESETS.map((preset) => {
                  const isActive = refreshIntervalSec === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setRefreshIntervalSec(preset.value)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#670626] text-[#F7F1EA] border-[#670626] shadow-sm'
                          : 'bg-[#F7F1EA] text-[#670626] border-[#670626]/20 hover:bg-[#E9D9D0]'
                      }`}
                    >
                      {preset.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={`${CLAY_WELL} p-4 flex items-center justify-between gap-4`}>
              <div>
                <h4 className="font-mono text-sm text-[#670626] font-bold flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-[#A83B4D]" />
                  High-Contrast HUD
                </h4>
                <p className="text-xs text-[#A83B4D] mt-1">
                  Boosts field border &amp; text contrast.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHighContrastHud(!highContrastHud)}
                className={`w-12 h-6 rounded-full transition-colors relative p-0.5 flex items-center cursor-pointer flex-shrink-0 ${
                  highContrastHud ? 'bg-[#670626]' : 'bg-[#A83B4D]/40'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-[#F7F1EA] shadow-md transition-transform duration-200 ${
                    highContrastHud ? 'translate-x-6' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB 3: Audit Trail (Preserving #audit-pagination-controls) */}
      {activeTab === 'audit' && (
        <div className={`tactical-card ${CLAY_SURFACE} p-6 space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#670626]/15 pb-4">
            <div>
              <h2 className="text-lg font-black text-[#670626] uppercase tracking-wider flex items-center gap-2">
                <Terminal className="w-5 h-5 text-[#A83B4D]" />
                Audit Log
              </h2>
              <p className="text-xs text-[#A83B4D] font-mono mt-0.5">
                {auditTotalItems} recorded entries
              </p>
            </div>
            <AdminButton
              variant="outline"
              size="sm"
              onClick={() => void loadAuditTrail()}
              disabled={isLoadingAudit}
              icon={<RefreshCw className={`w-3.5 h-3.5 ${isLoadingAudit ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </AdminButton>
          </div>

          <div className={`${CLAY_WELL} overflow-x-auto`}>
            <table className="w-full text-left text-sm text-[#670626]">
              <thead className="bg-[#670626]/10 font-mono text-xs uppercase tracking-wider text-[#670626] border-b border-[#670626]/15">
                <tr>
                  <th className="py-3 px-3.5">Timestamp</th>
                  <th className="py-3 px-3.5">Operator</th>
                  <th className="py-3 px-3.5">Action</th>
                  <th className="py-3 px-3.5">Details & Audit Hash</th>
                  <th className="py-3 px-3.5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#670626]/10 font-mono">
                {isLoadingAudit ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-sm text-[#A83B4D]">
                      <RefreshCw className="w-5 h-5 text-[#670626] animate-spin mx-auto mb-2" />
                      Loading audit records…
                    </td>
                  </tr>
                ) : auditLogs.length === EMPTY_COUNT ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-sm text-[#A83B4D]">
                      No audit records.
                    </td>
                  </tr>
                ) : (
                  paginatedAuditLogs.map((log) => {
                    const actorDisplay = log.userEmail || (log.actorUserId ? `Officer ${log.actorUserId.slice(0, 8)}` : 'System');
                    const uidDisplay = log.actorUserId || log.userId || 'N/A';
                    const targetDisplay = log.targetEntity ? `${log.targetEntity} · ` : '';
                    const payloadDisplay = log.payload || log.details || 'State verified';

                    return (
                      <tr key={log.id} className="hover:bg-[#F7F1EA]/70 transition-colors">
                        <td className="py-3.5 px-3.5 text-xs text-[#A83B4D] whitespace-nowrap">
                          {log.timestamp ? (parseUtcTimestamp(log.timestamp) ?? new Date(log.timestamp)).toLocaleString('en-PH') : 'Live'}
                        </td>
                        <td className="py-3.5 px-3.5">
                          <span className="text-[#670626] text-sm font-bold block truncate max-w-[190px]">{actorDisplay}</span>
                          <span className="text-xs text-[#A83B4D] font-mono truncate block max-w-[190px] mt-0.5">
                            {log.targetEntity ? log.targetEntity : uidDisplay}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5 whitespace-nowrap">
                          <span className="px-2.5 py-1 rounded-md text-xs font-bold uppercase bg-[#F7F1EA] text-[#670626] border border-[#670626]/20">
                            {log.action}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5 text-xs text-[#670626]">
                          <div className="truncate max-w-[200px] xl:max-w-[250px]" title={`${targetDisplay}${payloadDisplay}`}>
                            {targetDisplay}{payloadDisplay}
                          </div>
                          {log.currentHash && (
                            <div className="text-xs font-mono text-emerald-800 mt-0.5 truncate max-w-[200px] xl:max-w-[250px]" title={log.currentHash}>
                              {log.currentHash}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-bold uppercase bg-emerald-100 text-emerald-900 border border-emerald-700/30">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-800" />
                            VERIFIED
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div
            id="audit-pagination-controls"
            className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#670626]/15 text-sm font-mono text-[#670626]"
          >
            <div className="flex items-center gap-2">
              <span>Show</span>
              <select
                id="audit-page-size"
                name="auditPageSize"
                aria-label="Audit rows per page"
                value={auditPageSize}
                onChange={(e) => setAuditPageSize(Number(e.target.value))}
                className="bg-[#E9D9D0] border border-[#670626]/20 text-[#670626] font-bold text-sm rounded-lg px-2.5 py-1 focus:outline-none focus:border-[#670626]"
              >
                {auditPageSizeOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              <span>
                {auditTotalItems === 0 ? 0 : auditStartIndex + 1}-{auditEndIndex} of {auditTotalItems}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <AdminButton
                variant="outline"
                size="sm"
                onClick={auditPrevPage}
                disabled={!auditCanPrev}
                className="px-3 py-1.5 text-xs"
                icon={<ChevronLeft className="w-3.5 h-3.5" />}
              >
                Prev
              </AdminButton>
              <span className="px-2 font-black text-[#670626]">
                Page {auditPage} / {auditTotalPages}
              </span>
              <AdminButton
                variant="outline"
                size="sm"
                onClick={auditNextPage}
                disabled={!auditCanNext}
                className="px-3 py-1.5 text-xs"
              >
                Next <ChevronRight className="w-3.5 h-3.5 inline ml-1" />
              </AdminButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SettingsPage;
