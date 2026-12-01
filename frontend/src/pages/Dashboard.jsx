import React, { Suspense, lazy, useState, useEffect, useCallback } from 'react';
import {
  Users,
  UserCheck,
  ShieldAlert,
  Activity,
  ArrowUpRight,
  Video,
  FileSpreadsheet,
  Cpu,
  MapPin,
  Building2,
  Camera,
  Flame,
  AlertTriangle,
  ShieldCheck,
  BarChart3,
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
import { Pie, Bar, Line } from 'react-chartjs-2';
import ErrorBoundary from '../components/ErrorBoundary';
import api from '../services/api';
import { useNavigate } from 'react-router-dom';

const SafetyScene3D = lazy(() => import('../components/ThreeCanvas/SafetyScene3D'));

ChartJS.register(
  ArcElement,
  Tooltip,
  Legend,
  CategoryScale,
  LinearScale,
  BarElement,
  PointElement,
  LineElement,
  Title
);

export default function Dashboard() {
  const [stats, setStats] = useState(null);
  const [sites, setSites] = useState([]);
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  const fetchSites = useCallback(async () => {
    try {
      const res = await api.get('/sites/');
      setSites(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch {
      // Non-fatal
    }
  }, []);

  const fetchDashboardStats = useCallback(async () => {
    try {
      const params = selectedSiteId ? { site_id: selectedSiteId } : {};
      const res = await api.get('/dashboard/stats/', { params });
      setStats(res.data);
      setError('');
    } catch (e) {
      console.error('Failed to load dashboard metrics:', e);
      setError('Unable to refresh live telemetry from database.');
    } finally {
      setLoading(false);
    }
  }, [selectedSiteId]);

  useEffect(() => {
    fetchSites();
  }, [fetchSites]);

  useEffect(() => {
    fetchDashboardStats();
    const interval = setInterval(() => {
      if (!document.hidden) {
        fetchDashboardStats();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [fetchDashboardStats]);

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
        <Activity className="animate-spin" size={36} color="var(--cyan-primary)" />
      </div>
    );
  }

  const aiStatus = stats?.ai_system_status || {
    yolov8: 'OFFLINE',
    arcface: 'OFFLINE',
    bytetrack: 'OFFLINE',
    opencv: 'OFFLINE',
    database: 'OFFLINE',
  };

  const pieData = {
    labels: stats?.charts?.compliance_pie?.labels || [],
    datasets: [{
      data: stats?.charts?.compliance_pie?.data || [],
      backgroundColor: ['#06b6d4', '#3b82f6', '#10b981', '#f59e0b', '#f43f5e'],
      borderWidth: 0,
    }],
  };

  const barData = {
    labels: stats?.charts?.violations_bar?.labels || [],
    datasets: [{
      label: 'Incident Count',
      data: stats?.charts?.violations_bar?.data || [],
      backgroundColor: 'rgba(244, 63, 94, 0.78)',
      borderRadius: 8,
    }],
  };

  const lineData = {
    labels: stats?.charts?.daily_trend?.labels || stats?.charts?.hourly_trend?.labels || [],
    datasets: [{
      label: 'Daily Violations (Last 7 Days)',
      data: stats?.charts?.daily_trend?.data || stats?.charts?.hourly_trend?.data || [],
      borderColor: '#06b6d4',
      backgroundColor: 'rgba(6, 182, 212, 0.15)',
      fill: true,
      tension: 0.35,
    }],
  };

  const siteData = {
    labels: stats?.charts?.site_breakdown?.labels?.length ? stats.charts.site_breakdown.labels : ['No Site Data'],
    datasets: [{
      label: 'Site Incidents',
      data: stats?.charts?.site_breakdown?.data?.length ? stats.charts.site_breakdown.data : [0],
      backgroundColor: 'rgba(245, 158, 11, 0.78)',
      borderRadius: 8,
    }],
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: '#94a3b8', font: { family: 'Outfit', size: 11 } } },
    },
    scales: {
      x: { ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.05)' } },
      y: { beginAtZero: true, ticks: { color: '#64748b', precision: 0 }, grid: { color: 'rgba(255,255,255,0.05)' } },
    },
  };

  const kpiCards = [
    {
      label: 'Total Construction Sites',
      value: stats?.total_sites ?? sites.length ?? 0,
      sub: `${stats?.active_sites ?? 0} Active Sites`,
      color: 'var(--cyan-primary)',
      bg: 'rgba(6, 182, 212, 0.15)',
      icon: Building2,
    },
    {
      label: 'Total Registered Workers',
      value: stats?.total_workers ?? 0,
      sub: `${stats?.enrolled_workers ?? 0} Face-Enrolled`,
      color: 'var(--cyan-primary)',
      bg: 'rgba(59, 130, 246, 0.15)',
      icon: Users,
    },
    {
      label: 'Active Monitoring Sources',
      value: stats?.total_cameras ?? 0,
      sub: `${stats?.active_monitoring_sessions ?? 0} Active Sessions`,
      color: 'var(--emerald-primary)',
      bg: 'rgba(16, 185, 129, 0.15)',
      icon: Camera,
    },
    {
      label: "Today's Attendance",
      value: stats?.today_attendance ?? stats?.workers_on_site ?? 0,
      sub: `${stats?.active_shifts ?? stats?.workers_on_site ?? 0} Active • ${stats?.completed_shifts ?? 0} Completed`,
      color: 'var(--emerald-primary)',
      bg: 'rgba(16, 185, 129, 0.15)',
      icon: UserCheck,
    },
    {
      label: 'Total Violations',
      value: stats?.total_violations ?? 0,
      sub: `${stats?.pending_violations ?? 0} Pending Review`,
      color: 'var(--rose-primary)',
      bg: 'rgba(244, 63, 94, 0.15)',
      icon: ShieldAlert,
    },
    {
      label: 'Open Violations',
      value: stats?.open_violations ?? stats?.pending_violations ?? 0,
      sub: 'Awaiting Resolution / Review',
      color: 'var(--amber-primary)',
      bg: 'rgba(245, 158, 11, 0.15)',
      icon: AlertTriangle,
    },
    {
      label: 'Critical Violations',
      value: stats?.critical_violations ?? 0,
      sub: 'Immediate Escalation Required',
      color: 'var(--rose-primary)',
      bg: 'rgba(244, 63, 94, 0.18)',
      icon: Flame,
    },
    {
      label: 'Overall Compliance Score',
      value: `${stats?.overall_compliance_score ?? stats?.average_safety_score ?? 100}%`,
      sub: stats?.compliance_observations?.evaluated_observations
        ? `Based on ${stats.compliance_observations.evaluated_observations} evaluated checks`
        : 'Evaluated PPE Observations Index',
      color: 'var(--emerald-primary)',
      bg: 'rgba(16, 185, 129, 0.15)',
      icon: ShieldCheck,
    },
  ];

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {error && (
        <div style={{ padding: '0.75rem 1rem', borderRadius: '12px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', color: 'var(--rose-primary)', fontSize: '0.85rem' }}>
          {error}
        </div>
      )}

      {/* Hero Banner & Quick Site Selector */}
      <div
        className="glass-panel sv-grid-hero"
        style={{
          padding: 'clamp(1.25rem, 3vw, 2rem)',
          borderRadius: '24px',
          background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.92) 0%, rgba(30, 41, 59, 0.82) 100%)',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <div>
          <div className="badge badge-amber" style={{ marginBottom: '0.85rem' }}>
            <Activity size={14} /> LIVE MULTI-SITE COMPLIANCE MONITOR
          </div>
          <h1 style={{ fontSize: 'clamp(1.4rem, 3vw, 2.2rem)', fontWeight: 800, marginBottom: '0.65rem', lineHeight: '1.2', color: '#f8fafc' }}>
            SafeVision Command Center
          </h1>
          <p style={{ color: '#94a3b8', fontSize: '0.92rem', maxWidth: '580px', lineHeight: '1.6', marginBottom: '1rem' }}>
            Enterprise multi-site construction safety compliance, worker assignment tracking, YOLOv8 PPE detection, and ArcFace attendance telemetry.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
            <select
              aria-label="Quick Site Selection"
              value={selectedSiteId}
              onChange={(e) => setSelectedSiteId(e.target.value)}
              className="input-field"
              style={{ width: '230px', backgroundColor: 'rgba(15, 23, 42, 0.85)', color: '#f8fafc' }}
            >
              <option value="">All Construction Sites (Global)</option>
              {sites.map((s) => (
                <option key={s.id} value={s.site_id}>{s.site_name} ({s.site_id})</option>
              ))}
            </select>
            <button onClick={() => navigate('/monitoring')} className="btn-primary">
              <Video size={18} /> Launch CCTV Monitor
            </button>
            <button onClick={() => navigate('/analytics')} className="btn-secondary" style={{ color: '#f8fafc' }}>
              <BarChart3 size={18} /> Site Analytics
            </button>
            <button onClick={() => navigate('/reports')} className="btn-secondary" style={{ color: '#f8fafc' }}>
              <FileSpreadsheet size={18} /> Export Report
            </button>
          </div>
        </div>

        <div style={{ height: '220px', width: '100%' }}>
          <ErrorBoundary fallback={<div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--cyan-primary)' }}>3D Core Ready</div>}>
            <Suspense fallback={<div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dark-muted)' }}>Loading 3D Telemetry...</div>}>
              <SafetyScene3D />
            </Suspense>
          </ErrorBoundary>
        </div>
      </div>

      {/* 8 Summary Metric Cards + AI System Status */}
      <div className="sv-grid-dashboard-top">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.9rem' }}>
          {kpiCards.map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.label} className="glass-panel glass-card-interactive" style={{ padding: '1.1rem', borderRadius: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.55rem' }}>
                  <span style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>{card.label}</span>
                  <div style={{ width: '32px', height: '32px', borderRadius: '9px', background: card.bg, color: card.color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Icon size={17} />
                  </div>
                </div>
                <h2 style={{ fontSize: '1.65rem', fontWeight: 800, color: card.color }}>{card.value}</h2>
                <span style={{ fontSize: '0.73rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>
                  {card.sub}
                </span>
              </div>
            );
          })}
        </div>

        {/* AI SYSTEM STATUS */}
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Cpu size={18} color="var(--cyan-primary)" /> AI SYSTEM STATUS
          </h3>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.85rem' }}>
            {[
              ['YOLOv8', aiStatus.yolov8],
              ['ArcFace', aiStatus.arcface],
              ['ByteTrack', aiStatus.bytetrack],
              ['OpenCV', aiStatus.opencv],
              ['Database', aiStatus.database],
            ].map(([name, st]) => (
              <div key={name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '10px' }}>
                <span style={{ fontWeight: 600 }}>{name}</span>
                <span className={`badge ${st === 'ONLINE' ? 'badge-emerald' : 'badge-rose'}`}>● {st}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Site-Wise Compliance Overview */}
      {stats?.site_compliance_overview?.length > 0 && (
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <div className="sv-page-header" style={{ marginBottom: '0.85rem' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Building2 size={18} color="var(--cyan-primary)" /> Site-Wise Compliance Overview
            </h3>
            <button onClick={() => navigate('/sites')} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
              Manage Sites <ArrowUpRight size={14} />
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.85rem' }}>
            {stats.site_compliance_overview.map((sc) => (
              <div key={sc.site_id} style={{ padding: '0.95rem 1.05rem', borderRadius: '14px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-dark)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <strong style={{ fontSize: '0.92rem' }}>{sc.site_name}</strong>
                  <span className={`badge ${sc.compliance_score >= 85 ? 'badge-emerald' : sc.compliance_score >= 65 ? 'badge-amber' : 'badge-rose'}`}>
                    {sc.compliance_score}%
                  </span>
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-dark-muted)', marginBottom: '6px' }}>
                  {sc.site_id} • {sc.status}
                </div>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', fontSize: '0.77rem', color: 'var(--text-dark-secondary)' }}>
                  <span>Workers: <strong>{sc.worker_count}</strong></span>
                  <span>Today: <strong>{sc.today_attendance}</strong></span>
                  <span>Open: <strong style={{ color: 'var(--amber-primary)' }}>{sc.open_violations}</strong></span>
                  <span>Critical: <strong style={{ color: 'var(--rose-primary)' }}>{sc.critical_violations}</strong></span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Analytics Charts */}
      <div className="sv-grid-2">
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.85rem' }}>Violations by Category</h3>
          <div style={{ height: '240px' }}>
            <Bar data={barData} options={chartOptions} />
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.85rem' }}>7-Day Violation Trend</h3>
          <div style={{ height: '240px' }}>
            <Line data={lineData} options={chartOptions} />
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.85rem' }}>PPE Compliance Distribution</h3>
          <div style={{ height: '240px' }}>
            <Pie data={pieData} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: '#94a3b8' } } } }} />
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <MapPin size={16} color="var(--amber-primary)" /> Site-Wise Violations
          </h3>
          <div style={{ height: '240px' }}>
            <Bar data={siteData} options={chartOptions} />
          </div>
        </div>
      </div>

      {/* Repeat Offenders */}
      {stats?.repeat_offenders?.length > 0 && (
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.85rem' }}>Workers Requiring Safety Coaching (Repeat Alerts)</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
            {stats.repeat_offenders.map((w) => (
              <div key={w.worker_id} style={{ padding: '8px 14px', borderRadius: '12px', background: 'rgba(244, 63, 94, 0.08)', border: '1px solid rgba(244, 63, 94, 0.25)', fontSize: '0.85rem' }}>
                <strong>{w.full_name}</strong> ({w.worker_id}) — <span style={{ color: 'var(--rose-primary)', fontWeight: 700 }}>{w.violations} alerts</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* High-Priority Safety Alerts & Recent Attendance */}
      <div className="sv-grid-2">
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <div className="sv-page-header" style={{ marginBottom: '1rem' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>High-Priority Safety Alerts</h3>
            <button onClick={() => navigate('/alerts')} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
              View All <ArrowUpRight size={14} />
            </button>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '520px', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '8px' }}>Alert ID</th>
                  <th style={{ padding: '8px' }}>Worker</th>
                  <th style={{ padding: '8px' }}>Violation / Site</th>
                  <th style={{ padding: '8px' }}>Severity</th>
                  <th style={{ padding: '8px' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {(!stats?.recent_alerts || stats.recent_alerts.length === 0) ? (
                  <tr>
                    <td colSpan={5} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                      No recent active violations recorded.
                    </td>
                  </tr>
                ) : (
                  stats.recent_alerts.map((alert) => (
                    <tr key={alert.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                      <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--cyan-primary)' }}>{alert.violation_id}</td>
                      <td style={{ padding: '10px 8px', fontWeight: 600 }}>{alert.worker_detail?.full_name || alert.worker_name_snapshot || 'UNIDENTIFIED'}</td>
                      <td style={{ padding: '10px 8px' }}>
                        <div>{alert.violation_type}</div>
                        <div style={{ fontSize: '0.73rem', color: 'var(--text-dark-muted)' }}>
                          {alert.site_name_snapshot || alert.site_id || '-'} {alert.zone ? `• ${alert.zone}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '10px 8px' }}>
                        <span className={`badge ${alert.severity === 'Critical' || alert.severity === 'High' ? 'badge-rose' : 'badge-amber'}`}>
                          {alert.severity}
                        </span>
                      </td>
                      <td style={{ padding: '10px 8px' }}>
                        <span className={`badge ${alert.status === 'Resolved' ? 'badge-emerald' : 'badge-rose'}`}>
                          {alert.review_status || alert.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
          <div className="sv-page-header" style={{ marginBottom: '1rem' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Recent Site Attendance</h3>
            <button onClick={() => navigate('/attendance')} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
              Attendance Log <ArrowUpRight size={14} />
            </button>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '480px', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '8px' }}>Worker</th>
                  <th style={{ padding: '8px' }}>Site</th>
                  <th style={{ padding: '8px' }}>Date</th>
                  <th style={{ padding: '8px' }}>Mode</th>
                  <th style={{ padding: '8px' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {(!stats?.recent_attendance || stats.recent_attendance.length === 0) ? (
                  <tr>
                    <td colSpan={5} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                      No recent attendance records found.
                    </td>
                  </tr>
                ) : (
                  stats.recent_attendance.map((att) => (
                    <tr key={att.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                      <td style={{ padding: '10px 8px', fontWeight: 600 }}>
                        {att.worker_detail?.full_name || att.worker_name_snapshot || 'Worker'}
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>{att.worker_detail?.worker_id || '-'}</div>
                      </td>
                      <td style={{ padding: '10px 8px', fontSize: '0.78rem' }}>{att.site_name_snapshot || att.site_id_snapshot || '-'}</td>
                      <td style={{ padding: '10px 8px', fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>{att.date}</td>
                      <td style={{ padding: '10px 8px' }}>
                        <span className={`badge ${att.attendance_mode === 'Manual' ? 'badge-amber' : 'badge-cyan'}`}>
                          {att.attendance_mode || 'Automatic'}
                        </span>
                      </td>
                      <td style={{ padding: '10px 8px' }}>
                        <span className={`badge ${att.status === 'Completed' ? 'badge-emerald' : 'badge-cyan'}`}>{att.status}</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
