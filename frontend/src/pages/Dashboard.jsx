import React, { Suspense, lazy, useState, useEffect } from 'react';
import {
  Users,
  UserCheck,
  ShieldAlert,
  Activity,
  ArrowUpRight,
  Video,
  FileSpreadsheet,
  Cpu,
  MapPin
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
  Title
} from 'chart.js';
import { Pie, Bar, Line } from 'react-chartjs-2';
import ErrorBoundary from '../components/ErrorBoundary';
import api from '../services/api';
import { useNavigate } from 'react-router-dom';

const SafetyScene3D = lazy(() => import('../components/ThreeCanvas/SafetyScene3D'));

ChartJS.register(
  ArcElement, Tooltip, Legend, CategoryScale, LinearScale, BarElement, PointElement, LineElement, Title
);

export default function Dashboard() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    fetchDashboardStats();
    const interval = setInterval(() => {
      if (!document.hidden) {
        fetchDashboardStats();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  const fetchDashboardStats = async () => {
    try {
      const res = await api.get('/dashboard/stats/');
      setStats(res.data);
      setError('');
    } catch (e) {
      console.error('Failed to load dashboard metrics:', e);
      setError('Unable to refresh live telemetry from database.');
    } finally {
      setLoading(false);
    }
  };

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
      borderWidth: 0
    }]
  };

  const barData = {
    labels: stats?.charts?.violations_bar?.labels || [],
    datasets: [{
      label: 'Incident Count',
      data: stats?.charts?.violations_bar?.data || [],
      backgroundColor: 'rgba(244, 63, 94, 0.78)',
      borderRadius: 8
    }]
  };

  const lineData = {
    labels: stats?.charts?.daily_trend?.labels || stats?.charts?.hourly_trend?.labels || [],
    datasets: [{
      label: 'Daily Violations (Last 7 Days)',
      data: stats?.charts?.daily_trend?.data || stats?.charts?.hourly_trend?.data || [],
      borderColor: '#06b6d4',
      backgroundColor: 'rgba(6, 182, 212, 0.15)',
      fill: true,
      tension: 0.35
    }]
  };

  const siteData = {
    labels: stats?.charts?.site_breakdown?.labels?.length ? stats.charts.site_breakdown.labels : ['No Site Data'],
    datasets: [{
      label: 'Site Incidents',
      data: stats?.charts?.site_breakdown?.data?.length ? stats.charts.site_breakdown.data : [0],
      backgroundColor: 'rgba(245, 158, 11, 0.78)',
      borderRadius: 8
    }]
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: '#94a3b8', font: { family: 'Outfit', size: 11 } } }
    },
    scales: {
      x: { ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.05)' } },
      y: { beginAtZero: true, ticks: { color: '#64748b', precision: 0 }, grid: { color: 'rgba(255,255,255,0.05)' } }
    }
  };

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {error && (
        <div style={{ padding: '0.75rem 1rem', borderRadius: '12px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', color: 'var(--rose-primary)', fontSize: '0.85rem' }}>
          {error}
        </div>
      )}

      {/* Hero Banner */}
      <div className="glass-panel sv-grid-hero" style={{
        padding: 'clamp(1.25rem, 3vw, 2rem)',
        borderRadius: '24px',
        background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.92) 0%, rgba(30, 41, 59, 0.82) 100%)',
        position: 'relative',
        overflow: 'hidden'
      }}>
        <div>
          <div className="badge badge-amber" style={{ marginBottom: '0.85rem' }}>
            <Activity size={14} /> LIVE SAFETY COMPLIANCE MONITOR
          </div>
          <h1 style={{ fontSize: 'clamp(1.4rem, 3vw, 2.2rem)', fontWeight: 800, marginBottom: '0.65rem', lineHeight: '1.2', color: '#f8fafc' }}>
            SafeVision Command Center
          </h1>
          <p style={{ color: '#94a3b8', fontSize: '0.92rem', maxWidth: '580px', lineHeight: '1.6', marginBottom: '1.25rem' }}>
            Real-time construction safety compliance & worker monitoring powered by YOLOv8 PPE detection, aligned facial recognition, and ByteTrack tracking.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
            <button onClick={() => navigate('/monitoring')} className="btn-primary">
              <Video size={18} /> Launch CCTV Monitor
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

      {/* Metrics Cards & AI SYSTEM STATUS */}
      <div className="sv-grid-dashboard-top">
        <div className="sv-grid-2">
          <div className="glass-panel glass-card-interactive" style={{ padding: '1.25rem', borderRadius: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>Registered Workers</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(6, 182, 212, 0.15)', color: 'var(--cyan-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Users size={20} />
              </div>
            </div>
            <h2 style={{ fontSize: '1.8rem', fontWeight: 800 }}>{stats?.total_workers ?? 0}</h2>
            <span style={{ fontSize: '0.75rem', color: 'var(--emerald-primary)', fontWeight: 600 }}>
              {stats?.enrolled_workers ?? 0} Face-Enrolled Active Roster
            </span>
          </div>

          <div className="glass-panel glass-card-interactive" style={{ padding: '1.25rem', borderRadius: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>Workers On-Site Today</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.15)', color: 'var(--emerald-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <UserCheck size={20} />
              </div>
            </div>
            <h2 style={{ fontSize: '1.8rem', fontWeight: 800, color: 'var(--emerald-primary)' }}>{stats?.workers_on_site ?? 0}</h2>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dark-secondary)' }}>
              {stats?.completed_shifts ?? 0} Completed Shifts Today
            </span>
          </div>

          <div className="glass-panel glass-card-interactive" style={{ padding: '1.25rem', borderRadius: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>SITE SAFETY SCORE</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(245, 158, 11, 0.15)', color: 'var(--amber-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Activity size={20} />
              </div>
            </div>
            <h2 style={{ fontSize: '1.8rem', fontWeight: 800, color: 'var(--amber-primary)' }}>{stats?.average_safety_score ?? 100} / 100</h2>
            <span style={{ fontSize: '0.75rem', color: 'var(--amber-primary)', fontWeight: 600 }}>Database-Driven Compliance Index</span>
          </div>

          <div className="glass-panel glass-card-interactive" style={{ padding: '1.25rem', borderRadius: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>Total Risk Alerts</span>
              <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(244, 63, 94, 0.15)', color: 'var(--rose-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <ShieldAlert size={20} />
              </div>
            </div>
            <h2 style={{ fontSize: '1.8rem', fontWeight: 800, color: 'var(--rose-primary)' }}>{stats?.total_violations ?? 0}</h2>
            <span style={{ fontSize: '0.75rem', color: 'var(--rose-primary)', fontWeight: 600 }}>{stats?.pending_violations ?? 0} Pending Review</span>
          </div>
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

      {/* Repeat Offenders + Recent Alert Stream */}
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

      <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px' }}>
        <div className="sv-page-header" style={{ marginBottom: '1rem' }}>
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Real-Time Risk Alert Stream</h3>
          <button onClick={() => navigate('/alerts')} className="btn-secondary" style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
            View All Risk Alerts <ArrowUpRight size={14} />
          </button>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: '640px', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                <th style={{ padding: '10px' }}>Alert ID</th>
                <th style={{ padding: '10px' }}>Worker</th>
                <th style={{ padding: '10px' }}>Violation</th>
                <th style={{ padding: '10px' }}>Location / Camera</th>
                <th style={{ padding: '10px' }}>Severity</th>
                <th style={{ padding: '10px' }}>Review Status</th>
              </tr>
            </thead>
            <tbody>
              {(!stats?.recent_alerts || stats.recent_alerts.length === 0) ? (
                <tr>
                  <td colSpan={6} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                    No recent violations recorded in database.
                  </td>
                </tr>
              ) : (
                stats.recent_alerts.map((alert) => (
                  <tr key={alert.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                    <td style={{ padding: '12px 10px', fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--cyan-primary)' }}>{alert.violation_id}</td>
                    <td style={{ padding: '12px 10px', fontWeight: 600 }}>{alert.worker_detail?.full_name || alert.worker_name_snapshot || 'UNIDENTIFIED'}</td>
                    <td style={{ padding: '12px 10px' }}>{alert.violation_type}</td>
                    <td style={{ padding: '12px 10px', fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>
                      {alert.site_id ? `${alert.site_id} / ${alert.zone} (${alert.camera_id_snapshot})` : alert.source_file}
                    </td>
                    <td style={{ padding: '12px 10px' }}>
                      <span className={`badge ${alert.severity === 'Critical' || alert.severity === 'High' ? 'badge-rose' : 'badge-amber'}`}>
                        {alert.severity}
                      </span>
                    </td>
                    <td style={{ padding: '12px 10px' }}>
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
    </div>
  );
}
