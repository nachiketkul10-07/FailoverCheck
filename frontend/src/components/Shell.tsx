import React from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Database,
  FlaskConical,
  GitBranch,
  HeartPulse,
  Home,
  LayoutDashboard,
  Menu,
  Moon,
  Network,
  Radio,
  Server,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type { SystemStatus } from '../api/types';

export const NAV_ITEMS = [
  { label: 'Overview', to: '/', icon: Home },
  { label: 'Team & Access', to: '/team', icon: Users, badge: 'CLOUD' },
  { label: 'Environments', to: '/environments', icon: Server },
  { label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard },
  { label: 'Playground', to: '/playground', icon: FlaskConical, badge: 'LAB' },
  { label: 'Run history', to: '/history', icon: Activity },
  { label: 'Analytics', to: '/analytics', icon: Radio },
  { label: 'Topology', to: '/topology', icon: Network },
  { label: 'Documentation', to: '/docs', icon: BookOpen },
  { label: 'System status', to: '/system', icon: HeartPulse },
] as const;

interface ShellProps {
  status?: SystemStatus;
  isError: boolean;
  isLoading: boolean;
  children: React.ReactNode;
}

export function Shell({ status, isError, isLoading, children }: ShellProps) {
  const [light, setLight] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState(false);
  const location = useLocation();

  const currentNav =
    NAV_ITEMS.find((n) => n.to === location.pathname) ??
    (location.pathname.startsWith('/runs/')
      ? { label: 'Live run' }
      : location.pathname.startsWith('/reports/')
      ? { label: 'Evidence report' }
      : { label: 'Control room' });

  const clusterLabel = isError
    ? 'Backend offline'
    : isLoading
    ? 'Connecting...'
    : status?.ready
    ? 'Cluster ready'
    : status?.state === 'initializing'
    ? 'Cluster initializing'
    : status?.state === 'running'
    ? 'Failover running'
    : `Cluster ${status?.state || 'unavailable'}`;

  const dotClass = isError
    ? 'pulse red'
    : status?.ready
    ? 'pulse green'
    : status?.state === 'initializing' || status?.state === 'running'
    ? 'pulse amber'
    : 'pulse gray';

  return (
    <div className={light ? 'app light' : 'app'}>
      <aside
        className={[
          'sidebar',
          mobileOpen ? 'show' : '',
          collapsed ? 'collapsed' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <div className="brand">
          <span className="brandmark">
            <Database size={18} />
          </span>
          {!collapsed && (
            <span>
              failover<span className="branddim">check</span>
              <small>POSTGRES RESILIENCE LAB</small>
            </span>
          )}
          <button
            className="collapsebtn"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </button>
          <button
            className="mobileclose"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        {!collapsed && (
          <div className="workspace">
            <span className="avatar">FC</span>
            <span>
              Public laboratory
              <small>Single-host Patroni HA</small>
            </span>
          </div>
        )}

        {!collapsed && <div className="navlabel">CONTROL ROOM</div>}

        <nav aria-label="Primary navigation">
          {NAV_ITEMS.map(({ label, to, icon: Icon, ...rest }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => setMobileOpen(false)}
              title={collapsed ? label : undefined}
              aria-label={label}
            >
              <Icon size={17} />
              {!collapsed && <span>{label}</span>}
              {!collapsed && 'badge' in rest && rest.badge && (
                <span className="navnew">{rest.badge}</span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="sidebottom">
          <div className="minihealth" title={clusterLabel}>
            <span className={dotClass} />
            {!collapsed && (
              <div>
                <b>{clusterLabel}</b>
                <small>{status?.boot_id ? `boot ${status.boot_id.slice(0, 8)}` : 'No boot ID'}</small>
              </div>
            )}
          </div>

          <a
            href="https://github.com/nachiketkul10-07/FailoverCheck"
            target="_blank"
            rel="noreferrer"
            title="Source repository"
          >
            <GitBranch size={16} />
            {!collapsed && (
              <>
                <span>Source repository</span>
                <ArrowUpRight size={14} />
              </>
            )}
          </a>

          <button
            onClick={() => setLight((l) => !l)}
            title={light ? 'Switch to dark theme' : 'Switch to light theme'}
          >
            {light ? <Moon size={16} /> : <Sun size={16} />}
            {!collapsed && <span>{light ? 'Dark' : 'Light'} appearance</span>}
          </button>
        </div>
      </aside>

      <main className={collapsed ? 'main main-collapsed' : 'main'}>
        <header className="topbar">
          <button
            className="hamb"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
          >
            <Menu size={18} />
          </button>
          <div className="crumb">
            FailoverCheck <span>/</span> <b>{currentNav.label}</b>
          </div>
          <div className="topright">
            <Link to="/system" className="livepill" title="View system status">
              <i className={isError ? 'dot-red' : isLoading && !status ? 'dot-amber' : 'dot-green'} />
              {isError ? 'API OFFLINE' : isLoading && !status ? 'API CONNECTING' : 'API ONLINE'}
            </Link>
            <span className="topsep" />
            <Link to="/topology" className="livepill" title="View cluster topology">
              <i className={status?.ready ? 'dot-green' : 'dot-amber'} />
              {status?.ready ? 'CLUSTER READY' : (status?.state || 'UNKNOWN').toUpperCase()}
            </Link>
          </div>
        </header>

        {children}

        <footer>
          <span>FailoverCheck · Public PostgreSQL HA Resilience Lab</span>
          <span>Single-host laboratory · Ephemeral boot history · $0 Free Tier</span>
        </footer>
      </main>

      {mobileOpen && (
        <button
          className="scrim"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        />
      )}
    </div>
  );
}
