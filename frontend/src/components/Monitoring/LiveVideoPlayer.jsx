import React, { useState, useEffect, useRef } from 'react';
import { Play, Pause, Square, Volume2, VolumeX, Activity, Users } from 'lucide-react';
import api from '../../services/api';

export default function LiveVideoPlayer({
  activeStreamType = 'prebuilt',
  selectedVideo = 'construction_1.mp4',
  customStreamUrl = '',
  selectedCameraId = '',
  cameraMetadata = null,
}) {
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [frameData, setFrameData] = useState(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [videoName, setVideoName] = useState(selectedVideo);
  const [webcamError, setWebcamError] = useState('');
  const intervalRef = useRef(null);
  const inFlightRef = useRef(false);
  const webcamVideoRef = useRef(null);
  const webcamCanvasRef = useRef(null);

  useEffect(() => {
    setVideoName(selectedVideo);
    setCurrentFrame(0);
    setWebcamError('');
    if (activeStreamType === 'webcam') {
      startWebcamStream();
    } else {
      stopWebcamStream();
      fetchFrame(0, selectedVideo, customStreamUrl);
    }
    return () => stopWebcamStream();
  }, [selectedVideo, customStreamUrl, activeStreamType, selectedCameraId]);

  useEffect(() => {
    if (isPlaying) {
      intervalRef.current = setInterval(() => {
        if (document.hidden || inFlightRef.current) return;
        if (activeStreamType === 'webcam') {
          processWebcamFrame();
        } else {
          setCurrentFrame((prev) => {
            const next = (prev + 1) % 80;
            fetchFrame(next, videoName, customStreamUrl);
            return next;
          });
        }
      }, 450);
    } else if (intervalRef.current) {
      clearInterval(intervalRef.current);
    }
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [isPlaying, videoName, customStreamUrl, activeStreamType, selectedCameraId]);

  const startWebcamStream = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setWebcamError('Webcam unavailable in this browser context.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
      if (webcamVideoRef.current) {
        webcamVideoRef.current.srcObject = stream;
        webcamVideoRef.current.onloadedmetadata = () => {
          webcamVideoRef.current?.play().catch(() => {});
          processWebcamFrame();
        };
      }
    } catch (err) {
      setWebcamError(err?.message || 'Camera permission denied or device unavailable.');
    }
  };

  const stopWebcamStream = () => {
    if (webcamVideoRef.current && webcamVideoRef.current.srcObject) {
      webcamVideoRef.current.srcObject.getTracks().forEach((t) => t.stop());
      webcamVideoRef.current.srcObject = null;
    }
  };

  const processWebcamFrame = async () => {
    if (!webcamVideoRef.current || !webcamVideoRef.current.srcObject || webcamVideoRef.current.readyState < 2 || webcamVideoRef.current.videoWidth === 0) return;
    inFlightRef.current = true;
    try {
      const canvas = webcamCanvasRef.current || document.createElement('canvas');
      canvas.width = webcamVideoRef.current.videoWidth || 640;
      canvas.height = webcamVideoRef.current.videoHeight || 480;
      canvas.getContext('2d').drawImage(webcamVideoRef.current, 0, 0, canvas.width, canvas.height);
      const photoBase64 = canvas.toDataURL('image/jpeg', 0.8);
      const res = await api.post('/analysis/video-frame/', {
        photo_base64: photoBase64,
        frame_num: currentFrame,
        camera_id: selectedCameraId || undefined,
        record_violations: true,
      });
      setCurrentFrame((prev) => prev + 1);
      setFrameData(res.data);
      if (res.data.violations?.length > 0 && soundEnabled) {
        playAlertSound();
      }
    } catch {
      // Transient frame error ignored
    } finally {
      inFlightRef.current = false;
    }
  };

  const fetchFrame = async (frameNum, vName, sUrl) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const res = await api.post('/analysis/video-frame/', {
        video_name: vName,
        stream_url: sUrl,
        frame_num: frameNum,
        camera_id: selectedCameraId || undefined,
        record_violations: true,
      });
      setFrameData(res.data);
      if (res.data.violations?.length > 0 && soundEnabled && isPlaying) {
        playAlertSound();
      }
    } catch (err) {
      console.error('Frame fetch error:', err);
    } finally {
      inFlightRef.current = false;
    }
  };

  const playAlertSound = () => {
    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.15);
    } catch {
      // Audio fallback
    }
  };

  const trackedWorkers = frameData?.tracked_workers || [];
  const leadDetConf = frameData?.detections?.[0]?.confidence;

  return (
    <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px' }}>
      <div className="sv-page-header" style={{ marginBottom: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <div className="pulse-dot-danger" />
          <h3 style={{ fontSize: 'clamp(0.95rem, 2vw, 1.1rem)', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Feed: <span style={{ color: 'var(--cyan-primary)', fontFamily: 'var(--font-mono)' }}>
              {cameraMetadata ? `${cameraMetadata.camera_id} (${cameraMetadata.zone})` : (activeStreamType === 'webcam' ? 'Live Webcam' : (customStreamUrl || videoName))}
            </span>
          </h3>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button onClick={() => setSoundEnabled(!soundEnabled)} className="btn-secondary" style={{ padding: '6px 10px', minHeight: '36px', fontSize: '0.78rem' }}>
            {soundEnabled ? <Volume2 size={15} color="var(--amber-primary)" /> : <VolumeX size={15} />}
            <span className="sv-hide-mobile">{soundEnabled ? 'Audio On' : 'Muted'}</span>
          </button>
          <button onClick={() => setIsPlaying(!isPlaying)} className="btn-primary" style={{ padding: '6px 14px', minHeight: '36px', fontSize: '0.8rem' }}>
            {isPlaying ? <Pause size={15} /> : <Play size={15} />}
            <span>{isPlaying ? 'Pause' : 'Resume'}</span>
          </button>
          <button onClick={() => { setIsPlaying(false); setCurrentFrame(0); }} className="btn-secondary" style={{ padding: '6px 10px', minHeight: '36px', fontSize: '0.8rem' }}>
            <Square size={14} />
          </button>
        </div>
      </div>

      {/* Main Stream Viewport: Renders Annotated Bounding Boxes for BOTH Prebuilt & Webcam */}
      <div style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '16 / 9',
        maxHeight: '440px',
        backgroundColor: '#050811',
        borderRadius: '16px',
        overflow: 'hidden',
        border: '1px solid var(--border-dark)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}>
        {activeStreamType === 'webcam' && (
          <video
            ref={webcamVideoRef}
            autoPlay
            playsInline
            muted
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              opacity: frameData?.frame_b64 ? 0 : 1,
              pointerEvents: 'none',
            }}
          />
        )}

        {webcamError && activeStreamType === 'webcam' ? (
          <div style={{ color: 'var(--rose-primary)', padding: '1.5rem', textAlign: 'center', fontSize: '0.88rem', fontWeight: 600 }}>
            {webcamError}
          </div>
        ) : frameData?.frame_b64 ? (
          <img src={frameData.frame_b64} alt="Annotated AI Monitoring Stream" style={{ width: '100%', height: '100%', objectFit: 'contain', position: 'relative', zIndex: 2 }} />
        ) : (
          <div style={{ color: 'var(--text-dark-muted)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', padding: '1rem', textAlign: 'center' }}>
            <Activity className="animate-spin" size={32} color="var(--cyan-primary)" />
            <p style={{ fontSize: '0.85rem' }}>Initializing AI Safety Stream Pipeline...</p>
          </div>
        )}

        <div style={{ position: 'absolute', top: '0.75rem', left: '0.75rem', display: 'flex', flexWrap: 'wrap', gap: '6px', zIndex: 10 }}>
          <div style={{ background: 'rgba(15, 23, 42, 0.88)', padding: '5px 10px', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 600 }}>
            Tracked: <strong>{frameData?.active_worker_count ?? 0}</strong>
          </div>
          <div style={{ background: 'rgba(15, 23, 42, 0.88)', padding: '5px 10px', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 600 }}>
            Speed: <strong style={{ color: 'var(--cyan-primary)' }}>{frameData?.processing_fps ?? 0} FPS</strong>
          </div>
          {leadDetConf != null && (
            <div style={{ background: 'rgba(15, 23, 42, 0.88)', padding: '5px 10px', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 600 }}>
              YOLO Conf: <strong style={{ color: 'var(--emerald-primary)' }}>{leadDetConf}%</strong>
            </div>
          )}
        </div>
      </div>

      {/* Tracked Workers Multi-Person Association Strip */}
      <div style={{ marginTop: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.84rem', fontWeight: 700, marginBottom: '0.6rem' }}>
          <Users size={15} color="var(--cyan-primary)" />
          <span>Tracked Workers ({trackedWorkers.length})</span>
        </div>

        {trackedWorkers.length === 0 ? (
          <div style={{ padding: '0.75rem 1rem', borderRadius: '10px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-dark)', fontSize: '0.8rem', color: 'var(--text-dark-muted)' }}>
            No active personnel tracked in current frame.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
            {trackedWorkers.map((tw) => (
              <div key={tw.track_id} style={{ padding: '0.75rem 0.9rem', borderRadius: '12px', background: 'rgba(255, 255, 255, 0.03)', border: '1px solid var(--border-dark)', fontSize: '0.8rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                  <strong style={{ fontFamily: 'var(--font-mono)', color: tw.worker_id ? 'var(--emerald-primary)' : 'var(--amber-primary)' }}>
                    {tw.worker_id ? `${tw.worker_name} (${tw.worker_id})` : `UNKNOWN [${tw.track_id}]`}
                  </strong>
                  <span className={`badge ${tw.compliance_status === 'Compliant' ? 'badge-emerald' : tw.compliance_status === 'Non-Compliant' ? 'badge-rose' : 'badge-amber'}`} style={{ fontSize: '0.65rem' }}>
                    {tw.compliance_status}
                  </span>
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-dark-secondary)' }}>
                  Track ID: {tw.track_id} {tw.missing_ppe?.length ? `| Missing: ${tw.missing_ppe.join(', ')}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Real Telemetry Summary */}
      <div style={{ marginTop: '0.9rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.85rem' }}>
        <div style={{ padding: '0.8rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>Detected Objects</p>
          <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--cyan-primary)' }}>
            {frameData?.detections?.length ? frameData.detections.map((d) => d.label).join(', ') : 'None in frame'}
          </p>
        </div>

        <div style={{ padding: '0.8rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>Frame Violations</p>
          <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--rose-primary)' }}>
            {frameData?.violations ? frameData.violations.length : 0}
          </p>
        </div>

        <div style={{ padding: '0.8rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>Compliance DB Events</p>
          <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--emerald-primary)' }}>
            {frameData?.recorded_violations?.length ? `${frameData.recorded_violations.length} Event(s) Synced` : 'Monitoring'}
          </p>
        </div>
      </div>
    </div>
  );
}
