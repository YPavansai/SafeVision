import React, { useState, useEffect } from 'react';
import { History, Search, Filter } from 'lucide-react';
import api from '../services/api';

const ACTION_OPTIONS = [
  'All',
  'SITE_CREATED',
  'SITE_UPDATED',
  'SITE_DEACTIVATED',
  'WORKER_ASSIGNED',
  'WORKER_TRANSFERRED',
  'CAMERA_ADDED',
  'CAMERA_UPDATED',
  'MONITORING_STARTED',
  'MONITORING_STOPPED',
  'VIOLATION_REVIEWED',
  'VIOLATION_ARCHIVED',
  'VIOLATION_RESTORED',
  'VIOLATION_DELETED',
  'REPORT_GENERATED',
  'SEVERITY_RULE_UPDATED',
];

export default function AuditLogPage() {
  const [logs, setLogs] = useState([]);
  const [actionFilter, setActionFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchLogs();
  }, [actionFilter, page]);

  const fetchLogs = async () => {
    setLoading(true);
    try {
      const params = { page, page_size: 25 };
      if (actionFilter !== 'All') params.action = actionFilter;
      if (search.trim()) params.search = search.trim();
      const res = await api.get('/audit-logs/', { params });
      if (Array.isArray(res.data)) {
        setLogs(res.data);
        setTotalPages(1);
      } else {
        setLogs(res.data?.results || []);
        setTotalPages(res.data?.total_pages || 1);
      }
    } catch (e) {
      console.error('Audit logs fetch error:', e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>
          Administrator System Audit Log
        </h1>
        <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
          Immutable accountability log of site changes, worker assignments/transfers, monitoring sessions, violation reviews/archival/deletions, and report exports.
        </p>
      </div>

      <div className="glass-panel" style={{ padding: '1rem 1.25rem', borderRadius: '16px', display: 'flex', flexWrap: 'wrap', gap: '0.85rem', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.84rem', color: 'var(--text-dark-muted)' }}>
          <Filter size={16} /> Action:
        </div>
        <select value={actionFilter} onChange={(e) => { setPage(1); setActionFilter(e.target.value); }} className="input-field" style={{ width: '230px', height: '38px', fontSize: '0.84rem' }}>
          {ACTION_OPTIONS.map((a) => (
            <option key={a} value={a}>{a === 'All' ? 'All Admin Actions' : a}</option>
          ))}
        </select>

        <div style={{ position: 'relative', flex: 1, minWidth: '220px', maxWidth: '380px' }}>
          <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dark-muted)' }} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { setPage(1); fetchLogs(); } }}
            placeholder="Search description, record ID, or admin..."
            className="input-field"
            style={{ paddingLeft: '36px', height: '38px', fontSize: '0.84rem' }}
          />
        </div>
        <button onClick={() => { setPage(1); fetchLogs(); }} className="btn-secondary" style={{ height: '38px', padding: '0 14px', fontSize: '0.82rem' }}>
          Search
        </button>
      </div>

      <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px', overflowX: 'auto' }}>
        <h3 style={{ fontSize: '1.02rem', fontWeight: 700, marginBottom: '0.85rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <History size={18} color="var(--cyan-primary)" /> Audit Events ({logs.length})
        </h3>
        {loading ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--cyan-primary)' }}>Loading audit logs...</div>
        ) : (
          <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                <th style={{ padding: '10px' }}>Timestamp</th>
                <th style={{ padding: '10px' }}>Action</th>
                <th style={{ padding: '10px' }}>Target Record</th>
                <th style={{ padding: '10px' }}>Admin</th>
                <th style={{ padding: '10px' }}>Description</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: '1.75rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>No audit entries recorded yet.</td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                    <td style={{ padding: '10px', fontSize: '0.78rem', color: 'var(--text-dark-secondary)', whiteSpace: 'nowrap' }}>
                      {new Date(l.timestamp).toLocaleString()}
                    </td>
                    <td style={{ padding: '10px' }}>
                      <span className={`badge ${l.action.includes('DELETED') || l.action.includes('DEACTIVATED') ? 'badge-rose' : l.action.includes('ARCHIVED') ? 'badge-amber' : 'badge-cyan'}`}>
                        {l.action}
                      </span>
                    </td>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                      {l.target_model ? `${l.target_model}:${l.target_id}` : l.target_id}
                    </td>
                    <td style={{ padding: '10px', fontWeight: 600 }}>{l.admin_username || 'system'}</td>
                    <td style={{ padding: '10px' }}>{l.description}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '1rem' }}>
            <button disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="btn-secondary" style={{ padding: '4px 12px', fontSize: '0.8rem' }}>Prev</button>
            <span style={{ fontSize: '0.82rem', alignSelf: 'center' }}>Page {page} / {totalPages}</span>
            <button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="btn-secondary" style={{ padding: '4px 12px', fontSize: '0.8rem' }}>Next</button>
          </div>
        )}
      </div>
    </div>
  );
}
