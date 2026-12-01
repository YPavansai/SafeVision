import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  ShieldCheck,
  LayoutDashboard,
  Building2,
  BarChart3,
  History,
  Users,
  UserCheck,
  Video,
  Scan,
  BellRing,
  Film,
  FileSpreadsheet,
  Activity,
  LogOut,
  X
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

export default function Sidebar({ isOpen = false, onClose }) {
  const { logout, user } = useAuth();

  const navItems = [
    { path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { path: '/sites', label: 'Construction Sites', icon: Building2 },
    { path: '/workers', label: 'Worker Registry', icon: Users },
    { path: '/attendance', label: 'Face Attendance', icon: UserCheck },
    { path: '/monitoring', label: 'Live CCTV Monitor', icon: Video },
    { path: '/image-analysis', label: 'Image Analysis AI', icon: Scan },
    { path: '/alerts', label: 'Violations & Evidence', icon: BellRing },
    { path: '/analytics', label: 'Site Analytics', icon: BarChart3 },
    { path: '/reports', label: 'Compliance Reports', icon: FileSpreadsheet },
    { path: '/media-library', label: 'Media Library', icon: Film },
    { path: '/audit-logs', label: 'Admin Audit Log', icon: History },
    { path: '/diagnostics', label: 'Pipeline Health', icon: Activity },
  ];

  return (
    <>
      <div
        className={`sv-sidebar-backdrop ${isOpen ? 'sv-sidebar-open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className={`sv-sidebar ${isOpen ? 'sv-sidebar-open' : ''}`}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 0.5rem 1.25rem 0.5rem', borderBottom: '1px solid var(--border-dark)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{
              width: '40px',
              height: '40px',
              borderRadius: '12px',
              background: 'linear-gradient(135deg, #f59e0b 0%, #06b6d4 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 0 16px rgba(245, 158, 11, 0.35)'
            }}>
              <ShieldCheck size={24} color="#ffffff" />
            </div>
            <div>
              <h1 style={{ fontSize: '1.2rem', fontWeight: 800, letterSpacing: '-0.02em', color: 'var(--text-dark-primary)' }}>
                SafeVision
              </h1>
              <span style={{ fontSize: '0.68rem', color: 'var(--amber-primary)', fontWeight: 600, letterSpacing: '0.05em' }}>
                SAFETY COMPLIANCE
              </span>
            </div>
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="sv-mobile-menu-btn"
              aria-label="Close navigation"
              style={{ width: '34px', height: '34px' }}
            >
              <X size={18} />
            </button>
          )}
        </div>

        <div style={{
          margin: '1rem 0',
          padding: '0.75rem',
          borderRadius: '12px',
          background: 'rgba(245, 158, 11, 0.08)',
          border: '1px solid rgba(245, 158, 11, 0.2)',
          display: 'flex',
          alignItems: 'center',
          gap: '10px'
        }}>
          <div className="pulse-dot" />
          <div style={{ minWidth: 0 }}>
            <p style={{ fontSize: '0.72rem', color: 'var(--text-dark-secondary)', fontWeight: 500 }}>Logged as Admin</p>
            <p style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--amber-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {user?.first_name || user?.username || 'Administrator'}
            </p>
          </div>
        </div>

        <nav style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1, overflowY: 'auto' }}>
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={onClose}
                style={({ isActive }) => ({
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  textDecoration: 'none',
                  fontSize: '0.9rem',
                  fontWeight: isActive ? 600 : 500,
                  color: isActive ? 'var(--text-dark-primary)' : 'var(--text-dark-secondary)',
                  background: isActive ? 'linear-gradient(90deg, rgba(6, 182, 212, 0.2) 0%, rgba(59, 130, 246, 0.1) 100%)' : 'transparent',
                  borderLeft: isActive ? '3px solid var(--cyan-primary)' : '3px solid transparent',
                  transition: 'all 0.2s ease'
                })}
              >
                <Icon size={18} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <button
          onClick={() => logout()}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '10px 14px',
            borderRadius: '10px',
            border: '1px solid var(--border-dark)',
            background: 'rgba(244, 63, 94, 0.08)',
            color: 'var(--rose-primary)',
            cursor: 'pointer',
            fontWeight: 600,
            fontSize: '0.88rem',
            marginTop: 'auto',
          }}
        >
          <LogOut size={18} />
          <span>Secure Logout</span>
        </button>
      </aside>
    </>
  );
}
