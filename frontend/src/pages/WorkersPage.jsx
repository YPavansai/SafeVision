import React, { useState, useEffect, useRef } from 'react';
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
  Camera,
  Building2,
  ArrowRightLeft,
  ShieldAlert,
  Calendar
} from 'lucide-react';
import api, { resolveMediaUrl } from '../services/api';

export default function WorkersPage() {
  const [workers, setWorkers] = useState([]);
  const [sites, setSites] = useState([]);
  const [siteFilter, setSiteFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [enrollWorker, setEnrollWorker] = useState(null);
  const [enrollPhotos, setEnrollPhotos] = useState([]);
  const [enrollCaptures, setEnrollCaptures] = useState([]); // Array of { b64, label }
  const [enrollError, setEnrollError] = useState('');
  const [enrollCamActive, setEnrollCamActive] = useState(false);
  const [enrollCamReady, setEnrollCamReady] = useState(false);
  const [enrollLoading, setEnrollLoading] = useState(false);
  const enrollVideoRef = useRef(null);
  const enrollCanvasRef = useRef(null);
  const [editWorkerData, setEditWorkerData] = useState(null);
  const [selectedWorker, setSelectedWorker] = useState(null);
  const [timelineData, setTimelineData] = useState(null);
  const [workerHistoryData, setWorkerHistoryData] = useState(null);
  const [detailTab, setDetailTab] = useState('timeline');
  const [assignModalWorker, setAssignModalWorker] = useState(null);
  const [assignForm, setAssignForm] = useState({
    construction_site: '',
    assigned_role: 'Laborer',
    start_date: new Date().toISOString().split('T')[0],
    notes: '',
  });
  const [assignSubmitting, setAssignSubmitting] = useState(false);
  const [actionMessage, setActionMessage] = useState(null);

  const [formData, setFormData] = useState({
    worker_id: '',
    employee_number: '',
    full_name: '',
    phone_number: '',
    role: 'Laborer',
    department: 'Civil',
    joining_date: new Date().toISOString().split('T')[0],
    initial_site_id: '',
  });
  const [photoFiles, setPhotoFiles] = useState([]);
  const [addCaptures, setAddCaptures] = useState([]);
  const [addCamActive, setAddCamActive] = useState(false);
  const [addCamReady, setAddCamReady] = useState(false);
  const [addCamError, setAddCamError] = useState('');
  const addVideoRef = useRef(null);
  const addCanvasRef = useRef(null);

  useEffect(() => {
    fetchSites();
  }, []);

  useEffect(() => {
    fetchWorkers();
  }, [siteFilter]);

  const fetchSites = async () => {
    try {
      const res = await api.get('/sites/');
      const list = Array.isArray(res.data) ? res.data : (res.data?.results || []);
      setSites(list);
    } catch (e) {
      console.error('Failed to fetch sites:', e);
    }
  };

  const fetchWorkers = async () => {
    setLoading(true);
    try {
      const params = siteFilter ? { site_id: siteFilter } : {};
      const res = await api.get('/workers/', { params });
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

  const readFilesAsBase64 = (files) =>
    Promise.all(
      files.map(
        (file) =>
          new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve({ b64: reader.result, label: file.name || 'Upload' });
            reader.onerror = reject;
            reader.readAsDataURL(file);
          })
      )
    );

  const stopModalCamera = (videoRef, setActive, setReady) => {
    if (videoRef.current && videoRef.current.srcObject) {
      videoRef.current.srcObject.getTracks().forEach((t) => t.stop());
      videoRef.current.srcObject = null;
    }
    setActive(false);
    setReady(false);
  };

  const startModalCamera = async (videoRef, setActive, setReady, setError) => {
    setError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('[CAMERA_UNAVAILABLE] Browser does not expose webcam access in this context.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      setActive(true);
      setTimeout(() => {
        const vid = videoRef.current;
        if (!vid) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        vid.srcObject = stream;
        const markReady = () => {
          if (vid.videoWidth > 0 && vid.videoHeight > 0) setReady(true);
        };
        vid.onloadedmetadata = async () => {
          try { await vid.play(); } catch {}
          markReady();
        };
        vid.onloadeddata = markReady;
        vid.oncanplay = markReady;
      }, 50);
    } catch (err) {
      const code = (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError')
        ? 'CAMERA_PERMISSION_DENIED'
        : 'CAMERA_UNAVAILABLE';
      setError(`[${code}] ${err?.message || 'Unable to access webcam.'}`);
    }
  };

  const captureModalFrame = (videoRef, canvasRef, ready, setError, setCaptures, prefix = 'Webcam') => {
    const vid = videoRef.current;
    if (!vid || !ready || vid.videoWidth <= 0) {
      setError('[FRAME_NOT_AVAILABLE] Webcam stream not ready for frame capture.');
      return;
    }
    const canvas = canvasRef.current || document.createElement('canvas');
    canvas.width = vid.videoWidth;
    canvas.height = vid.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
    const b64 = canvas.toDataURL('image/jpeg', 0.92);
    if (!b64 || b64.length < 500) {
      setError('[FRAME_NOT_AVAILABLE] Captured frame was empty.');
      return;
    }
    setError('');
    setCaptures((prev) => [...prev, { b64, label: `${prefix}-${prev.length + 1}` }]);
  };

  const closeAddModal = () => {
    stopModalCamera(addVideoRef, setAddCamActive, setAddCamReady);
    setShowAddModal(false);
    setAddCaptures([]);
    setAddCamError('');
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
      let res;
      if (photoFiles.length > 0) {
        const workerFd = new FormData();
        workerFd.append('worker_id', formData.worker_id.trim());
        workerFd.append('employee_number', (formData.employee_number || `EMP-${formData.worker_id}`).trim());
        workerFd.append('full_name', formData.full_name.trim());
        workerFd.append('phone_number', formData.phone_number.trim());
        workerFd.append('role', formData.role);
        workerFd.append('department', formData.department);
        workerFd.append('joining_date', formData.joining_date);
        workerFd.append('is_active', 'true');
        workerFd.append('photo', photoFiles[0]);
        res = await api.post('/workers/', workerFd);
      } else {
        const payload = {
          worker_id: formData.worker_id.trim(),
          employee_number: (formData.employee_number || `EMP-${formData.worker_id}`).trim(),
          full_name: formData.full_name.trim(),
          phone_number: formData.phone_number.trim(),
          role: formData.role,
          department: formData.department,
          joining_date: formData.joining_date,
        };
        res = await api.post('/workers/', payload);
      }

      let faceMsg = '';
      let faceFailed = false;
      if (photoFiles.length > 0 || addCaptures.length > 0) {
        try {
          let faceRes;
          if (photoFiles.length > 0 && addCaptures.length === 0) {
            const facePayload = new FormData();
            photoFiles.forEach((f) => facePayload.append('photos', f));
            faceRes = await api.post(`/workers/${res.data.id}/register_face/`, facePayload);
          } else {
            const fileB64 = await readFilesAsBase64(photoFiles);
            const allSamples = [...addCaptures, ...fileB64];
            faceRes = await api.post(`/workers/${res.data.id}/register_face/`, {
              photos_base64: allSamples.map((s) => s.b64),
              angle_labels: allSamples.map((s) => s.label),
            });
          }
          const pl = faceRes.data?.pipeline_log;
          faceMsg = pl
            ? ` Biometric OK: ${pl.embedding_dimensions}-d ArcFace ${pl.embedding_storage_status}.`
            : ` ${faceRes.data.message || 'Biometric template enrolled.'}`;
        } catch (faceErr) {
          faceFailed = true;
          const errCode = faceErr.response?.data?.error_code ? `[${faceErr.response.data.error_code}] ` : '';
          faceMsg = ` Worker saved, but face enrollment failed: ${errCode}${faceErr.response?.data?.error || 'Check photo quality and click Re-Enroll.'}`;
        }
      } else {
        faceFailed = true;
        faceMsg = ' Warning: No face image captured — click Enroll before using Live Monitoring recognition.';
      }

      let assignMsg = '';
      if (formData.initial_site_id) {
        try {
          await api.post('/assignments/assign/', {
            worker_id: res.data.worker_id,
            construction_site: Number(formData.initial_site_id),
            assigned_role: formData.role || 'Laborer',
            start_date: formData.joining_date,
          });
          assignMsg = ' Assigned to construction site.';
        } catch (assignErr) {
          assignMsg = ` Site assignment note: ${assignErr.response?.data?.error || 'Check site assignment.'}`;
        }
      }

      closeAddModal();
      fetchWorkers();
      setFormData({
        worker_id: '',
        employee_number: '',
        full_name: '',
        phone_number: '',
        role: 'Laborer',
        department: 'Civil',
        joining_date: new Date().toISOString().split('T')[0],
        initial_site_id: '',
      });
      setPhotoFiles([]);
      showNotification(`Worker ${res.data.full_name} (${res.data.worker_id}) registered.${faceMsg}${assignMsg}`, faceFailed ? 'warning' : 'success');
    } catch (err) {
      const msg = err.response?.data ? JSON.stringify(err.response.data) : err.message;
      alert('Error saving worker: ' + msg);
    }
  };

  const stopEnrollCamera = () => stopModalCamera(enrollVideoRef, setEnrollCamActive, setEnrollCamReady);
  const startEnrollCamera = () => startModalCamera(enrollVideoRef, setEnrollCamActive, setEnrollCamReady, setEnrollError);
  const captureEnrollFrame = () => captureModalFrame(enrollVideoRef, enrollCanvasRef, enrollCamReady, setEnrollError, setEnrollCaptures, 'Webcam');

  const closeEnrollModal = () => {
    stopEnrollCamera();
    setEnrollWorker(null);
    setEnrollPhotos([]);
    setEnrollCaptures([]);
    setEnrollError('');
  };

  const handleMultiFaceEnroll = async (e) => {
    e.preventDefault();
    if (!enrollWorker || (enrollPhotos.length === 0 && enrollCaptures.length === 0)) {
      setEnrollError('Please upload at least one face photo or capture a live webcam frame.');
      return;
    }
    setEnrollLoading(true);
    setEnrollError('');
    try {
      let res;
      if (enrollPhotos.length > 0 && enrollCaptures.length === 0) {
        const fd = new FormData();
        enrollPhotos.forEach((f) => fd.append('photos', f));
        res = await api.post(`/workers/${enrollWorker.id}/register_face/`, fd);
      } else {
        const fileBase64 = await readFilesAsBase64(enrollPhotos);
        const allSamples = [...enrollCaptures, ...fileBase64];
        res = await api.post(`/workers/${enrollWorker.id}/register_face/`, {
          photos_base64: allSamples.map((s) => s.b64),
          angle_labels: allSamples.map((s) => s.label),
        });
      }
      const pl = res.data?.pipeline_log;
      closeEnrollModal();
      fetchWorkers();
      showNotification(
        pl
          ? `${res.data.message} (${pl.embedding_dimensions}-d, ${pl.embedding_storage_status})`
          : res.data.message,
        'success'
      );
    } catch (err) {
      const errCode = err.response?.data?.error_code ? `[${err.response.data.error_code}] ` : '';
      setEnrollError(`${errCode}${err.response?.data?.error || 'Face enrollment failed.'}`);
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

  const handleToggleActive = async (worker) => {
    try {
      const res = await api.post(`/workers/${worker.id}/toggle_active/`);
      fetchWorkers();
      showNotification(res.data?.message || `Updated ${worker.full_name} status.`, 'success');
    } catch (e) {
      alert('Failed to toggle worker active status.');
    }
  };

  const handleViewTimeline = async (worker) => {
    setSelectedWorker(worker);
    setDetailTab('timeline');
    setTimelineData(null);
    setWorkerHistoryData(null);
    try {
      const [tlRes, histRes] = await Promise.allSettled([
        api.get(`/workers/${worker.id}/timeline/`),
        api.get('/assignments/worker-history/', { params: { worker_id: worker.worker_id } }),
      ]);
      if (tlRes.status === 'fulfilled') setTimelineData(tlRes.value.data);
      if (histRes.status === 'fulfilled') setWorkerHistoryData(histRes.value.data);
    } catch (e) {
      console.error('Timeline fetch error:', e);
    }
  };

  const openAssignModal = (worker) => {
    const activeSites = sites.filter((s) => s.status !== 'Inactive');
    const currentSitePk = worker.current_site_assignment?.construction_site || '';
    const defaultTarget = currentSitePk
      ? (activeSites.find((s) => String(s.id) !== String(currentSitePk))?.id || '')
      : (activeSites[0]?.id || '');
    setAssignModalWorker(worker);
    setAssignForm({
      construction_site: String(defaultTarget || ''),
      assigned_role: worker.current_site_assignment?.assigned_role || worker.role || 'Laborer',
      start_date: new Date().toISOString().split('T')[0],
      notes: '',
    });
  };

  const handleAssignOrTransfer = async (e) => {
    e.preventDefault();
    if (!assignModalWorker || !assignForm.construction_site) {
      alert('Please choose a target construction site.');
      return;
    }
    setAssignSubmitting(true);
    const hasCurrent = Boolean(assignModalWorker.current_site_assignment);
    const endpoint = hasCurrent ? '/assignments/transfer/' : '/assignments/assign/';
    try {
      const res = await api.post(endpoint, {
        worker_id: assignModalWorker.worker_id,
        construction_site: Number(assignForm.construction_site),
        assigned_role: assignForm.assigned_role,
        start_date: assignForm.start_date,
        notes: assignForm.notes,
      });
      setAssignModalWorker(null);
      fetchWorkers();
      showNotification(
        res.data?.message || (hasCurrent ? 'Worker transferred to new site.' : 'Worker assigned to site.'),
        'success'
      );
    } catch (err) {
      alert(err.response?.data?.error || 'Site assignment failed.');
    } finally {
      setAssignSubmitting(false);
    }
  };

  const filteredWorkers = workers.filter((w) =>
    w.full_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    w.worker_id.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (w.employee_number || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    w.department.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const missingBioWorkers = workers.filter(
    (w) => w.biometric_health === 'missing' || w.biometric_health === 'invalid_dimension' || !w.face_enrolled
  );
  const inactiveBioWorkers = workers.filter(
    (w) => w.biometric_health === 'inactive' || (!w.is_active && w.face_enrolled)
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

      {!loading && (missingBioWorkers.length > 0 || inactiveBioWorkers.length > 0) && (
        <div style={{
          padding: '12px 16px',
          borderRadius: '14px',
          background: 'rgba(245, 158, 11, 0.10)',
          border: '1px solid rgba(245, 158, 11, 0.35)',
          fontSize: '0.83rem',
          color: 'var(--amber-primary)',
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
        }}>
          <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={17} /> Biometric Pipeline Readiness Notice
          </div>
          {missingBioWorkers.length > 0 && (
            <div style={{ color: 'var(--text-dark-secondary)' }}>
              <strong>{missingBioWorkers.length}</strong> registered worker(s) lack a valid 512-d ArcFace embedding (<code>{missingBioWorkers.slice(0, 6).map((w) => w.worker_id).join(', ')}{missingBioWorkers.length > 6 ? '...' : ''}</code>). Click <strong>Enroll</strong> to capture their face so Live Monitoring can identify them.
            </div>
          )}
          {inactiveBioWorkers.length > 0 && (
            <div style={{ color: 'var(--text-dark-secondary)' }}>
              <strong>{inactiveBioWorkers.length}</strong> face-enrolled worker(s) are currently <strong>Inactive</strong> (<code>{inactiveBioWorkers.map((w) => w.worker_id).join(', ')}</code>). Click their <strong>Inactive</strong> status badge to re-enable Live Monitoring matching.
            </div>
          )}
        </div>
      )}

      {actionMessage && (
        <div style={{
          padding: '12px 16px',
          borderRadius: '12px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          background: actionMessage.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : actionMessage.type === 'warning' ? 'rgba(245, 158, 11, 0.15)' : 'rgba(6, 182, 212, 0.15)',
          border: actionMessage.type === 'success' ? '1px solid rgba(16, 185, 129, 0.3)' : actionMessage.type === 'warning' ? '1px solid rgba(245, 158, 11, 0.35)' : '1px solid rgba(6, 182, 212, 0.3)',
          color: actionMessage.type === 'success' ? 'var(--emerald-primary)' : actionMessage.type === 'warning' ? 'var(--amber-primary)' : 'var(--cyan-primary)',
          fontSize: '0.85rem',
          fontWeight: 600
        }}>
          {actionMessage.type === 'success' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
          <span>{actionMessage.text}</span>
        </div>
      )}

      <div className="glass-panel" style={{ padding: '1rem', borderRadius: '16px', display: 'flex', gap: '0.85rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 280px' }}>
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
        <div style={{ minWidth: '220px' }}>
          <select
            aria-label="Filter workers by site"
            value={siteFilter}
            onChange={(e) => setSiteFilter(e.target.value)}
            className="input-field"
          >
            <option value="">All Construction Sites</option>
            {sites.map((s) => (
              <option key={s.id} value={s.site_id}>
                {s.site_name} ({s.site_id})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
        {loading ? (
          <div style={{ padding: '3rem', textAlign: 'center' }}><Activity className="animate-spin" size={32} color="var(--cyan-primary)" /></div>
        ) : (
          <table style={{ width: '100%', minWidth: '880px', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                <th style={{ padding: '12px' }}>Worker ID</th>
                <th style={{ padding: '12px' }}>Full Name</th>
                <th style={{ padding: '12px' }}>Department</th>
                <th style={{ padding: '12px' }}>Assigned Site</th>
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      {w.photo ? (
                        <img
                          src={resolveMediaUrl(w.photo)}
                          alt={w.full_name}
                          style={{ width: '34px', height: '34px', borderRadius: '50%', objectFit: 'cover', border: '1px solid var(--border-dark)' }}
                        />
                      ) : (
                        <div style={{ width: '34px', height: '34px', borderRadius: '50%', background: 'rgba(6, 182, 212, 0.16)', color: 'var(--cyan-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '0.82rem' }}>
                          {w.full_name?.[0] || 'W'}
                        </div>
                      )}
                      <div>
                        {w.full_name}
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-dark-secondary)' }}>{w.role} • Joined {w.joining_date || '-'}</div>
                      </div>
                    </div>
                  </td>
                  <td style={{ padding: '12px', color: 'var(--text-dark-secondary)' }}>{w.department}</td>
                  <td style={{ padding: '12px' }}>
                    {w.current_site_assignment ? (
                      <div>
                        <span className="badge badge-cyan" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <Building2 size={12} /> {w.current_site_assignment.site_name}
                        </span>
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-dark-muted)', marginTop: '2px' }}>
                          {w.current_site_assignment.site_id} • {w.current_site_assignment.assigned_role}
                        </div>
                      </div>
                    ) : (
                      <span className="badge badge-amber">Unassigned</span>
                    )}
                  </td>
                  <td style={{ padding: '12px' }}>
                    <span className={`badge ${w.biometric_health === 'invalid_dimension' ? 'badge-rose' : w.face_enrolled ? 'badge-emerald' : 'badge-amber'}`}>
                      {w.biometric_health === 'invalid_dimension'
                        ? 'Invalid Embedding'
                        : w.face_enrolled
                          ? `Enrolled (${w.enrolled_faces_count || 1} • 512-d)`
                          : 'Missing Embedding'}
                    </span>
                  </td>
                  <td style={{ padding: '12px' }}>
                    <span className={`badge ${w.safety_score >= 90 ? 'badge-emerald' : w.safety_score >= 75 ? 'badge-amber' : 'badge-rose'}`}>
                      {w.safety_score}/100
                    </span>
                  </td>
                  <td style={{ padding: '12px' }}>
                    <button
                      type="button"
                      onClick={() => handleToggleActive(w)}
                      title="Click to toggle Active/Inactive (only Active face-enrolled workers match in Live Monitoring)"
                      className={`badge ${w.is_active ? 'badge-cyan' : 'badge-rose'}`}
                      style={{ cursor: 'pointer', border: 'none' }}
                    >
                      {w.is_active ? 'Active' : 'Inactive'}
                    </button>
                    {!w.is_active && w.face_enrolled && (
                      <div style={{ fontSize: '0.68rem', color: 'var(--amber-primary)', marginTop: '3px' }}>
                        Excluded from Live ID (click to activate)
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '12px', textAlign: 'right' }}>
                    <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                      <button onClick={() => openAssignModal(w)} className="btn-secondary" title={w.current_site_assignment ? 'Transfer Site' : 'Assign Site'} style={{ padding: '6px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                        <ArrowRightLeft size={14} /> {w.current_site_assignment ? 'Transfer' : 'Assign'}
                      </button>
                      <button onClick={() => setEnrollWorker(w)} className="btn-secondary" title="Enroll or Re-Enroll Multi-Angle Face Photos" style={{ padding: '6px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                        <Camera size={14} /> {w.face_enrolled && w.biometric_health !== 'invalid_dimension' ? 'Enroll' : 'Re-Enroll'}
                      </button>
                      <button onClick={() => handleOpenEdit(w)} className="btn-secondary" title="Edit Worker" style={{ padding: '6px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
                        <Edit size={14} />
                      </button>
                      <button onClick={() => handleViewTimeline(w)} className="btn-secondary" title="Inspect Worker Details & History" style={{ padding: '6px 10px', minHeight: '34px', fontSize: '0.78rem' }}>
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
          <div className="glass-panel sv-modal-card" style={{ maxHeight: '90vh', overflowY: 'auto' }}>
            <button onClick={closeAddModal} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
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
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Initial Construction Site Assignment (Optional)</label>
                <select
                  value={formData.initial_site_id}
                  onChange={(e) => setFormData({ ...formData, initial_site_id: e.target.value })}
                  className="input-field"
                >
                  <option value="">-- Unassigned (Assign Later) --</option>
                  {sites.filter((s) => s.status !== 'Inactive').map((s) => (
                    <option key={s.id} value={s.id}>{s.site_name} ({s.site_id})</option>
                  ))}
                </select>
              </div>

              {/* Inline Live Webcam Face Capture during Registration */}
              <div style={{ padding: '0.75rem', borderRadius: '12px', background: 'rgba(15, 23, 42, 0.55)', border: '1px solid var(--border-dark)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: addCamActive ? '0.6rem' : 0 }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--cyan-primary)' }}>
                    Webcam Face Capture ({addCaptures.length} captured)
                  </span>
                  {!addCamActive ? (
                    <button type="button" onClick={() => startModalCamera(addVideoRef, setAddCamActive, setAddCamReady, setAddCamError)} className="btn-secondary" style={{ fontSize: '0.75rem', padding: '4px 10px', minHeight: '28px' }}>
                      <Camera size={13} /> Open Webcam
                    </button>
                  ) : (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button type="button" onClick={() => captureModalFrame(addVideoRef, addCanvasRef, addCamReady, setAddCamError, setAddCaptures, 'RegisterCam')} disabled={!addCamReady} className="btn-primary" style={{ fontSize: '0.75rem', padding: '4px 10px', minHeight: '28px' }}>
                        Capture Face
                      </button>
                      <button type="button" onClick={() => stopModalCamera(addVideoRef, setAddCamActive, setAddCamReady)} className="btn-secondary" style={{ fontSize: '0.75rem', padding: '4px 10px', minHeight: '28px' }}>
                        Stop
                      </button>
                    </div>
                  )}
                </div>
                {addCamActive && (
                  <div style={{ position: 'relative', width: '100%', height: '180px', borderRadius: '10px', overflow: 'hidden', background: '#050811' }}>
                    <video ref={addVideoRef} autoPlay playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <canvas ref={addCanvasRef} style={{ display: 'none' }} />
                  </div>
                )}
                {addCaptures.length > 0 && (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '0.55rem' }}>
                    {addCaptures.map((cap, idx) => (
                      <div key={idx} style={{ position: 'relative', width: '52px', height: '52px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--cyan-primary)' }}>
                        <img src={cap.b64} alt={cap.label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        <button
                          type="button"
                          onClick={() => setAddCaptures((prev) => prev.filter((_, i) => i !== idx))}
                          style={{ position: 'absolute', top: '2px', right: '2px', background: 'rgba(0,0,0,0.75)', border: 'none', color: '#fff', borderRadius: '50%', width: '15px', height: '15px', fontSize: '10px', cursor: 'pointer' }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {addCamError && (
                  <div style={{ marginTop: '6px', fontSize: '0.75rem', color: 'var(--rose-primary)' }}>{addCamError}</div>
                )}
              </div>

              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Or Upload Facial Images (1 or Multiple Angles — 512-d ArcFace embeddings stored securely)</label>
                <input type="file" multiple accept="image/*" onChange={(e) => setPhotoFiles(Array.from(e.target.files || []))} className="input-field" style={{ padding: '6px' }} />
              </div>

              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button type="button" onClick={closeAddModal} className="btn-secondary" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ flex: 1 }}>Save &amp; Enroll</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Multi-Image Biometric Enrollment Modal (Webcam Capture + File Upload) */}
      {enrollWorker && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '520px' }}>
            <button onClick={closeEnrollModal} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '0.4rem' }}>Enroll ArcFace Biometrics</h2>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-dark-secondary)', marginBottom: '0.9rem' }}>
              Worker: <strong>{enrollWorker.full_name}</strong> ({enrollWorker.worker_id}). Capture via live webcam or upload clear facial photos to generate a 512-d ArcFace template.
            </p>

            {/* Live Webcam Capture Controls */}
            <div style={{ marginBottom: '0.9rem', padding: '0.75rem', borderRadius: '12px', background: 'rgba(15, 23, 42, 0.55)', border: '1px solid var(--border-dark)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: enrollCamActive ? '0.6rem' : 0 }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--cyan-primary)' }}>Live Webcam Enrollment</span>
                {!enrollCamActive ? (
                  <button type="button" onClick={startEnrollCamera} className="btn-secondary" style={{ fontSize: '0.76rem', padding: '5px 10px', minHeight: '30px' }}>
                    <Camera size={14} /> Open Camera
                  </button>
                ) : (
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button type="button" onClick={captureEnrollFrame} disabled={!enrollCamReady} className="btn-primary" style={{ fontSize: '0.76rem', padding: '5px 10px', minHeight: '30px' }}>
                      Capture Frame
                    </button>
                    <button type="button" onClick={stopEnrollCamera} className="btn-secondary" style={{ fontSize: '0.76rem', padding: '5px 10px', minHeight: '30px' }}>
                      Stop
                    </button>
                  </div>
                )}
              </div>
              {enrollCamActive && (
                <div style={{ position: 'relative', width: '100%', height: '200px', borderRadius: '10px', overflow: 'hidden', background: '#050811' }}>
                  <video ref={enrollVideoRef} autoPlay playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  <canvas ref={enrollCanvasRef} style={{ display: 'none' }} />
                </div>
              )}
              {enrollCaptures.length > 0 && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '0.6rem' }}>
                  {enrollCaptures.map((cap, idx) => (
                    <div key={idx} style={{ position: 'relative', width: '58px', height: '58px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--cyan-primary)' }}>
                      <img src={cap.b64} alt={cap.label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      <button
                        type="button"
                        onClick={() => setEnrollCaptures((prev) => prev.filter((_, i) => i !== idx))}
                        style={{ position: 'absolute', top: '2px', right: '2px', background: 'rgba(0,0,0,0.75)', border: 'none', color: '#fff', borderRadius: '50%', width: '16px', height: '16px', fontSize: '10px', cursor: 'pointer' }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <form onSubmit={handleMultiFaceEnroll} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Or Upload Facial Photos (JPG / PNG)</label>
                <input type="file" multiple accept="image/*" onChange={(e) => setEnrollPhotos(Array.from(e.target.files || []))} className="input-field" style={{ marginTop: '4px' }} />
              </div>

              {enrollError && (
                <div style={{ padding: '0.65rem 0.85rem', borderRadius: '10px', background: 'rgba(244, 63, 94, 0.14)', border: '1px solid rgba(244, 63, 94, 0.35)', color: 'var(--rose-primary)', fontSize: '0.8rem', fontWeight: 600 }}>
                  {enrollError}
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.75rem' }}>
                <button type="button" onClick={closeEnrollModal} className="btn-secondary" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ flex: 1 }} disabled={enrollLoading}>
                  {enrollLoading ? 'Extracting ArcFace 512-d...' : `Enroll (${enrollCaptures.length + enrollPhotos.length})`}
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

      {/* Assign / Transfer Site Modal */}
      {assignModalWorker && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '500px' }}>
            <button onClick={() => setAssignModalWorker(null)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '0.35rem' }}>
              {assignModalWorker.current_site_assignment ? 'Transfer Worker to Another Site' : 'Assign Worker to Construction Site'}
            </h2>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-dark-secondary)', marginBottom: '1rem' }}>
              Worker: <strong>{assignModalWorker.full_name}</strong> ({assignModalWorker.worker_id})
              {assignModalWorker.current_site_assignment && (
                <span>
                  <br />Current Site: <strong>{assignModalWorker.current_site_assignment.site_name} ({assignModalWorker.current_site_assignment.site_id})</strong>
                </span>
              )}
            </p>
            <form onSubmit={handleAssignOrTransfer} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Target Construction Site</label>
                <select
                  value={assignForm.construction_site}
                  onChange={(e) => setAssignForm({ ...assignForm, construction_site: e.target.value })}
                  className="input-field"
                  required
                >
                  <option value="">-- Select Site --</option>
                  {sites.filter((s) => s.status !== 'Inactive').map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.site_name} ({s.site_id}) - {s.status}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Role on Site</label>
                  <input
                    type="text"
                    value={assignForm.assigned_role}
                    onChange={(e) => setAssignForm({ ...assignForm, assigned_role: e.target.value })}
                    className="input-field"
                    required
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Effective Date</label>
                  <input
                    type="date"
                    value={assignForm.start_date}
                    onChange={(e) => setAssignForm({ ...assignForm, start_date: e.target.value })}
                    className="input-field"
                    required
                  />
                </div>
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>Assignment / Transfer Notes</label>
                <input
                  type="text"
                  placeholder="Optional reason or zone note..."
                  value={assignForm.notes}
                  onChange={(e) => setAssignForm({ ...assignForm, notes: e.target.value })}
                  className="input-field"
                />
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-dark-muted)', padding: '8px 10px', borderRadius: '8px', background: 'rgba(6, 182, 212, 0.08)', border: '1px solid rgba(6, 182, 212, 0.2)' }}>
                Historical attendance and violations remain preserved under their original site after transfer.
              </div>
              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.25rem' }}>
                <button type="button" onClick={() => setAssignModalWorker(null)} className="btn-secondary" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" disabled={assignSubmitting} className="btn-primary" style={{ flex: 1 }}>
                  {assignSubmitting ? 'Saving...' : assignModalWorker.current_site_assignment ? 'Confirm Transfer' : 'Assign Site'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Enhanced Worker Inspection Modal (Timeline, Site Assignments, Violations, Attendance) */}
      {selectedWorker && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '680px', maxHeight: '88vh', overflowY: 'auto' }}>
            <button onClick={() => setSelectedWorker(null)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
              <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'linear-gradient(135deg, #06b6d4 0%, #3b82f6 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '1.2rem', color: '#ffffff' }}>
                {selectedWorker.full_name?.[0] || 'W'}
              </div>
              <div style={{ flex: 1 }}>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 800 }}>{selectedWorker.full_name}</h2>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-dark-secondary)' }}>
                  ID: {selectedWorker.worker_id} | {selectedWorker.employee_number || '-'} | {selectedWorker.role} • {selectedWorker.department}
                </p>
              </div>
              {selectedWorker.current_site_assignment && (
                <span className="badge badge-cyan">{selectedWorker.current_site_assignment.site_name}</span>
              )}
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '1rem', borderBottom: '1px solid var(--border-dark)', paddingBottom: '0.65rem' }}>
              {[
                { id: 'timeline', label: 'Shift Timeline' },
                { id: 'sites', label: `Site History (${(workerHistoryData?.previous_assignments?.length || 0) + (workerHistoryData?.current_assignment ? 1 : 0)})` },
                { id: 'violations', label: `Violations (${workerHistoryData?.violations?.length || 0})` },
                { id: 'attendance', label: `Attendance (${workerHistoryData?.attendances?.length || 0})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setDetailTab(t.id)}
                  className={detailTab === t.id ? 'btn-primary' : 'btn-secondary'}
                  style={{ padding: '6px 12px', minHeight: '32px', fontSize: '0.78rem' }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {detailTab === 'timeline' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {!timelineData ? (
                  <p style={{ color: 'var(--text-dark-muted)', fontSize: '0.85rem' }}>Loading timeline...</p>
                ) : timelineData.timeline_events.length === 0 ? (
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
            )}

            {detailTab === 'sites' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {workerHistoryData?.current_assignment ? (
                  <div style={{ padding: '12px', borderRadius: '10px', background: 'rgba(6, 182, 212, 0.1)', border: '1px solid rgba(6, 182, 212, 0.3)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong>{workerHistoryData.current_assignment.site_name} ({workerHistoryData.current_assignment.site_id_code || workerHistoryData.current_assignment.site_id})</strong>
                      <span className="badge badge-emerald">Current Assignment</span>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '4px' }}>
                      Role: {workerHistoryData.current_assignment.assigned_role} • Since {workerHistoryData.current_assignment.start_date}
                    </div>
                  </div>
                ) : (
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-dark-muted)' }}>No active site assignment.</p>
                )}
                {(workerHistoryData?.previous_assignments || []).map((pa) => (
                  <div key={pa.id} style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-dark)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong>{pa.site_name} ({pa.site_id_code || pa.site_id})</strong>
                      <span className="badge badge-amber">{pa.status}</span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-dark-muted)', marginTop: '3px' }}>
                      {pa.assigned_role} • {pa.start_date} to {pa.end_date || 'N/A'}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {detailTab === 'violations' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {(workerHistoryData?.violations || []).length === 0 ? (
                  <p style={{ color: 'var(--text-dark-muted)', fontSize: '0.85rem' }}>No violations recorded for this worker.</p>
                ) : (
                  workerHistoryData.violations.map((v) => (
                    <div key={v.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '10px 12px', borderRadius: '10px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-dark)' }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.86rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <ShieldAlert size={14} color="var(--rose-primary)" /> {v.violation_type}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-dark-muted)' }}>
                          Site: {v.site_name_snapshot || v.site_id} • Zone: {v.zone || '-'} • {v.timestamp ? new Date(v.timestamp).toLocaleString() : '-'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <span className="badge badge-rose">{v.severity}</span>
                        <span className="badge badge-cyan">{v.review_status}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {detailTab === 'attendance' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {(workerHistoryData?.attendances || []).length === 0 ? (
                  <p style={{ color: 'var(--text-dark-muted)', fontSize: '0.85rem' }}>No attendance logs recorded for this worker.</p>
                ) : (
                  workerHistoryData.attendances.map((a) => (
                    <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '10px 12px', borderRadius: '10px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-dark)' }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.86rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Calendar size={14} color="var(--cyan-primary)" /> {a.date} — {a.site_name_snapshot || a.site_id_snapshot || 'Site'}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-dark-muted)' }}>
                          In: {a.check_in_time ? new Date(a.check_in_time).toLocaleTimeString() : '-'} • Out: {a.check_out_time ? new Date(a.check_out_time).toLocaleTimeString() : 'Active Shift'}
                        </div>
                      </div>
                      <span className="badge badge-emerald">{a.verification_method}</span>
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
