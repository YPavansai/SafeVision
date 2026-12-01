import React, { useState, useEffect } from 'react';
import {
  Activity,
  BarChart3,
  Building2,
  CheckCircle2,
  ShieldAlert,
  Users,
  UserCheck,
  Camera,
  AlertTriangle,
} from 'lucide-react';
import {
  Chart as ChartJS,
  ArcElement,
  Tooltip,
  Legend,
  CategoryScale,
  LinearScale,
  BarElement,
  PointElement,
  LineElement,
  Title,
} from 'chart.js';
import { Bar, Line, Doughnut } from 'react-chartjs-2';
import api from '../services/api';

ChartJS.register(ArcElement, Tooltip, Legend, CategoryScale, LinearScale, BarElement, PointElement, LineElement, Title);

export default function AnalyticsPage() {
  const [sites, setSites] = useState([]);
  const [selectedSiteId, setSelectedSiteId] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [analytics, setAnalytics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expandedWorker, setExpandedWorker] = useState(null);

  useEffect(() => {
    fetchSites();
  }, []);

  useEffect(() => {
    fetchAnalytics();
  }, [selectedSiteId, dateFrom, dateTo]);

  const fetchSites = async () => {
    try {
      const res = await api.get('/sites/');
      setSites(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Failed to load sites list:', e);
    }
  };

  const fetchAnalytics = async () => {
    setLoading(true);
    try {
      const params = { site_id: selectedSiteId };
      if (dateFrom) params.date_from = dateFrom;
      if (dateTo) params.date_to = dateTo;
      const res = await api.get('/analytics/sites/', { params });
      setAnalytics(res.data);
      setError('');
    } catch (e) {
      console.error('Failed to load site analytics:', e);
      setError('Unable to fetch site analytics from database.');
    } finally {
      setLoading(false);
    }
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { labels: { color: '#94a3b8', font: { family: 'Outfit', size: 11 } } } },
    scales: {
      x: { ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.05)' } },
      y: { beginAtZero: true, ticks: { color: '#64748b', precision: 0 }, grid: { color: 'rgba(255,255,255,0.05)' } },
    },
  };

  const pieOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { position: 'bottom', labels: { color: '#94a3b8', font: { family: 'Outfit', size: 11 } } } },
  };

  const summary = analytics?.summary || {};
  const charts = analytics?.charts || {};
  const compliancePct = summary.compliance_percentage ?? 100;
  const compColor = compliancePct >= 85 ? 'var(--emerald-primary)' : compliancePct >= 65 ? 'var(--amber-primary)' : 'var(--rose-primary)';

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div className="sv-page-header">
        <div>
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>
            Site-Wise Violation & PPE Compliance Analytics
          </h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Real MySQL telemetry across sites, PPE categories, temporal trends, repeat violations, and side-by-side site comparison.
          </p>
        </div>
      </div>

      {/* Site & Date Range Selector Bar */}
      <div className="glass-panel" style={{ padding: '1rem 1.25rem', borderRadius: '16px', display: 'flex', flexWrap: 'wrap', gap: '0.85rem', alignItems: 'flex-end' }}>
        <div style={{ minWidth: '220px', flex: 1 }}>
          <label style={{ fontSize: '0.76rem', color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>Select Construction Site</label>
          <select value={selectedSiteId} onChange={(e) => setSelectedSiteId(e.target.value)} className="input-field" style={{ height: '38px', fontSize: '0.85rem' }}>
            <option value="all">All Construction Sites</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>{s.site_name} ({s.site_code})</option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ fontSize: '0.76rem', color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>From Date</label>
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="input-field" style={{ height: '38px', fontSize: '0.85rem' }} />
        </div>
        <div>
          <label style={{ fontSize: '0.76rem', color: 'var(--text-dark-secondary)', display: 'block', marginBottom: '4px' }}>To Date</label>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="input-field" style={{ height: '38px', fontSize: '0.85rem' }} />
        </div>
        <button onClick={() => { setSelectedSiteId('all'); setDateFrom(''); setDateTo(''); }} className="btn-secondary" style={{ height: '38px', padding: '0 14px', fontSize: '0.82rem' }}>
          Reset Filters
        </button>
      </div>

      {error && (
        <div style={{ padding: '0.85rem 1rem', borderRadius: '12px', background: 'rgba(244, 63, 94, 0.14)', color: 'var(--rose-primary)', fontSize: '0.86rem' }}>
          {error}
        </div>
      )}

      {loading && !analytics ? (
        <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--cyan-primary)' }}>
          <Activity className="animate-spin" size={32} style={{ margin: '0 auto' }} />
        </div>
      ) : (
        <>
          {/* 8 Analytics KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
            {[
              { label: 'Total Workers', val: summary.total_workers ?? 0, icon: Users, color: 'var(--cyan-primary)' },
              { label: 'Total Attendance', val: summary.total_attendance ?? 0, icon: UserCheck, color: 'var(--emerald-primary)' },
              { label: 'Total PPE Violations', val: summary.total_violations ?? 0, icon: ShieldAlert, color: 'var(--amber-primary)' },
              { label: 'Open Violations', val: summary.open_violations ?? 0, icon: AlertTriangle, color: 'var(--rose-primary)' },
              { label: 'Resolved Violations', val: summary.resolved_violations ?? 0, icon: CheckCircle2, color: 'var(--emerald-primary)' },
              { label: 'Critical Violations', val: summary.critical_violations ?? 0, icon: ShieldAlert, color: 'var(--rose-primary)' },
              { label: 'PPE Compliance Score', val: `${compliancePct}%`, icon: BarChart3, color: compColor },
              { label: 'Active Monitoring Sources', val: summary.active_monitoring_sources ?? 0, icon: Camera, color: 'var(--cyan-primary)' },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <div key={card.label} className="glass-panel" style={{ padding: '1.1rem', borderRadius: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-dark-muted)', fontWeight: 600 }}>{card.label}</span>
                    <Icon size={17} color={card.color} />
                  </div>
                  <p style={{ fontSize: '1.7rem', fontWeight: 800, color: card.color }}>{card.val}</p>
                </div>
              );
            })}
          </div>

          {/* Observation-based PPE Compliance Score Progress */}
          <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
              <div>
                <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Evaluated PPE Compliance Progress Indicator</h3>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>
                  Calculated strictly from evaluated PPE observations (excludes UNKNOWN / occluded regions):{' '}
                  <strong>{summary.compliant_observations ?? 0}</strong> compliant / <strong>{summary.evaluated_observations ?? 0}</strong> evaluated
                </p>
              </div>
              <strong style={{ fontSize: '1.4rem', color: compColor }}>{compliancePct}%</strong>
            </div>
            <div style={{ width: '100%', height: '12px', borderRadius: '999px', background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
              <div style={{ width: `${Math.min(100, Math.max(0, compliancePct))}%`, height: '100%', background: compColor, transition: 'width 0.4s ease' }} />
            </div>
          </div>

          {/* 8 Real Chart.js Charts */}
          <div className="sv-grid-2">
            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>1. Site-Wise Violation Comparison</h3>
              <div style={{ height: '240px' }}>
                <Bar
                  data={{
                    labels: charts.site_comparison?.labels || [],
                    datasets: [{ label: 'Violations', data: charts.site_comparison?.data || [], backgroundColor: 'rgba(6, 182, 212, 0.78)', borderRadius: 6 }],
                  }}
                  options={chartOptions}
                />
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>2. PPE Category-Wise Violations</h3>
              <div style={{ height: '240px' }}>
                <Bar
                  data={{
                    labels: charts.ppe_category_distribution?.labels || [],
                    datasets: [{ label: 'Count', data: charts.ppe_category_distribution?.data || [], backgroundColor: 'rgba(244, 63, 94, 0.78)', borderRadius: 6 }],
                  }}
                  options={chartOptions}
                />
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>3. Daily Violation Trends</h3>
              <div style={{ height: '240px' }}>
                <Line
                  data={{
                    labels: charts.daily_trends?.labels || [],
                    datasets: [{ label: 'Daily Violations', data: charts.daily_trends?.data || [], borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.16)', fill: true, tension: 0.3 }],
                  }}
                  options={chartOptions}
                />
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>4. Weekly Violation Trends</h3>
              <div style={{ height: '240px' }}>
                <Line
                  data={{
                    labels: charts.weekly_trends?.labels || [],
                    datasets: [{ label: 'Weekly Violations', data: charts.weekly_trends?.data || [], borderColor: '#06b6d4', backgroundColor: 'rgba(6, 182, 212, 0.16)', fill: true, tension: 0.3 }],
                  }}
                  options={chartOptions}
                />
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>5. Monthly Violation Trends</h3>
              <div style={{ height: '240px' }}>
                <Bar
                  data={{
                    labels: charts.monthly_trends?.labels || [],
                    datasets: [{ label: 'Monthly Violations', data: charts.monthly_trends?.data || [], backgroundColor: 'rgba(59, 130, 246, 0.78)', borderRadius: 6 }],
                  }}
                  options={chartOptions}
                />
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>6. Severity Distribution</h3>
              <div style={{ height: '240px' }}>
                <Doughnut
                  data={{
                    labels: charts.severity_distribution?.labels || [],
                    datasets: [{ data: charts.severity_distribution?.data || [], backgroundColor: ['#10b981', '#f59e0b', '#fb7185', '#e11d48'], borderWidth: 0 }],
                  }}
                  options={pieOptions}
                />
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>7. Worker-Wise Repeated Violations</h3>
              <div style={{ height: '240px' }}>
                <Bar
                  data={{
                    labels: charts.repeat_offender_chart?.labels?.length ? charts.repeat_offender_chart.labels : ['No Repeat Violations'],
                    datasets: [{ label: 'Violations', data: charts.repeat_offender_chart?.data?.length ? charts.repeat_offender_chart.data : [0], backgroundColor: 'rgba(245, 158, 11, 0.8)', borderRadius: 6 }],
                  }}
                  options={chartOptions}
                />
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
              <h3 style={{ fontSize: '0.96rem', fontWeight: 700, marginBottom: '0.85rem' }}>8. Attendance Overview</h3>
              <div style={{ height: '240px' }}>
                <Doughnut
                  data={{
                    labels: charts.attendance_overview?.labels || [],
                    datasets: [{ data: charts.attendance_overview?.data || [], backgroundColor: ['#06b6d4', '#10b981', '#3b82f6', '#f59e0b'], borderWidth: 0 }],
                  }}
                  options={pieOptions}
                />
              </div>
            </div>
          </div>

          {/* Multi-Site Comparison Table */}
          <div className="glass-panel" style={{ padding: '1.35rem', borderRadius: '20px', overflowX: 'auto' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Building2 size={18} color="var(--cyan-primary)" /> Construction Site Comparison Matrix
            </h3>
            <table style={{ width: '100%', minWidth: '640px', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '10px' }}>Construction Site</th>
                  <th style={{ padding: '10px' }}>Code</th>
                  <th style={{ padding: '10px' }}>Status</th>
                  <th style={{ padding: '10px', textAlign: 'right' }}>Total Workers</th>
                  <th style={{ padding: '10px', textAlign: 'right' }}>Total Violations</th>
                  <th style={{ padding: '10px', textAlign: 'right' }}>Open Violations</th>
                  <th style={{ padding: '10px', textAlign: 'right' }}>Critical Violations</th>
                  <th style={{ padding: '10px', textAlign: 'right' }}>Compliance Score</th>
                </tr>
              </thead>
              <tbody>
                {(analytics?.comparison_matrix || []).length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                      No registered sites available for comparison yet.
                    </td>
                  </tr>
                ) : (
                  analytics.comparison_matrix.map((row) => (
                    <tr key={row.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                      <td style={{ padding: '10px', fontWeight: 700 }}>{row.site_name}</td>
                      <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', color: 'var(--cyan-primary)' }}>{row.site_code}</td>
                      <td style={{ padding: '10px' }}>
                        <span className={`badge ${row.status === 'Active' ? 'badge-emerald' : 'badge-rose'}`}>{row.status}</span>
                      </td>
                      <td style={{ padding: '10px', textAlign: 'right' }}>{row.total_workers}</td>
                      <td style={{ padding: '10px', textAlign: 'right', fontWeight: 700 }}>{row.total_violations}</td>
                      <td style={{ padding: '10px', textAlign: 'right', color: row.open_violations > 0 ? 'var(--rose-primary)' : 'inherit' }}>{row.open_violations}</td>
                      <td style={{ padding: '10px', textAlign: 'right', color: row.critical_violations > 0 ? 'var(--rose-primary)' : 'inherit', fontWeight: 700 }}>{row.critical_violations}</td>
                      <td style={{ padding: '10px', textAlign: 'right', fontWeight: 800, color: row.compliance_score >= 85 ? 'var(--emerald-primary)' : row.compliance_score >= 65 ? 'var(--amber-primary)' : 'var(--rose-primary)' }}>
                        {row.compliance_score}%
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Repeat Offenders Table (Registered Workers Only + Unidentified Summary) */}
          <div className="glass-panel" style={{ padding: '1.35rem', borderRadius: '20px', overflowX: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '1rem' }}>
              <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>
                Worker-Wise Repeated Violations (Registered Workers)
              </h3>
              <span className="badge badge-amber">
                Unidentified Worker Incidents (Separate): {summary.unidentified_violations_count ?? 0}
              </span>
            </div>

            <table style={{ width: '100%', minWidth: '720px', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '10px' }}>Worker ID</th>
                  <th style={{ padding: '10px' }}>Worker Name</th>
                  <th style={{ padding: '10px' }}>Current Assigned Site</th>
                  <th style={{ padding: '10px' }}>Total Violations</th>
                  <th style={{ padding: '10px' }}>Most Frequent Category</th>
                  <th style={{ padding: '10px' }}>Severity Breakdown</th>
                  <th style={{ padding: '10px' }}>Most Recent Date</th>
                  <th style={{ padding: '10px' }}>History</th>
                </tr>
              </thead>
              <tbody>
                {(analytics?.repeat_offenders || []).length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                      No identified repeat worker violations recorded for this filter.
                    </td>
                  </tr>
                ) : (
                  analytics.repeat_offenders.map((r) => (
                    <React.Fragment key={r.worker_id}>
                      <tr style={{ borderBottom: '1px solid var(--border-dark)' }}>
                        <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--cyan-primary)' }}>{r.worker_id}</td>
                        <td style={{ padding: '10px', fontWeight: 700 }}>{r.full_name}</td>
                        <td style={{ padding: '10px' }}>{r.current_assigned_site}</td>
                        <td style={{ padding: '10px', fontWeight: 800, color: 'var(--rose-primary)' }}>{r.total_violations}</td>
                        <td style={{ padding: '10px' }}>{r.most_frequent_category}</td>
                        <td style={{ padding: '10px', fontSize: '0.76rem' }}>
                          {Object.entries(r.severity_distribution || {}).map(([k, v]) => `${k}: ${v}`).join(' • ')}
                        </td>
                        <td style={{ padding: '10px', fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>
                          {r.recent_violation_date ? new Date(r.recent_violation_date).toLocaleString() : '-'}
                        </td>
                        <td style={{ padding: '10px' }}>
                          <button
                            onClick={() => setExpandedWorker(expandedWorker === r.worker_id ? null : r.worker_id)}
                            className="btn-secondary"
                            style={{ padding: '4px 10px', minHeight: '30px', fontSize: '0.74rem' }}
                          >
                            {expandedWorker === r.worker_id ? 'Hide' : 'View'}
                          </button>
                        </td>
                      </tr>
                      {expandedWorker === r.worker_id && (
                        <tr>
                          <td colSpan={8} style={{ padding: '0.75rem 1rem', background: 'rgba(255,255,255,0.02)' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.78rem' }}>
                              {(r.history || []).map((h) => (
                                <div key={h.violation_id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                                  <span><strong>{h.violation_id}</strong> — {h.violation_type} ({h.severity}) at {h.site_name} / {h.zone}</span>
                                  <span style={{ color: 'var(--text-dark-muted)' }}>{h.timestamp ? new Date(h.timestamp).toLocaleString() : ''} • {h.review_status}</span>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
