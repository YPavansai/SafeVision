import React, { useState, useRef, useEffect } from 'react';
import { Camera, CheckCircle2, AlertCircle, X, RefreshCw, UserCheck, ShieldAlert, Sun, ShieldCheck, User, MapPin } from 'lucide-react';
import api from '../../services/api';

export default function WebcamAttendanceModal({ isOpen, onClose, type = 'entry', onSuccess }) {
  const [capturing, setCapturing] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [workersList, setWorkersList] = useState([]);
  const [camerasList, setCamerasList] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [selectedWorkerId, setSelectedWorkerId] = useState('');
  const videoRef = useRef(null);
  const canvasRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      fetchWorkersAndCameras();
      startCamera();
    } else {
      stopCamera();
    }
  }, [isOpen, type]);

  const fetchWorkersAndCameras = async () => {
    try {
      const [wRes, cRes] = await Promise.all([api.get('/workers/'), api.get('/cameras/')]);
      const wList = Array.isArray(wRes.data) ? wRes.data : (wRes.data?.results || []);
      const cList = Array.isArray(cRes.data) ? cRes.data : (cRes.data?.results || []);
      setWorkersList(wList);
      const eligible = cList.filter((c) => c.status === 'Active' && (c.purpose === type || c.purpose === 'both'));
      setCamerasList(eligible);
      if (eligible.length > 0) {
        setSelectedCameraId(eligible[0].camera_id);
      } else {
        setSelectedCameraId('');
      }
    } catch (e) {
      console.error('Failed to fetch worker/camera list:', e);
    }
  };

  const startCamera = async () => {
    setError('');
    setResult(null);
    setCapturing(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch {
      console.warn('Webcam hardware unavailable; fallback simulation remains selectable.');
    }
  };

  const captureAndMark = async () => {
    setLoading(true);
    setError('');
    setResult(null);

    let base64Photo = '';
    const videoEl = videoRef.current;
    const hasReadyVideo = Boolean(
      videoEl &&
      videoEl.srcObject &&
      videoEl.readyState >= 2 &&
      videoEl.videoWidth > 0 &&
      videoEl.videoHeight > 0
    );

    if (hasReadyVideo) {
      const canvas = canvasRef.current || document.createElement('canvas');
      canvas.width = videoEl.videoWidth || 640;
      canvas.height = videoEl.videoHeight || 480;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      base64Photo = canvas.toDataURL('image/jpeg', 0.9);
    } else if (selectedWorkerId) {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 300;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, 400, 300);
      ctx.fillStyle = selectedWorkerId === 'UNKNOWN_DEMO' ? '#06b6d4' : '#f87171';
      ctx.beginPath();
      ctx.arc(200, 140, 55, 0, Math.PI * 2);
      ctx.fill();
      base64Photo = canvas.toDataURL('image/jpeg');
    } else {
      setError('Camera stream not active. Please allow webcam access or select a test profile.');
      setLoading(false);
      return;
    }

    try {
      const res = await api.post('/attendance/mark/', {
        photo_base64: base64Photo,
        type,
        camera_id: selectedCameraId || undefined,
        simulate_worker_id: selectedWorkerId || undefined,
      });
      setResult(res.data);
      if (!['Unrecognized', 'NoFace', 'LivenessFailed'].includes(res.data.status) && onSuccess) {
        onSuccess(res.data);
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Face recognition processing failed.');
    } finally {
      setLoading(false);
    }
  };

  const stopCamera = () => {
    if (videoRef.current && videoRef.current.srcObject) {
      const tracks = videoRef.current.srcObject.getTracks();
      tracks.forEach((track) => track.stop());
    }
  };

  const handleClose = () => {
    stopCamera();
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="sv-modal-backdrop">
      <div className="glass-panel sv-modal-card">
        <button
          onClick={handleClose}
          style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}
        >
          <X size={22} />
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '1rem' }}>
          <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: 'rgba(6, 182, 212, 0.15)', color: 'var(--cyan-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <UserCheck size={24} />
          </div>
          <div>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 800 }}>
              Face Attendance {type === 'entry' ? 'Check-In (Entry)' : 'Check-Out (Exit)'}
            </h2>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>Gate-Verified ArcFace Biometric Scanner</p>
          </div>
        </div>

        {/* Monitoring Gate Camera Selector */}
        <div style={{ marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(255, 255, 255, 0.03)', padding: '8px 12px', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <MapPin size={16} color="var(--amber-primary)" />
          <span style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>Gate Point:</span>
          <select
            value={selectedCameraId}
            onChange={(e) => setSelectedCameraId(e.target.value)}
            className="input-field"
            style={{ flex: 1, minHeight: '34px', padding: '4px 8px', fontSize: '0.8rem' }}
          >
            <option value="">Default Biometric Kiosk</option>
            {camerasList.map((cam) => (
              <option key={cam.camera_id} value={cam.camera_id}>
                {cam.camera_id} — {cam.camera_name} ({cam.site_id})
              </option>
            ))}
          </select>
        </div>

        {/* Profile Target Selector */}
        <div style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(255, 255, 255, 0.03)', padding: '8px 12px', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <User size={16} color="var(--cyan-primary)" />
          <span style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)', fontWeight: 600 }}>Verification Mode:</span>
          <select
            value={selectedWorkerId}
            onChange={(e) => setSelectedWorkerId(e.target.value)}
            className="input-field"
            style={{ flex: 1, minHeight: '34px', padding: '4px 8px', fontSize: '0.8rem' }}
          >
            <option value="">Auto-Detect Face (Live Camera)</option>
            {workersList.filter((w) => w.is_active).map((w) => (
              <option key={w.worker_id} value={w.worker_id}>
                Demo Target: {w.full_name} ({w.worker_id})
              </option>
            ))}
            <option value="UNKNOWN_DEMO">Simulate Unknown Intruder</option>
          </select>
        </div>

        <div style={{ position: 'relative', width: '100%', height: '250px', borderRadius: '16px', backgroundColor: '#050811', overflow: 'hidden', border: '1px solid var(--border-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />

          <div style={{
            position: 'absolute',
            width: '160px',
            height: '185px',
            border: result?.status === 'Unrecognized' ? '2px dashed var(--rose-primary)' : '2px dashed var(--cyan-primary)',
            borderRadius: '16px',
            pointerEvents: 'none'
          }} />

          <div style={{ position: 'absolute', top: '10px', left: '10px', display: 'flex', gap: '6px' }}>
            <span style={{ fontSize: '0.7rem', padding: '3px 8px', borderRadius: '6px', background: 'rgba(15, 23, 42, 0.85)', color: 'var(--emerald-primary)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}>
              <ShieldCheck size={12} /> Anti-Spoof Active
            </span>
            <span style={{ fontSize: '0.7rem', padding: '3px 8px', borderRadius: '6px', background: 'rgba(15, 23, 42, 0.85)', color: 'var(--cyan-primary)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}>
              <Sun size={12} /> {result?.quality_metrics?.lighting_status || 'Scanning'}
            </span>
          </div>

          {!capturing && (
            <button onClick={startCamera} className="btn-primary" style={{ position: 'absolute' }}>
              <Camera size={18} /> Initialize Webcam
            </button>
          )}
        </div>

        <div style={{ display: 'flex', marginTop: '1rem' }}>
          <button onClick={captureAndMark} disabled={loading} className="btn-primary" style={{ flex: 1, padding: '12px' }}>
            {loading ? <RefreshCw className="animate-spin" size={18} /> : <Camera size={18} />}
            <span>{loading ? 'Processing Biometrics...' : `Scan Face & Mark ${type === 'entry' ? 'Entry' : 'Exit'}`}</span>
          </button>
        </div>

        {result && !['Unrecognized', 'NoFace', 'LivenessFailed'].includes(result.status) && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.3)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <CheckCircle2 color="var(--emerald-primary)" size={26} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--emerald-primary)' }}>{result.message}</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                Confidence: <strong>{result.match_confidence}</strong> | Lighting: {result.quality_metrics?.lighting_status || 'Optimal'}
              </p>
            </div>
          </div>
        )}

        {result && (result.status === 'NoFace' || result.status === 'LivenessFailed') && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.35)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <AlertCircle color="var(--amber-primary)" size={26} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--amber-primary)' }}>{result.title}</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                {result.message}
              </p>
            </div>
          </div>
        )}

        {result && result.status === 'Unrecognized' && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <ShieldAlert color="var(--rose-primary)" size={26} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--rose-primary)' }}>UNKNOWN PERSON DETECTED</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                {result.message} Best Similarity: {result.match_confidence}
              </p>
            </div>
          </div>
        )}

        {error && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <AlertCircle color="var(--rose-primary)" size={22} style={{ flexShrink: 0 }} />
            <p style={{ fontSize: '0.85rem', color: 'var(--rose-primary)', fontWeight: 600 }}>{error}</p>
          </div>
        )}
      </div>
    </div>
  );
}
