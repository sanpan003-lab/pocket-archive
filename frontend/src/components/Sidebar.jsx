import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  Mic2, LayoutDashboard, Search, Star, Settings, FolderKanban,
  ChevronLeft, ChevronRight, Moon, Sun, RefreshCw, Check, AlertCircle,
  Sparkles, Mic, Calendar, BookOpen, LogOut, Trash2, MonitorDown, X,
  Smartphone, Monitor, Share, Users, Inbox, ListChecks, Lock,
} from 'lucide-react';
import { useLayout } from '../lib/layout';
import { useApp } from '../context/AppContext';
import { useAppearance } from '../context/appearanceStore';
import { useIsMobile } from '../hooks/useIsMobile';
import { getStats, triggerSync, getSyncStatus } from '../lib/api';

// ── Top nav ───────────────────────────────────────────────────────────────
// Lite (Pocket Notes): note-taking only
const LITE_NAV = [
  { to: '/quick',       icon: Mic,          label: 'Capture', end: true },
  { to: '/quick/inbox', icon: Inbox,        label: 'Inbox' },
  { to: '/lists',       icon: ListChecks,   label: 'Lists' },
  { to: '/projects',    icon: FolderKanban, label: 'Projects' },
  { to: '/shared',      icon: Users,        label: 'Shared with me' },
  { to: '/calendar',    icon: Calendar,     label: 'Calendar' },
  { to: '/vault',       icon: Lock,         label: 'Vault' },
  { to: '/search',      icon: Search,       label: 'Search' },
];
// Archive items (Dashboard, Favorites, Library) are the admin's
const ARCHIVE_ONLY = new Set(['/', '/favorites']);
const TOP_NAV = [
  { to: '/',          icon: LayoutDashboard, label: 'Dashboard', end: true },
  { to: '/quick',     icon: Mic,              label: 'Quick Capture'       },
  { to: '/projects',  icon: FolderKanban,     label: 'Projects'            },
  { to: '/shared',    icon: Users,            label: 'Shared with me'      },
  { to: '/vault',     icon: Lock,             label: 'Vault'               },
  { to: '/search',    icon: Search,           label: 'Search'              },
  { to: '/favorites', icon: Star,             label: 'Favorites'           },
];

// ── Library nav (filter pages) ────────────────────────────────────────────
const LIBRARY_NAV = [
  { to: '/ai-notes',        icon: Sparkles,  label: 'AI Notes',    countKey: 'withAiNotes'       },
  { to: '/recordings-list', icon: Mic,       label: 'Recordings',  countKey: 'withAudio'         },
  { to: '/calendar',        icon: Calendar,  label: 'Calendar',    countKey: null                },
  { to: '/summaries',       icon: BookOpen,  label: 'Hey Pocket',  countKey: 'withOriginalNotes' },
];

function CountBadge({ count, visible }) {
  if (!visible || !count) return null;
  return (
    <span
      className="ml-auto text-xs font-bold px-1.5 py-0.5 rounded-full shrink-0"
      style={{ background: 'rgba(245,158,11,0.15)', color: '#D97706', minWidth: 20, textAlign: 'center' }}
    >
      {count}
    </span>
  );
}

function timeAgo(date) {
  if (!date) return null;
  const mins = Math.floor((Date.now() - date) / 60000);
  if (mins < 1) return 'just now';
  if (mins === 1) return '1 min ago';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  return hrs === 1 ? '1 hr ago' : `${hrs} hrs ago`;
}

// ── Sync button: fire-and-forget + polling ────────────────────────────────
// state machine: 'idle' | 'loading' | 'success' | 'error'
function useSyncButton(triggerRefresh) {
  const [state, setState]               = useState('idle');
  const [errMsg, setErrMsg]             = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const pollRef    = useRef(null);
  const timeoutRef = useRef(null);

  function stopPolling() {
    if (pollRef.current)    { clearInterval(pollRef.current);  pollRef.current = null; }
    if (timeoutRef.current) { clearTimeout(timeoutRef.current); timeoutRef.current = null; }
  }

  useEffect(() => () => stopPolling(), []);

  function startPolling() {
    pollRef.current = setInterval(async () => {
      try {
        const status = await getSyncStatus();
        if (!status.running) {
          stopPolling();
          if (status.lastResult === 'success') {
            setLastSyncedAt(new Date());
            setState('success');
            setTimeout(() => { setState('idle'); triggerRefresh(); }, 3000);
          } else {
            setErrMsg(status.lastError || 'Sync failed');
            setState('error');
          }
        }
      } catch {
        // network hiccup — keep polling until timeout fires
      }
    }, 3000);

    timeoutRef.current = setTimeout(() => {
      stopPolling();
      setErrMsg('Sync is taking longer than expected — check server logs');
      setState('error');
    }, 10 * 60 * 1000);
  }

  async function run() {
    setState('loading');
    setErrMsg('');
    try {
      await triggerSync();
      startPolling();
    } catch (err) {
      setErrMsg(err.response?.data?.error || err.message || 'Sync failed to start');
      setState('error');
    }
  }

  return { state, errMsg, run, clearError: () => setState('idle'), lastSyncedAt };
}

