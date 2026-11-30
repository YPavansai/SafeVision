import React, { useState, useEffect } from 'react';
import {
  UserPlus,
  Search,
  Edit,
  Trash2,
  Activity,
  Clock,
  X,
  CheckCircle2,
  AlertCircle,
  Camera
} from 'lucide-react';
import api from '../services/api';

export default function WorkersPage() {
  const [workers, setWorkers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [enrollWorker, setEnrollWorker] = useState(null);
  const [enrollPhotos, setEnrollPhotos] = useState([]);
  const [enrollLoading, setEnrollLoading] = useState(false);
  const [editWorkerData, setEditWorkerData] = useState(null);
  const [selectedWorker, setSelectedWorker] = useState(null);
  const [timelineData, setTimelineData] = useState(null);
  const [actionMessage, setActionMessage] = useState(null);

  const [formData, setFormData] = useState({
    worker_id: '',
    employee_number: '',
    full_name: '',
    phone_number: '',
    role: 'Laborer',
    department: 'Civil',
    joining_date: new Date().toISOString().split('T')[0],
  });
  const [photoFiles, setPhotoFiles] = useState([]);

  useEffect(() => {
    fetchWorkers();
  }, []);

  const fetchWorkers = async () => {
    try {
      const res = await api.get('/workers/');
      setWorkers(Array.isArray(res.data) ? res.data : (res.data?.results || []));
    } catch (e) {
      console.error('Failed to fetch workers:', e);
    } finally {
      setLoading(false);
    }
  };

  const showNotification = (text, type = 'success') => {
    setActionMessage({ text, type });
    setTimeout(() => setActionMessage(null), 5000);
  };

  const handleCreateWorker = async (e) => {
    e.preventDefault();
    const exists = workers.some((w) => w.worker_id.toLowerCase() === formData.worker_id.trim().toLowerCase());
    if (exists) {
      alert(`Worker ID '${formData.worker_id}' is already registered. Please use a unique ID.`);
      return;
    }

    if (formData.phone_number.replace(/\D/g, '').length < 7) {
      alert('Please enter a valid phone number with at least 7 digits.');
      return;
    }

    try {
      const payload = {
        worker_id: formData.worker_id.trim(),
        employee_number: (formData.employee_number || `EMP-${formData.worker_id}`).trim(),
        full_name: formData.full_name.trim(),
        phone_number: formData.phone_number.trim(),
        role: formData.role,
        department: formData.department,
        joining_date: formData.joining_date,
      };

      const res = await api.post('/workers/', payload);

      let faceMsg = '';
      if (photoFiles.length > 0) {
        const facePayload = new FormData();
        photoFiles.forEach((f) => facePayload.append('photos', f));
        try {
          const faceRes = await api.post(`/workers/${res.data.id}/register_face/`, facePayload);
          faceMsg = ` ${faceRes.data.message || 'Biometric template enrolled.'}`;
        } catch (faceErr) {
          faceMsg = ` Worker saved, but face enrollment failed: ${faceErr.response?.data?.error || 'no clear face detected'}.`;
        }
      }

      setShowAddModal(false);
      fetchWorkers();
      setFormData({
        worker_id: '',
        employee_number: '',
        full_name: '',
        phone_number: '',
        role: 'Laborer',
        department: 'Civil',
        joining_date: new Date().toISOString().split('T')[0],
      });
      setPhotoFiles([]);
      showNotification(`Worker ${res.data.full_name} created.${faceMsg}`, 'success');
    } catch (err) {
      const msg = err.response?.data ? JSON.stringify(err.response.data) : err.message;
      alert('Error saving worker: ' + msg);
    }
  };

  const handleMultiFaceEnroll = async (e) => {
    e.preventDefault();
    if (!enrollWorker || enrollPhotos.length === 0) return;
    setEnrollLoading(true);
    try {
      const fd = new FormData();
      enrollPhotos.forEach((f) => fd.append('photos', f));
      const res = await api.post(`/workers/${enrollWorker.id}/register_face/`, fd);
      setEnrollWorker(null);
      setEnrollPhotos([]);
      fetchWorkers();
      showNotification(res.data.message, 'success');
    } catch (err) {
      alert(err.response?.data?.error || 'Face enrollment failed.');
    } finally {
      setEnrollLoading(false);
    }
  };

  const handleOpenEdit = (worker) => {
    setEditWorkerData({
      id: worker.id,
      worker_id: worker.worker_id,
      employee_number: worker.employee_number || '',
      full_name: worker.full_name,
      phone_number: worker.phone_number,
      role: worker.role,
      department: worker.department,
      safety_score: worker.safety_score,
      is_active: worker.is_active,
    });
    setShowEditModal(true);
  };

  const handleUpdateWorker = async (e) => {
    e.preventDefault();
    if (!editWorkerData) return;

    try {
      await api.patch(`/workers/${editWorkerData.id}/`, {
        full_name: editWorkerData.full_name,
        employee_number: editWorkerData.employee_number,
        phone_number: editWorkerData.phone_number,
        role: editWorkerData.role,
        department: editWorkerData.department,
        safety_score: Number(editWorkerData.safety_score),
        is_active: Boolean(editWorkerData.is_active),
      });
      setShowEditModal(false);
      fetchWorkers();
      showNotification(`Worker ${editWorkerData.full_name} updated successfully.`, 'success');
    } catch (err) {
      alert('Failed to update worker: ' + (err.response?.data?.error || err.message));
    }
  };

  const handleDeleteWorker = async (id) => {
    if (window.confirm('Are you sure you want to remove this worker record?')) {
      try {
        await api.delete(`/workers/${id}/`);
        fetchWorkers();
        showNotification('Worker record removed.', 'info');
      } catch (e) {
        alert('Failed to delete worker');
      }
    }
  };

  const handleViewTimeline = async (worker) => {
    setSelectedWorker(worker);
    try {
      const res = await api.get(`/workers/${worker.id}/timeline/`);
      setTimelineData(res.data);
    } catch (e) {
      console.error('Timeline fetch error:', e);
    }
  };

  const filteredWorkers = workers.filter((w) =>
    w.full_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    w.worker_id.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (w.employee_number || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    w.department.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div className="sv-page-header">
        <div>
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>Worker Safety & Biometric Registry</h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Manage Worker IDs, employee numbers, multi-angle face enrollment, and worker safety compliance status.
          </p>
        </div>

        <button onClick={() => setShowAddModal(true)} className="btn-primary">
          <UserPlus size={18} /> Register New Worker
        </button>
      </div>

      {actionMessage && (
        <div style={{
          padding: '12px 16px',
          borderRadius: '12px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          background: actionMessage.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(6, 182, 212, 0.15)',
          border: actionMessage.type === 'success' ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(6, 182, 212, 0.3)',
          color: actionMessage.type === 'success' ? 'var(--emerald-primary)' : 'var(--cyan-primary)',
          fontSize: '0.85rem',
          fontWeight: 600
        }}>
          {actionMessage.type === 'success' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
          <span>{actionMessage.text}</span>
        </div>
      )}

      <div className="glass-panel" style={{ padding: '1rem', borderRadius: '16px' }}>
        <div style={{ position: 'relative' }}>
          <Search size={18} style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dark-muted)' }} />
          <input
            type="text"
            placeholder="Search by Name, Worker ID, Employee No, or Department..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="input-field"
            style={{ paddingLeft: '42px' }}
          />
        </div>
      </div>

      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        {loading ? (
          <div style={{ padding: '3rem', textAlign: 'center' }}><Activity className="animate-spin" size={32} color="var(--cyan-primary)" /></div>
        ) : (
          <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                <th style={{ padding: '12px' }}>Worker ID</th>
                <th style={{ padding: '12px' }}>Full Name</th>
                <th style={{ padding: '12px' }}>Department</th>
                <th style={{ padding: '12px' }}>Biometrics</th>
                <th style={{ padding: '12px' }}>Safety Score</th>
                <th style={{ padding: '12px' }}>Status</th>
                <th style={{ padding: '12px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredWorkers.map((w) => (
                <tr key={w.id} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                  <td style={{ padding: '12px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--cyan-primary)' }}>
                    {w.worker_id}
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-dark-muted)' }}>{w.employee_number || '-'}</div>
                  </td>
                  <td style={{ padding: '12px', fontWeight: 600 }}>
                    {w.full_name}
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-dark-secondary)' }}>{w.role}</div>
                  </td>
                  <td style={{ padding: '12px', color: 'var(--text-dark-secondary)' }}>{w.department}</td>
                  <td style={{ padding: '12px' }}>
                    <span className={`badge ${w.face_enrolled ? 'badge-emerald' : 'badge-amber'}`}>
                      {w.face_enrolled ? `Enrolled (${w.enrolled_faces_count || 1})` : 'Not Enrolled'}
                    </span>
                  </td>
                  <td style={{ padding: '12px' }}>
                    <span className={`badge ${w.safety_score >= 90 ? 'badge-emerald' : w.safety_score >= 75 ? 'badge-amber' : 'badge-rose'}`}>
                      {w.safety_score}/100
                    </span>
                  </td>
                  <td style={{ padding: '12px' }}>
                    <span className={`badge ${w.is_active ? 'badge-cyan' : 'badge-rose'}`}>{w.is_active ? 'Active' : 'Inactive'}</span>
                  </td>
                  <td style={{ padding: '12px', textAlign: 'right' }}>
                    <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                      <button onClick={() => setEnrollWorker(w)} className="btn-secondary" title="Enroll Multi-Angle Face Photos" style={{ padding: '6px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                        <Camera size={14} /> Enroll
                      </button>
                      <button onClick={() => handleOpenEdit(w)} className="btn-secondary" title="Edit Worker" style={{ padding: '6px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                        <Edit size={14} />
                      </button>
                      <button onClick={() => handleViewTimeline(w)} className="btn-secondary" style={{ padding: '6px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                        <Clock size={14} />
                      </button>
                      <button onClick={() => handleDeleteWorker(w.id)} style={{ background: 'none', border: 'none', color: 'var(--rose-primary)', cursor: 'pointer', padding: '6px' }} aria-label="Delete worker">
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Add Worker Modal */}
      {showAddModal && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card">
            <button onClick={() => setShowAddModal(false)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '1.25rem' }}>Register Worker & Face Profile</h2>

            <form onSubmit={handleCreateWorker} style={{ display: 'flex', flexDirection: 'column', gap: '0.95rem' }}>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Worker ID (e.g. WRK-009)</label>
                  <input type="text" value={formData.worker_id} onChange={(e) => setFormData({ ...formData, worker_id: e.target.value })} className="input-field" required />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Employee Number</label>
                  <input type="text" placeholder="EMP-1009" value={formData.employee_number} onChange={(e) => setFormData({ ...formData, employee_number: e.target.value })} className="input-field" />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Full Name</label>
                <input type="text" value={formData.full_name} onChange={(e) => setFormData({ ...formData, full_name: e.target.value })} className="input-field" required />
              </div>

              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Phone Number</label>
                  <input type="text" value={formData.phone_number} onChange={(e) => setFormData({ ...formData, phone_number: e.target.value })} className="input-field" required />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Role</label>
                  <select value={formData.role} onChange={(e) => setFormData({ ...formData, role: e.target.value })} className="input-field">
                    <option value="Laborer">Laborer</option>
                    <option value="Supervisor">Supervisor</option>
                    <option value="Engineer">Engineer</option>
                    <option value="Electrician">Electrician</option>
                    <option value="Operator">Operator</option>
                  </select>
                </div>
              </div>

              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Department</label>
                  <select value={formData.department} onChange={(e) => setFormData({ ...formData, department: e.target.value })} className="input-field">
                    <option value="Civil">Civil</option>
                    <option value="Electrical">Electrical</option>
                    <option value="Mechanical">Mechanical</option>
                    <option value="Safety">Safety</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Joining Date</label>
                  <input type="date" value={formData.joining_date} onChange={(e) => setFormData({ ...formData, joining_date: e.target.value })} className="input-field" required />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Facial Enrollment Images (1 or Multiple Angles — embeddings stored securely)</label>
                <input type="file" multiple accept="image/*" onChange={(e) => setPhotoFiles(Array.from(e.target.files || []))} className="input-field" style={{ padding: '6px' }} />
              </div>

              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button type="button" onClick={() => setShowAddModal(false)} className="btn-secondary" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ flex: 1 }}>Save & Enroll</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Multi-Image Biometric Enrollment Modal */}
      {enrollWorker && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '460px' }}>
            <button onClick={() => setEnrollWorker(null)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '0.5rem' }}>Enroll Biometric Faces</h2>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-dark-secondary)', marginBottom: '1rem' }}>
              Worker: <strong>{enrollWorker.full_name}</strong> ({enrollWorker.worker_id}). Upload multiple clear facial angles; raw photos are discarded after embedding normalization.
            </p>
            <form onSubmit={handleMultiFaceEnroll} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <input type="file" multiple accept="image/*" onChange={(e) => setEnrollPhotos(Array.from(e.target.files || []))} className="input-field" required />
              <div style={{ display: 'flex', gap: '0.75rem' }}>
                <button type="button" onClick={() => setEnrollWorker(null)} className="btn-secondary" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ flex: 1 }} disabled={enrollLoading}>
                  {enrollLoading ? 'Extracting Embeddings...' : 'Enroll Faces'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Worker Modal */}
      {showEditModal && editWorkerData && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card">
            <button onClick={() => setShowEditModal(false)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '1.25rem' }}>Edit Worker Profile ({editWorkerData.worker_id})</h2>

            <form onSubmit={handleUpdateWorker} style={{ display: 'flex', flexDirection: 'column', gap: '0.95rem' }}>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Full Name</label>
                  <input type="text" value={editWorkerData.full_name} onChange={(e) => setEditWorkerData({ ...editWorkerData, full_name: e.target.value })} className="input-field" required />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Employee Number</label>
                  <input type="text" value={editWorkerData.employee_number} onChange={(e) => setEditWorkerData({ ...editWorkerData, employee_number: e.target.value })} className="input-field" />
                </div>
              </div>

              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Phone Number</label>
                  <input type="text" value={editWorkerData.phone_number} onChange={(e) => setEditWorkerData({ ...editWorkerData, phone_number: e.target.value })} className="input-field" required />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Role</label>
                  <select value={editWorkerData.role} onChange={(e) => setEditWorkerData({ ...editWorkerData, role: e.target.value })} className="input-field">
                    <option value="Laborer">Laborer</option>
                    <option value="Supervisor">Supervisor</option>
                    <option value="Engineer">Engineer</option>
                    <option value="Electrician">Electrician</option>
                    <option value="Operator">Operator</option>
                  </select>
                </div>
              </div>

              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Department</label>
                  <select value={editWorkerData.department} onChange={(e) => setEditWorkerData({ ...editWorkerData, department: e.target.value })} className="input-field">
                    <option value="Civil">Civil</option>
                    <option value="Electrical">Electrical</option>
                    <option value="Mechanical">Mechanical</option>
                    <option value="Safety">Safety</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Safety Score (0-100)</label>
                  <input type="number" min="0" max="100" value={editWorkerData.safety_score} onChange={(e) => setEditWorkerData({ ...editWorkerData, safety_score: e.target.value })} className="input-field" />
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '0.25rem' }}>
                <input type="checkbox" id="is_active" checked={editWorkerData.is_active} onChange={(e) => setEditWorkerData({ ...editWorkerData, is_active: e.target.checked })} style={{ width: '18px', height: '18px' }} />
                <label htmlFor="is_active" style={{ fontSize: '0.85rem', fontWeight: 600 }}>Active Worker Status (uncheck to deactivate)</label>
              </div>

              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button type="button" onClick={() => setShowEditModal(false)} className="btn-secondary" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ flex: 1 }}>Update Worker</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Worker Timeline Detail Modal */}
      {selectedWorker && timelineData && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card">
            <button onClick={() => setSelectedWorker(null)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '1.25rem' }}>
              <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'linear-gradient(135deg, #06b6d4 0%, #3b82f6 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '1.2rem', color: '#ffffff' }}>
                {selectedWorker.full_name[0]}
              </div>
              <div>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 800 }}>{selectedWorker.full_name}</h2>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-dark-secondary)' }}>
                  ID: {selectedWorker.worker_id} | {selectedWorker.employee_number || '-'} | {selectedWorker.role}
                </p>
              </div>
            </div>

            <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.85rem' }}>Shift & Compliance Timeline</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {timelineData.timeline_events.length === 0 ? (
                <p style={{ color: 'var(--text-dark-muted)', fontSize: '0.85rem' }}>No shift activity or violations recorded for this worker.</p>
              ) : (
                timelineData.timeline_events.map((ev, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px 12px', borderRadius: '10px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-dark)' }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--cyan-primary)', fontWeight: 600 }}>{ev.time}</span>
                    <span style={{ fontSize: '0.86rem', fontWeight: 600, flex: 1 }}>{ev.title}</span>
                    <span className="badge badge-amber">{ev.date}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
