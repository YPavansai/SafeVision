import React, { useState, useEffect } from 'react';
import { Download, Activity } from 'lucide-react';
import api, { resolveMediaUrl } from '../services/api';

export default function ReportsPage() {
  const [reports, setReports] = useState([]);
  const [reportType, setReportType] = useState('daily_attendance');
  const [fileFormat, setFileFormat] = useState('csv');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchReports();
  }, []);

  const fetchReports = async () => {
    try {
      const res = await api.get('/reports/');
      setReports(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Reports fetch error:', e);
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
          Generate exportable CSV, Excel, and PDF documentation from live MySQL compliance and attendance tables.
        </p>
      </div>

      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px' }}>
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '1rem' }}>Export New Compliance Report</h3>

        <form onSubmit={handleGenerateReport} className="sv-grid-3" style={{ alignItems: 'flex-end' }}>
          <div>
            <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '6px' }}>Select Report Type</label>
            <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="input-field">
              <option value="daily_attendance">Daily Attendance Log</option>
              <option value="weekly_summary">Weekly Safety Compliance Report</option>
              <option value="monthly_compliance">Monthly Executive Compliance Audit</option>
              <option value="worker_activity">Worker Shift Activity Timeline</option>
              <option value="violations_export">Violation & Incident Log</option>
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
