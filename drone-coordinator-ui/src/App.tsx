import { useState, useEffect } from 'react';
import {
  BrowserRouter,
  Routes,
  Route,
  NavLink,
  Navigate,
  useLocation,
} from 'react-router-dom';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { ErrorBoundary } from '@/components/error-boundary';
import { SidebarVersion } from '@/components/sidebar-version';
import { SessionKeyAlertBar } from '@/components/session-key-alert-bar';
import { ToastProvider } from '@/hooks/use-toast';
import { WebSocketProvider } from '@/hooks/use-websocket';
import { AuthProvider, useAuth } from '@/hooks/use-auth';
import {
  ExtensionProvider,
  ExtensionRouteFallback,
  RegionSlot,
  useExtensionRegistry,
} from '@/extensions/ExtensionContext';
import TopologyPage from '@/pages/topology';
import BeaconDetailPage from '@/pages/beacon-detail';
import SessionsPage from '@/pages/sessions';
import SessionDetailPage from '@/pages/session-detail';
import PersonasPage from '@/pages/personas';
import PersonaDetailPage from '@/pages/persona-detail';
import PersonaEditorPage from '@/pages/persona-editor';
import PersonaSkillEditorPage from '@/pages/persona-skill-editor';
import SkillsPage from '@/pages/skills';
import SkillDetailPage from '@/pages/skill-detail';
import SkillEditorPage from '@/pages/skill-editor';
import MacrosPage from '@/pages/macros';
import MacroDetailPage from '@/pages/macro-detail';
import MacroEditorPage from '@/pages/macro-editor';
import WikiPage from '@/pages/wiki';
import WikiDetailPage from '@/pages/wiki-detail';
import WikiEditorPage from '@/pages/wiki-editor';
import WikiTagPage from '@/pages/wiki-tag';
import SettingsPage from '@/pages/settings';
import IdentityPage from '@/pages/identity';
import LoginPage from '@/pages/login';
import PreApprovalTokensPage from '@/pages/pre-approval-tokens';

const navItems = [
  { to: '/', label: 'Topology', icon: '◉' },
  { to: '/sessions', label: 'Sessions', icon: '◎' },
  { to: '/personas', label: 'Personas', icon: '◌' },
  { to: '/skills', label: 'Skills', icon: '⚙' },
  { to: '/macros', label: 'Macros', icon: '⌘' },
  { to: '/wiki', label: 'Wiki', icon: '◈' },
  { to: '/settings', label: 'Settings', icon: '▤' },
  { to: '/identity', label: 'Identity', icon: '◆' },
];

function DarkModeToggle() {
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('dark-mode') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('dark-mode', String(dark));
    } catch {
      // localStorage may be unavailable
    }
  }, [dark]);

  return (
    <button
      onClick={() => setDark(!dark)}
      className="flex items-center gap-2 px-3 py-2 rounded-md text-sm transition-colors hover:bg-sidebar-accent/50 text-sidebar-foreground/80 w-full"
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
    >
      <span className="text-base">{dark ? '☀️' : '🌙'}</span>
      {dark ? 'Light Mode' : 'Dark Mode'}
    </button>
  );
}

function KeyedErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();
  return <ErrorBoundary key={location.pathname}>{children}</ErrorBoundary>;
}

function AppLayout() {
  const { isAuthenticated } = useAuth();
  const { routes: pluginRoutes } = useExtensionRegistry();

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  return (
    <div className="flex h-screen">
      {/* Sidebar */}
      <aside className="w-56 border-r bg-sidebar-background text-sidebar-foreground flex flex-col">
        <div className="p-4 border-b border-sidebar-border">
          <h1 className="font-semibold text-lg">Drone Coordinator</h1>
          <p className="text-xs text-sidebar-foreground/60 mt-0.5">
            Swarm Control Plane
          </p>
        </div>
        <nav className="flex-1 p-2 space-y-1">
          {navItems.map(item => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors',
                  isActive
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium'
                    : 'hover:bg-sidebar-accent/50 text-sidebar-foreground/80'
                )
              }
            >
              <span className="text-base">{item.icon}</span>
              {item.label}
            </NavLink>
          ))}
          {/* Extension-contributed nav links (sidebar-nav region). */}
          {pluginRoutes.map(route => (
            <NavLink
              key={route.path}
              to={route.path}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors',
                  isActive
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium'
                    : 'hover:bg-sidebar-accent/50 text-sidebar-foreground/80'
                )
              }
            >
              <span className="text-base">◧</span>
              {route.title}
            </NavLink>
          ))}
          <RegionSlot region="sidebar-nav" />
        </nav>
        <div className="p-3 border-t border-sidebar-border space-y-2">
          <DarkModeToggle />
          <div className="text-xs text-sidebar-foreground/40 text-center">
            <SidebarVersion />
          </div>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 overflow-auto p-6">
        <SessionKeyAlertBar />
        <KeyedErrorBoundary>
          <Routes>
            <Route path="/" element={<TopologyPage />} />
            <Route path="/beacons/:id" element={<BeaconDetailPage />} />
            <Route path="/sessions" element={<SessionsPage />} />
            <Route
              path="/sessions/:sessionId"
              element={<SessionDetailPage />}
            />
            <Route path="/personas" element={<PersonasPage />} />
            <Route path="/personas/new" element={<PersonaEditorPage />} />
            <Route path="/personas/:id" element={<PersonaDetailPage />} />
            <Route path="/personas/:id/edit" element={<PersonaEditorPage />} />
            <Route
              path="/personas/:id/skills/new"
              element={<PersonaSkillEditorPage />}
            />
            <Route
              path="/personas/:id/skills/:skillId/edit"
              element={<PersonaSkillEditorPage />}
            />
            <Route path="/skills" element={<SkillsPage />} />
            <Route path="/skills/new" element={<SkillEditorPage />} />
            <Route path="/skills/:id" element={<SkillDetailPage />} />
            <Route path="/skills/:id/edit" element={<SkillEditorPage />} />
            <Route path="/macros" element={<MacrosPage />} />
            <Route path="/macros/new" element={<MacroEditorPage />} />
            <Route path="/macros/:id" element={<MacroDetailPage />} />
            <Route path="/macros/:id/edit" element={<MacroEditorPage />} />
            <Route path="/wiki" element={<WikiPage />} />
            <Route path="/wiki/new" element={<WikiEditorPage />} />
            <Route path="/wiki/tag/:tag" element={<WikiTagPage />} />
            <Route path="/wiki/:pageId" element={<WikiDetailPage />} />
            <Route path="/wiki/:pageId/edit" element={<WikiEditorPage />} />
            <Route
              path="/config"
              element={<Navigate to="/settings" replace />}
            />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/identity" element={<IdentityPage />} />
            <Route
              path="/pre-approval-tokens"
              element={<PreApprovalTokensPage />}
            />
            {/* Extension-contributed routes. */}
            {pluginRoutes.map(route => (
              <Route
                key={route.path}
                path={route.path}
                element={<route.component />}
              />
            ))}
            <Route path="*" element={<ExtensionRouteFallback />} />
          </Routes>
        </KeyedErrorBoundary>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <WebSocketProvider>
          <BrowserRouter>
            <ExtensionProvider>
              <AppLayout />
            </ExtensionProvider>
          </BrowserRouter>
        </WebSocketProvider>
      </AuthProvider>
    </ToastProvider>
  );
}
