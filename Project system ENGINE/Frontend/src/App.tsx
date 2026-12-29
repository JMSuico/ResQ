// [Layer: App]
// Responsibility: Master router and role portal provider for ResQTrack system.
// Connects 100% pixel-faithful converted RISKQTRAK pages, nested role portals, and universal HTML compatibility redirects.

import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

// Layout Wrappers
import { LandingLayout, AdminLayout, ResponderLayout, CivilianLayout } from '@/LayoutBars/LayoutWrappers';

// Pages
import { LandingPage } from '@/LANDING_PAGE/Features/Pages/LandingPage/LandingPage';
import { LoginPage } from '@/LANDING_PAGE/Features/Pages/LoginPage/LoginPage';
import { AdminLoginPage } from '@/LANDING_PAGE/Features/Pages/LoginPage/AdminLoginPage';
import { RegisterPage } from '@/LANDING_PAGE/Features/Pages/RegisterPage/RegisterPage';
import { AdminDashboard } from '@/UserRoles/Features/Pages/AdminsPanel/AdminDashboard';
import { StrategicMapPage } from '@/UserRoles/Features/Pages/AdminsPanel/StrategicMapPage';
import { AnalyticsReportsPage } from '@/UserRoles/Features/Pages/AdminsPanel/AnalyticsReportsPage';
import { IncidentsPage } from '@/UserRoles/Features/Pages/AdminsPanel/IncidentsPage';
import { SubmittedReportsPage } from '@/UserRoles/Features/Pages/AdminsPanel/SubmittedReportsPage';
import { RespondersRosterPage } from '@/UserRoles/Features/Pages/AdminsPanel/RespondersRosterPage';
import { UserManagementPage } from '@/UserRoles/Features/Pages/AdminsPanel/UserManagementPage';
import { SettingsPage } from '@/UserRoles/Features/Pages/AdminsPanel/SettingsPage';
import { AlertsCenter } from '@/UserRoles/Features/Pages/AdminsPanel/AlertsCenter';

import { ResponderDashboard } from '@/UserRoles/Features/Pages/RespondersPanel/ResponderDashboard';
import { UnitIncidentsFeed } from '@/UserRoles/Features/Pages/RespondersPanel/UnitIncidentsFeed';
import { RequestDeployPage } from '@/UserRoles/Features/Pages/RespondersPanel/RequestDeployPage';
import { DutyRosterView } from '@/UserRoles/Features/Pages/RespondersPanel/DutyRosterView';
import { MyReportsPage } from '@/UserRoles/Features/Pages/RespondersPanel/MyReportsPage';
import { ResponderProfile } from '@/UserRoles/Features/Pages/RespondersPanel/ResponderProfile';

import { CivilianDashboard } from '@/UserRoles/Features/Pages/CiviliansPanel/CivilianDashboard';
import { ReportAccidentPage } from '@/UserRoles/Features/Pages/CiviliansPanel/ReportAccidentPage';
import { MyReportsHistory } from '@/UserRoles/Features/Pages/CiviliansPanel/MyReportsHistory';
import { CivilianProfile } from '@/UserRoles/Features/Pages/CiviliansPanel/CivilianProfile';
import { CivilianLiveMapPage } from '@/UserRoles/Features/Pages/CiviliansPanel/CivilianLiveMapPage';

// Portal Hosting Mode & Cloud Origin Helpers
const getPortalMode = (): string =>
  ((import.meta.env.VITE_PORTAL_MODE as string | undefined) || 'all').trim().toLowerCase();

const getConfiguredAdminOrigin = (): string =>
  ((import.meta.env.VITE_ADMIN_PORTAL_URL as string | undefined) || '').trim().replace(/\/+$/, '');

const isAdminPortalContext = (port: string): boolean => {
  const portalMode = getPortalMode();
  return portalMode === 'admin' || port === '1996';
};

const isLocalHostWithPort = (hostname: string, port: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  if (normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1') {
    return true;
  }
  const isPrivateIpv4 =
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(normalized) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(normalized);
  return isPrivateIpv4 && port.trim() !== '';
};

