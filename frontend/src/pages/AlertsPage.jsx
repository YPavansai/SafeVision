import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Filter,
  Eye,
  Clock,
  User,
  X,
  MapPin,
  Camera,
  Archive,
  RotateCcw,
  Trash2,
  ShieldAlert,
  SlidersHorizontal,
  Search,
  CheckSquare,
  Square,
  Image as ImageIcon,
  History,
  Cpu,
  Plus,
} from 'lucide-react';
import api, { resolveMediaUrl } from '../services/api';

const VIOLATION_TYPES = [
  'Missing Helmet',
  'Missing Vest',
  'Missing Gloves',
  'Missing Boots',
  'Restricted Zone',
  'Fire / Smoke',
  'Other',
];

const SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];

function severityBadgeClass(severity) {
  if (severity === 'Critical' || severity === 'High') return 'badge-rose';
  if (severity === 'Medium') return 'badge-amber';
  return 'badge-cyan';
}

function reviewBadgeClass(status) {
  if (status === 'Confirmed') return 'badge-rose';
  if (status === 'Resolved') return 'badge-emerald';
  if (status === 'False Positive' || status === 'Rejected') return 'badge-cyan';
  return 'badge-amber';
}

export default function AlertsPage() {
  const [searchParams] = useSearchParams();
  const initialSite = searchParams.get('site_id') || 'All';

  const [violations, setViolations] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const [workers, setWorkers] = useState([]);
  const [sites, setSites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [actionMsg, setActionMsg] = useState(null);

  // Filters & Archive View State
  const [archivedMode, setArchivedMode] = useState('active'); // 'active' | 'archived'
  const [siteFilter, setSiteFilter] = useState(initialSite);
  const [workerFilter, setWorkerFilter] = useState('All');
  const [typeFilter, setTypeFilter] = useState('All');
  const [severityFilter, setSeverityFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [ordering, setOrdering] = useState('-timestamp');

  // Selection for Bulk Actions
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Inspection / Review Modal State
  const [selectedViolation, setSelectedViolation] = useState(null);
  const [modalTab, setModalTab] = useState('review');
  const [imgBroken, setImgBroken] = useState(false);
  const [reviewWorkerId, setReviewWorkerId] = useState('');
  const [reviewStatus, setReviewStatus] = useState('Pending Review');
  const [reviewNotes, setReviewNotes] = useState('');
  const [savingReview, setSavingReview] = useState(false);

  // Severity Policy Configuration State
  const [showSeverityPolicy, setShowSeverityPolicy] = useState(false);
  const [severityRules, setSeverityRules] = useState([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [newRuleForm, setNewRuleForm] = useState({
    violation_type: 'Missing Helmet',
    construction_site: '',
    severity: 'High',
  });

  const notify = (text, type = 'success') => {
    setActionMsg({ text, type });
    setTimeout(() => setActionMsg(null), 5000);
  };

  useEffect(() => {
    Promise.all([api.get('/workers/'), api.get('/sites/')])
      .then(([wRes, sRes]) => {
        setWorkers(Array.isArray(wRes.data) ? wRes.data : (wRes.data?.results || []));
        setSites(Array.isArray(sRes.data) ? sRes.data : (sRes.data?.results || []));
      })
      .catch((e) => console.error('Reference fetch error:', e));
  }, []);

  const buildFilterParams = useCallback(() => {
    const params = {
      archived: archivedMode,
      ordering,
    };
    if (siteFilter && siteFilter !== 'All') params.site_id = siteFilter;
    if (workerFilter && workerFilter !== 'All') params.worker_id = workerFilter;
    if (typeFilter && typeFilter !== 'All') params.violation_type = typeFilter;
    if (severityFilter && severityFilter !== 'All') params.severity = severityFilter;
    if (statusFilter && statusFilter !== 'All') params.review_status = statusFilter;
    if (dateFrom) params.date_from = dateFrom;
    if (dateTo) params.date_to = dateTo;
    if (searchQuery.trim()) params.search = searchQuery.trim();
    return params;
  }, [archivedMode, ordering, siteFilter, workerFilter, typeFilter, severityFilter, statusFilter, dateFrom, dateTo, searchQuery]);

  const fetchViolations = useCallback(async (targetPage = page) => {
    setLoading(true);
    try {
      const params = {
        ...buildFilterParams(),
        page: targetPage,
        page_size: 24,
      };
      const res = await api.get('/violations/', { params });
      if (Array.isArray(res.data)) {
        setViolations(res.data);
        setTotalCount(res.data.length);
        setTotalPages(1);
      } else {
        setViolations(res.data?.results || []);
        setTotalCount(res.data?.count ?? (res.data?.results?.length || 0));
        setTotalPages(res.data?.total_pages || 1);
      }
      setSelectedIds([]);
    } catch (e) {
      console.error('Violations fetch error:', e);
    } finally {
      setLoading(false);
    }
  }, [buildFilterParams, page]);

  useEffect(() => {
    fetchViolations(page);
  }, [fetchViolations, page]);

  const fetchSeverityRules = async () => {
    setRulesLoading(true);
    try {
      const res = await api.get('/severity-rules/');
      setSeverityRules(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Severity rules fetch error:', e);
    } finally {
      setRulesLoading(false);
    }
  };

  useEffect(() => {
    if (showSeverityPolicy) {
      fetchSeverityRules();
    }
  }, [showSeverityPolicy]);

  const resetFilters = () => {
    setSiteFilter('All');
    setWorkerFilter('All');
    setTypeFilter('All');
    setSeverityFilter('All');
    setStatusFilter('All');
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
    setOrdering('-timestamp');
    setPage(1);
  };

  const openDetails = (v) => {
    setSelectedViolation(v);
    setModalTab('review');
    setImgBroken(false);
    setReviewWorkerId(v.worker_detail?.worker_id || v.worker_id_snapshot || 'UNIDENTIFIED');
    setReviewStatus(v.review_status || 'Pending Review');
    setReviewNotes(v.review_notes || '');
  };

  const handleResolve = async (id) => {
    try {
      await api.post(`/violations/${id}/resolve/`);
      notify('Violation marked as Resolved.', 'success');
      await fetchViolations(page);
      if (selectedViolation?.id === id) setSelectedViolation(null);
    } catch {
      alert('Failed to resolve alert');
    }
  };

  const handleArchiveSingle = async (v) => {
    if (!window.confirm(`Archive violation ${v.violation_id}? You can restore it anytime from Archived Violations.`)) return;
    try {
      await api.post(`/violations/${v.id}/archive/`);
      notify(`Archived ${v.violation_id}.`, 'info');
      if (selectedViolation?.id === v.id) setSelectedViolation(null);
      await fetchViolations(page);
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to archive violation.');
    }
  };

  const handleRestoreSingle = async (v) => {
    try {
      await api.post(`/violations/${v.id}/restore/`);
      notify(`Restored ${v.violation_id} to active logs.`, 'success');
      if (selectedViolation?.id === v.id) setSelectedViolation(null);
      await fetchViolations(page);
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to restore violation.');
    }
  };

  const handlePermanentDeleteSingle = async (v) => {
    if (
      !window.confirm(
        `PERMANENTLY DELETE archived violation ${v.violation_id}?\n\nOnly this archived violation and unreferenced evidence image(s) will be removed. Workers, face templates, attendance, sites, and cameras are NEVER deleted.`
      )
    ) {
      return;
    }
    try {
      await api.delete(`/violations/${v.id}/?permanent=true`);
      notify(`Permanently deleted archived violation ${v.violation_id}.`, 'info');
      if (selectedViolation?.id === v.id) setSelectedViolation(null);
      await fetchViolations(page);
    } catch (e) {
      alert(e.response?.data?.error || 'Permanent delete failed.');
    }
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllOnPage = () => {
    if (violations.length === 0) return;
    if (selectedIds.length === violations.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(violations.map((v) => v.id));
    }
  };

  const handleBulkAction = async (action, applyFilters = false) => {
    if (!applyFilters && selectedIds.length === 0) return;
    const countLabel = applyFilters ? `all ${totalCount} filtered` : `${selectedIds.length} selected`;

    if (action === 'archive') {
      if (!window.confirm(`Archive ${countLabel} violation(s)? They will move to Archived Violations without affecting worker/site records.`)) {
        return;
      }
    } else if (action === 'restore') {
      if (!window.confirm(`Restore ${countLabel} archived violation(s) back to Active Violations?`)) {
        return;
      }
    } else if (action === 'delete_archived') {
      if (
        !window.confirm(
          `PERMANENTLY DELETE ${countLabel} archived violation(s)?\n\nThis removes only the archived violation rows and unreferenced evidence files. Registered workers, face biometrics, attendance, cameras, and sites remain untouched.`
        )
      ) {
        return;
      }
    }

    setBulkBusy(true);
    try {
      const payload = {
        action,
        ...(applyFilters
          ? { apply_filters: true, filters: buildFilterParams() }
          : { ids: selectedIds }),
        ...(action === 'delete_archived' ? { confirm_permanent: true } : {}),
      };
      const res = await api.post('/violations/bulk-action/', payload);
      notify(`Bulk ${action}: ${res.data?.affected_count ?? 0} violation(s) updated.`, 'success');
      await fetchViolations(1);
      setPage(1);
    } catch (err) {
      alert(err.response?.data?.error || `Bulk ${action} failed.`);
    } finally {
      setBulkBusy(false);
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
      notify('Review decision saved. Immutable AI detection metadata preserved.', 'success');
      await fetchViolations(page);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to save review update.');
    } finally {
      setSavingReview(false);
    }
  };

  const handleUpdateRuleSeverity = async (rule, newSeverity) => {
    try {
      await api.patch(`/severity-rules/${rule.id}/`, { severity: newSeverity });
      notify(`Updated ${rule.violation_type} rule severity to ${newSeverity}.`, 'success');
      fetchSeverityRules();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to update severity rule.');
    }
  };

  const handleToggleRuleActive = async (rule) => {
    try {
      await api.patch(`/severity-rules/${rule.id}/`, { is_active: !rule.is_active });
      fetchSeverityRules();
    } catch (e) {
      alert('Failed to toggle rule status.');
    }
  };

  const handleCreateRule = async (e) => {
    e.preventDefault();
    try {
      await api.post('/severity-rules/', {
        violation_type: newRuleForm.violation_type,
        construction_site: newRuleForm.construction_site ? Number(newRuleForm.construction_site) : null,
        severity: newRuleForm.severity,
        is_active: true,
      });
      notify('PPE Severity rule saved.', 'success');
      fetchSeverityRules();
    } catch (err) {
      alert(err.response?.data ? JSON.stringify(err.response.data) : 'Failed to create rule (check for duplicate site/category rule).');
    }
  };

  const activeEvidenceSrc = selectedViolation
    ? resolveMediaUrl(selectedViolation.evidence_image_path || selectedViolation.snapshot)
    : null;

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Header */}
      <div className="sv-page-header">
        <div>
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>
            Safety Violation & Risk Review Hub
          </h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Site-aware audit trail, immutable AI provenance review, selective archival/deletion, and PPE severity policy.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => { setArchivedMode('active'); setPage(1); }}
            className={archivedMode === 'active' ? 'btn-primary' : 'btn-secondary'}
          >
            <ShieldAlert size={16} /> Active Violations
          </button>
          <button
            type="button"
            onClick={() => { setArchivedMode('archived'); setPage(1); }}
            className={archivedMode === 'archived' ? 'btn-primary' : 'btn-secondary'}
          >
            <Archive size={16} /> Archived Violations
          </button>
          <button
            type="button"
            onClick={() => setShowSeverityPolicy((s) => !s)}
            className="btn-secondary"
          >
            <SlidersHorizontal size={16} /> {showSeverityPolicy ? 'Hide Severity Policy' : 'PPE Severity Policy'}
          </button>
        </div>
      </div>

      {actionMsg && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: '12px',
            background: actionMsg.type === 'success' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(6, 182, 212, 0.14)',
            border: `1px solid ${actionMsg.type === 'success' ? 'rgba(16, 185, 129, 0.35)' : 'rgba(6, 182, 212, 0.35)'}`,
            color: actionMsg.type === 'success' ? 'var(--emerald-primary)' : 'var(--cyan-primary)',
            fontSize: '0.84rem',
            fontWeight: 600,
          }}
        >
          {actionMsg.text}
        </div>
      )}

      {/* Collapsible PPE Severity Policy Configuration Panel */}
      {showSeverityPolicy && (
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <div>
              <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Configurable PPE Violation Severity Policy</h3>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>
                New violations resolve site-specific rule first, then global default rule. Historical violations keep their recorded severity.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateRule} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              value={newRuleForm.violation_type}
              onChange={(e) => setNewRuleForm({ ...newRuleForm, violation_type: e.target.value })}
              className="input-field"
              style={{ width: '190px' }}
            >
              {VIOLATION_TYPES.map((vt) => <option key={vt} value={vt}>{vt}</option>)}
            </select>
            <select
              value={newRuleForm.construction_site}
              onChange={(e) => setNewRuleForm({ ...newRuleForm, construction_site: e.target.value })}
              className="input-field"
              style={{ width: '220px' }}
            >
              <option value="">Global Default (All Sites)</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>{s.site_name} ({s.site_id})</option>
              ))}
            </select>
            <select
              value={newRuleForm.severity}
              onChange={(e) => setNewRuleForm({ ...newRuleForm, severity: e.target.value })}
              className="input-field"
              style={{ width: '140px' }}
            >
              {SEVERITIES.map((sv) => <option key={sv} value={sv}>{sv}</option>)}
            </select>
            <button type="submit" className="btn-primary" style={{ minHeight: '38px' }}>
              <Plus size={15} /> Add Override Rule
            </button>
          </form>

          {rulesLoading ? (
            <p style={{ fontSize: '0.84rem', color: 'var(--text-dark-muted)' }}>Loading severity rules...</p>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '10px' }}>
              {severityRules.map((rule) => (
                <div
                  key={rule.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '12px',
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid var(--border-dark)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                    <strong style={{ fontSize: '0.86rem' }}>{rule.violation_type}</strong>
                    <button
                      type="button"
                      onClick={() => handleToggleRuleActive(rule)}
                      className={`badge ${rule.is_active ? 'badge-emerald' : 'badge-amber'}`}
                      style={{ cursor: 'pointer', border: 'none' }}
                    >
                      {rule.is_active ? 'Active' : 'Disabled'}
                    </button>
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-dark-muted)' }}>
                    Scope: {rule.site_name_snapshot || 'Global Default'}
                  </div>
                  <select
                    value={rule.severity}
                    onChange={(e) => handleUpdateRuleSeverity(rule, e.target.value)}
                    className="input-field"
                    style={{ padding: '4px 8px', minHeight: '32px', fontSize: '0.8rem' }}
                  >
                    {SEVERITIES.map((sv) => <option key={sv} value={sv}>{sv}</option>)}
                  </select>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Comprehensive Filter & Search Panel */}
      <div className="glass-panel" style={{ padding: '1rem 1.25rem', borderRadius: '16px', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-dark-muted)', fontSize: '0.84rem', fontWeight: 600 }}>
            <Filter size={15} /> Filters ({totalCount}):
          </div>

          <div style={{ position: 'relative', flex: '1 1 210px' }}>
            <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dark-muted)' }} />
            <input
              type="text"
              placeholder="Search ID, worker, zone, camera..."
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }}
              className="input-field"
              style={{ paddingLeft: '32px', minHeight: '36px', fontSize: '0.82rem' }}
            />
          </div>

          <select
            aria-label="Filter by Site"
            value={siteFilter}
            onChange={(e) => { setSiteFilter(e.target.value); setPage(1); }}
            className="input-field"
            style={{ width: '180px', minHeight: '36px', fontSize: '0.82rem' }}
          >
            <option value="All">All Construction Sites</option>
            {sites.map((s) => (
              <option key={s.id} value={s.site_id}>{s.site_name} ({s.site_id})</option>
            ))}
          </select>

          <select
            aria-label="Filter by Worker"
            value={workerFilter}
            onChange={(e) => { setWorkerFilter(e.target.value); setPage(1); }}
            className="input-field"
            style={{ width: '175px', minHeight: '36px', fontSize: '0.82rem' }}
          >
            <option value="All">All Workers</option>
            <option value="UNIDENTIFIED">UNIDENTIFIED</option>
            {workers.map((w) => (
              <option key={w.id} value={w.worker_id}>{w.full_name} ({w.worker_id})</option>
            ))}
          </select>

          <select
            aria-label="Filter by PPE Category"
            value={typeFilter}
            onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
            className="input-field"
            style={{ width: '165px', minHeight: '36px', fontSize: '0.82rem' }}
          >
            <option value="All">All Categories</option>
            {VIOLATION_TYPES.map((vt) => <option key={vt} value={vt}>{vt}</option>)}
          </select>

          <select
            aria-label="Filter by Severity"
            value={severityFilter}
            onChange={(e) => { setSeverityFilter(e.target.value); setPage(1); }}
            className="input-field"
            style={{ width: '140px', minHeight: '36px', fontSize: '0.82rem' }}
          >
            <option value="All">All Severities</option>
            {SEVERITIES.map((sv) => <option key={sv} value={sv}>{sv}</option>)}
          </select>

          <select
            aria-label="Filter by Review Status"
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="input-field"
            style={{ width: '160px', minHeight: '36px', fontSize: '0.82rem' }}
          >
            <option value="All">All Review Statuses</option>
            <option value="Pending Review">Pending Review</option>
            <option value="Confirmed">Confirmed</option>
            <option value="False Positive">False Positive</option>
            <option value="Rejected">Rejected</option>
            <option value="Resolved">Resolved</option>
          </select>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <label style={{ fontSize: '0.76rem', color: 'var(--text-dark-muted)' }}>From:</label>
            <input type="date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(1); }} className="input-field" style={{ width: '145px', minHeight: '34px', fontSize: '0.78rem' }} />
            <label style={{ fontSize: '0.76rem', color: 'var(--text-dark-muted)' }}>To:</label>
            <input type="date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(1); }} className="input-field" style={{ width: '145px', minHeight: '34px', fontSize: '0.78rem' }} />
            <select value={ordering} onChange={(e) => { setOrdering(e.target.value); setPage(1); }} className="input-field" style={{ width: '165px', minHeight: '34px', fontSize: '0.78rem' }}>
              <option value="-timestamp">Newest First</option>
              <option value="timestamp">Oldest First</option>
              <option value="-confidence_score">Highest Confidence</option>
              <option value="violation_type">Category (A-Z)</option>
            </select>
            <button type="button" onClick={resetFilters} className="btn-secondary" style={{ minHeight: '34px', padding: '5px 10px', fontSize: '0.76rem' }}>
              Reset Filters
            </button>
          </div>

          {/* Selective Archive / Restore / Delete Bulk Action Controls */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              onClick={toggleSelectAllOnPage}
              className="btn-secondary"
              style={{ minHeight: '34px', padding: '5px 10px', fontSize: '0.76rem' }}
            >
              {violations.length > 0 && selectedIds.length === violations.length ? <CheckSquare size={14} /> : <Square size={14} />}
              {violations.length > 0 && selectedIds.length === violations.length ? 'Deselect Page' : 'Select Page'}
            </button>

            {archivedMode === 'active' ? (
              <>
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkAction('archive', false)}
                    className="btn-secondary"
                    style={{ minHeight: '34px', padding: '5px 12px', fontSize: '0.76rem', borderColor: 'var(--amber-primary)', color: 'var(--amber-primary)' }}
                  >
                    <Archive size={14} /> Archive Selected ({selectedIds.length})
                  </button>
                )}
                {totalCount > 0 && (
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkAction('archive', true)}
                    className="btn-secondary"
                    style={{ minHeight: '34px', padding: '5px 12px', fontSize: '0.76rem' }}
                  >
                    <Archive size={14} /> Archive Matching ({totalCount})
                  </button>
                )}
              </>
            ) : (
              <>
                {selectedIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={() => handleBulkAction('restore', false)}
                      className="btn-primary"
                      style={{ minHeight: '34px', padding: '5px 12px', fontSize: '0.76rem' }}
                    >
                      <RotateCcw size={14} /> Restore Selected ({selectedIds.length})
                    </button>
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={() => handleBulkAction('delete_archived', false)}
                      className="btn-secondary"
                      style={{ minHeight: '34px', padding: '5px 12px', fontSize: '0.76rem', borderColor: 'var(--rose-primary)', color: 'var(--rose-primary)' }}
                    >
                      <Trash2 size={14} /> Permanently Delete Selected ({selectedIds.length})
                    </button>
                  </>
                )}
                {totalCount > 0 && selectedIds.length === 0 && (
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkAction('delete_archived', true)}
                    className="btn-secondary"
                    style={{ minHeight: '34px', padding: '5px 12px', fontSize: '0.76rem', borderColor: 'var(--rose-primary)', color: 'var(--rose-primary)' }}
                  >
                    <Trash2 size={14} /> Permanently Delete Filtered ({totalCount})
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Violations Grid */}
      {loading ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--cyan-primary)' }}>Loading violations...</div>
      ) : violations.length === 0 ? (
        <div className="glass-panel" style={{ padding: '2.5rem', borderRadius: '18px', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
          {archivedMode === 'archived'
            ? 'No archived violations match your current filters.'
            : 'No active violations match your current filters.'}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(305px, 1fr))', gap: '1.15rem' }}>
          {violations.map((v) => {
            const workerDisplay = v.worker_detail?.full_name || v.worker_name_snapshot || 'UNIDENTIFIED';
            const isChecked = selectedIds.includes(v.id);
            return (
              <div
                key={v.id}
                className="glass-panel glass-card-interactive"
                style={{
                  padding: '1.15rem',
                  borderRadius: '18px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  borderColor: isChecked ? 'var(--cyan-primary)' : undefined,
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', gap: '6px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleSelect(v.id)}
                        style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                      />
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', fontWeight: 700, color: 'var(--cyan-primary)' }}>
                        {v.violation_id}
                      </span>
                    </label>
                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                      <span className={`badge ${severityBadgeClass(v.severity)}`}>{v.severity}</span>
                      <span className={`badge ${reviewBadgeClass(v.review_status)}`}>{v.review_status || v.status}</span>
                    </div>
                  </div>

                  <h3 style={{ fontSize: '1.03rem', fontWeight: 700, marginBottom: '0.5rem' }}>{v.violation_type}</h3>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.79rem', color: 'var(--text-dark-secondary)', marginBottom: '0.9rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <User size={14} color="var(--amber-primary)" />
                      <span>
                        Worker: <strong style={{ color: workerDisplay === 'UNIDENTIFIED' ? 'var(--amber-primary)' : 'var(--text-dark-primary)' }}>{workerDisplay}</strong>
                        {v.worker_id_snapshot && v.worker_id_snapshot !== 'UNIDENTIFIED' ? ` (${v.worker_id_snapshot})` : ''}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <MapPin size={14} color="var(--cyan-primary)" />
                      <span>
                        {v.site_name_snapshot || v.site_id || v.source_file}
                        {v.zone ? ` • ${v.zone}` : ''}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Camera size={14} />
                      <span>Source: {v.camera_id_snapshot || v.source_file} ({v.confidence_score}%)</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Clock size={14} />
                      <span>{new Date(v.timestamp).toLocaleString()}</span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <button onClick={() => openDetails(v)} className="btn-secondary" style={{ flex: 1, padding: '7px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                    <Eye size={14} /> Review / Evidence
                  </button>
                  {archivedMode === 'active' ? (
                    <>
                      {v.status === 'Pending' && (
                        <button onClick={() => handleResolve(v.id)} className="btn-primary" style={{ padding: '7px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                          <CheckCircle2 size={14} /> Resolve
                        </button>
                      )}
                      <button
                        type="button"
                        title="Archive (Soft Delete)"
                        onClick={() => handleArchiveSingle(v)}
                        className="btn-secondary"
                        style={{ padding: '7px 9px', minHeight: '34px', color: 'var(--amber-primary)' }}
                      >
                        <Archive size={14} />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleRestoreSingle(v)}
                        className="btn-primary"
                        style={{ padding: '7px 10px', minHeight: '34px', fontSize: '0.78rem' }}
                      >
                        <RotateCcw size={14} /> Restore
                      </button>
                      <button
                        type="button"
                        title="Permanently Delete Archived Record"
                        onClick={() => handlePermanentDeleteSingle(v)}
                        className="btn-secondary"
                        style={{ padding: '7px 9px', minHeight: '34px', color: 'var(--rose-primary)' }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '10px', marginTop: '0.5rem' }}>
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="btn-secondary"
            style={{ minHeight: '34px', padding: '5px 12px', fontSize: '0.8rem' }}
          >
            Previous
          </button>
          <span style={{ fontSize: '0.84rem', color: 'var(--text-dark-secondary)' }}>
            Page {page} of {totalPages} ({totalCount} total)
          </span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="btn-secondary"
            style={{ minHeight: '34px', padding: '5px 12px', fontSize: '0.8rem' }}
          >
            Next
          </button>
        </div>
      )}

      {/* Enhanced Alert Detail, AI Provenance, Evidence Gallery & Identity Review Modal */}
      {selectedViolation && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '720px', maxHeight: '90vh', overflowY: 'auto' }}>
            <button onClick={() => setSelectedViolation(null)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.6rem', flexWrap: 'wrap' }}>
              <span className={`badge ${severityBadgeClass(selectedViolation.severity)}`}>{selectedViolation.severity} Severity</span>
              <span className={`badge ${reviewBadgeClass(selectedViolation.review_status)}`}>{selectedViolation.review_status}</span>
              {selectedViolation.is_archived && <span className="badge badge-amber">Archived</span>}
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.88rem', color: 'var(--cyan-primary)', fontWeight: 700 }}>{selectedViolation.violation_id}</span>
            </div>

            <h2 style={{ fontSize: '1.25rem', fontWeight: 800, marginBottom: '0.75rem' }}>{selectedViolation.violation_type}</h2>

            {/* Modal Tabs */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '1rem', borderBottom: '1px solid var(--border-dark)', paddingBottom: '0.6rem' }}>
              {[
                { id: 'review', label: 'Overview & Admin Review', icon: Cpu },
                { id: 'evidence', label: `Evidence Gallery (${(selectedViolation.evidence_records?.length || 0) + (activeEvidenceSrc ? 1 : 0)})`, icon: ImageIcon },
                { id: 'history', label: `Review History (${selectedViolation.reviews?.length || 0})`, icon: History },
              ].map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setModalTab(id)}
                  className={modalTab === id ? 'btn-primary' : 'btn-secondary'}
                  style={{ padding: '6px 12px', minHeight: '32px', fontSize: '0.78rem' }}
                >
                  <Icon size={14} /> {label}
                </button>
              ))}
            </div>

            {modalTab === 'review' && (
              <>
                {/* Original Immutable AI Detection Provenance */}
                <div style={{ padding: '0.9rem 1rem', borderRadius: '12px', background: 'rgba(6, 182, 212, 0.08)', border: '1px solid rgba(6, 182, 212, 0.25)', marginBottom: '1rem', fontSize: '0.8rem' }}>
                  <div style={{ fontWeight: 700, color: 'var(--cyan-primary)', marginBottom: '6px' }}>
                    Original AI Detection Provenance (Immutable Audit Record)
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '6px' }}>
                    <div>AI Type: <strong>{selectedViolation.ai_detected_type || selectedViolation.violation_type}</strong></div>
                    <div>AI Confidence: <strong>{selectedViolation.ai_confidence_score ?? selectedViolation.confidence_score}%</strong></div>
                    <div>Model: <strong>{selectedViolation.model_version || 'YOLOv8-PPE'}</strong></div>
                    <div>BBox: <strong style={{ fontFamily: 'var(--font-mono)' }}>{Array.isArray(selectedViolation.worker_bbox) && selectedViolation.worker_bbox.length === 4 ? `[${selectedViolation.worker_bbox.join(', ')}]` : '-'}</strong></div>
                  </div>
                  {selectedViolation.ppe_evaluation_snapshot && Object.keys(selectedViolation.ppe_evaluation_snapshot).length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
                      {Object.entries(selectedViolation.ppe_evaluation_snapshot).map(([k, val]) => {
                        const st = typeof val === 'object' ? (val.display_status || val.status) : val;
                        return (
                          <span
                            key={k}
                            className={`badge ${st === 'PRESENT' ? 'badge-emerald' : st === 'MISSING' ? 'badge-rose' : 'badge-amber'}`}
                            style={{ fontSize: '0.7rem' }}
                          >
                            {k}: {String(st)}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: '8px', background: 'rgba(255, 255, 255, 0.03)', padding: '1rem', borderRadius: '12px', marginBottom: '1rem', fontSize: '0.81rem' }}>
                  <div>Worker Name: <strong>{selectedViolation.worker_detail?.full_name || selectedViolation.worker_name_snapshot || 'UNIDENTIFIED'}</strong></div>
                  <div>Worker ID: <strong>{selectedViolation.worker_detail?.worker_id || selectedViolation.worker_id_snapshot || 'UNIDENTIFIED'}</strong></div>
                  <div>Employee No: <strong>{selectedViolation.employee_number_snapshot || '-'}</strong></div>
                  <div>Camera / Source: <strong>{selectedViolation.camera_id_snapshot || selectedViolation.source_file}</strong></div>
                  <div>Site: <strong>{selectedViolation.site_name_snapshot || selectedViolation.site_id || '-'}</strong></div>
                  <div>Building / Floor / Zone: <strong>{[selectedViolation.building, selectedViolation.floor, selectedViolation.zone].filter(Boolean).join(' / ') || '-'}</strong></div>
                  <div>Tracking ID: <strong>{selectedViolation.tracking_id || '-'}</strong></div>
                  <div>Timestamp: <strong>{new Date(selectedViolation.timestamp).toLocaleString()}</strong></div>
                </div>

                <form onSubmit={handleSaveReview} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', borderTop: '1px solid var(--border-dark)', paddingTop: '1rem' }}>
                  <h4 style={{ fontSize: '0.9rem', fontWeight: 700 }}>Administrator Review Decision</h4>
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
                        <option value="False Positive">False Positive</option>
                        <option value="Rejected">Rejected</option>
                        <option value="Resolved">Resolved</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Review Notes</label>
                    <input type="text" placeholder="Optional admin review notes..." value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} className="input-field" style={{ fontSize: '0.84rem' }} />
                  </div>
                  <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <button type="button" onClick={() => setSelectedViolation(null)} className="btn-secondary">Close</button>
                    <button type="submit" className="btn-primary" disabled={savingReview}>
                      {savingReview ? 'Saving...' : 'Save Review Decision'}
                    </button>
                  </div>
                </form>
              </>
            )}

            {modalTab === 'evidence' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {activeEvidenceSrc && !imgBroken ? (
                  <div style={{ borderRadius: '12px', overflow: 'hidden', border: '1px solid var(--border-dark)', background: '#050811' }}>
                    <img
                      src={activeEvidenceSrc}
                      alt="Primary Violation Evidence"
                      onError={() => setImgBroken(true)}
                      style={{ width: '100%', maxHeight: '340px', objectFit: 'contain', display: 'block' }}
                    />
                  </div>
                ) : (
                  <div style={{ padding: '2rem', borderRadius: '12px', border: '1px dashed var(--border-dark)', textAlign: 'center', color: 'var(--text-dark-muted)', fontSize: '0.84rem' }}>
                    <ImageIcon size={28} style={{ margin: '0 auto 8px' }} />
                    <div>No evidence frame available or local media file has already been purged.</div>
                  </div>
                )}

                {(selectedViolation.evidence_records || []).length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <h4 style={{ fontSize: '0.86rem', fontWeight: 700 }}>Stored Evidence Metadata</h4>
                    {selectedViolation.evidence_records.map((ev) => (
                      <div key={ev.id} style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)', fontSize: '0.79rem', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                        <span>Type: <strong>{ev.evidence_type}</strong> • Path: <code>{ev.file_path}</code></span>
                        <span className="badge badge-cyan">{ev.file_size_bytes ? `${Math.round(ev.file_size_bytes / 1024)} KB` : 'Captured'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {modalTab === 'history' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {(selectedViolation.reviews || []).length === 0 ? (
                  <p style={{ color: 'var(--text-dark-muted)', fontSize: '0.85rem' }}>No administrator reviews recorded yet.</p>
                ) : (
                  selectedViolation.reviews.map((r) => (
                    <div key={r.id} style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)', fontSize: '0.8rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                        <strong>{r.decision}</strong>
                        <span style={{ fontSize: '0.73rem', color: 'var(--text-dark-muted)' }}>
                          by {r.reviewed_by_username || 'admin'} • {new Date(r.reviewed_at).toLocaleString()}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-dark-secondary)' }}>
                        Previous: {r.previous_status || '-'} • Preserved AI: {r.ai_preserved_type} ({r.ai_preserved_confidence ?? '-'}%)
                        {r.notes ? ` • Notes: "${r.notes}"` : ''}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
