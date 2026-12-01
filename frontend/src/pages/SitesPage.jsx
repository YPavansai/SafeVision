import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  Plus,
  Edit,
  Eye,
  Users,
  Camera,
  ShieldAlert,
  FileSpreadsheet,
  Power,
  X,
  CheckCircle2,
  AlertCircle,
  MapPin,
  Clock,
  Search,
} from 'lucide-react';
import api from '../services/api';

const EMPTY_SITE_FORM = {
  site_name: '',
  site_code: '',
  construction_company: '',
  project_name: '',
  address: '',
  city: '',
  state: '',
  description: '',
  start_date: new Date().toISOString().split('T')[0],
  status: 'Active',
};

export default function SitesPage() {
  const navigate = useNavigate();
  const [sites, setSites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingSite, setEditingSite] = useState(null);
  const [formData, setFormData] = useState(EMPTY_SITE_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [detailSite, setDetailSite] = useState(null);
  const [detailData, setDetailData] = useState({ workers: [], cameras: [], violations: [] });
  const [confirmDeactivateSite, setConfirmDeactivateSite] = useState(null);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    fetchSites();
  }, [statusFilter]);

  const showToast = (text, type = 'success') => {
    setFeedback({ text, type });
    setTimeout(() => setFeedback(null), 5000);
  };

  const fetchSites = async () => {
    try {
      const params = {};
      if (statusFilter !== 'All') params.status = statusFilter;
      const res = await api.get('/sites/', { params });
      setSites(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Failed to load sites:', e);
      showToast('Failed to load construction sites.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const openCreateModal = () => {
    setEditingSite(null);
    setFormData(EMPTY_SITE_FORM);
    setShowFormModal(true);
  };

  const openEditModal = (site) => {
    setEditingSite(site);
    setFormData({
      site_name: site.site_name || '',
      site_code: site.site_code || '',
      construction_company: site.construction_company || '',
      project_name: site.project_name || '',
      address: site.address || '',
      city: site.city || '',
      state: site.state || '',
      description: site.description || '',
      start_date: site.start_date || new Date().toISOString().split('T')[0],
      status: site.status || 'Active',
    });
    setShowFormModal(true);
  };

  const handleSubmitSite = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      if (editingSite) {
        await api.patch(`/sites/${editingSite.id}/`, formData);
        showToast(`Construction site '${formData.site_name}' updated.`);
      } else {
        const res = await api.post('/sites/', formData);
        showToast(`Registered construction site '${res.data.site_name}' (${res.data.site_id}).`);
      }
      setShowFormModal(false);
      await fetchSites();
    } catch (err) {
      const detail = err.response?.data ? JSON.stringify(err.response.data) : err.message;
      showToast(`Error saving site: ${detail}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenDetails = async (site) => {
    setDetailSite(site);
    setDetailData({ workers: [], cameras: [], violations: [] });
    try {
      const [wRes, cRes, vRes] = await Promise.all([
        api.get(`/sites/${site.id}/workers/`),
        api.get(`/sites/${site.id}/cameras/`),
        api.get(`/sites/${site.id}/violations/`),
      ]);
      setDetailData({
        workers: Array.isArray(wRes.data) ? wRes.data : [],
        cameras: Array.isArray(cRes.data) ? cRes.data : [],
        violations: Array.isArray(vRes.data) ? vRes.data : [],
      });
    } catch (e) {
      console.error('Failed to load site details:', e);
    }
  };

  const handleToggleSiteStatus = async (site) => {
    try {
      const activate = site.status === 'Inactive';
      const res = await api.post(`/sites/${site.id}/deactivate/`, { activate });
      showToast(res.data.message);
      setConfirmDeactivateSite(null);
      await fetchSites();
    } catch (err) {
      showToast(err.response?.data?.error || 'Failed to update site status.', 'error');
    }
  };

  const visibleSites = sites.filter((s) => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    return (
      s.site_name.toLowerCase().includes(q) ||
      s.site_code.toLowerCase().includes(q) ||
      s.site_id.toLowerCase().includes(q) ||
      (s.city || '').toLowerCase().includes(q) ||
      (s.construction_company || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div className="sv-page-header">
        <div>
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>
            Multi-Construction-Site Management
          </h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Register, monitor, and manage multiple active construction sites with isolated compliance metrics and preserved historical data.
          </p>
        </div>

        <button onClick={openCreateModal} className="btn-primary">
          <Plus size={18} /> Register Construction Site
        </button>
      </div>

      {feedback && (
        <div style={{
          padding: '0.85rem 1.25rem',
          borderRadius: '12px',
          background: feedback.type === 'error' ? 'rgba(244, 63, 94, 0.14)' : 'rgba(16, 185, 129, 0.14)',
          border: `1px solid ${feedback.type === 'error' ? 'var(--rose-primary)' : 'var(--emerald-primary)'}`,
          color: feedback.type === 'error' ? 'var(--rose-primary)' : 'var(--emerald-primary)',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          fontSize: '0.88rem',
          fontWeight: 600,
        }}>
          {feedback.type === 'error' ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="glass-panel" style={{ padding: '1rem 1.25rem', borderRadius: '16px', display: 'flex', flexWrap: 'wrap', gap: '0.85rem', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: '220px', maxWidth: '420px' }}>
          <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dark-muted)' }} />
          <input
            type="text"
            placeholder="Search site name, code, ID, city, or company..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="input-field"
            style={{ paddingLeft: '36px', height: '38px', fontSize: '0.85rem' }}
          />
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {['All', 'Active', 'Inactive'].map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={statusFilter === st ? 'btn-primary' : 'btn-secondary'}
              style={{ padding: '6px 12px', minHeight: '36px', fontSize: '0.8rem' }}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Site Cards Grid */}
      {loading ? (
        <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--cyan-primary)' }}>
          Loading Construction Sites...
        </div>
      ) : visibleSites.length === 0 ? (
        <div className="glass-panel" style={{ padding: '2.5rem', borderRadius: '18px', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
          <Building2 size={36} style={{ margin: '0 auto 0.75rem', opacity: 0.6 }} />
          <p style={{ fontWeight: 600 }}>No construction sites match your filters.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(330px, 1fr))', gap: '1.25rem' }}>
          {visibleSites.map((site) => {
            const score = site.compliance_score ?? 100;
            const scoreColor = score >= 85 ? 'var(--emerald-primary)' : score >= 65 ? 'var(--amber-primary)' : 'var(--rose-primary)';
            return (
              <div key={site.id} className="glass-panel glass-card-interactive" style={{ padding: '1.35rem', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', fontWeight: 700, color: 'var(--cyan-primary)' }}>
                        {site.site_code}
                      </span>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>({site.site_id})</span>
                    </div>
                    <h3 style={{ fontSize: '1.12rem', fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {site.site_name}
                    </h3>
                    <p style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>
                      {site.construction_company || site.project_name || 'SafeVision Site Operations'}
                      {site.city ? ` • ${site.city}${site.state ? `, ${site.state}` : ''}` : ''}
                    </p>
                  </div>
                  <span className={`badge ${site.status === 'Active' ? 'badge-emerald' : 'badge-rose'}`}>
                    {site.status}
                  </span>
                </div>

                {/* Metrics Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.65rem', fontSize: '0.8rem' }}>
                  <div style={{ padding: '0.65rem', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                    <span style={{ color: 'var(--text-dark-muted)', fontSize: '0.72rem', display: 'block' }}>Assigned Workers</span>
                    <strong style={{ fontSize: '1.1rem', color: 'var(--cyan-primary)' }}>{site.total_assigned_workers ?? 0}</strong>
                  </div>
                  <div style={{ padding: '0.65rem', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                    <span style={{ color: 'var(--text-dark-muted)', fontSize: '0.72rem', display: 'block' }}>Cameras / Sources</span>
                    <strong style={{ fontSize: '1.1rem', color: 'var(--amber-primary)' }}>{site.total_cameras ?? 0}</strong>
                  </div>
                  <div style={{ padding: '0.65rem', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                    <span style={{ color: 'var(--text-dark-muted)', fontSize: '0.72rem', display: 'block' }}>Recorded Violations</span>
                    <strong style={{ fontSize: '1.1rem' }}>{site.total_violations ?? 0}</strong>
                  </div>
                  <div style={{ padding: '0.65rem', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                    <span style={{ color: 'var(--text-dark-muted)', fontSize: '0.72rem', display: 'block' }}>Open Violations</span>
                    <strong style={{ fontSize: '1.1rem', color: (site.open_violations ?? 0) > 0 ? 'var(--rose-primary)' : 'var(--emerald-primary)' }}>
                      {site.open_violations ?? 0}
                    </strong>
                  </div>
                </div>

                {/* Compliance Progress Bar */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: '5px' }}>
                    <span style={{ color: 'var(--text-dark-secondary)', fontWeight: 600 }}>PPE Compliance Score</span>
                    <strong style={{ color: scoreColor }}>{score}%</strong>
                  </div>
                  <div style={{ width: '100%', height: '8px', borderRadius: '999px', background: 'rgba(255,255,255,0.07)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.min(100, Math.max(0, score))}%`, height: '100%', background: scoreColor, transition: 'width 0.35s ease' }} />
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>
                  <Clock size={13} />
                  <span>
                    Last Monitoring: {site.last_monitoring_activity ? new Date(site.last_monitoring_activity).toLocaleString() : 'No monitoring session yet'}
                  </span>
                </div>

                {/* Action Buttons */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                  <button onClick={() => handleOpenDetails(site)} className="btn-secondary" style={{ padding: '6px 8px', minHeight: '34px', fontSize: '0.75rem' }}>
                    <Eye size={13} /> Details
                  </button>
                  <button onClick={() => openEditModal(site)} className="btn-secondary" style={{ padding: '6px 8px', minHeight: '34px', fontSize: '0.75rem' }}>
                    <Edit size={13} /> Edit
                  </button>
                  <button onClick={() => navigate(`/workers?site_id=${site.id}`)} className="btn-secondary" style={{ padding: '6px 8px', minHeight: '34px', fontSize: '0.75rem' }}>
                    <Users size={13} /> Workers
                  </button>
                  <button onClick={() => navigate(`/monitoring?site_id=${site.id}`)} className="btn-secondary" style={{ padding: '6px 8px', minHeight: '34px', fontSize: '0.75rem' }}>
                    <Camera size={13} /> Monitor
                  </button>
                  <button onClick={() => navigate(`/alerts?site_id=${site.id}`)} className="btn-secondary" style={{ padding: '6px 8px', minHeight: '34px', fontSize: '0.75rem' }}>
                    <ShieldAlert size={13} /> Violations
                  </button>
                  <button onClick={() => navigate(`/reports?site_id=${site.id}`)} className="btn-secondary" style={{ padding: '6px 8px', minHeight: '34px', fontSize: '0.75rem' }}>
                    <FileSpreadsheet size={13} /> Reports
                  </button>
                </div>

                <button
                  onClick={() => setConfirmDeactivateSite(site)}
                  className={site.status === 'Active' ? 'btn-danger' : 'btn-primary'}
                  style={{ width: '100%', padding: '7px', minHeight: '36px', fontSize: '0.78rem' }}
                >
                  <Power size={14} /> {site.status === 'Active' ? 'Deactivate Site (Preserve History)' : 'Reactivate Site'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Site Registration / Edit Modal */}
      {showFormModal && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '640px' }}>
            <button onClick={() => setShowFormModal(false)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <h2 style={{ fontSize: '1.25rem', fontWeight: 800, marginBottom: '0.35rem' }}>
              {editingSite ? `Edit Site: ${editingSite.site_name}` : 'Register New Construction Site'}
            </h2>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginBottom: '1rem' }}>
              {editingSite ? `Site ID: ${editingSite.site_id} (Created ${new Date(editingSite.created_at).toLocaleDateString()})` : 'A unique Site ID (SITE-XXXXXX) is automatically generated upon registration.'}
            </p>

            <form onSubmit={handleSubmitSite} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Site Name *</label>
                  <input type="text" required value={formData.site_name} onChange={(e) => setFormData({ ...formData, site_name: e.target.value })} placeholder="e.g. XX Construction Site" className="input-field" />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Site Code *</label>
                  <input type="text" required value={formData.site_code} onChange={(e) => setFormData({ ...formData, site_code: e.target.value })} placeholder="e.g. XX-01" className="input-field" />
                </div>
              </div>

              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Construction Company</label>
                  <input type="text" value={formData.construction_company} onChange={(e) => setFormData({ ...formData, construction_company: e.target.value })} placeholder="Apex Infrastructure Ltd." className="input-field" />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Project Name</label>
                  <input type="text" value={formData.project_name} onChange={(e) => setFormData({ ...formData, project_name: e.target.value })} placeholder="Tower A Structural Phase" className="input-field" />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Site Address</label>
                <input type="text" value={formData.address} onChange={(e) => setFormData({ ...formData, address: e.target.value })} placeholder="Plot 42, Industrial Corridor" className="input-field" />
              </div>

              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>City</label>
                  <input type="text" value={formData.city} onChange={(e) => setFormData({ ...formData, city: e.target.value })} className="input-field" />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>State</label>
                  <input type="text" value={formData.state} onChange={(e) => setFormData({ ...formData, state: e.target.value })} className="input-field" />
                </div>
              </div>

              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Site Start Date</label>
                  <input type="date" value={formData.start_date} onChange={(e) => setFormData({ ...formData, start_date: e.target.value })} className="input-field" />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Site Status</label>
                  <select value={formData.status} onChange={(e) => setFormData({ ...formData, status: e.target.value })} className="input-field">
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              </div>

              <div>
                <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Site Description</label>
                <textarea rows={2} value={formData.description} onChange={(e) => setFormData({ ...formData, description: e.target.value })} className="input-field" />
              </div>

              <button type="submit" disabled={submitting} className="btn-primary" style={{ marginTop: '0.25rem' }}>
                {submitting ? 'Saving...' : editingSite ? 'Update Construction Site' : 'Register Site'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Site Details Inspection Modal */}
      {detailSite && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '720px' }}>
            <button onClick={() => setDetailSite(null)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
              <MapPin size={18} color="var(--cyan-primary)" />
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', color: 'var(--cyan-primary)', fontWeight: 700 }}>
                {detailSite.site_id} • {detailSite.site_code}
              </span>
            </div>
            <h2 style={{ fontSize: '1.3rem', fontWeight: 800, marginBottom: '0.4rem' }}>{detailSite.site_name}</h2>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-dark-secondary)', marginBottom: '1rem' }}>
              {detailSite.construction_company || '-'} | {detailSite.project_name || '-'} | {detailSite.address || detailSite.city || 'Address not set'}
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem', marginBottom: '1.15rem' }}>
              <div style={{ padding: '0.75rem', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>Assigned Workers</span>
                <p style={{ fontSize: '1.2rem', fontWeight: 800 }}>{detailData.workers.filter((a) => a.status === 'Active').length}</p>
              </div>
              <div style={{ padding: '0.75rem', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>Cameras / Sources</span>
                <p style={{ fontSize: '1.2rem', fontWeight: 800 }}>{detailData.cameras.length}</p>
              </div>
              <div style={{ padding: '0.75rem', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>Compliance Score</span>
                <p style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--emerald-primary)' }}>{detailSite.compliance_score ?? 100}%</p>
              </div>
            </div>

            <h4 style={{ fontSize: '0.88rem', fontWeight: 700, marginBottom: '0.4rem' }}>Assigned Workers History ({detailData.workers.length})</h4>
            <div style={{ maxHeight: '140px', overflowY: 'auto', marginBottom: '1rem', border: '1px solid var(--border-dark)', borderRadius: '10px', padding: '0.5rem' }}>
              {detailData.workers.length === 0 ? (
                <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-muted)' }}>No workers assigned to this site yet.</p>
              ) : (
                detailData.workers.map((a) => (
                  <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 6px', fontSize: '0.8rem', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                    <span><strong>{a.worker_detail?.full_name}</strong> ({a.worker_detail?.worker_id})</span>
                    <span className={`badge ${a.status === 'Active' ? 'badge-emerald' : 'badge-amber'}`}>{a.status}</span>
                  </div>
                ))
              )}
            </div>

            <h4 style={{ fontSize: '0.88rem', fontWeight: 700, marginBottom: '0.4rem' }}>Monitoring Sources ({detailData.cameras.length})</h4>
            <div style={{ maxHeight: '120px', overflowY: 'auto', border: '1px solid var(--border-dark)', borderRadius: '10px', padding: '0.5rem' }}>
              {detailData.cameras.length === 0 ? (
                <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-muted)' }}>No cameras registered under this site yet.</p>
              ) : (
                detailData.cameras.map((c) => (
                  <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 6px', fontSize: '0.8rem' }}>
                    <span><strong>{c.camera_id}</strong> — {c.camera_name} ({c.camera_type} • {c.zone})</span>
                    <span className={`badge ${c.status === 'Active' ? 'badge-emerald' : 'badge-amber'}`}>{c.status}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Deactivate Confirmation Dialog */}
      {confirmDeactivateSite && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '460px' }}>
            <h3 style={{ fontSize: '1.15rem', fontWeight: 800, marginBottom: '0.5rem' }}>
              {confirmDeactivateSite.status === 'Active' ? 'Deactivate Construction Site?' : 'Reactivate Construction Site?'}
            </h3>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-dark-secondary)', lineHeight: 1.5, marginBottom: '1.25rem' }}>
              {confirmDeactivateSite.status === 'Active'
                ? `Deactivating '${confirmDeactivateSite.site_name}' stops new worker assignments and monitoring sessions on this site. All existing attendance records, violations, reports, and camera logs are permanently preserved.`
                : `Reactivating '${confirmDeactivateSite.site_name}' allows worker assignments and monitoring sessions again.`}
            </p>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setConfirmDeactivateSite(null)} className="btn-secondary">Cancel</button>
              <button onClick={() => handleToggleSiteStatus(confirmDeactivateSite)} className={confirmDeactivateSite.status === 'Active' ? 'btn-danger' : 'btn-primary'}>
                {confirmDeactivateSite.status === 'Active' ? 'Confirm Deactivate' : 'Confirm Reactivate'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