// Smart Dynamic Role Routers for Universal Compatibility
const getStoredSessionData = (): { role?: string; unit?: string } | null => {
  if (typeof window === 'undefined') return null;
  try {
    const rawPort = window.location.port || '';
    const port = rawPort || '1997';
    const isAdminPortal = isAdminPortalContext(rawPort);
    // 1. Tab-isolated session storage has top priority
    const tabRaw = sessionStorage.getItem('resqtrack_session') || sessionStorage.getItem('resqtrack_user');
    if (tabRaw) return JSON.parse(tabRaw) as { role?: string; unit?: string };

    // 2. Tab-unit scoped local storage
    const tabUnit = (sessionStorage.getItem('resqtrack_unit') || '').toLowerCase().trim();
    if (tabUnit && tabUnit !== 'none') {
      const unitRaw = localStorage.getItem(`resqtrack_session_${tabUnit}`) || localStorage.getItem(`resqtrack_user_${tabUnit}`);
      if (unitRaw) return JSON.parse(unitRaw) as { role?: string; unit?: string };
    }

    if (isAdminPortal) {
      const adminRaw = localStorage.getItem('resqtrack_session_1996') || localStorage.getItem('resqtrack_user_1996');
      if (adminRaw) return JSON.parse(adminRaw) as { role?: string; unit?: string };
    } else {
      const portRaw = localStorage.getItem(`resqtrack_session_${port}`) || localStorage.getItem(`resqtrack_user_${port}`);
      if (portRaw) {
        const parsed = JSON.parse(portRaw) as { role?: string; unit?: string };
        // Never allow an old or stray Admin session on responder/civilian port to hijack routing
        if (!(parsed.role || '').toLowerCase().includes('admin')) {
          return parsed;
        }
      }
    }

    return null;
  } catch {
    return null;
  }
};

const getStoredRole = (): string | null => {
  const session = getStoredSessionData();
  return session?.role ?? null;
};

const resolveStoredToken = (): string | null => {
  if (typeof window === 'undefined') return null;
  return (
    sessionStorage.getItem('resqtrack_token') ||
    localStorage.getItem('resqtrack_token_1996') ||
    localStorage.getItem('resqtrack_token_1997') ||
    localStorage.getItem('resqtrack_token_1998') ||
    localStorage.getItem('resqtrack_token')
  );
};

const CrossPortAdminRedirect: React.FC<{ adminPath: string }> = ({ adminPath }) => {
  const configuredAdminOrigin = getConfiguredAdminOrigin();
  const isBrowser = typeof window !== 'undefined';
  const protocol = isBrowser ? window.location.protocol || 'http:' : 'http:';
  const host = isBrowser ? window.location.hostname || '127.0.0.1' : '127.0.0.1';
  const currentPort = isBrowser ? window.location.port || '' : '';
  const canRedirectToLocalAdminPort = isLocalHostWithPort(host, currentPort);
  const shouldFallbackToSameOriginAdminLogin = !configuredAdminOrigin && !canRedirectToLocalAdminPort;

  useEffect(() => {
    if (!isBrowser || shouldFallbackToSameOriginAdminLogin) return;
    const token = resolveStoredToken();
    const query = token ? `?session_token=${encodeURIComponent(token)}` : '';
    const targetUrl = configuredAdminOrigin
      ? `${configuredAdminOrigin}${adminPath}${query}`
      : `${protocol}//${host}:1996${adminPath}${query}`;
    window.location.href = targetUrl;
  }, [adminPath, configuredAdminOrigin, host, isBrowser, protocol, shouldFallbackToSameOriginAdminLogin]);

  if (shouldFallbackToSameOriginAdminLogin) {
    return <Navigate to="/admin/login" replace />;
  }

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-[#4A041A] font-mono text-sm text-[#FFD9DD]">
      {configuredAdminOrigin
        ? 'Admin account detected. Redirecting to Executive Command...'
        : 'Admin account detected. Redirecting to Executive Command (1996)...'}
    </div>
  );
};

