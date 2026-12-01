import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, Activity, ShieldAlert, ExternalLink, Filter, Building2 } from 'lucide-react';
import api, { resolveMediaUrl } from '../services/api';

const REPORT_TYPES = [
  ['individual_site', 'Individual Site Compliance Report'],
  ['all_sites_summary', 'Multi-Site Portfolio Summary'],
  ['violations_export', 'Violation & Incident Log'],
  ['daily_attendance', 'Daily Attendance Log'],
  ['daily_safety', 'Daily Safety Audit Report'],
  ['weekly_summary', 'Weekly Safety Compliance Report'],
  ['monthly_compliance', 'Monthly Executive Compliance Audit'],
  ['worker_activity', 'Worker Shift Activity Timeline'],
  ['worker_violations', 'Worker Violation History'],
  ['ppe_category', 'PPE Category Summary'],
  ['critical_violations', 'Critical & High Severity Violations'],
];

const VIOLATION_TYPES = [
  'Missing Helmet',
  'Missing Vest',
  'Missing Gloves',
  'Missing Boots',
  'Restricted Zone',
  'Fire / Smoke',
  'Other',
];

export default function ReportsPage() {
  const [searchParams] = useSearchParams();
  const [reports, setReports] = useState([]);
  const [violations, setViolations] = useState([]);
  const [sites, setSites] = useState([]);
  const [workers, setWorkers] = useState([]);

  const [reportTitle, setReportTitle] = useState('');
  const [reportType, setReportType] = useState('individual_site');
  const [fileFormat, setFileFormat] = useState('csv');
  const [siteId, setSiteId] = useState(searchParams.get('site_id') || '');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [workerId, setWorkerId] = useState('');
  const [violationType, setViolationType] = useState('');
  const [severity, setSeverity] = useState('');

  const [loading, setLoading] = useState(false);
  const [generatedBanner, setGeneratedBanner] = useState(null);

  useEffect(() => {
    Promise.all([api.get('/sites/'), api.get('/workers/')])
      .then(([sRes, wRes]) => {
        setSites(Array.isArray(sRes.data) ? sRes.data : (sRes.data?.results || []));
        setWorkers(Array.isArray(wRes.data) ? wRes.data : (wRes.data?.results || []));
      })
      .catch((e) => console.error('Reference data fetch error:', e));
  }, []);

  const fetchReports = useCallback(async () => {
    try {
      const res = await api.get('/reports/');
      setReports(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Reports fetch error:', e);
    }
  }, []);

  const fetchViolations = useCallback(async () => {
    try {
      const params = { archived: 'active' };
      if (siteId) params.site_id = siteId;
      if (dateFrom) params.date_from = dateFrom;
      if (dateTo) params.date_to = dateTo;
      if (workerId) params.worker_id = workerId;
      if (violationType) params.violation_type = violationType;
      if (severity) params.severity = severity;
      const res = await api.get('/violations/', { params });
      setViolations(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Compliance violations fetch error:', e);
    }
  }, [siteId, dateFrom, dateTo, workerId, violationType, severity]);

  useEffect(() => {
    fetchReports();
  }, [fetchReports]);

  useEffect(() => {
    fetchViolations();
  }, [fetchViolations]);

  const handleGenerateReport = async (e) => {
    e.preventDefault();
    setLoading(true);
    setGeneratedBanner(null);
    try {
      const payload = {
        report_type: reportType,
        file_format: fileFormat,
      };
      if (reportTitle.trim()) payload.title = reportTitle.trim();
      if (siteId) payload.site_id = siteId;
      if (dateFrom) payload.date_from = dateFrom;
      if (dateTo) payload.date_to = dateTo;
      if (workerId) payload.worker_id = workerId;
      if (violationType) payload.violation_type = violationType;
      if (severity) payload.severity = severity;

      const res = await api.post('/reports/', payload);
      await fetchReports();
      setGeneratedBanner({
        ...(res.data?.report || res.data || {}),
        download_url: res.data?.download_url || res.data?.report?.file_path || res.data?.file_path,
      });
    } catch (err) {
      alert('Failed to generate report: ' + (err.response?.data?.error || err.message));
    } finally {
      setLoading(false);
    }
  };

  const resetFilters = () => {
    setSiteId('');
    setDateFrom('');
    setDateTo('');
    setWorkerId('');
    setViolationType('');
    setSeverity('');
  };

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>
          Safety & Compliance Report Console
        </h1>
        <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
          Generate strictly site-, worker-, category-, severity-, and date-filtered CSV, Excel (XLSX), and PDF audit reports directly from MySQL.
        </p>
      </div>

      {/* Report Parameters & Filters Export Form */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Filter size={18} color="var(--cyan-primary)" /> Export New Site / Compliance Report
          </h3>
          <button type="button" onClick={resetFilters} className="btn-secondary" style={{ minHeight: '32px', padding: '5px 10px', fontSize: '0.76rem' }}>
            Reset Filters
          </button>
        </div>

        <form onSubmit={handleGenerateReport} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div className="sv-grid-3">
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Report Type
              </label>
              <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="input-field">
                {REPORT_TYPES.map(([val, label]) => (
                  <option key={val} value={val}>{label}</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Construction Site Scope
              </label>
              <select value={siteId} onChange={(e) => setSiteId(e.target.value)} className="input-field">
                <option value="">All Construction Sites</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.site_id}>{s.site_name} ({s.site_id})</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Export Format
              </label>
              <select value={fileFormat} onChange={(e) => setFileFormat(e.target.value)} className="input-field">
                <option value="csv">CSV Spreadsheet (.csv)</option>
                <option value="xlsx">Excel Document (.xlsx)</option>
                <option value="pdf">PDF Document (.pdf)</option>
              </select>
            </div>
          </div>

          <div className="sv-grid-3">
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Worker Filter (Optional)
              </label>
              <select value={workerId} onChange={(e) => setWorkerId(e.target.value)} className="input-field">
                <option value="">All Workers</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.worker_id}>{w.full_name} ({w.worker_id})</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                PPE Category Filter (Optional)
              </label>
              <select value={violationType} onChange={(e) => setViolationType(e.target.value)} className="input-field">
                <option value="">All Categories</option>
                {VIOLATION_TYPES.map((vt) => (
                  <option key={vt} value={vt}>{vt}</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Severity Filter (Optional)
              </label>
              <select value={severity} onChange={(e) => setSeverity(e.target.value)} className="input-field">
                <option value="">All Severities</option>
                <option value="Low">Low</option>
                <option value="Medium">Medium</option>
                <option value="High">High</option>
                <option value="Critical">Critical</option>
              </select>
            </div>
          </div>

          <div className="sv-grid-3" style={{ alignItems: 'flex-end' }}>
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Date From (Optional)
              </label>
              <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="input-field" />
            </div>

            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Date To (Optional)
              </label>
              <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="input-field" />
            </div>

            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>
                Custom Report Title (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Q4 Site A PPE Audit"
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                className="input-field"
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginTop: '0.25rem' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-muted)' }}>
              Matching active violations in preview scope: <strong>{violations.length}</strong>
            </span>
            <button type="submit" className="btn-primary" disabled={loading} style={{ minWidth: '220px' }}>
              {loading ? <Activity className="animate-spin" size={18} /> : <Download size={18} />}
              <span>{loading ? 'Generating Report...' : 'Generate Filtered Report'}</span>
            </button>
          </div>
        </form>

        {generatedBanner && (
          <div style={{ padding: '0.85rem 1rem', borderRadius: '12px', background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(16, 185, 129, 0.35)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontSize: '0.84rem', color: 'var(--emerald-primary)', fontWeight: 600 }}>
              Report generated: <strong>{generatedBanner.title || generatedBanner.report_type}</strong> ({generatedBanner.record_count} records)
            </div>
            <a
              href={resolveMediaUrl(generatedBanner.download_url || generatedBanner.file_path)}
              download
              target="_blank"
              rel="noreferrer"
              className="btn-primary"
              style={{ padding: '6px 12px', minHeight: '34px', fontSize: '0.8rem', textDecoration: 'none' }}
            >
              <Download size={14} /> Download {(generatedBanner.file_format || fileFormat).toUpperCase()}
            </a>
          </div>
        )}
      </div>

      {/* Live Compliance Violation Audit Preview Table */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        <div className="sv-page-header" style={{ marginBottom: '1rem' }}>
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldAlert size={18} color="var(--rose-primary)" /> Filtered Compliance Violations Preview ({violations.length})
          </h3>
          <button onClick={fetchViolations} className="btn-secondary" style={{ padding: '6px 12px', minHeight: '34px', fontSize: '0.8rem' }}>
            Refresh Log
          </button>
        </div>

        <table style={{ width: '100%', minWidth: '960px', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
              <th style={{ padding: '10px' }}>Violation ID</th>
              <th style={{ padding: '10px' }}>Worker ID / Name</th>
              <th style={{ padding: '10px' }}>Violation / Missing PPE</th>
              <th style={{ padding: '10px' }}>Site / Bldg / Floor / Zone</th>
              <th style={{ padding: '10px' }}>Camera / Track</th>
              <th style={{ padding: '10px' }}>Severity</th>
              <th style={{ padding: '10px' }}>Date & Time</th>
              <th style={{ padding: '10px' }}>Evidence</th>
              <th style={{ padding: '10px' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {violations.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ padding: '1.75rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                  No compliance violations match the selected site/date/category filters.
                </td>
              </tr>
            ) : (
              violations.slice(0, 25).map((v) => {
                const wName = v.worker_detail?.full_name || v.worker_name_snapshot || 'UNIDENTIFIED';
                const wId = v.worker_detail?.worker_id || v.worker_id_snapshot || 'UNIDENTIFIED';
                const evRef = v.evidence_image_path || v.snapshot;
                return (
                  <tr key={v.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--cyan-primary)' }}>{v.violation_id}</td>
                    <td style={{ padding: '10px' }}>
                      <strong>{wName}</strong>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>{wId} {v.employee_number_snapshot ? `• ${v.employee_number_snapshot}` : ''}</div>
                    </td>
                    <td style={{ padding: '10px', fontWeight: 600 }}>
                      {v.violation_type}
                      {v.missing_ppe_category ? (
                        <div style={{ fontSize: '0.72rem', color: 'var(--rose-primary)' }}>Missing PPE: {v.missing_ppe_category}</div>
                      ) : null}
                    </td>
                    <td style={{ padding: '10px', fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>
                      {v.site_name_snapshot || v.site_id ? `${v.site_name_snapshot || v.site_id} / ${v.zone || '-'}` : v.source_file}
                    </td>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                      {v.camera_id_snapshot || '-'} {v.tracking_id ? `• ${v.tracking_id}` : ''}
                    </td>
                    <td style={{ padding: '10px' }}>
                      <span className={`badge ${v.severity === 'Critical' || v.severity === 'High' ? 'badge-rose' : 'badge-amber'}`}>{v.severity}</span>
                    </td>
                    <td style={{ padding: '10px', fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>
                      {new Date(v.timestamp).toLocaleString()}
                    </td>
                    <td style={{ padding: '10px' }}>
                      {evRef ? (
                        <a href={resolveMediaUrl(evRef)} target="_blank" rel="noreferrer" className="badge badge-cyan" style={{ textDecoration: 'none' }}>
                          View <ExternalLink size={11} />
                        </a>
                      ) : (
                        <span style={{ color: 'var(--text-dark-muted)' }}>-</span>
                      )}
                    </td>
                    <td style={{ padding: '10px' }}>
                      <span className={`badge ${v.status === 'Resolved' ? 'badge-emerald' : 'badge-rose'}`}>
                        {v.review_status || v.status}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Generated Reports Table */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '1rem' }}>Generated Audit Reports Log</h3>

        <table style={{ width: '100%', minWidth: '720px', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
              <th style={{ padding: '12px' }}>Title / Report Type</th>
              <th style={{ padding: '12px' }}>Site Scope</th>
              <th style={{ padding: '12px' }}>Format</th>
              <th style={{ padding: '12px' }}>Records</th>
              <th style={{ padding: '12px' }}>Generated Date</th>
              <th style={{ padding: '12px' }}>Download</th>
            </tr>
          </thead>
          <tbody>
            {reports.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                  No reports generated yet. Select report parameters above to create one.
                </td>
              </tr>
            ) : (
              reports.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                  <td style={{ padding: '12px', fontWeight: 600 }}>
                    {r.title || r.report_type.replace(/_/g, ' ').toUpperCase()}
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-dark-muted)' }}>
                      {r.report_type.replace(/_/g, ' ').toUpperCase()}
                      {(r.date_from || r.date_to) ? ` • ${r.date_from || '...'} to ${r.date_to || '...'}` : ''}
                    </div>
                  </td>
                  <td style={{ padding: '12px', fontSize: '0.82rem' }}>
                    <span className="badge badge-cyan" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <Building2 size={11} /> {r.site_name_snapshot || 'All Sites'}
                    </span>
                  </td>
                  <td style={{ padding: '12px' }}>
                    <span className="badge badge-amber">{r.file_format.toUpperCase()}</span>
                  </td>
                  <td style={{ padding: '12px', fontFamily: 'var(--font-mono)' }}>{r.record_count}</td>
                  <td style={{ padding: '12px', color: 'var(--text-dark-secondary)' }}>
                    {new Date(r.generated_at).toLocaleString()}
                  </td>
                  <td style={{ padding: '12px' }}>
                    <a href={resolveMediaUrl(r.file_path)} download target="_blank" rel="noreferrer" className="btn-secondary" style={{ padding: '6px 12px', minHeight: '34px', fontSize: '0.8rem', textDecoration: 'none', display: 'inline-flex' }}>
                      <Download size={14} /> Download
                    </a>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
