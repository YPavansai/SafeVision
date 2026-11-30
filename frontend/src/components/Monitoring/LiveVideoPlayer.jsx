import React, { useState, useEffect, useRef } from 'react';
import { Play, Pause, Square, Volume2, VolumeX, Activity } from 'lucide-react';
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
  const intervalRef = useRef(null);
  const inFlightRef = useRef(false);
  const webcamVideoRef = useRef(null);
  const webcamCanvasRef = useRef(null);

  useEffect(() => {
    setVideoName(selectedVideo);
    setCurrentFrame(0);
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
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
      if (webcamVideoRef.current) {
        webcamVideoRef.current.srcObject = stream;
      }
    } catch {
      console.warn('Webcam unavailable.');
    }
  };

  const stopWebcamStream = () => {
    if (webcamVideoRef.current && webcamVideoRef.current.srcObject) {
      webcamVideoRef.current.srcObject.getTracks().forEach((t) => t.stop());
    }
  };

  const processWebcamFrame = async () => {
    if (!webcamVideoRef.current || !webcamVideoRef.current.srcObject || webcamVideoRef.current.readyState < 2) return;
    inFlightRef.current = true;
    try {
      const canvas = webcamCanvasRef.current || document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      canvas.getContext('2d').drawImage(webcamVideoRef.current, 0, 0, 640, 480);
      const photoBase64 = canvas.toDataURL('image/jpeg', 0.72);
      const res = await api.post('/analysis/video-frame/', {
        photo_base64: photoBase64,
        frame_num: currentFrame,
        camera_id: selectedCameraId || undefined,
      });
      setFrameData(res.data);
      if (res.data.violations?.length > 0 && soundEnabled) {
        playAlertSound();
      }
    } catch {
      // Ignore transient frame errors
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
      // Ignore audio block
    }
  };

  const leadWorker = frameData?.tracked_workers?.[0] || null;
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

      {/* Main Stream Viewport */}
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
        {activeStreamType === 'webcam' ? (
          <div style={{ position: 'relative', width: '100%', height: '100%' }}>
            <video ref={webcamVideoRef} autoPlay playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </div>
        ) : frameData?.frame_b64 ? (
          <img src={frameData.frame_b64} alt="Monitoring Stream" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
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

        {/* Live Identity & Compliance Overlay */}
        {leadWorker && (
          <div className="sv-hide-mobile" style={{
            position: 'absolute',
            top: '0.75rem',
            right: '0.75rem',
            background: 'rgba(15, 23, 42, 0.92)',
            border: '1px solid var(--border-dark)',
            borderRadius: '12px',
            padding: '10px 14px',
            fontSize: '0.78rem',
            width: '215px',
            zIndex: 10
          }}>
            <p style={{ fontWeight: 800, color: 'var(--cyan-primary)', fontFamily: 'var(--font-mono)', marginBottom: '4px' }}>
              {leadWorker.worker_id ? `${leadWorker.worker_name} (${leadWorker.worker_id})` : `UNIDENTIFIED (${leadWorker.track_id})`}
            </p>
            <div style={{
              fontSize: '0.7rem',
              fontWeight: 800,
              padding: '4px 8px',
              borderRadius: '6px',
              textAlign: 'center',
              background: frameData?.violations?.length > 0 ? 'rgba(244, 63, 94, 0.2)' : 'rgba(16, 185, 129, 0.2)',
              color: frameData?.violations?.length > 0 ? 'var(--rose-primary)' : 'var(--emerald-primary)'
            }}>
              STATUS: {frameData?.violations?.length > 0 ? 'SAFETY VIOLATION' : leadWorker.compliance_status}
            </div>
          </div>
        )}
      </div>

      {/* Real Telemetry Summary */}
      <div style={{ marginTop: '1rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.85rem' }}>
        <div style={{ padding: '0.8rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>Detected Objects</p>
          <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--cyan-primary)' }}>
            {frameData?.detections?.length ? frameData.detections.map((d) => d.label).join(', ') : 'None in frame'}
          </p>
        </div>

        <div style={{ padding: '0.8rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>ByteTrack / Identity</p>
          <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--amber-primary)', fontFamily: 'var(--font-mono)' }}>
            {leadWorker ? `${leadWorker.track_id} • ${leadWorker.worker_id || 'UNIDENTIFIED'}` : 'Idle'}
          </p>
        </div>

        <div style={{ padding: '0.8rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
          <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>Frame Violations</p>
          <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--rose-primary)' }}>
            {frameData?.violations ? frameData.violations.length : 0}
          </p>
        </div>
      </div>
    </div>
  );
}