const SmartDashboardRouter: React.FC = () => {
  const currentPort = typeof window !== 'undefined' ? window.location.port : '';
  const isAdminPortal = isAdminPortalContext(currentPort);
  const role = (getStoredRole() || '').toLowerCase();
  const isAdmin = role.includes('admin') || role.includes('ldrrmo') || role === '1';

  if (isAdminPortal) {
    if (!isAdmin) return <Navigate to="/admin/login" replace />;
    return <Navigate to="/admin/dashboard" replace />;
  }

  if (isAdmin) {
    return <CrossPortAdminRedirect adminPath="/admin/dashboard" />;
  }

  if (role === 'responder' || role === '2') return <Navigate to="/responder/dashboard" replace />;
  if (role === 'civilian' || role === '3') return <Navigate to="/civilian/dashboard" replace />;
  return <Navigate to="/login" replace />;
};

const SmartIncidentsRouter: React.FC = () => {
  const currentPort = typeof window !== 'undefined' ? window.location.port : '';
  const isAdminPortal = isAdminPortalContext(currentPort);
  const role = (getStoredRole() || '').toLowerCase();
  const isAdmin = role.includes('admin') || role.includes('ldrrmo') || role === '1';

  if (isAdminPortal) {
    if (!isAdmin) return <Navigate to="/admin/login" replace />;
    return <Navigate to="/admin/incidents" replace />;
  }

  if (isAdmin) {
    return <CrossPortAdminRedirect adminPath="/admin/incidents" />;
  }

  if (role === 'responder' || role === '2') return <Navigate to="/responder/incidents" replace />;
  return <Navigate to="/civilian/my-reports" replace />;
};

const SmartRosterRouter: React.FC = () => {
  const currentPort = typeof window !== 'undefined' ? window.location.port : '';
  const isAdminPortal = isAdminPortalContext(currentPort);
  const role = (getStoredRole() || '').toLowerCase();
  const isAdmin = role.includes('admin') || role.includes('ldrrmo') || role === '1';

  if (isAdminPortal) {
    if (!isAdmin) return <Navigate to="/admin/login" replace />;
    return <Navigate to="/admin/responders" replace />;
  }

  if (isAdmin) {
    return <CrossPortAdminRedirect adminPath="/admin/responders" />;
  }

  if (role === 'responder' || role === '2') return <Navigate to="/responder/duty-roster" replace />;
  return <Navigate to="/civilian/dashboard" replace />;
};

