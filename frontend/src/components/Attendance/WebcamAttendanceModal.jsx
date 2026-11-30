import React, { useState, useRef, useEffect } from 'react';
import {
  Camera,
  CheckCircle2,
  AlertCircle,
  X,
  RefreshCw,
  UserCheck,
  ShieldAlert,
  Sun,
  ShieldCheck,
  MapPin,
  VideoOff
} from 'lucide-react';
import api from '../../services/api';

export default function WebcamAttendanceModal({ isOpen, onClose, type = 'entry', onSuccess }) {
  const [cameraStatus, setCameraStatus] = useState('initializing'); // initializing | ready | permission_denied | unavailable
  const [cameraErrorMsg, setCameraErrorMsg] = useState('');
  const [videoDevices, setVideoDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [camerasList, setCamerasList] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [autoScan, setAutoScan] = useState(true);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const inFlightRef = useRef(false);
  const completedSessionRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      completedSessionRef.current = false;
      setResult(null);
      setError('');
      fetchGateCameras();
      initDevicesAndCamera();
    } else {
      stopCamera();
    }
    return () => stopCamera();
  }, [isOpen, type]);

  // Restart stream if user picks another webcam device
  useEffect(() => {
    if (isOpen && selectedDeviceId) {
      startCamera(selectedDeviceId);
    }
  }, [selectedDeviceId]);

  // Controlled automatic face recognition loop while camera is ready
  useEffect(() => {
    if (!isOpen || !autoScan || cameraStatus !== 'ready') return;
    const timer = setInterval(() => {
      if (document.hidden || inFlightRef.current || completedSessionRef.current) return;
      captureAndMark(true);
    }, 1800);
    return () => clearInterval(timer);
  }, [isOpen, autoScan, cameraStatus, selectedCameraId, type]);

  const fetchGateCameras = async () => {
    try {
      const cRes = await api.get('/cameras/');
      const cList = Array.isArray(cRes.data) ? cRes.data : (cRes.data?.results || []);
      const eligible = cList.filter((c) => c.status === 'Active' && (c.purpose === type || c.purpose === 'both'));
      setCamerasList(eligible);
      setSelectedCameraId(eligible.length > 0 ? eligible[0].camera_id : '');
    } catch {
      // Non-fatal
    }
  };

  const initDevicesAndCamera = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraStatus('unavailable');
      setCameraErrorMsg('Camera Unavailable: This browser or insecure HTTP context does not support webcam access.');
      return;
    }
    await startCamera(selectedDeviceId);
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      setVideoDevices(devs.filter((d) => d.kind === 'videoinput'));
    } catch {
      // Ignore device enumeration errors
    }
  };

  const startCamera = async (deviceId = '') => {
    stopCamera();
    setCameraStatus('initializing');
    setCameraErrorMsg('');
    setError('');
    try {
      const constraints = {
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const vid = videoRef.current;
      if (!vid) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      vid.srcObject = stream;
      vid.onloadedmetadata = async () => {
        try {
          await vid.play();
        } catch {
          // Ignore autoplay promise rejection if muted already handles it
        }
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          setCameraStatus('ready');
        } else {
          setCameraStatus('unavailable');
          setCameraErrorMsg('Camera Unavailable: Video stream opened with zero frame dimensions.');
        }
      };
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraStatus('permission_denied');
        setCameraErrorMsg('Camera Permission Denied: Please allow webcam access in browser settings and click Retry Camera.');
      } else {
        setCameraStatus('unavailable');
        setCameraErrorMsg(`Camera Unavailable: ${err?.message || 'No accessible webcam device found.'}`);
      }
    }
  };

  const stopCamera = () => {
    if (videoRef.current && videoRef.current.srcObject) {
      videoRef.current.srcObject.getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
    }
  };

  const captureAndMark = async (isAuto = false) => {
    if (inFlightRef.current) return;
    const videoEl = videoRef.current;
    const hasReadyVideo = Boolean(
      cameraStatus === 'ready' &&
      videoEl &&
      videoEl.srcObject &&
      videoEl.readyState >= 2 &&
      videoEl.videoWidth > 0 &&
      videoEl.videoHeight > 0
    );

    if (!hasReadyVideo) {
      if (!isAuto) {
        setError(cameraErrorMsg || 'Camera Unavailable: Webcam is not ready yet. Use Manual Worker Selection on the Attendance page if no camera is attached.');
      }
      return;
    }

    inFlightRef.current = true;
    setLoading(true);
    setError('');

    try {
      const canvas = canvasRef.current || document.createElement('canvas');
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      const base64Photo = canvas.toDataURL('image/jpeg', 0.92);

      const res = await api.post('/attendance/mark/', {
        photo_base64: base64Photo,
        type,
        camera_id: selectedCameraId || undefined,
      });

      setResult(res.data);
      const st = res.data?.status;
      if (st !== 'Unrecognized' && st !== 'NoFace' && st !== 'LivenessFailed') {
        completedSessionRef.current = true;
        setAutoScan(false);
        if (onSuccess) onSuccess(res.data);
      }
    } catch (err) {
      const msg = err.response?.data?.error || 'Face recognition API request failed. Please verify backend connectivity.';
      setError(msg);
      if (isAuto) setAutoScan(false);
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  };

  const handleClose = () => {
    stopCamera();
    onClose();
  };

  if (!isOpen) return null;

  const isRecognized = Boolean(result && !['Unrecognized', 'NoFace', 'LivenessFailed'].includes(result.status));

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
              Automatic Face Attendance ({type === 'entry' ? 'Check-In' : 'Check-Out'})
            </h2>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>Live Webcam Face Detector & ArcFace Matcher</p>
          </div>
        </div>

        {/* Gate Camera & Webcam Hardware Selectors */}
        <div className="sv-grid-2" style={{ marginBottom: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <MapPin size={15} color="var(--amber-primary)" />
            <select
              value={selectedCameraId}
              onChange={(e) => setSelectedCameraId(e.target.value)}
              className="input-field"
              style={{ minHeight: '36px', padding: '5px 8px', fontSize: '0.8rem' }}
            >
              <option value="">Default Gate Kiosk</option>
              {camerasList.map((cam) => (
                <option key={cam.camera_id} value={cam.camera_id}>
                  {cam.camera_id} — {cam.camera_name}
                </option>
              ))}
            </select>
          </div>

          <select
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="input-field"
            style={{ minHeight: '36px', padding: '5px 8px', fontSize: '0.8rem' }}
            aria-label="Select Camera Device"
          >
            <option value="">Default Webcam Device</option>
            {videoDevices.map((d, idx) => (
              <option key={d.deviceId || idx} value={d.deviceId}>
                {d.label || `Camera ${idx + 1}`}
              </option>
            ))}
          </select>
        </div>

        {/* Webcam Viewport */}
        <div style={{ position: 'relative', width: '100%', height: '260px', borderRadius: '16px', backgroundColor: '#050811', overflow: 'hidden', border: '1px solid var(--border-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: cameraStatus === 'ready' ? 'block' : 'none' }}
          />

          {cameraStatus === 'ready' && (
            <>
              <div style={{
                position: 'absolute',
                width: '175px',
                height: '195px',
                border: result?.status === 'Unrecognized' ? '2px dashed var(--rose-primary)' : isRecognized ? '2px solid var(--emerald-primary)' : '2px dashed var(--cyan-primary)',
                borderRadius: '16px',
                pointerEvents: 'none'
              }} />
              <div style={{ position: 'absolute', top: '10px', left: '10px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.7rem', padding: '3px 8px', borderRadius: '6px', background: 'rgba(15, 23, 42, 0.85)', color: 'var(--emerald-primary)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <ShieldCheck size={12} /> {autoScan ? 'Auto-Scan ON' : 'Manual Trigger'}
                </span>
                <span style={{ fontSize: '0.7rem', padding: '3px 8px', borderRadius: '6px', background: 'rgba(15, 23, 42, 0.85)', color: 'var(--cyan-primary)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Sun size={12} /> {result?.quality_metrics?.lighting_status || 'Stream Ready'}
                </span>
              </div>
            </>
          )}

          {cameraStatus === 'initializing' && (
            <div style={{ textAlign: 'center', color: 'var(--cyan-primary)' }}>
              <RefreshCw className="animate-spin" size={28} style={{ margin: '0 auto 8px' }} />
              <p style={{ fontSize: '0.85rem' }}>Initializing Webcam Stream...</p>
            </div>
          )}

          {(cameraStatus === 'unavailable' || cameraStatus === 'permission_denied') && (
            <div style={{ padding: '1.25rem', textAlign: 'center', color: 'var(--rose-primary)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
              <VideoOff size={32} />
              <p style={{ fontSize: '0.85rem', fontWeight: 600 }}>{cameraErrorMsg}</p>
              <button type="button" onClick={() => startCamera(selectedDeviceId)} className="btn-secondary" style={{ fontSize: '0.8rem' }}>
                <RefreshCw size={14} /> Retry Camera
              </button>
            </div>
          )}
        </div>

        {/* Scan Controls */}
        <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => { completedSessionRef.current = false; captureAndMark(false); }}
            disabled={loading || cameraStatus !== 'ready'}
            className="btn-primary"
            style={{ flex: 1 }}
          >
            {loading ? <RefreshCw className="animate-spin" size={18} /> : <Camera size={18} />}
            <span>{loading ? 'Analyzing Frame...' : `Scan Face & Mark ${type === 'entry' ? 'Entry' : 'Exit'}`}</span>
          </button>

          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', color: 'var(--text-dark-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoScan}
              onChange={(e) => {
                completedSessionRef.current = false;
                setAutoScan(e.target.checked);
              }}
            />
            Auto-Scan
          </label>
        </div>

        {/* Recognized Worker Details */}
        {isRecognized && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.3)', display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
            <CheckCircle2 color="var(--emerald-primary)" size={26} style={{ flexShrink: 0, marginTop: '2px' }} />
            <div style={{ fontSize: '0.82rem', width: '100%' }}>
              <p style={{ fontSize: '0.92rem', fontWeight: 800, color: 'var(--emerald-primary)' }}>{result.message}</p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 10px', marginTop: '6px', color: 'var(--text-dark-secondary)' }}>
                <div>Worker: <strong>{result.worker?.full_name}</strong> ({result.worker?.worker_id})</div>
                <div>Employee No: <strong>{result.worker?.employee_number || result.worker?.worker_id}</strong></div>
                <div>Confidence: <strong>{result.match_confidence}</strong></div>
                <div>Date: <strong>{result.attendance?.date}</strong></div>
                <div>Entry: <strong>{result.attendance?.entry_time ? new Date(result.attendance.entry_time).toLocaleTimeString() : '--'}</strong></div>
                <div>Exit: <strong>{result.attendance?.exit_time ? new Date(result.attendance.exit_time).toLocaleTimeString() : '--'}</strong></div>
                <div>Status: <strong>{result.attendance?.status}</strong></div>
              </div>
            </div>
          </div>
        )}

        {/* Genuine No Face Detected */}
        {result && (result.status === 'NoFace' || result.status === 'LivenessFailed') && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.35)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <AlertCircle color="var(--amber-primary)" size={24} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--amber-primary)' }}>{result.title || 'No Face Detected'}</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                {result.message} (Lighting: {result.quality_metrics?.lighting_status || 'Unknown'})
              </p>
            </div>
          </div>
        )}

        {/* Unknown Person */}
        {result && result.status === 'Unrecognized' && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <ShieldAlert color="var(--rose-primary)" size={24} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--rose-primary)' }}>Unknown Person</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                {result.message} Similarity: {result.match_confidence}
              </p>
            </div>
          </div>
        )}

        {/* Camera/API Error */}
        {error && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <AlertCircle color="var(--rose-primary)" size={22} style={{ flexShrink: 0 }} />
            <p style={{ fontSize: '0.84rem', color: 'var(--rose-primary)', fontWeight: 600 }}>{error}</p>
          </div>
        )}
      </div>
    </div>
  );
}
