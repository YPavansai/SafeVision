import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Play,
  Square,
  Volume2,
  VolumeX,
  Activity,
  Users,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  Camera,
  Terminal,
  RefreshCw,
} from 'lucide-react';
import api from '../../services/api';

const PPE_ROWS = [
  ['helmet', 'Safety Helmet'],
  ['vest', 'Safety Vest'],
  ['gloves', 'Gloves'],
  ['boots', 'Safety Boots'],
];

function getPpeBadgeStyle(displayStatus) {
  if (displayStatus === 'PRESENT') {
    return { background: 'rgba(16, 185, 129, 0.16)', color: 'var(--emerald-primary)', border: '1px solid rgba(16, 185, 129, 0.35)' };
  }
  if (displayStatus === 'MISSING') {
    return { background: 'rgba(244, 63, 94, 0.16)', color: 'var(--rose-primary)', border: '1px solid rgba(244, 63, 94, 0.35)' };
  }
  return { background: 'rgba(245, 158, 11, 0.16)', color: 'var(--amber-primary)', border: '1px solid rgba(245, 158, 11, 0.35)' };
}

function getStatusPillStyle(tone) {
  if (tone === 'emerald') {
    return { background: 'rgba(16, 185, 129, 0.16)', color: 'var(--emerald-primary)', border: '1px solid rgba(16, 185, 129, 0.38)' };
  }
  if (tone === 'rose') {
    return { background: 'rgba(244, 63, 94, 0.16)', color: 'var(--rose-primary)', border: '1px solid rgba(244, 63, 94, 0.38)' };
  }
  if (tone === 'cyan') {
    return { background: 'rgba(6, 182, 212, 0.16)', color: 'var(--cyan-primary)', border: '1px solid rgba(6, 182, 212, 0.38)' };
  }
  return { background: 'rgba(148, 163, 184, 0.14)', color: 'var(--text-dark-secondary)', border: '1px solid rgba(148, 163, 184, 0.28)' };
}

const MAX_AI_RETRIES = 5;

function classifyAiError(err) {
  const status = err?.response?.status;
  const backendMsg = err?.response?.data?.error || err?.response?.data?.detail;
  const rawMsg = backendMsg || err?.message || 'Unknown transport failure';

  if (status === 401 || status === 403) {
    return {
      code: 'AUTHENTICATION FAILED',
      stopRetrying: true,
      detail: `HTTP ${status}: ${rawMsg}`,
    };
  }
  if (err?.code === 'ECONNABORTED' || /timeout|abort/i.test(err?.message || '')) {
    return {
      code: 'REQUEST TIMEOUT',
      stopRetrying: false,
      detail: `Timeout while awaiting AI server response (${rawMsg})`,
    };
  }
  if (status === 502 || status === 503 || status === 504 || !err?.response || rawMsg === 'Network Error') {
    return {
      code: 'BACKEND UNAVAILABLE',
      stopRetrying: false,
      detail: status
        ? `HTTP ${status} from API gateway (${rawMsg})`
        : 'Network Error / connection interrupted while contacting AI backend',
    };
  }
  if (/not initialized|model|yolo|onnx|weights/i.test(rawMsg)) {
    return {
      code: 'MODEL INITIALIZATION FAILED',
      stopRetrying: false,
      detail: `HTTP ${status}: ${rawMsg}`,
    };
  }
  return {
    code: 'FRAME PROCESSING FAILED',
    stopRetrying: false,
    detail: status ? `HTTP ${status}: ${rawMsg}` : rawMsg,
  };
}