export const App: React.FC = () => {
  const currentPort = typeof window !== 'undefined' ? window.location.port : '';
  const portalMode = getPortalMode();
  const isAdminPortal = portalMode === 'admin' || currentPort === '1996';
  const isNonAdminDedicatedPort = portalMode === 'public' || currentPort === '1997' || currentPort === '1998';

  return (
    <BrowserRouter>
      <Routes>
        {/* Public Landing & Authentication */}
        <Route element={<LandingLayout />}>
          <Route path="/" element={isAdminPortal ? <AdminLoginPage /> : <LandingPage />} />
          <Route path="/home" element={isAdminPortal ? <AdminLoginPage /> : <LandingPage />} />
          <Route path="/landing" element={isAdminPortal ? <AdminLoginPage /> : <LandingPage />} />
          <Route path="/login" element={isAdminPortal ? <AdminLoginPage /> : <LoginPage />} />
          <Route path="/admin/login" element={isNonAdminDedicatedPort ? <Navigate to="/login" replace /> : <AdminLoginPage />} />
          <Route path="/responder/login" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <LoginPage />} />
          <Route path="/civilian/login" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <LoginPage />} />
          <Route path="/register" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <RegisterPage />} />
        </Route>

        {/* Top-Level Tactical Routes with Smart Role Navigation */}
        <Route path="/dashboard" element={<SmartDashboardRouter />} />
        <Route path="/incidents" element={<SmartIncidentsRouter />} />
        <Route path="/responders" element={<SmartRosterRouter />} />
        <Route path="/settings" element={isAdminPortal ? <Navigate to="/admin/settings" replace /> : <SmartDashboardRouter />} />
        <Route path="/analytics" element={isAdminPortal ? <Navigate to="/admin/analytics" replace /> : <SmartDashboardRouter />} />
        <Route path="/submitted-reports" element={isAdminPortal ? <Navigate to="/admin/submitted-reports" replace /> : <SmartDashboardRouter />} />

        {/* LDRRMO Admin Executive Command Portal (/admin/*) */}
        <Route path="/admin" element={isNonAdminDedicatedPort ? <Navigate to="/login" replace /> : <AdminLayout />}>
          <Route index element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="dashboard" element={<AdminDashboard />} />
          <Route path="strategic-map" element={<StrategicMapPage />} />
          <Route path="incidents" element={<IncidentsPage />} />
          <Route path="submitted-reports" element={<SubmittedReportsPage />} />
          <Route path="reports" element={<Navigate to="/admin/submitted-reports" replace />} />
          <Route path="responders" element={<RespondersRosterPage />} />
          <Route path="roster" element={<RespondersRosterPage />} />
          <Route path="analytics" element={<AnalyticsReportsPage />} />
          <Route path="users" element={<UserManagementPage />} />
          <Route path="alerts" element={<AlertsCenter />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>

        {/* Responders Portal (/responder/*) */}
        <Route path="/responder" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <ResponderLayout />}>
          <Route index element={<ResponderDashboard />} />
          <Route path="dashboard" element={<ResponderDashboard />} />
          <Route path="incidents" element={<UnitIncidentsFeed />} />
          <Route path="request-deploy" element={<RequestDeployPage />} />
          <Route path="duty-roster" element={<DutyRosterView />} />
          <Route path="roster" element={<DutyRosterView />} />
          <Route path="reports" element={<MyReportsPage />} />
          <Route path="incident-logs" element={<MyReportsPage />} />
          <Route path="my-reports" element={<MyReportsPage />} />
          <Route path="profile" element={<ResponderProfile />} />
        </Route>

        {/* Residents & Civilians Portal (/civilian/*) */}
        <Route path="/civilian" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <CivilianLayout />}>
          <Route index element={<CivilianDashboard />} />
          <Route path="dashboard" element={<CivilianDashboard />} />
          <Route path="live-map" element={<CivilianLiveMapPage />} />
          <Route path="map" element={<CivilianLiveMapPage />} />
          <Route path="report" element={<ReportAccidentPage />} />
          <Route path="my-reports" element={<MyReportsHistory />} />
          <Route path="profile" element={<CivilianProfile />} />
          <Route path="identity" element={<CivilianProfile />} />
        </Route>

        {/* Canonical / Alias Portal Routing */}
        <Route path="/civilian-portal" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <Navigate to="/civilian/dashboard" replace />} />
        <Route path="/civilian-portal/*" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <Navigate to="/civilian" replace />} />
        <Route path="/responder-portal" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <Navigate to="/responder/dashboard" replace />} />
        <Route path="/responder-portal/*" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <Navigate to="/responder" replace />} />
        <Route path="/admin-portal" element={<Navigate to="/admin/dashboard" replace />} />
        <Route path="/admin-portal/*" element={<Navigate to="/admin" replace />} />

        {/* Static HTML Compatibility Redirects */}
        <Route path="/index.html" element={<Navigate to="/login" replace />} />
        <Route path="/register.html" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <Navigate to="/register" replace />} />
        <Route path="/dashboard.html" element={<Navigate to="/dashboard" replace />} />
        <Route path="/incidents.html" element={<Navigate to="/incidents" replace />} />
        <Route path="/responders.html" element={<Navigate to="/responders" replace />} />
        <Route path="/admin.html" element={<Navigate to="/admin/users" replace />} />
        <Route path="/responder.html" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <Navigate to="/responder" replace />} />
        <Route path="/settings.html" element={isAdminPortal ? <Navigate to="/admin/settings" replace /> : <Navigate to="/login" replace />} />

        {/* Fallback */}
        <Route path="*" element={isAdminPortal ? <Navigate to="/admin/login" replace /> : <Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  );
};

export default App;
