import React, { useState, useEffect } from 'react';
import {
  Camera,
  Clock,
  CheckCircle2,
  Activity,
  Users,
  TrendingUp,
  Calendar,
  Search,
  UserCheck,
  AlertCircle,
  LogIn,
  LogOut,
  Building2
} from 'lucide-react';
import api from '../services/api';
import WebcamAttendanceModal from '../components/Attendance/WebcamAttendanceModal';

export default function AttendancePage() {
  const [attendances, setAttendances] = useState([]);
  const [workers, setWorkers] = useState([]);
  const [sites, setSites] = useState([]);
  const [siteFilter, setSiteFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanType, setScanType] = useState('entry');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');

  // Manual Worker Selection & Attendance Recording State
  const [workerSearch, setWorkerSearch] = useState('');
  const [selectedWorkerDbId, setSelectedWorkerDbId] = useState('');
  const [manualSiteId, setManualSiteId] = useState('');
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualFeedback, setManualFeedback] = useState(null);

  useEffect(() => {
    fetchSites();
    fetchWorkers();
  }, []);

  useEffect(() => {
    fetchAttendance();
  }, [dateFilter, siteFilter]);

  const fetchSites = async () => {
    try {
      const res = await api.get('/sites/');
      setSites(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Failed to fetch sites:', e);
    }
  };

  const fetchAttendance = async () => {
    try {
      const params = {};
      if (dateFilter) params.date = dateFilter;
      if (siteFilter) params.site_id = siteFilter;
      const res = await api.get('/attendance/', { params });
      setAttendances(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Failed to fetch attendance logs:', e);
    } finally {
      setLoading(false);
    }
  };

  const fetchWorkers = async () => {
    try {
      const res = await api.get('/workers/');
      const list = Array.isArray(res.data) ? res.data : (res.data?.results || []);
      setWorkers(list.filter((w) => w.is_active));
    } catch (e) {
      console.error('Failed to fetch workers for manual attendance:', e);
    }
  };

  const handleOpenScanner = (type) => {
    setScanType(type);
    setScannerOpen(true);
  };

  const handleManualAttendance = async (actionType) => {
    if (!selectedWorkerDbId) {
      setManualFeedback({ type: 'error', text: 'Please search and select a registered worker first.' });
      return;
    }

    setManualSubmitting(true);
    setManualFeedback(null);
    try {
      const payload = {
        worker_pk: Number(selectedWorkerDbId),
        type: actionType,
      };
      if (manualSiteId) payload.site_id = manualSiteId;
      const res = await api.post('/attendance/manual/', payload);
      setManualFeedback({ type: 'success', text: res.data.message });
      await fetchAttendance();
      // Trigger dashboard stats refresh cleanly if cached
      api.get('/dashboard/stats/').catch(() => {});
    } catch (err) {
      const errMsg = err.response?.data?.error || 'Failed to record manual attendance.';
      setManualFeedback({ type: 'error', text: errMsg });
    } finally {
      setManualSubmitting(false);
    }
  };

  const searchedWorkers = workers.filter((w) => {
    const q = workerSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      w.full_name.toLowerCase().includes(q) ||
      w.worker_id.toLowerCase().includes(q) ||
      (w.employee_number || '').toLowerCase().includes(q) ||
      w.department.toLowerCase().includes(q)
    );
  });

  const selectedWorkerObj = workers.find((w) => String(w.id) === String(selectedWorkerDbId)) || null;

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
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>Biometric & Admin Attendance Engine</h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Automatic ArcFace webcam check-in/check-out and independent manual administrator attendance recording.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
          <button onClick={() => handleOpenScanner('entry')} className="btn-primary">
            <Camera size={18} /> Face Check-In (Auto)
          </button>
          <button onClick={() => handleOpenScanner('exit')} className="btn-secondary" style={{ borderColor: 'var(--amber-primary)', color: 'var(--amber-primary)' }}>
            <Clock size={18} /> Face Check-Out (Auto)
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

      {/* Dedicated Manual Worker Selection & Attendance Recording Panel (Camera-Independent) */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h3 style={{ fontSize: '1.08rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <UserCheck size={18} color="var(--cyan-primary)" /> Manual Worker Selection & Attendance Marking
            </h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>
              Works independently of camera hardware. Select a registered worker by exact database ID to record Check-In or Check-Out.
            </p>
          </div>
          <span className="badge badge-cyan">{workers.length} Active Registered Workers</span>
        </div>

        <div className="sv-grid-2">
          <div style={{ position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dark-muted)' }} />
            <input
              type="text"
              placeholder="Search worker by Name, Worker ID, Employee No, or Dept..."
              value={workerSearch}
              onChange={(e) => {
                setWorkerSearch(e.target.value);
                setManualFeedback(null);
              }}
              className="input-field"
              style={{ paddingLeft: '36px' }}
            />
          </div>

          <select
            aria-label="Select Registered Worker"
            value={selectedWorkerDbId}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedWorkerDbId(val);
              setManualFeedback(null);
              const matched = workers.find((w) => String(w.id) === String(val));
              if (matched?.current_site_assignment?.site_id) {
                setManualSiteId(matched.current_site_assignment.site_id);
              }
            }}
            className="input-field"
          >
            <option value="">-- Select Registered Worker ({searchedWorkers.length} matches) --</option>
            {searchedWorkers.map((w) => (
              <option key={w.id} value={String(w.id)}>
                {w.worker_id} — {w.full_name} ({w.current_site_assignment?.site_name || 'Unassigned'} • {w.role})
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: '240px', flex: '0 1 320px' }}>
            <Building2 size={16} color="var(--cyan-primary)" />
            <select
              aria-label="Attendance Site"
              value={manualSiteId}
              onChange={(e) => setManualSiteId(e.target.value)}
              className="input-field"
            >
              <option value="">-- Auto (Use Worker Assigned Site) --</option>
              {sites.filter((s) => s.status !== 'Inactive').map((s) => (
                <option key={s.id} value={s.site_id}>
                  {s.site_name} ({s.site_id})
                </option>
              ))}
            </select>
          </div>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-dark-muted)' }}>
            Leave on Auto to tag attendance with the worker&apos;s active construction site, or override explicitly.
          </span>
        </div>

        {selectedWorkerObj && (
          <div style={{ padding: '0.85rem 1rem', borderRadius: '12px', background: 'rgba(6, 182, 212, 0.08)', border: '1px solid rgba(6, 182, 212, 0.25)', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
            <div style={{ fontSize: '0.84rem' }}>
              Selected Worker: <strong>{selectedWorkerObj.full_name}</strong> | Worker ID: <strong style={{ color: 'var(--cyan-primary)' }}>{selectedWorkerObj.worker_id}</strong> | Employee No: <strong>{selectedWorkerObj.employee_number || selectedWorkerObj.worker_id}</strong> | {selectedWorkerObj.role} ({selectedWorkerObj.department})
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem' }}>
              <button
                type="button"
                disabled={manualSubmitting}
                onClick={() => handleManualAttendance('entry')}
                className="btn-primary"
                style={{ padding: '8px 16px' }}
              >
                <LogIn size={16} /> Mark Attendance: Check In
              </button>
              <button
                type="button"
                disabled={manualSubmitting}
                onClick={() => handleManualAttendance('exit')}
                className="btn-secondary"
                style={{ padding: '8px 16px', borderColor: 'var(--amber-primary)', color: 'var(--amber-primary)' }}
              >
                <LogOut size={16} /> Mark Attendance: Check Out
              </button>
            </div>
          </div>
        )}

        {manualFeedback && (
          <div style={{
            padding: '10px 14px',
            borderRadius: '10px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '0.85rem',
            fontWeight: 600,
            background: manualFeedback.type === 'success' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)',
            border: manualFeedback.type === 'success' ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(244, 63, 94, 0.35)',
            color: manualFeedback.type === 'success' ? 'var(--emerald-primary)' : 'var(--rose-primary)',
          }}>
            {manualFeedback.type === 'success' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
            <span>{manualFeedback.text}</span>
          </div>
        )}
      </div>

      {/* Attendance History Table */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        <div className="sv-page-header" style={{ marginBottom: '1.25rem' }}>
          <h3 style={{ fontSize: '1.1rem', fontWeight: 700 }}>Shift Attendance Logs</h3>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Building2 size={15} color="var(--cyan-primary)" />
              <select
                aria-label="Filter attendance by site"
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value)}
                className="input-field"
                style={{ width: '185px', padding: '6px 10px', minHeight: '36px', fontSize: '0.8rem' }}
              >
                <option value="">All Construction Sites</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.site_id}>{s.site_name} ({s.site_id})</option>
                ))}
              </select>
            </div>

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
          <table style={{ width: '100%', minWidth: '940px', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                <th style={{ padding: '12px' }}>Worker ID</th>
                <th style={{ padding: '12px' }}>Worker Name</th>
                <th style={{ padding: '12px' }}>Site</th>
                <th style={{ padding: '12px' }}>Date</th>
                <th style={{ padding: '12px' }}>Entry Time</th>
                <th style={{ padding: '12px' }}>Exit Time</th>
                <th style={{ padding: '12px' }}>Hours</th>
                <th style={{ padding: '12px' }}>Mode / Marked By</th>
                <th style={{ padding: '12px' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-dark-muted)' }}>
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
                    <td style={{ padding: '12px', fontSize: '0.8rem' }}>
                      {att.site_name_snapshot || att.site_id_snapshot ? (
                        <div>
                          <span className="badge badge-cyan">{att.site_name_snapshot || att.site_id_snapshot}</span>
                          {att.site_id_snapshot && <div style={{ fontSize: '0.7rem', color: 'var(--text-dark-muted)', marginTop: '2px' }}>{att.site_id_snapshot}</div>}
                        </div>
                      ) : (
                        <span style={{ color: 'var(--text-dark-muted)' }}>-</span>
                      )}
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
                    <td style={{ padding: '12px', fontSize: '0.78rem' }}>
                      <span className={`badge ${att.attendance_mode === 'Manual' ? 'badge-amber' : 'badge-cyan'}`}>
                        {att.attendance_mode === 'Automatic' || !att.attendance_mode ? 'FACE_RECOGNITION' : att.attendance_mode}
                      </span>
                      {att.marked_by && <div style={{ fontSize: '0.7rem', color: 'var(--text-dark-muted)', marginTop: '2px' }}>by {att.marked_by}</div>}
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
        sites={sites}
        defaultSiteId={siteFilter}
      />
    </div>
  );
}
