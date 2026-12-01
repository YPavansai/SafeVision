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

const RECOGNITION_SUCCESS_STATUSES = new Set(['Recognized']);
const NON_FINAL_STATUSES = new Set([
  'Unrecognized',
  'NoFace',
  'LivenessFailed',
  'AlignmentFailed',
  'EmbeddingFailed',
  'RecognitionFailed',
  'FrameError',
]);

export default function WebcamAttendanceModal({
  isOpen,
  onClose,
  type = 'entry',
  onSuccess,
  sites = [],
  defaultSiteId = '',
}) {
  const [cameraStatus, setCameraStatus] = useState('initializing'); // initializing | ready | CAMERA_PERMISSION_DENIED | CAMERA_UNAVAILABLE
  const [cameraErrorMsg, setCameraErrorMsg] = useState('');
  const [videoDevices, setVideoDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [camerasList, setCamerasList] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [selectedSiteId, setSelectedSiteId] = useState(defaultSiteId || '');
  const [autoScan, setAutoScan] = useState(true);
  const [result, setResult] = useState(null);
  const [errorState, setErrorState] = useState(null); // { code, message }
  const [loading, setLoading] = useState(false);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const inFlightRef = useRef(false);
  const completedSessionRef = useRef(false);
  const readyCheckTimerRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      completedSessionRef.current = false;
      setResult(null);
      setErrorState(null);
      if (defaultSiteId) setSelectedSiteId(defaultSiteId);
      fetchGateCameras();
      initDevicesAndCamera();
    } else {
      stopCamera();
    }
    return () => stopCamera();
  }, [isOpen, type, defaultSiteId]);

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
  }, [isOpen, autoScan, cameraStatus, selectedCameraId, selectedSiteId, type]);

  const fetchGateCameras = async () => {
    try {
      const cRes = await api.get('/cameras/');
      const cList = Array.isArray(cRes.data) ? cRes.data : (cRes.data?.results || []);
      const eligible = cList.filter((c) => c.status === 'Active' && (c.purpose === type || c.purpose === 'both'));
      setCamerasList(eligible);
      const firstCam = eligible[0] || null;
      setSelectedCameraId(firstCam ? firstCam.camera_id : '');
      if (!selectedSiteId && firstCam?.site_id) {
        setSelectedSiteId(firstCam.site_id);
      }
    } catch {
      // Non-fatal
    }
  };

  const initDevicesAndCamera = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraStatus('CAMERA_UNAVAILABLE');
      setCameraErrorMsg('[CAMERA_UNAVAILABLE] This browser or non-HTTPS origin does not expose webcam access.');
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
    setErrorState(null);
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

      const confirmDimensions = () => {
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          setCameraStatus('ready');
          return true;
        }
        return false;
      };

      vid.onloadedmetadata = async () => {
        try {
          await vid.play();
        } catch {
          // Autoplay promise handled cleanly on muted inline video
        }
        if (confirmDimensions()) return;
        // Wait for loadeddata / canplay or brief dimension stabilization
        let attempts = 0;
        readyCheckTimerRef.current = setInterval(() => {
          attempts += 1;
          if (confirmDimensions()) {
            clearInterval(readyCheckTimerRef.current);
            readyCheckTimerRef.current = null;
          } else if (attempts >= 20) {
            clearInterval(readyCheckTimerRef.current);
            readyCheckTimerRef.current = null;
            setCameraStatus('CAMERA_UNAVAILABLE');
            setCameraErrorMsg('[CAMERA_UNAVAILABLE] Webcam opened with zero video dimensions.');
          }
        }, 120);
      };

      vid.onloadeddata = () => confirmDimensions();
      vid.oncanplay = () => confirmDimensions();
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        setCameraStatus('CAMERA_PERMISSION_DENIED');
        setCameraErrorMsg('[CAMERA_PERMISSION_DENIED] Please allow webcam access in browser site permissions and click Retry Camera.');
      } else {
        setCameraStatus('CAMERA_UNAVAILABLE');
        setCameraErrorMsg(`[CAMERA_UNAVAILABLE] ${err?.message || 'No accessible webcam device found.'}`);
      }
    }
  };

  const stopCamera = () => {
    if (readyCheckTimerRef.current) {
      clearInterval(readyCheckTimerRef.current);
      readyCheckTimerRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      videoRef.current.srcObject.getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
    }
  };

  const captureAndMark = async (isAuto = false) => {
    if (inFlightRef.current) return;
    const videoEl = videoRef.current;

    if (cameraStatus !== 'ready' || !videoEl || !videoEl.srcObject) {
      if (!isAuto) {
        setErrorState({
          code: cameraStatus === 'CAMERA_PERMISSION_DENIED' ? 'CAMERA_PERMISSION_DENIED' : 'CAMERA_UNAVAILABLE',
          message: cameraErrorMsg || 'Webcam is not active. Connect a camera or use Manual Worker Selection on the Attendance page.',
        });
      }
      return;
    }

    if (videoEl.readyState < 2 || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) {
      if (!isAuto) {
        setErrorState({
          code: 'FRAME_NOT_AVAILABLE',
          message: 'Video stream is initializing; a valid frame is not available yet.',
        });
      }
      return;
    }

    let base64Photo = '';
    try {
      const canvas = canvasRef.current || document.createElement('canvas');
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('2D canvas capture context unavailable.');
      }
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      base64Photo = canvas.toDataURL('image/jpeg', 0.92);
      if (!base64Photo || !base64Photo.startsWith('data:image/') || base64Photo.length < 500) {
        throw new Error('Captured webcam buffer was empty.');
      }
    } catch (capErr) {
      setErrorState({
        code: 'FRAME_NOT_AVAILABLE',
        message: capErr.message || 'Unable to capture frame from webcam stream.',
      });
      return;
    }

    inFlightRef.current = true;
    setLoading(true);
    setErrorState(null);

    try {
      const res = await api.post('/attendance/mark/', {
        photo_base64: base64Photo,
        type,
        camera_id: selectedCameraId || undefined,
        site_id: selectedSiteId || undefined,
      });

      setResult(res.data);
      const st = res.data?.status;
      if (RECOGNITION_SUCCESS_STATUSES.has(st) || (res.data?.worker && !NON_FINAL_STATUSES.has(st))) {
        completedSessionRef.current = true;
        setAutoScan(false);
        if (onSuccess) onSuccess(res.data);
      }
    } catch (err) {
      const errData = err.response?.data || {};
      const errCode = errData.error_code || (err.response ? 'ATTENDANCE_RECORDING_FAILED' : 'RECOGNITION_FAILED');
      const errMsg = errData.error || errData.message || 'Face recognition API request failed. Verify server connectivity.';
      setErrorState({ code: errCode, message: errMsg });
      setResult(null);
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

  const isRecognized = Boolean(
    result && (result.status === 'Recognized' || (result.worker && !NON_FINAL_STATUSES.has(result.status)))
  );
  const isNoFace = Boolean(result && result.status === 'NoFace');
  const isUnknown = Boolean(result && result.status === 'Unrecognized');
  const isPipelineFailure = Boolean(
    result && ['LivenessFailed', 'AlignmentFailed', 'EmbeddingFailed', 'RecognitionFailed', 'FrameError'].includes(result.status)
  );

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
            <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>YuNet 5-Point Alignment + InsightFace ArcFace Matcher</p>
          </div>
        </div>

        {/* Construction Site, Gate Camera & Webcam Hardware Selectors */}
        {sites.length > 0 && (
          <div style={{ marginBottom: '0.6rem' }}>
            <select
              aria-label="Attendance Site Context"
              value={selectedSiteId}
              onChange={(e) => setSelectedSiteId(e.target.value)}
              className="input-field"
              style={{ minHeight: '36px', padding: '5px 8px', fontSize: '0.8rem' }}
            >
              <option value="">Auto-detect Site (from Gate Camera / Worker Assignment)</option>
              {sites.filter((s) => s.status !== 'Inactive').map((s) => (
                <option key={s.id} value={s.site_id}>
                  Site: {s.site_name} ({s.site_id})
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="sv-grid-2" style={{ marginBottom: '0.85rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <MapPin size={15} color="var(--amber-primary)" />
            <select
              value={selectedCameraId}
              onChange={(e) => {
                const camId = e.target.value;
                setSelectedCameraId(camId);
                const cam = camerasList.find((c) => c.camera_id === camId);
                if (cam?.site_id && !defaultSiteId) setSelectedSiteId(cam.site_id);
              }}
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
          <canvas ref={canvasRef} style={{ display: 'none' }} />

          {cameraStatus === 'ready' && (
            <>
              <div style={{
                position: 'absolute',
                width: '175px',
                height: '195px',
                border: isUnknown ? '2px dashed var(--rose-primary)' : isRecognized ? '2px solid var(--emerald-primary)' : '2px dashed var(--cyan-primary)',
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

          {(cameraStatus === 'CAMERA_UNAVAILABLE' || cameraStatus === 'CAMERA_PERMISSION_DENIED') && (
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
                <div>Face Detected: <strong>Yes</strong></div>
                <div>Recognition Status: <strong>{result.status || 'Recognized'}</strong></div>
                <div>Worker ID: <strong>{result.worker?.worker_id}</strong></div>
                <div>Worker Name: <strong>{result.worker?.full_name}</strong></div>
                <div>Similarity: <strong>{result.match_confidence}</strong></div>
                <div>Method: <strong>{result.attendance?.attendance_mode || result.recognition_method || 'FACE_RECOGNITION'}</strong></div>
                <div>Date: <strong>{result.attendance?.date}</strong></div>
                <div>Shift Status: <strong>{result.attendance?.status}</strong></div>
                <div>Entry: <strong>{result.attendance?.entry_time ? new Date(result.attendance.entry_time).toLocaleTimeString() : '--'}</strong></div>
                <div>Exit: <strong>{result.attendance?.exit_time ? new Date(result.attendance.exit_time).toLocaleTimeString() : '--'}</strong></div>
              </div>
            </div>
          </div>
        )}

        {/* Explicit FACE_NOT_DETECTED State */}
        {isNoFace && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.35)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <AlertCircle color="var(--amber-primary)" size={24} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--amber-primary)' }}>[FACE_NOT_DETECTED] {result.title || 'No Face Detected'}</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                {result.message} (Lighting: {result.quality_metrics?.lighting_status || 'Unknown'})
              </p>
            </div>
          </div>
        )}

        {/* Explicit Alignment / Embedding / Quality Pipeline Failure (distinct from No Face Detected) */}
        {isPipelineFailure && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.35)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <AlertCircle color="var(--rose-primary)" size={24} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--rose-primary)' }}>
                [{result.error_code || 'RECOGNITION_FAILED'}] {result.title || 'Recognition Pipeline Error'}
              </p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                Face Detected: {result.quality_metrics?.face_detected ? 'Yes' : 'No'} — {result.message}
              </p>
            </div>
          </div>
        )}

        {/* Explicit UNKNOWN_WORKER State */}
        {isUnknown && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <ShieldAlert color="var(--rose-primary)" size={24} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--rose-primary)' }}>[UNKNOWN_WORKER] Unknown Person</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>
                Face Detected: {result.quality_metrics?.face_detected ? 'Yes' : 'No'} | Status: UNKNOWN | Similarity: {result.match_confidence}
                {result.diagnostics?.reason ? ` — ${result.diagnostics.reason}` : ''}
              </p>
            </div>
          </div>
        )}

        {/* Explicit Frame / Camera / API / DB Recording Error */}
        {errorState && (
          <div style={{ marginTop: '1rem', padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <AlertCircle color="var(--rose-primary)" size={22} style={{ flexShrink: 0 }} />
            <div>
              <p style={{ fontSize: '0.86rem', color: 'var(--rose-primary)', fontWeight: 800 }}>[{errorState.code}]</p>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-dark-secondary)', marginTop: '2px' }}>{errorState.message}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
