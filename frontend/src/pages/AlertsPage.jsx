import React, { useState, useEffect } from 'react';
import { CheckCircle2, Filter, Eye, Clock, User, FileText, X, MapPin, Camera } from 'lucide-react';
import api, { resolveMediaUrl } from '../services/api';

export default function AlertsPage() {
  const [violations, setViolations] = useState([]);
  const [workers, setWorkers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [severityFilter, setSeverityFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [siteFilter, setSiteFilter] = useState('All');
  const [selectedViolation, setSelectedViolation] = useState(null);
  const [reviewWorkerId, setReviewWorkerId] = useState('');
  const [reviewStatus, setReviewStatus] = useState('Pending Review');
  const [reviewNotes, setReviewNotes] = useState('');
  const [savingReview, setSavingReview] = useState(false);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      const [vRes, wRes] = await Promise.all([api.get('/violations/'), api.get('/workers/')]);
      setViolations(Array.isArray(vRes.data) ? vRes.data : (vRes.data?.results || []));
      setWorkers(Array.isArray(wRes.data) ? wRes.data : (wRes.data?.results || []));
    } catch (e) {
      console.error('Violations fetch error:', e);
    } finally {
      setLoading(false);
    }
  };

  const openDetails = (v) => {
    setSelectedViolation(v);
    setReviewWorkerId(v.worker_detail?.worker_id || v.worker_id_snapshot || 'UNIDENTIFIED');
    setReviewStatus(v.review_status || 'Pending Review');
    setReviewNotes(v.review_notes || '');
  };

  const handleResolve = async (id) => {
    try {
      await api.post(`/violations/${id}/resolve/`);
      await fetchData();
      if (selectedViolation?.id === id) setSelectedViolation(null);
    } catch {
      alert('Failed to resolve alert');
    }
  };

  const handleSaveReview = async (e) => {
    e.preventDefault();
    if (!selectedViolation) return;
    setSavingReview(true);
    try {
      const res = await api.post(`/violations/${selectedViolation.id}/review/`, {
        review_status: reviewStatus,
        worker_id: reviewWorkerId,
        review_notes: reviewNotes,
      });
      setSelectedViolation(res.data);
      await fetchData();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to save review update.');
    } finally {
      setSavingReview(false);
    }
  };

  const sites = ['All', ...Array.from(new Set(violations.map((v) => v.site_id).filter(Boolean)))];

  const filteredViolations = violations.filter((v) => {
    const matchSev = severityFilter === 'All' || v.severity === severityFilter;
    const matchStat = statusFilter === 'All' || v.status === statusFilter || v.review_status === statusFilter;
    const matchSite = siteFilter === 'All' || v.site_id === siteFilter;
    return matchSev && matchStat && matchSite;
  });

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>Safety Violation & Risk Review Hub</h1>
        <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
          Real-time violation audit trail with camera site/building/floor/zone snapshots and administrator identity review.
        </p>
      </div>

      {/* Filter Bar */}
      <div className="glass-panel" style={{ padding: '1rem 1.25rem', borderRadius: '16px', display: 'flex', flexWrap: 'wrap', gap: '0.85rem', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-dark-muted)', fontSize: '0.85rem', fontWeight: 600 }}>
          <Filter size={16} /> Filters:
        </div>

        <select value={severityFilter} onChange={(e) => setSeverityFilter(e.target.value)} className="input-field" style={{ width: '160px', padding: '6px 10px', minHeight: '36px', fontSize: '0.84rem' }}>
          <option value="All">All Severities</option>
          <option value="Critical">Critical</option>
          <option value="High">High</option>
          <option value="Medium">Medium</option>
          <option value="Low">Low</option>
        </select>

        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input-field" style={{ width: '175px', padding: '6px 10px', minHeight: '36px', fontSize: '0.84rem' }}>
          <option value="All">All Review Statuses</option>
          <option value="Pending Review">Pending Review</option>
          <option value="Confirmed">Confirmed</option>
          <option value="Rejected">Rejected</option>
          <option value="Resolved">Resolved</option>
        </select>

        <select value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)} className="input-field" style={{ width: '185px', padding: '6px 10px', minHeight: '36px', fontSize: '0.84rem' }}>
          {sites.map((s) => (
            <option key={s} value={s}>{s === 'All' ? 'All Construction Sites' : s}</option>
          ))}
        </select>
      </div>

      {/* Violations Grid */}
      {loading ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--cyan-primary)' }}>Loading violations...</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: '1.15rem' }}>
          {filteredViolations.map((v) => {
            const workerDisplay = v.worker_detail?.full_name || v.worker_name_snapshot || 'UNIDENTIFIED';
            return (
              <div key={v.id} className="glass-panel glass-card-interactive" style={{ padding: '1.25rem', borderRadius: '18px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', fontWeight: 700, color: 'var(--cyan-primary)' }}>
                      {v.violation_id}
                    </span>
                    <span className={`badge ${v.severity === 'Critical' || v.severity === 'High' ? 'badge-rose' : 'badge-amber'}`}>
                      {v.severity}
                    </span>
                  </div>

                  <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.5rem' }}>{v.violation_type}</h3>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginBottom: '1rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <User size={14} color="var(--amber-primary)" />
                      <span>Worker: <strong style={{ color: workerDisplay === 'UNIDENTIFIED' ? 'var(--amber-primary)' : 'var(--text-dark-primary)' }}>{workerDisplay}</strong></span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <MapPin size={14} color="var(--cyan-primary)" />
                      <span>
                        {v.site_id ? `${v.site_id} • ${v.building} • ${v.floor} • ${v.zone}` : v.source_file}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Camera size={14} />
                      <span>Camera: {v.camera_id_snapshot || v.source_file} ({v.confidence_score}%)</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Clock size={14} />
                      <span>{new Date(v.timestamp).toLocaleString()}</span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button onClick={() => openDetails(v)} className="btn-secondary" style={{ flex: 1, padding: '8px', minHeight: '36px', fontSize: '0.8rem' }}>
                    <Eye size={14} /> Details / Review
                  </button>
                  {v.status === 'Pending' ? (
                    <button onClick={() => handleResolve(v.id)} className="btn-primary" style={{ padding: '8px 12px', minHeight: '36px', fontSize: '0.8rem' }}>
                      <CheckCircle2 size={14} /> Resolve
                    </button>
                  ) : (
                    <span className="badge badge-emerald">{v.review_status || 'Resolved'}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Alert Detail & Identity Review Modal */}
      {selectedViolation && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card">
            <button onClick={() => setSelectedViolation(null)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
              <span className="badge badge-rose">{selectedViolation.severity} Severity</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.88rem', color: 'var(--cyan-primary)', fontWeight: 700 }}>{selectedViolation.violation_id}</span>
            </div>

            <h2 style={{ fontSize: '1.25rem', fontWeight: 800, marginBottom: '0.75rem' }}>{selectedViolation.violation_type}</h2>

            {(selectedViolation.snapshot || selectedViolation.evidence_image_path) && (
              <div style={{ marginBottom: '1rem', borderRadius: '12px', overflow: 'hidden', border: '1px solid var(--border-dark)', maxHeight: '220px', background: '#050811' }}>
                <img
                  src={resolveMediaUrl(selectedViolation.snapshot || selectedViolation.evidence_image_path)}
                  alt="Violation Evidence"
                  style={{ width: '100%', maxHeight: '220px', objectFit: 'contain' }}
                />
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px', background: 'rgba(255, 255, 255, 0.03)', padding: '1rem', borderRadius: '12px', marginBottom: '1rem', fontSize: '0.82rem' }}>
              <div>Worker Name: <strong>{selectedViolation.worker_detail?.full_name || selectedViolation.worker_name_snapshot || 'UNIDENTIFIED'}</strong></div>
              <div>Worker ID: <strong>{selectedViolation.worker_detail?.worker_id || selectedViolation.worker_id_snapshot || 'UNIDENTIFIED'}</strong></div>
              <div>Employee No: <strong>{selectedViolation.employee_number_snapshot || '-'}</strong></div>
              <div>Camera: <strong>{selectedViolation.camera_id_snapshot || selectedViolation.source_file}</strong></div>
              <div>Site: <strong>{selectedViolation.site_id || '-'}</strong></div>
              <div>Building / Floor: <strong>{[selectedViolation.building, selectedViolation.floor].filter(Boolean).join(' / ') || '-'}</strong></div>
              <div>Zone: <strong>{selectedViolation.zone || '-'}</strong></div>
              <div>Confidence: <strong>{selectedViolation.confidence_score}%</strong></div>
              <div>Tracking ID: <strong>{selectedViolation.tracking_id || '-'}</strong></div>
              <div>Timestamp: <strong>{new Date(selectedViolation.timestamp).toLocaleString()}</strong></div>
            </div>

            <form onSubmit={handleSaveReview} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', borderTop: '1px solid var(--border-dark)', paddingTop: '1rem' }}>
              <h4 style={{ fontSize: '0.9rem', fontWeight: 700 }}>Administrator Review & Worker Verification</h4>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Assign / Correct Worker Identity</label>
                  <select value={reviewWorkerId} onChange={(e) => setReviewWorkerId(e.target.value)} className="input-field" style={{ fontSize: '0.84rem' }}>
                    <option value="UNIDENTIFIED">UNIDENTIFIED (Keep Uncertain)</option>
                    {workers.map((w) => (
                      <option key={w.worker_id} value={w.worker_id}>
                        {w.full_name} ({w.worker_id})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Review Status</label>
                  <select value={reviewStatus} onChange={(e) => setReviewStatus(e.target.value)} className="input-field" style={{ fontSize: '0.84rem' }}>
                    <option value="Pending Review">Pending Review</option>
                    <option value="Confirmed">Confirmed</option>
                    <option value="Rejected">Rejected</option>
                    <option value="Resolved">Resolved</option>
                  </select>
                </div>
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Review Notes</label>
                <input type="text" placeholder="Optional admin review notes..." value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} className="input-field" style={{ fontSize: '0.84rem' }} />
              </div>
              <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setSelectedViolation(null)} className="btn-secondary">Close</button>
                <button type="submit" className="btn-primary" disabled={savingReview}>
                  {savingReview ? 'Saving...' : 'Save Review Decision'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
