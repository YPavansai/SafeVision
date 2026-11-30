import React, { useState, useEffect } from 'react';
import { Download, Activity, ShieldAlert, ExternalLink } from 'lucide-react';
import api, { resolveMediaUrl } from '../services/api';

export default function ReportsPage() {
  const [reports, setReports] = useState([]);
  const [violations, setViolations] = useState([]);
  const [reportType, setReportType] = useState('violations_export');
  const [fileFormat, setFileFormat] = useState('csv');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchReports();
    fetchViolations();
  }, []);

  const fetchReports = async () => {
    try {
      const res = await api.get('/reports/');
      setReports(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Reports fetch error:', e);
    }
  };

  const fetchViolations = async () => {
    try {
      const res = await api.get('/violations/');
      setViolations(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Compliance violations fetch error:', e);
    }
  };

  const handleGenerateReport = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await api.post('/reports/', {
        report_type: reportType,
        file_format: fileFormat,
      });
      await fetchReports();
      alert(`Report generated successfully! Ready to download: ${res.data.download_url}`);
    } catch (err) {
      alert('Failed to generate report: ' + (err.response?.data?.error || err.message));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>Safety & Compliance Report Console</h1>
        <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
          Live MySQL compliance violation audit logs and exportable CSV, Excel, and PDF reports.
        </p>
      </div>

      {/* Live Compliance Violation Audit Table */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        <div className="sv-page-header" style={{ marginBottom: '1rem' }}>
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldAlert size={18} color="var(--rose-primary)" /> Recorded Compliance Violations ({violations.length})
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
              <th style={{ padding: '10px' }}>Conf.</th>
              <th style={{ padding: '10px' }}>Date & Time</th>
              <th style={{ padding: '10px' }}>Evidence</th>
              <th style={{ padding: '10px' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {violations.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ padding: '1.75rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                  No compliance violations recorded yet.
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
                      {v.site_id ? `${v.site_id} / ${v.building} / ${v.floor} / ${v.zone}` : v.source_file}
                    </td>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                      {v.camera_id_snapshot || '-'} {v.tracking_id ? `• ${v.tracking_id}` : ''}
                    </td>
                    <td style={{ padding: '10px' }}>{v.confidence_score}%</td>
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

      {/* Export Form */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px' }}>
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '1rem' }}>Export New Compliance Report</h3>

        <form onSubmit={handleGenerateReport} className="sv-grid-3" style={{ alignItems: 'flex-end' }}>
          <div>
            <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '6px' }}>Select Report Type</label>
            <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="input-field">
              <option value="violations_export">Violation & Incident Log</option>
              <option value="daily_attendance">Daily Attendance Log</option>
              <option value="weekly_summary">Weekly Safety Compliance Report</option>
              <option value="monthly_compliance">Monthly Executive Compliance Audit</option>
              <option value="worker_activity">Worker Shift Activity Timeline</option>
            </select>
          </div>

          <div>
            <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '6px' }}>Export Format</label>
            <select value={fileFormat} onChange={(e) => setFileFormat(e.target.value)} className="input-field">
              <option value="csv">CSV Spreadsheet (.csv)</option>
              <option value="xlsx">Excel Document (.xlsx)</option>
              <option value="pdf">PDF Document (.pdf)</option>
            </select>
          </div>

          <button type="submit" className="btn-primary" disabled={loading} style={{ width: '100%' }}>
            {loading ? <Activity className="animate-spin" size={18} /> : <Download size={18} />}
            <span>{loading ? 'Generating...' : 'Generate Report'}</span>
          </button>
        </form>
      </div>

      {/* Generated Reports Table */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '1rem' }}>Generated Audit Reports Log</h3>

        <table style={{ width: '100%', minWidth: '580px', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
              <th style={{ padding: '12px' }}>Report Type</th>
              <th style={{ padding: '12px' }}>Format</th>
              <th style={{ padding: '12px' }}>Records</th>
              <th style={{ padding: '12px' }}>Generated Date</th>
              <th style={{ padding: '12px' }}>Download</th>
            </tr>
          </thead>
          <tbody>
            {reports.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                  No reports generated yet. Select report parameters above to create one.
                </td>
              </tr>
            ) : (
              reports.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                  <td style={{ padding: '12px', fontWeight: 600 }}>{r.report_type.replace('_', ' ').toUpperCase()}</td>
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