export default function LiveVideoPlayer({
  activeStreamType = 'prebuilt',
  selectedVideo = 'construction_1.mp4',
  customStreamUrl = '',
  selectedCameraId = '',
  cameraMetadata = null,
  selectedSiteObj = null,
  selectedZone = '',
  onMonitoringStateChange = null,
}) {
  const [monitoringActive, setMonitoringActive] = useState(false);
  const [cameraConnected, setCameraConnected] = useState(false);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [aiStatus, setAiStatus] = useState('IDLE'); // 'IDLE' | 'ACTIVE' | 'ERROR'
  const [aiError, setAiError] = useState('');
  const [aiErrorCode, setAiErrorCode] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const [webcamError, setWebcamError] = useState('');
  const [currentFrame, setCurrentFrame] = useState(0);
  const [frameData, setFrameData] = useState(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [videoName, setVideoName] = useState(selectedVideo);
  const [selectedTrackKey, setSelectedTrackKey] = useState(null);
  const [stageLogs, setStageLogs] = useState([]);
  const [showDiagnosticsLog, setShowDiagnosticsLog] = useState(false);

  const captureTimerRef = useRef(null);
  const readyPollRef = useRef(null);
  const inFlightRef = useRef(false);
  const abortControllerRef = useRef(null);
  const consecutiveErrorsRef = useRef(0);
  const webcamFrameRef = useRef(0);
  const webcamVideoRef = useRef(null);
  const webcamCanvasRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const webcamSessionRef = useRef(0);
  const monitoringActiveRef = useRef(false);
  const selectedCameraIdRef = useRef(selectedCameraId);
  const selectedSiteRef = useRef(selectedSiteObj);
  const selectedZoneRef = useRef(selectedZone);
  const cameraMetadataRef = useRef(cameraMetadata);
  const monitoringSessionIdRef = useRef(null);
  const resetTrackerNextRef = useRef(true);
  const soundEnabledRef = useRef(soundEnabled);

  useEffect(() => {
    selectedCameraIdRef.current = selectedCameraId;
  }, [selectedCameraId]);

  useEffect(() => {
    selectedSiteRef.current = selectedSiteObj;
  }, [selectedSiteObj]);

  useEffect(() => {
    selectedZoneRef.current = selectedZone;
  }, [selectedZone]);

  useEffect(() => {
    cameraMetadataRef.current = cameraMetadata;
  }, [cameraMetadata]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    if (onMonitoringStateChange) onMonitoringStateChange(monitoringActive);
  }, [monitoringActive, onMonitoringStateChange]);

  const appendStageLog = useCallback((stage, level = 'info') => {
    const ts = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    if (level === 'error') {
      console.error(`[SafeVision Live] ${stage}`);
    } else {
      console.info(`[SafeVision Live] ${stage}`);
    }
    setStageLogs((prev) => [...prev.slice(-19), { id: `${Date.now()}-${Math.random()}`, ts, stage, level }]);
  }, []);

  const clearTimersAndRequests = useCallback(() => {
    if (captureTimerRef.current) {
      clearTimeout(captureTimerRef.current);
      clearInterval(captureTimerRef.current);
      captureTimerRef.current = null;
    }
    if (readyPollRef.current) {
      clearInterval(readyPollRef.current);
      readyPollRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    inFlightRef.current = false;
  }, []);

  const clearOverlayCanvas = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const stopWebcamStream = useCallback((logStop = false) => {
    webcamSessionRef.current += 1;
    monitoringActiveRef.current = false;
    setMonitoringActive(false);
    clearTimersAndRequests();

    const activeStreams = new Set();
    if (streamRef.current) activeStreams.add(streamRef.current);
    if (webcamVideoRef.current?.srcObject) activeStreams.add(webcamVideoRef.current.srcObject);

    activeStreams.forEach((stream) => {
      try {
        stream.getTracks().forEach((track) => {
          track.onended = null;
          track.stop();
        });
      } catch {
        // Ignore already-stopped track errors
      }
    });

    streamRef.current = null;
    if (webcamVideoRef.current) {
      webcamVideoRef.current.onloadedmetadata = null;
      webcamVideoRef.current.onloadeddata = null;
      webcamVideoRef.current.oncanplay = null;
      webcamVideoRef.current.pause();
      webcamVideoRef.current.srcObject = null;
    }

    consecutiveErrorsRef.current = 0;
    setRetryCount(0);
    setCameraConnected(false);
    setVideoPlaying(false);
    setAiStatus('IDLE');
    setAiError('');
    setAiErrorCode('');
    setFrameData(null);
    clearOverlayCanvas();

    if (logStop) {
      appendStageLog('Monitoring stopped: webcam tracks stopped, video.srcObject=null, capture halted.');
    }
  }, [appendStageLog, clearOverlayCanvas, clearTimersAndRequests]);

  const connectWebcamPreview = useCallback(async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const msg = 'Webcam API unavailable in this browser/origin (HTTPS or localhost required).';
      setWebcamError(msg);
      appendStageLog(`Camera error: ${msg}`, 'error');
      return false;
    }

    // Cancel any previous pending connect attempt and clean old stream
    stopWebcamStream(false);
    const mySession = webcamSessionRef.current;
    setWebcamError('');
    setAiError('');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });

      // Effect unmounted or user stopped while permission dialog was open
      if (mySession !== webcamSessionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      appendStageLog('1. Camera permission granted.');
      appendStageLog('2. MediaStream created.');

      streamRef.current = stream;
      setCameraConnected(true);

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (mySession === webcamSessionRef.current) {
            setCameraConnected(false);
            setVideoPlaying(false);
            monitoringActiveRef.current = false;
            setMonitoringActive(false);
            clearTimersAndRequests();
            appendStageLog('Webcam hardware track ended unexpectedly.', 'error');
          }
        };
      }

      const vid = webcamVideoRef.current;
      if (!vid) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setCameraConnected(false);
        appendStageLog('Video element ref was null during stream assignment.', 'error');
        return false;
      }

      vid.srcObject = stream;
      appendStageLog('3. Video element connected (video.srcObject assigned).');

      await new Promise((resolve, reject) => {
        if (vid.readyState >= 1) {
          resolve();
          return;
        }
        const onMeta = () => {
          vid.removeEventListener('loadedmetadata', onMeta);
          vid.removeEventListener('error', onErr);
          resolve();
        };
        const onErr = () => {
          vid.removeEventListener('loadedmetadata', onMeta);
          vid.removeEventListener('error', onErr);
          reject(new Error('Video element failed while loading webcam metadata.'));
        };
        vid.addEventListener('loadedmetadata', onMeta);
        vid.addEventListener('error', onErr);
      });

      if (mySession !== webcamSessionRef.current) {
        return false;
      }
      appendStageLog('4. Video metadata loaded.');

      await vid.play();
      if (mySession !== webcamSessionRef.current) {
        return false;
      }
      appendStageLog('5. Video playback started.');

      const hasDimensions = await new Promise((resolve) => {
        if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          resolve(true);
          return;
        }
        let attempts = 0;
        readyPollRef.current = setInterval(() => {
          attempts += 1;
          if (mySession !== webcamSessionRef.current) {
            clearInterval(readyPollRef.current);
            readyPollRef.current = null;
            resolve(false);
          } else if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
            clearInterval(readyPollRef.current);
            readyPollRef.current = null;
            resolve(true);
          } else if (attempts >= 30) {
            clearInterval(readyPollRef.current);
            readyPollRef.current = null;
            resolve(false);
          }
        }, 100);
      });

      if (!hasDimensions || mySession !== webcamSessionRef.current) {
        if (mySession === webcamSessionRef.current) {
          const dimMsg = 'Webcam stream started with zero video dimensions (readyState < 2).';
          setWebcamError(dimMsg);
          appendStageLog(dimMsg, 'error');
        }
        return false;
      }

      setVideoPlaying(true);
      appendStageLog(`Video dimensions verified (${vid.videoWidth}x${vid.videoHeight}). Live camera visible.`);
      return true;
    } catch (err) {
      if (mySession === webcamSessionRef.current) {
        const msg = err?.message || 'Camera permission denied or device unavailable.';
        setWebcamError(msg);
        setCameraConnected(false);
        setVideoPlaying(false);
        appendStageLog(`Camera initialization failed: ${msg}`, 'error');
      }
      return false;
    }
  }, [appendStageLog, clearTimersAndRequests, stopWebcamStream]);

  const stopBackendSession = useCallback(async () => {
    const sid = monitoringSessionIdRef.current;
    if (!sid) return;
    monitoringSessionIdRef.current = null;
    try {
      await api.post('/monitoring/sessions/stop/', { session_id: sid });
    } catch {
      // Non-fatal session close
    }
  }, []);

  const startBackendSession = useCallback(async (streamTypeOverride = activeStreamType) => {
    const siteCode = selectedSiteRef.current?.site_id || cameraMetadataRef.current?.site_id || '';
    if (!siteCode || monitoringSessionIdRef.current) return;
    const sourceLabel =
      streamTypeOverride === 'webcam'
        ? 'Laptop Webcam'
        : streamTypeOverride === 'wireless'
          ? 'IP Stream'
          : 'Uploaded Video';
    try {
      const res = await api.post('/monitoring/sessions/start/', {
        site_id: siteCode,
        camera_id: selectedCameraIdRef.current || '',
        source_type: sourceLabel,
        zone: selectedZoneRef.current || cameraMetadataRef.current?.zone || 'General Zone',
      });
      if (res.data?.session_id) {
        monitoringSessionIdRef.current = res.data.session_id;
        appendStageLog(`Monitoring session started: ${res.data.session_id} (${res.data.site_name_snapshot || siteCode} / ${res.data.zone || 'General Zone'}).`);
      }
    } catch {
      // Fall back cleanly to site_id / camera_id frame tagging if session creation unavailable
    }
  }, [activeStreamType, appendStageLog]);

  useEffect(() => {
    return () => {
      stopBackendSession();
    };
  }, [stopBackendSession]);

  // Switch between stream sources cleanly without resetting webcam when only camera metadata changes
  useEffect(() => {
    setVideoName(selectedVideo);
    setCurrentFrame(0);
    webcamFrameRef.current = 0;
    setSelectedTrackKey(null);
    setFrameData(null);
    setAiError('');
    setAiStatus('IDLE');
    clearOverlayCanvas();
    stopBackendSession();

    if (activeStreamType === 'webcam') {
      connectWebcamPreview();
      return () => {
        stopWebcamStream(false);
        stopBackendSession();
      };
    }

    stopWebcamStream(false);
    setCameraConnected(true);
    setVideoPlaying(true);
    setMonitoringActive(true);
    monitoringActiveRef.current = true;
    startBackendSession(activeStreamType);

    return () => {
      monitoringActiveRef.current = false;
      clearTimersAndRequests();
      stopBackendSession();
    };
  }, [activeStreamType, selectedVideo, customStreamUrl]);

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

  const handleAiFailure = useCallback((err) => {
    const info = classifyAiError(err);
    const nextFailures = consecutiveErrorsRef.current + 1;
    consecutiveErrorsRef.current = nextFailures;
    setRetryCount(nextFailures);
    setAiStatus('ERROR');
    setAiErrorCode(info.code);

    const reqUrl = `${api.defaults.baseURL || '/api'}/analysis/video-frame/`;
    console.error(`[SafeVision AI] ${info.code} on POST ${reqUrl} (attempt ${nextFailures}/${MAX_AI_RETRIES}): ${info.detail}`);

    if (info.stopRetrying || nextFailures >= MAX_AI_RETRIES) {
      monitoringActiveRef.current = false;
      setMonitoringActive(false);
      clearTimersAndRequests();
      const reason = info.stopRetrying
        ? `${info.detail}. Please sign in again.`
        : `${info.detail}. Auto-retry paused after ${MAX_AI_RETRIES} failures — live camera remains active. Click Start Monitoring to retry.`;
      setAiError(reason);
      appendStageLog(`${info.code}: ${reason}`, 'error');
      return;
    }

    setAiError(`${info.detail} — live camera stays active`);
    appendStageLog(`${info.code} (${nextFailures}/${MAX_AI_RETRIES}): ${info.detail}`, 'error');
  }, [appendStageLog, clearTimersAndRequests]);

  const processWebcamFrame = useCallback(async () => {
    const vid = webcamVideoRef.current;
    if (!monitoringActiveRef.current || inFlightRef.current) return;
    if (!vid || !vid.srcObject || vid.readyState < 2 || vid.videoWidth === 0 || vid.videoHeight === 0) return;

    inFlightRef.current = true;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), 20000);

    try {
      const canvas = webcamCanvasRef.current || (webcamCanvasRef.current = document.createElement('canvas'));
      const scale = Math.min(1, 640 / vid.videoWidth);
      canvas.width = Math.max(1, Math.round(vid.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(vid.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const photoBase64 = canvas.toDataURL('image/jpeg', 0.75);

      const frameIdx = webcamFrameRef.current;
      webcamFrameRef.current = frameIdx + 1;
      const shouldResetTracker = resetTrackerNextRef.current;
      resetTrackerNextRef.current = false;
      appendStageLog(`6. Frame captured (#${frameIdx}, ${canvas.width}x${canvas.height}).`);
      appendStageLog(`7. Frame #${frameIdx} sent to ${api.defaults.baseURL || '/api'}/analysis/video-frame/.`);

      const res = await api.post(
        '/analysis/video-frame/',
        {
          photo_base64: photoBase64,
          frame_num: frameIdx,
          camera_id: selectedCameraIdRef.current || undefined,
          site_id: selectedSiteRef.current?.site_id || cameraMetadataRef.current?.site_id || undefined,
          zone: selectedZoneRef.current || cameraMetadataRef.current?.zone || undefined,
          monitoring_session_id: monitoringSessionIdRef.current || undefined,
          reset_tracker: shouldResetTracker,
          record_violations: true,
          include_frame_b64: false,
        },
        { signal: controller.signal, timeout: 20000 }
      );

      if (!monitoringActiveRef.current) return;

      const data = res.data;
      consecutiveErrorsRef.current = 0;
      setRetryCount(0);
      setCurrentFrame(frameIdx + 1);
      setFrameData(data);
      setAiStatus('ACTIVE');
      setAiError('');
      setAiErrorCode('');

      const diag = data.stage_diagnostics || {};
      appendStageLog(
        `8-13. Backend AI ok: decode=${diag.frame_decoded || 'ok'}, yolo=${diag.yolo || 'ok'}, track=${diag.tracking || 'ok'}, face=${diag.face_recognition || 'skipped'}, ppe=${diag.ppe_evaluation || 'ok'}, db=${diag.violations_saved || 'none'}`
      );

      if (data.violations?.length > 0 && soundEnabledRef.current) {
        playAlertSound();
      }
    } catch (err) {
      if (!monitoringActiveRef.current || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
        return;
      }
      handleAiFailure(err);
    } finally {
      clearTimeout(timeoutId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
    }
  }, [appendStageLog, handleAiFailure]);

  const fetchFrame = async (frameNum, vName, sUrl) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      const shouldResetTracker = resetTrackerNextRef.current;
      resetTrackerNextRef.current = false;
      const res = await api.post(
        '/analysis/video-frame/',
        {
          video_name: vName,
          stream_url: sUrl,
          frame_num: frameNum,
          camera_id: selectedCameraIdRef.current || undefined,
          site_id: selectedSiteRef.current?.site_id || cameraMetadataRef.current?.site_id || undefined,
          zone: selectedZoneRef.current || cameraMetadataRef.current?.zone || undefined,
          monitoring_session_id: monitoringSessionIdRef.current || undefined,
          reset_tracker: shouldResetTracker,
          record_violations: true,
        },
        { signal: controller.signal, timeout: 20000 }
      );
      if (!monitoringActiveRef.current) return;
      consecutiveErrorsRef.current = 0;
      setRetryCount(0);
      setFrameData(res.data);
      setAiStatus('ACTIVE');
      setAiError('');
      setAiErrorCode('');
      if (res.data.violations?.length > 0 && soundEnabledRef.current) {
        playAlertSound();
      }
    } catch (err) {
      if (!monitoringActiveRef.current || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
      handleAiFailure(err);
    } finally {
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
      inFlightRef.current = false;
    }
  };

  // Sequential non-overlapping scheduler with exponential backoff when monitoringActive === true
  useEffect(() => {
    if (!monitoringActive) {
      clearTimersAndRequests();
      return;
    }

    let cancelled = false;
    const tick = async () => {
      if (cancelled || !monitoringActiveRef.current) return;
      if (!document.hidden && !inFlightRef.current) {
        if (activeStreamType === 'webcam') {
          await processWebcamFrame();
        } else {
          const next = (webcamFrameRef.current + 1) % 80;
          webcamFrameRef.current = next;
          setCurrentFrame(next);
          await fetchFrame(next, videoName, customStreamUrl);
        }
      }
      if (!cancelled && monitoringActiveRef.current) {
        const failures = consecutiveErrorsRef.current;
        const nextDelayMs =
          failures > 0 ? Math.min(16000, 1500 * Math.pow(2, failures - 1)) : 700;
        captureTimerRef.current = setTimeout(tick, nextDelayMs);
      }
    };

    tick();
    return () => {
      cancelled = true;
      clearTimersAndRequests();
    };
  }, [monitoringActive, activeStreamType, videoName, customStreamUrl, clearTimersAndRequests, processWebcamFrame]);

  const handleStartMonitoring = async () => {
    consecutiveErrorsRef.current = 0;
    resetTrackerNextRef.current = true;
    webcamFrameRef.current = 0;
    setRetryCount(0);
    setAiError('');
    setAiErrorCode('');
    if (activeStreamType === 'webcam') {
      const vid = webcamVideoRef.current;
      const alreadyStreaming =
        streamRef.current?.active &&
        vid?.srcObject &&
        vid.readyState >= 2 &&
        vid.videoWidth > 0 &&
        vid.videoHeight > 0;

      if (!alreadyStreaming) {
        const ok = await connectWebcamPreview();
        if (!ok) return;
      }
      await startBackendSession('webcam');
      monitoringActiveRef.current = true;
      setMonitoringActive(true);
      appendStageLog('Monitoring started: capturing resized 640px webcam frames (1–1.5 FPS) for YOLO + ByteTrack + ArcFace + PPE.');
    } else {
      await startBackendSession(activeStreamType);
      setCameraConnected(true);
      setVideoPlaying(true);
      monitoringActiveRef.current = true;
      setMonitoringActive(true);
      appendStageLog(`Monitoring started on ${activeStreamType} source.`);
    }
  };

  const handleStopMonitoring = () => {
    stopBackendSession();
    if (activeStreamType === 'webcam') {
      stopWebcamStream(true);
    } else {
      monitoringActiveRef.current = false;
      setMonitoringActive(false);
      setVideoPlaying(false);
      setAiStatus('IDLE');
      clearTimersAndRequests();
      appendStageLog('Monitoring stopped.');
    }
  };

  const trackedWorkers = frameData?.tracked_workers || [];
  const workersAnalysis = frameData?.workers_analysis || [];
  const leadDetConf = frameData?.detections?.[0]?.confidence;
  const caps = frameData?.model_capabilities || {};
  const unsupportedPpe = PPE_ROWS
    .filter(([key]) => {
      const capKey = key === 'vest' ? 'safety_vest' : key;
      return frameData?.model_capabilities && caps[capKey] === false;
    })
    .map(([, label]) => label);

  // Merge tracked worker metadata with detailed PPE evaluation cleanly
  const enrichedWorkers = trackedWorkers.map((tw) => {
    const matchAnalysis = workersAnalysis.find(
      (wa) => wa.track_id === tw.track_id || (wa.worker_code && wa.worker_code === tw.worker_id)
    );
    const hasWorkerId = Boolean(tw.worker_id || matchAnalysis?.worker_code);
    const recStatus =
      tw.recognition_status
      || matchAnalysis?.recognition_status
      || (hasWorkerId ? 'MATCHED' : 'NO FACE DETECTED');
    return {
      ...tw,
      worker_id: tw.worker_id || matchAnalysis?.worker_code || null,
      worker_name: tw.worker_name && tw.worker_name !== 'UNIDENTIFIED'
        ? tw.worker_name
        : (matchAnalysis?.worker_name || 'UNIDENTIFIED'),
      ppe_details: tw.ppe_details || matchAnalysis?.ppe || {},
      missing_ppe: tw.missing_ppe || matchAnalysis?.missing_ppe || [],
      confirmed_violations: tw.confirmed_violations || matchAnalysis?.confirmed_violations || [],
      confidence: tw.confidence ?? matchAnalysis?.confidence ?? leadDetConf ?? 0,
      recognition_status: recStatus,
      recognition_detail: tw.recognition_detail || matchAnalysis?.recognition_detail || '',
      assigned_site_id: tw.assigned_site_id ?? matchAnalysis?.assigned_site_id ?? null,
      assigned_site_name: tw.assigned_site_name ?? matchAnalysis?.assigned_site_name ?? null,
      site_assignment_warning: Boolean(tw.site_assignment_warning ?? matchAnalysis?.site_assignment_warning),
      compliance_status: tw.compliance_status || matchAnalysis?.compliance_status || 'Unverified',
    };
  });

  const activeWorker =
    enrichedWorkers.find((w) => w.track_id === selectedTrackKey) || enrichedWorkers[0] || null;

  // Render transparent live bounding boxes & PPE labels directly over the live <video> in webcam mode
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    const vid = webcamVideoRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (activeStreamType !== 'webcam' || !monitoringActive || !frameData) {
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const cw = canvas.clientWidth || 640;
    const ch = canvas.clientHeight || 360;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    ctx.clearRect(0, 0, cw, ch);

    const srcW = frameData.frame_width || vid?.videoWidth || 640;
    const srcH = frameData.frame_height || vid?.videoHeight || 480;
    if (!srcW || !srcH) return;

    // Account for CSS object-fit: contain scaling
    const scale = Math.min(cw / srcW, ch / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const offsetX = (cw - drawW) / 2;
    const offsetY = (ch - drawH) / 2;

    enrichedWorkers.forEach((w) => {
      if (!Array.isArray(w.box) || w.box.length !== 4) return;
      const [bx1, by1, bx2, by2] = w.box;
      const x = offsetX + bx1 * scale;
      const y = offsetY + by1 * scale;
      const bw = Math.max(8, (bx2 - bx1) * scale);
      const bh = Math.max(8, (by2 - by1) * scale);

      const stroke =
        w.compliance_status === 'Compliant'
          ? '#10b981'
          : w.compliance_status === 'Non-Compliant'
            ? '#f43f5e'
            : '#f59e0b';

      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(x, y, bw, bh);

      const idLabel = w.worker_id
        ? `${w.track_id} | ${w.worker_name} (${w.worker_id})${w.site_assignment_warning ? ' [SITE WARN]' : ''}`
        : `${w.track_id} | ${w.recognition_status === 'NO FACE DETECTED' || w.recognition_status === 'FACE QUALITY LOW' || w.recognition_status === 'PROCESSING ERROR' ? w.recognition_status : 'UNKNOWN WORKER'}`;
      const ppeLine =
        w.missing_ppe?.length > 0
          ? `MISSING: ${w.missing_ppe.join(', ')}`
          : w.compliance_status === 'Compliant'
            ? 'PPE: COMPLIANT'
            : 'PPE: CHECKING';

      ctx.font = 'bold 12px Inter, sans-serif';
      const topWidth = Math.max(ctx.measureText(idLabel).width, ctx.measureText(ppeLine).width) + 14;
      const boxTop = Math.max(4, y - 38);

      ctx.fillStyle = 'rgba(10, 15, 29, 0.88)';
      ctx.fillRect(x, boxTop, topWidth, 34);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(idLabel, x + 7, boxTop + 14);
      ctx.fillStyle = stroke;
      ctx.fillText(ppeLine, x + 7, boxTop + 29);
    });
  }, [activeStreamType, monitoringActive, frameData, enrichedWorkers]);

  return (
    <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px' }}>
      <div className="sv-page-header" style={{ marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <div className={monitoringActive ? 'pulse-dot-danger' : 'pulse-dot'} />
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

          {activeStreamType === 'webcam' && !cameraConnected && (
            <button onClick={() => connectWebcamPreview()} className="btn-secondary" style={{ padding: '6px 12px', minHeight: '36px', fontSize: '0.8rem' }}>
              <Camera size={15} />
              <span>Reconnect Camera</span>
            </button>
          )}

          {!monitoringActive ? (
            <button onClick={handleStartMonitoring} className="btn-primary" style={{ padding: '6px 14px', minHeight: '36px', fontSize: '0.8rem' }}>
              <Play size={15} />
              <span>Start Monitoring</span>
            </button>
          ) : (
            <button
              onClick={handleStopMonitoring}
              className="btn-secondary"
              style={{
                padding: '6px 14px',
                minHeight: '36px',
                fontSize: '0.8rem',
                borderColor: 'rgba(244, 63, 94, 0.5)',
                color: 'var(--rose-primary)',
              }}
            >
              <Square size={14} />
              <span>Stop Monitoring</span>
            </button>
          )}

          <button
            onClick={() => setShowDiagnosticsLog((prev) => !prev)}
            className="btn-secondary"
            title="Toggle Stage Diagnostics Log"
            style={{ padding: '6px 10px', minHeight: '36px', fontSize: '0.78rem' }}
          >
            <Terminal size={15} />
          </button>
        </div>
      </div>

      {/* Explicit Decoupled Live Status Bar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '0.85rem' }}>
        <span style={{ ...getStatusPillStyle(cameraConnected ? 'emerald' : 'muted'), padding: '4px 10px', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
          CAMERA: {cameraConnected ? 'CONNECTED' : 'DISCONNECTED'}
        </span>
        <span style={{ ...getStatusPillStyle(videoPlaying ? 'emerald' : 'muted'), padding: '4px 10px', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
          VIDEO: {videoPlaying ? 'PLAYING' : 'STOPPED'}
        </span>
        <span style={{ ...getStatusPillStyle(aiStatus === 'ACTIVE' ? 'emerald' : aiStatus === 'ERROR' ? 'rose' : 'muted'), padding: '4px 10px', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
          AI PROCESSING: {aiStatus}{aiStatus === 'ERROR' && aiErrorCode ? ` (${aiErrorCode})` : ''}
        </span>
        <span style={{ ...getStatusPillStyle(monitoringActive ? 'cyan' : 'muted'), padding: '4px 10px', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
          MONITORING: {monitoringActive ? 'ACTIVE' : 'STOPPED'}
        </span>
        {(selectedSiteObj?.site_name || cameraMetadata?.site_id) && (
          <span style={{ ...getStatusPillStyle('cyan'), padding: '4px 10px', borderRadius: '999px', fontSize: '0.72rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
            SITE: {selectedSiteObj?.site_name || cameraMetadata?.site_id} • ZONE: {selectedZone || cameraMetadata?.zone || 'General'}
          </span>
        )}
      </div>

      {/* AI Processing Error Banner (non-blocking — live camera video stays visible underneath) */}
      {aiStatus === 'ERROR' && aiError && (
        <div style={{
          marginBottom: '0.85rem',
          padding: '0.75rem 1rem',
          borderRadius: '12px',
          background: 'rgba(244, 63, 94, 0.12)',
          border: '1px solid rgba(244, 63, 94, 0.35)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          fontSize: '0.8rem',
          color: 'var(--rose-primary)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertTriangle size={17} style={{ flexShrink: 0 }} />
            <span><strong>{aiErrorCode || 'AI Processing Warning'}:</strong> {aiError}</span>
          </div>
          {monitoringActive && (
            <span style={{ fontSize: '0.72rem', color: 'var(--text-dark-secondary)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <RefreshCw size={12} /> Backoff retry ({retryCount}/{MAX_AI_RETRIES})
            </span>
          )}
        </div>
      )}

      {/* Honest Model Capability Notice if COCO weights lack native PPE classes */}
      {unsupportedPpe.length > 0 && (
        <div style={{
          marginBottom: '0.85rem',
          padding: '0.75rem 1rem',
          borderRadius: '12px',
          background: 'rgba(245, 158, 11, 0.10)',
          border: '1px solid rgba(245, 158, 11, 0.35)',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '10px',
          fontSize: '0.78rem',
          color: 'var(--amber-primary)',
        }}>
          <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong>Model Capability Notice ({frameData?.model_info?.model_name || 'yolov8n.pt'}):</strong>{' '}
            Person detection &amp; ByteTrack are active, but loaded COCO-80 weights do not include native PPE classes for{' '}
            <strong>{unsupportedPpe.join(', ')}</strong>. Those categories show <strong>UNKNOWN</strong> instead of fabricating violations until PPE-trained weights (<code>ppe_yolov8.pt</code>) are loaded.
          </div>
        </div>
      )}

      {/* Main Stream Viewport: Live <video> Always Visible + Transparent Overlay Canvas */}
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
        justifyContent: 'center',
      }}>
        {/* Unconditionally mounted video element for Webcam so srcObject assignment never sees null */}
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
            display: activeStreamType === 'webcam' ? 'block' : 'none',
            zIndex: 1,
          }}
        />

        {/* Transparent Bounding-Box & PPE Overlay Canvas (never hides live video) */}
        {activeStreamType === 'webcam' && (
          <canvas
            ref={overlayCanvasRef}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 3,
            }}
          />
        )}

        {activeStreamType === 'webcam' ? (
          webcamError ? (
            <div style={{ position: 'relative', zIndex: 4, color: 'var(--rose-primary)', padding: '1.5rem', textAlign: 'center', fontSize: '0.88rem', fontWeight: 600 }}>
              {webcamError}
            </div>
          ) : !cameraConnected ? (
            <div style={{ position: 'relative', zIndex: 4, color: 'var(--text-dark-secondary)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', padding: '1.5rem', textAlign: 'center' }}>
              <Camera size={32} color="var(--text-dark-muted)" />
              <p style={{ fontSize: '0.88rem', fontWeight: 600 }}>Webcam Stopped / Disconnected</p>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-dark-muted)' }}>Click Start Monitoring or Reconnect Camera to resume live feed.</p>
            </div>
          ) : !videoPlaying ? (
            <div style={{ position: 'relative', zIndex: 4, color: 'var(--text-dark-muted)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', padding: '1rem', textAlign: 'center' }}>
              <Activity className="animate-spin" size={30} color="var(--cyan-primary)" />
              <p style={{ fontSize: '0.84rem' }}>Connecting webcam playback &amp; verifying video frames...</p>
            </div>
          ) : null
        ) : frameData?.frame_b64 ? (
          <img src={frameData.frame_b64} alt="Annotated AI Monitoring Stream" style={{ width: '100%', height: '100%', objectFit: 'contain', position: 'relative', zIndex: 2 }} />
        ) : (
          <div style={{ color: 'var(--text-dark-muted)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', padding: '1rem', textAlign: 'center' }}>
            <Activity className="animate-spin" size={32} color="var(--cyan-primary)" />
            <p style={{ fontSize: '0.85rem' }}>{monitoringActive ? 'Initializing AI Safety Stream Pipeline...' : 'Monitoring Stopped.'}</p>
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

      {/* Tracked Workers Selector Strip */}
      <div style={{ marginTop: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.84rem', fontWeight: 700, marginBottom: '0.6rem' }}>
          <Users size={15} color="var(--cyan-primary)" />
          <span>Tracked Workers ({enrichedWorkers.length}) — Click a worker to inspect live PPE compliance</span>
        </div>

        {enrichedWorkers.length === 0 ? (
          <div style={{ padding: '0.75rem 1rem', borderRadius: '10px', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-dark)', fontSize: '0.8rem', color: 'var(--text-dark-muted)' }}>
            No active personnel tracked in current frame.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '0.75rem' }}>
            {enrichedWorkers.map((tw) => {
              const isSelected = activeWorker?.track_id === tw.track_id;
              return (
                <button
                  type="button"
                  key={tw.track_id}
                  onClick={() => setSelectedTrackKey(tw.track_id)}
                  style={{
                    textAlign: 'left',
                    cursor: 'pointer',
                    padding: '0.75rem 0.9rem',
                    borderRadius: '12px',
                    background: isSelected ? 'rgba(6, 182, 212, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                    border: isSelected ? '1px solid var(--cyan-primary)' : '1px solid var(--border-dark)',
                    fontSize: '0.8rem',
                    color: 'inherit',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                    <strong style={{
                      fontFamily: 'var(--font-mono)',
                      color: tw.worker_id
                        ? (tw.site_assignment_warning ? 'var(--amber-primary)' : 'var(--emerald-primary)')
                        : 'var(--amber-primary)',
                    }}>
                      {tw.worker_id
                        ? `${tw.worker_name} (${tw.worker_id})`
                        : `${tw.recognition_status === 'UNKNOWN' ? 'UNKNOWN WORKER' : tw.recognition_status} [${tw.track_id}]`}
                    </strong>
                    <span className={`badge ${tw.compliance_status === 'Compliant' ? 'badge-emerald' : tw.compliance_status === 'Non-Compliant' ? 'badge-rose' : 'badge-amber'}`} style={{ fontSize: '0.65rem' }}>
                      {tw.compliance_status}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-dark-secondary)' }}>
                    Track ID: {tw.track_id} | Rec: {tw.recognition_status} | Conf: {tw.confidence}%
                    {tw.missing_ppe?.length ? ` | Missing: ${tw.missing_ppe.join(', ')}` : ''}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Worker Detailed Live Inspection Card */}
      {activeWorker && (
        <div style={{
          marginTop: '1rem',
          padding: '1rem 1.15rem',
          borderRadius: '14px',
          background: 'rgba(15, 23, 42, 0.55)',
          border: '1px solid var(--border-dark)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '1rem',
        }}>
          <div>
            <h4 style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--cyan-primary)', letterSpacing: '0.04em', marginBottom: '0.5rem' }}>
              WORKER DETAILS
            </h4>
            <div style={{ fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: '4px', color: 'var(--text-dark-secondary)' }}>
              <div>
                Worker ID:{' '}
                <strong style={{
                  fontFamily: 'var(--font-mono)',
                  color: activeWorker.worker_id ? 'var(--emerald-primary)' : 'var(--amber-primary)',
                }}>
                  {activeWorker.worker_id || (activeWorker.recognition_status === 'UNKNOWN' ? 'UNKNOWN WORKER' : activeWorker.recognition_status)}
                </strong>
              </div>
              <div>
                Worker Name:{' '}
                <strong>
                  {activeWorker.worker_id
                    ? activeWorker.worker_name
                    : activeWorker.recognition_status === 'NO FACE DETECTED'
                      ? 'Face Not Visible in Frame'
                      : activeWorker.recognition_status === 'FACE QUALITY LOW'
                        ? 'Face Blurred / Low Quality'
                        : activeWorker.recognition_status === 'PROCESSING ERROR'
                          ? 'Recognition Pipeline Error'
                          : 'Unregistered / Unverified'}
                </strong>
              </div>
              <div>Active Site / Zone: <strong>{selectedSiteObj?.site_name || cameraMetadata?.site_id || 'Unassigned'} / {selectedZone || cameraMetadata?.zone || '-'}</strong></div>
              {activeWorker.worker_id && (
                <div>
                  Assigned Site:{' '}
                  <strong style={{ color: activeWorker.site_assignment_warning ? 'var(--amber-primary)' : 'var(--emerald-primary)' }}>
                    {activeWorker.assigned_site_name
                      ? `${activeWorker.assigned_site_name} (${activeWorker.assigned_site_id})`
                      : 'Unassigned'}
                  </strong>
                </div>
              )}
              <div>Tracking ID: <strong style={{ fontFamily: 'var(--font-mono)' }}>{activeWorker.track_id}</strong></div>
              <div>
                Recognition:{' '}
                <span className={`badge ${
                  activeWorker.recognition_status === 'MATCHED'
                    ? 'badge-emerald'
                    : activeWorker.recognition_status === 'PROCESSING ERROR'
                      ? 'badge-rose'
                      : 'badge-amber'
                }`} style={{ fontSize: '0.7rem' }}>
                  {activeWorker.recognition_status}{activeWorker.identity_confidence ? ` (${activeWorker.identity_confidence}%)` : ''}
                </span>
              </div>
              {activeWorker.recognition_detail && (
                <div style={{ fontSize: '0.74rem', color: activeWorker.site_assignment_warning ? 'var(--amber-primary)' : 'var(--text-dark-muted)' }}>
                  {activeWorker.recognition_detail}
                </div>
              )}
              {frameData?.enrolled_workers_count === 0 && (
                <div style={{ fontSize: '0.74rem', color: 'var(--amber-primary)' }}>
                  0 active face-enrolled workers in registry — activate or enroll workers on Workers page.
                </div>
              )}
              <div>Detection Confidence: <strong>{activeWorker.confidence}%</strong></div>
              <div>
                Compliance Status:{' '}
                <span className={`badge ${activeWorker.compliance_status === 'Compliant' ? 'badge-emerald' : activeWorker.compliance_status === 'Non-Compliant' ? 'badge-rose' : 'badge-amber'}`}>
                  {activeWorker.compliance_status.toUpperCase()}
                </span>
              </div>
            </div>
          </div>

          <div>
            <h4 style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--cyan-primary)', letterSpacing: '0.04em', marginBottom: '0.5rem' }}>
              PPE COMPLIANCE
            </h4>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.79rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '4px 6px' }}>PPE Category</th>
                  <th style={{ padding: '4px 6px' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {PPE_ROWS.map(([key, label]) => {
                  const pObj = activeWorker.ppe_details?.[key];
                  const disp = pObj?.display_status || (typeof activeWorker.ppe?.[key] === 'string' ? activeWorker.ppe[key] : 'UNKNOWN');
                  const pillStyle = getPpeBadgeStyle(disp);
                  return (
                    <tr key={key} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '5px 6px', fontWeight: 600 }}>{label}</td>
                      <td style={{ padding: '5px 6px' }}>
                        <span style={{ ...pillStyle, padding: '2px 8px', borderRadius: '999px', fontSize: '0.7rem', fontWeight: 800 }}>
                          {disp}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div>
            <h4 style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--rose-primary)', letterSpacing: '0.04em', marginBottom: '0.5rem' }}>
              CONFIRMED VIOLATIONS
            </h4>
            {activeWorker.confirmed_violations?.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.82rem', color: 'var(--rose-primary)', fontWeight: 700 }}>
                {activeWorker.confirmed_violations.map((cvItem) => (
                  <li key={cvItem} style={{ marginBottom: '4px' }}>{cvItem}</li>
                ))}
              </ul>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>
                {activeWorker.compliance_status === 'Compliant' ? <ShieldCheck size={16} color="var(--emerald-primary)" /> : <ShieldAlert size={16} color="var(--amber-primary)" />}
                <span>{activeWorker.compliance_status === 'Compliant' ? 'No missing PPE violations.' : 'No confirmed PPE violations detected in frame.'}</span>
              </div>
            )}
          </div>
        </div>
      )}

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
          <p style={{ fontSize: '0.9rem', fontWeight: 700, color: monitoringActive ? 'var(--emerald-primary)' : 'var(--text-dark-secondary)' }}>
            {frameData?.recorded_violations?.length ? `${frameData.recorded_violations.length} Event(s) Synced` : (monitoringActive ? 'Monitoring' : 'Stopped')}
          </p>
        </div>
      </div>

      {/* Stage-by-Stage Pipeline Diagnostic Log */}
      {showDiagnosticsLog && (
        <div style={{
          marginTop: '0.9rem',
          padding: '0.85rem 1rem',
          borderRadius: '12px',
          background: 'rgba(2, 6, 23, 0.85)',
          border: '1px solid var(--border-dark)',
          fontFamily: 'var(--font-mono)',
          fontSize: '0.74rem',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <strong style={{ color: 'var(--cyan-primary)' }}>LIVE MONITORING STAGE DIAGNOSTICS (Stages 1–13)</strong>
            <button
              type="button"
              onClick={() => setStageLogs([])}
              style={{ background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer', fontSize: '0.7rem' }}
            >
              Clear
            </button>
          </div>
          {stageLogs.length === 0 ? (
            <div style={{ color: 'var(--text-dark-muted)' }}>No pipeline events logged yet.</div>
          ) : (
            <div style={{ maxHeight: '160px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '3px' }}>
              {stageLogs.map((entry) => (
                <div key={entry.id} style={{ color: entry.level === 'error' ? 'var(--rose-primary)' : 'var(--text-dark-secondary)' }}>
                  <span style={{ color: 'var(--text-dark-muted)' }}>[{entry.ts}]</span> {entry.stage}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
