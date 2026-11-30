import React, { useState, useEffect } from 'react';
import { Camera, Clock, CheckCircle2, Activity, Users, TrendingUp, Calendar } from 'lucide-react';
import api from '../services/api';
import WebcamAttendanceModal from '../components/Attendance/WebcamAttendanceModal';

export default function AttendancePage() {
  const [attendances, setAttendances] = useState([]);
  const [loading, setLoading] = useState(true);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanType, setScanType] = useState('entry');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');

  useEffect(() => {
    fetchAttendance();
  }, [dateFilter]);

  const fetchAttendance = async () => {
    try {
      const params = {};
      if (dateFilter) params.date = dateFilter;
      const res = await api.get('/attendance/', { params });
      setAttendances(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Failed to fetch attendance logs:', e);
    } finally {
      setLoading(false);
    }
  };

  const handleOpenScanner = (type) => {
    setScanType(type);
    setScannerOpen(true);
  };

  const activeOnSite = attendances.filter((a) => a.status === 'Present').length;
  const completedShifts = attendances.filter((a) => a.status === 'Completed').length;
  const totalCount = attendances.length;
  const completionRatio = totalCount > 0 ? Math.round(((activeOnSite + completedShifts) / totalCount) * 100) : 0;

  const filteredLogs = attendances.filter((a) => {
    if (filterStatus === 'PRESENT') return a.status === 'Present';
    if (filterStatus === 'COMPLETED') return a.status === 'Completed';
    return true;
  });

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div className="sv-page-header">
        <div>
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>Biometric Face Attendance Engine</h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Gate-enforced ArcFace check-in/check-out with worker identity verification, shift duration, and camera audit trails.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
          <button onClick={() => handleOpenScanner('entry')} className="btn-primary">
            <Camera size={18} /> Face Check-In (Entry)
          </button>
          <button onClick={() => handleOpenScanner('exit')} className="btn-secondary" style={{ borderColor: 'var(--amber-primary)', color: 'var(--amber-primary)' }}>
            <Clock size={18} /> Face Check-Out (Exit)
          </button>
        </div>
      </div>

      {/* Real Database Attendance Metrics */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '1rem' }}>
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-muted)', fontWeight: 600 }}>Active Shifts</span>
            <Users size={18} color="var(--cyan-primary)" />
          </div>
          <p style={{ fontSize: '1.8rem', fontWeight: 800, marginTop: '8px', color: 'var(--cyan-primary)' }}>{activeOnSite}</p>
          <span style={{ fontSize: '0.75rem', color: 'var(--emerald-primary)', fontWeight: 600 }}>Currently checked-in</span>
        </div>

        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-muted)', fontWeight: 600 }}>Completed Shifts</span>
            <CheckCircle2 size={18} color="var(--emerald-primary)" />
          </div>
          <p style={{ fontSize: '1.8rem', fontWeight: 800, marginTop: '8px', color: 'var(--emerald-primary)' }}>{completedShifts}</p>
          <span style={{ fontSize: '0.75rem', color: 'var(--text-dark-secondary)' }}>Logged entry & exit</span>
        </div>

        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-dark-muted)', fontWeight: 600 }}>Recorded Sessions</span>
            <TrendingUp size={18} color="var(--amber-primary)" />
          </div>
          <p style={{ fontSize: '1.8rem', fontWeight: 800, marginTop: '8px', color: 'var(--amber-primary)' }}>{totalCount}</p>
          <span style={{ fontSize: '0.75rem', color: 'var(--emerald-primary)', fontWeight: 600 }}>{completionRatio}% verified rate</span>
        </div>
      </div>

      {/* Attendance History Table */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        <div className="sv-page-header" style={{ marginBottom: '1.25rem' }}>
          <h3 style={{ fontSize: '1.1rem', fontWeight: 700 }}>Shift Attendance Logs</h3>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Calendar size={15} color="var(--text-dark-muted)" />
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="input-field"
                style={{ width: '155px', padding: '6px 10px', minHeight: '36px', fontSize: '0.8rem' }}
              />
              {dateFilter && (
                <button onClick={() => setDateFilter('')} className="btn-secondary" style={{ padding: '4px 10px', minHeight: '34px', fontSize: '0.75rem' }}>
                  Clear
                </button>
              )}
            </div>

            {['ALL', 'PRESENT', 'COMPLETED'].map((st) => (
              <button
                key={st}
                onClick={() => setFilterStatus(st)}
                className={filterStatus === st ? 'btn-primary' : 'btn-secondary'}
                style={{ padding: '6px 12px', minHeight: '36px', fontSize: '0.8rem' }}
              >
                {st === 'ALL' ? 'All Records' : (st === 'PRESENT' ? 'Active' : 'Completed')}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div style={{ padding: '3rem', textAlign: 'center' }}><Activity className="animate-spin" size={32} color="var(--cyan-primary)" /></div>
        ) : (
          <table style={{ width: '100%', minWidth: '780px', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                <th style={{ padding: '12px' }}>Worker ID</th>
                <th style={{ padding: '12px' }}>Worker Name</th>
                <th style={{ padding: '12px' }}>Date</th>
                <th style={{ padding: '12px' }}>Entry Time / Gate</th>
                <th style={{ padding: '12px' }}>Exit Time / Gate</th>
                <th style={{ padding: '12px' }}>Working Hours</th>
                <th style={{ padding: '12px' }}>Shift Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
                    No attendance records match the current filter.
                  </td>
                </tr>
              ) : (
                filteredLogs.map((att) => (
                  <tr key={att.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                    <td style={{ padding: '12px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--cyan-primary)' }}>
                      {att.worker_detail?.worker_id || '-'}
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>{att.employee_number_snapshot || ''}</div>
                    </td>
                    <td style={{ padding: '12px', fontWeight: 600 }}>
                      {att.worker_detail?.full_name || att.worker_name_snapshot || 'Worker'}
                    </td>
                    <td style={{ padding: '12px', color: 'var(--text-dark-secondary)' }}>{att.date}</td>
                    <td style={{ padding: '12px', fontFamily: 'var(--font-mono)', color: 'var(--emerald-primary)', fontWeight: 600 }}>
                      {att.entry_time ? new Date(att.entry_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--'}
                      {att.entry_camera_id_snapshot ? <div style={{ fontSize: '0.7rem', color: 'var(--text-dark-muted)' }}>{att.entry_camera_id_snapshot}</div> : null}
                    </td>
                    <td style={{ padding: '12px', fontFamily: 'var(--font-mono)', color: 'var(--amber-primary)', fontWeight: 600 }}>
                      {att.exit_time ? new Date(att.exit_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--'}
                      {att.exit_camera_id_snapshot ? <div style={{ fontSize: '0.7rem', color: 'var(--text-dark-muted)' }}>{att.exit_camera_id_snapshot}</div> : null}
                    </td>
                    <td style={{ padding: '12px', fontWeight: 700 }}>
                      {att.total_hours ? `${att.total_hours} hrs` : 'In Shift'}
                    </td>
                    <td style={{ padding: '12px' }}>
                      <span className={`badge ${att.status === 'Completed' ? 'badge-emerald' : 'badge-cyan'}`}>
                        {att.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      <WebcamAttendanceModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        type={scanType}
        onSuccess={fetchAttendance}
      />
    </div>
  );
}