export default function Sidebar() {
  const {
    sidebarOpen, setSidebarOpen,
    triggerRefresh, logout,
    mobileMenuOpen, setMobileMenuOpen,
  } = useApp();
  const { darkMode, setDarkMode } = useAppearance();
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  const [counts, setCounts] = useState({});
  const sync = useSyncButton(triggerRefresh);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const { lite, archive, appName } = useLayout();
  const topNav = lite ? LITE_NAV
    : archive ? TOP_NAV
      : [...TOP_NAV.filter(n => !ARCHIVE_ONLY.has(n.to)), { to: '/calendar', icon: Calendar, label: 'Calendar' }];

  useEffect(() => {
    if (!archive) return;
    getStats()
      .then(s => setCounts(s))
      .catch(() => {});
  }, [archive]);

  const W = isMobile ? 280 : (sidebarOpen ? 224 : 64);
  const showLabels = isMobile ? true : sidebarOpen;

  function closeMobileMenu() {
    if (isMobile) setMobileMenuOpen(false);
  }

  // Mobile: frosted glass overlay; Desktop: uses glass-sidebar CSS class
  const mobileGlassStyle = isMobile ? {
    background: darkMode ? 'rgba(10,10,10,0.85)' : 'rgba(255,255,255,0.88)',
    backdropFilter: 'blur(40px) saturate(200%)',
    WebkitBackdropFilter: 'blur(40px) saturate(200%)',
    borderRight: '1px solid rgba(255,255,255,0.15)',
  } : {};

  return (
    <>
    <aside
      className="glass-sidebar fixed top-0 left-0 h-full flex flex-col overflow-hidden transition-all duration-300"
      style={{
        width: W,
        zIndex: 50,
        transform: isMobile
          ? (mobileMenuOpen ? 'translateX(0)' : 'translateX(-100%)')
          : 'none',
        ...mobileGlassStyle,
      }}
    >
      {/* ── Branding ───────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 px-4 py-5 shrink-0">
        <div className="w-8 h-8 rounded-xl bg-brand-gradient flex items-center justify-center shrink-0 shadow-brand">
          <Mic2 size={16} className="text-white" />
        </div>
        {showLabels && (
          <span className="font-bold text-navy-900 dark:text-white text-sm leading-tight whitespace-nowrap animate-fade-in">
            {appName.split(' ')[0]}<br />{appName.split(' ')[1]}
          </span>
        )}
      </div>

      <div className="divider mx-3 mb-2" />

      {/* ── Scrollable nav area ────────────────────────────────────────────── */}
      <nav className="flex flex-col gap-0.5 px-2 flex-1 overflow-y-auto">
        {topNav.map(({ to, icon: Icon, label, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            title={!showLabels ? label : undefined}
            onClick={closeMobileMenu}
          >
            <Icon size={18} className="shrink-0" />
            {showLabels && <span className="animate-fade-in">{label}</span>}
          </NavLink>
        ))}

        {archive && showLabels && (
          <p className="text-[10px] font-bold uppercase tracking-widest text-navy-400 dark:text-white/30 px-3 pt-4 pb-1 animate-fade-in">
            Library
          </p>
        )}
        {archive && !showLabels && <div className="divider mx-2 my-2" />}

        {(archive ? LIBRARY_NAV : []).map(({ to, icon: Icon, label, countKey }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            title={!showLabels ? label : undefined}
            onClick={closeMobileMenu}
          >
            <Icon size={18} className="shrink-0" />
            {showLabels && (
              <>
                <span className="animate-fade-in flex-1">{label}</span>
                <CountBadge count={countKey ? counts[countKey] : null} visible={showLabels} />
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {/* ── Bottom actions ─────────────────────────────────────────────────── */}
      <div className="px-2 pb-4 flex flex-col gap-1.5 shrink-0">
        <div className="divider mb-1" />

        {/* Sync Now (archive) */}
        {archive && (<>
        <button
          className="btn-gold w-full justify-center transition-all"
          style={{
            padding: showLabels ? '9px 18px' : '9px 0',
            ...(sync.state === 'success' ? {
              background: 'linear-gradient(135deg, #10B981 0%, #059669 100%)',
              boxShadow: '0 4px 12px rgba(16,185,129,0.30)',
            } : {}),
          }}
          title={
            sync.state === 'loading' ? 'Syncing…' :
            sync.state === 'success' ? 'Synced!' :
            sync.state === 'error'   ? sync.errMsg :
            'Run pocket_sync.py'
          }
          onClick={sync.state === 'idle' || sync.state === 'error' ? sync.run : undefined}
          disabled={sync.state === 'loading'}
        >
          {sync.state === 'loading' && <RefreshCw size={15} className="shrink-0 animate-spin" />}
          {sync.state === 'success' && <Check size={15} className="shrink-0" />}
          {sync.state === 'error'   && <AlertCircle size={15} className="shrink-0" />}
          {sync.state === 'idle'    && <RefreshCw size={15} className="shrink-0" />}
          {showLabels && (
            <span className="animate-fade-in truncate">
              {sync.state === 'loading' ? 'Syncing…' :
               sync.state === 'success' ? 'Synced!' :
               sync.state === 'error'   ? 'Retry Sync' :
               'Sync Now'}
            </span>
          )}
        </button>

        {/* Indeterminate progress bar while syncing */}
        {sync.state === 'loading' && showLabels && (
          <div>
            <div className="sync-progress-bar mx-1 mt-0.5" />
            <p className="text-[10px] text-navy-400 dark:text-white/40 px-1 mt-1.5 leading-snug animate-pulse-text">
              Fetching recordings from Hey Pocket...
            </p>
          </div>
        )}

        {/* Last synced time */}
        {(sync.state === 'idle' || sync.state === 'success') && showLabels && sync.lastSyncedAt && (
          <p className="text-[10px] text-navy-400 dark:text-white/40 px-1">
            Last synced: {timeAgo(sync.lastSyncedAt)}
          </p>
        )}

        {/* Error message */}
        {sync.state === 'error' && showLabels && (
          <p className="text-[11px] text-red-400 px-1 leading-snug line-clamp-2" title={sync.errMsg}>
            {sync.errMsg}
          </p>
        )}
        </>)}

        <div className="divider" />

        {/* Install App */}
        <button
          className="nav-item w-full"
          onClick={() => setShowInstallModal(true)}
          title="Install App"
        >
          <MonitorDown size={18} className="shrink-0 text-gold-500" />
          {showLabels && <span className="animate-fade-in">Install App</span>}
        </button>

        {/* Dark mode toggle */}
        <button
          className="nav-item w-full"
          onClick={() => setDarkMode(d => !d)}
          title={darkMode ? 'Light mode' : 'Dark mode'}
        >
          {darkMode
            ? <Sun size={18} className="shrink-0 text-gold-500" />
            : <Moon size={18} className="shrink-0" />
          }
          {showLabels && (
            <span className="animate-fade-in">
              {darkMode ? 'Light mode' : 'Dark mode'}
            </span>
          )}
        </button>

        {/* Settings */}
        <NavLink
          to="/settings"
          className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
          title="Settings"
          onClick={closeMobileMenu}
        >
          <Settings size={18} className="shrink-0" />
          {showLabels && <span className="animate-fade-in">Settings</span>}
        </NavLink>

        <div className="divider" />

        {/* Collapse — desktop only */}
        {!isMobile && (
          <button
            className="nav-item w-full"
            onClick={() => setSidebarOpen(o => !o)}
            title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          >
            {sidebarOpen
              ? <ChevronLeft size={18} className="shrink-0" />
              : <ChevronRight size={18} className="shrink-0" />
            }
            {sidebarOpen && <span className="animate-fade-in">Collapse</span>}
          </button>
        )}

        {/* Trash (recordings) */}
        {archive && (
        <NavLink
          to="/trash"
          className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
          title="Trash"
          onClick={closeMobileMenu}
          style={({ isActive }) => isActive ? {} : { color: '#94A3B8' }}
        >
          <Trash2 size={18} className="shrink-0" />
          {showLabels && <span className="animate-fade-in">Trash</span>}
        </NavLink>
        )}

        {/* Sign Out */}
        <button
          className="nav-item w-full"
          style={{ color: '#F87171' }}
          onMouseEnter={e => e.currentTarget.style.color = '#EF4444'}
          onMouseLeave={e => e.currentTarget.style.color = '#F87171'}
          onClick={async () => {
            closeMobileMenu();
            await logout();
            navigate('/login', { replace: true });
          }}
          title="Sign Out"
        >
          <LogOut size={18} className="shrink-0" />
          {showLabels && <span className="animate-fade-in">Sign Out</span>}
        </button>
      </div>
    </aside>

    {/* ── Install App Modal ─────────────────────────────────────────────── */}
    {showInstallModal && (
      <div
        className="fixed inset-0 z-[200] flex items-center justify-center p-4"
        style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)' }}
        onClick={() => setShowInstallModal(false)}
      >
        <div
          className="glass-card w-full max-w-sm p-6 animate-slide-up"
          onClick={e => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between mb-5">
            <div className="flex items-center gap-2">
              <MonitorDown size={20} className="text-gold-500" />
              <h2 className="text-base font-bold text-navy-900 dark:text-white">Install Pocket Archive</h2>
            </div>
            <button
              className="p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
              onClick={() => setShowInstallModal(false)}
            >
              <X size={16} className="text-navy-500 dark:text-white/60" />
            </button>
          </div>

          <p className="text-xs text-navy-500 dark:text-white/60 mb-5 leading-relaxed">
            Install Pocket Archive as an app for quick access from your home screen or desktop.
          </p>

          {/* iOS */}
          <div className="mb-4">
            <div className="flex items-center gap-2 mb-2">
              <Smartphone size={14} className="text-gold-500 shrink-0" />
              <span className="text-xs font-semibold text-navy-800 dark:text-white/90 uppercase tracking-wider">iPhone / iPad (Safari)</span>
            </div>
            <ol className="list-decimal list-outside ml-5 space-y-1">
              {[
                'Open this site in Safari',
                <>Tap the <Share size={12} className="inline mb-0.5" /> Share button in the toolbar</>,
                'Scroll down and tap "Add to Home Screen"',
                'Tap "Add" to confirm',
              ].map((step, i) => (
                <li key={i} className="text-xs text-navy-600 dark:text-white/70 leading-relaxed">{step}</li>
              ))}
            </ol>
          </div>

          {/* Android */}
          <div className="mb-4">
            <div className="flex items-center gap-2 mb-2">
              <Smartphone size={14} className="text-gold-500 shrink-0" />
              <span className="text-xs font-semibold text-navy-800 dark:text-white/90 uppercase tracking-wider">Android (Chrome)</span>
            </div>
            <ol className="list-decimal list-outside ml-5 space-y-1">
              {[
                'Open this site in Chrome',
                'Tap the ⋮ menu (top-right)',
                'Tap "Add to Home screen" or "Install app"',
                'Tap "Add" to confirm',
              ].map((step, i) => (
                <li key={i} className="text-xs text-navy-600 dark:text-white/70 leading-relaxed">{step}</li>
              ))}
            </ol>
          </div>

          {/* Desktop */}
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Monitor size={14} className="text-gold-500 shrink-0" />
              <span className="text-xs font-semibold text-navy-800 dark:text-white/90 uppercase tracking-wider">Desktop (Chrome / Edge)</span>
            </div>
            <ol className="list-decimal list-outside ml-5 space-y-1">
              {[
                'Open this site in Chrome or Edge',
                'Look for the install icon (⊕) in the address bar',
                'Click "Install" in the prompt',
              ].map((step, i) => (
                <li key={i} className="text-xs text-navy-600 dark:text-white/70 leading-relaxed">{step}</li>
              ))}
            </ol>
          </div>

          <button
            className="btn-gold w-full mt-5 text-sm"
            onClick={() => setShowInstallModal(false)}
          >
            Got it
          </button>
        </div>
      </div>
    )}
    </>
  );
}
