import React, { useState, useEffect } from 'react';
import { Sun, Moon, Search, ShieldAlert, User, Play, Pause, Menu } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useDemo } from '../../context/DemoContext';
import api from '../../services/api';

export default function Navbar({ onMenuOpen }) {
  const { theme, toggleTheme } = useTheme();
  const { user } = useAuth();
  const { isDemoActive, toggleDemo, currentStepText } = useDemo();
  const [unreadAlerts, setUnreadAlerts] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    fetchAlertCount();
    const timer = setInterval(() => {
      if (!document.hidden) fetchAlertCount();
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  const fetchAlertCount = async () => {
    try {
      const res = await api.get('/dashboard/stats/');
      setUnreadAlerts(res.data?.pending_violations ?? 0);
    } catch (e) {
      console.error('Navbar alert count fetch error:', e);
    }
  };

  const handleSearchKeyDown = (e) => {
    if (e.key === 'Enter' && searchQuery.trim()) {
      navigate(`/workers?search=${encodeURIComponent(searchQuery.trim())}`);
    }
  };

  return (
    <header style={{
      minHeight: '68px',
      backgroundColor: 'var(--bg-dark-secondary)',
      borderBottom: '1px solid var(--border-dark)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '0.6rem clamp(0.75rem, 2.5vw, 2rem)',
      gap: '0.75rem',
      position: 'sticky',
      top: 0,
      zIndex: 40,
      flexWrap: 'wrap',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flex: 1, minWidth: '160px' }}>
        <button
          onClick={onMenuOpen}
          className="sv-mobile-menu-btn"
          aria-label="Open navigation menu"
        >
          <Menu size={20} />
        </button>

        <div className="sv-hide-mobile" style={{ position: 'relative', width: 'min(260px, 100%)' }}>
          <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dark-muted)' }} />
          <input
            type="text"
            placeholder="Search workers, IDs (Enter)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            className="input-field"
            style={{ paddingLeft: '36px', height: '38px', fontSize: '0.85rem' }}
          />
        </div>

        {isDemoActive && (
          <div className="sv-hide-mobile" style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '6px 12px',
            borderRadius: '9999px',
            background: 'rgba(6, 182, 212, 0.15)',
            border: '1px solid var(--cyan-primary)',
            color: 'var(--cyan-primary)',
            fontSize: '0.75rem',
            fontWeight: 700
          }}>
            <span className="pulse-dot" />
            <span>DEMO: <strong style={{ color: 'var(--text-dark-primary)' }}>{currentStepText}</strong></span>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
        <button
          onClick={toggleDemo}
          className={isDemoActive ? 'btn-danger' : 'btn-primary'}
          style={{ padding: '6px 12px', fontSize: '0.78rem', minHeight: '36px' }}
        >
          {isDemoActive ? <Pause size={14} /> : <Play size={14} />}
          <span className="sv-hide-mobile">{isDemoActive ? 'STOP DEMO' : 'DEMO MODE'}</span>
        </button>

        <button
          onClick={() => navigate('/alerts')}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '6px 10px',
            borderRadius: '9999px',
            background: 'rgba(244, 63, 94, 0.12)',
            border: '1px solid rgba(244, 63, 94, 0.3)',
            color: 'var(--rose-primary)',
            fontSize: '0.78rem',
            fontWeight: 700,
            cursor: 'pointer'
          }}
          title="View Pending Risk Alerts"
        >
          <ShieldAlert size={15} />
          <span>{unreadAlerts}</span>
          <span className="sv-hide-mobile">Alerts</span>
        </button>

        <button
          onClick={toggleTheme}
          style={{
            width: '36px',
            height: '36px',
            borderRadius: '10px',
            border: '1px solid var(--border-dark)',
            background: 'var(--bg-dark-card)',
            color: 'var(--text-dark-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer'
          }}
          aria-label="Toggle Dark/Light Mode"
          title="Toggle Dark/Light Mode"
        >
          {theme === 'dark' ? <Sun size={17} color="#f59e0b" /> : <Moon size={17} color="#06b6d4" />}
        </button>

        <div className="sv-hide-mobile" style={{ display: 'flex', alignItems: 'center', gap: '8px', paddingLeft: '0.5rem', borderLeft: '1px solid var(--border-dark)' }}>
          <div style={{
            width: '34px',
            height: '34px',
            borderRadius: '50%',
            background: 'linear-gradient(135deg, #06b6d4 0%, #3b82f6 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#ffffff',
            fontWeight: 700
          }}>
            <User size={16} />
          </div>
          <div>
            <p style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-dark-primary)' }}>
              {user?.first_name || user?.username || 'Admin'}
            </p>
            <p style={{ fontSize: '0.68rem', color: 'var(--text-dark-muted)' }}>Site Safety Admin</p>
          </div>
        </div>
      </div>
    </header>
  );
}
