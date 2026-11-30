import React, { useState, useEffect } from 'react';
import { Scan, Download, Image as ImageIcon, Activity, Info, ShieldAlert, AlertCircle, RefreshCw, MapPin } from 'lucide-react';
import api, { resolveMediaUrl } from '../services/api';

export default function ImageAnalysisPage() {
  const [selectedImageName, setSelectedImageName] = useState('real_construction_worker.jpg');
  const [uploadFile, setUploadFile] = useState(null);
  const [inputPreviewUrl, setInputPreviewUrl] = useState(resolveMediaUrl('/media/images/real_construction_worker.jpg'));
  const [fileError, setFileError] = useState('');
  const [loading, setLoading] = useState(false);
  const [analysisResult, setAnalysisResult] = useState(null);
  const [cameras, setCameras] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [recordViolations, setRecordViolations] = useState(false);

  const sampleImages = [
    { name: 'real_construction_worker.jpg', label: 'Real Site Photo (Worker on Site)' },
    { name: 'worker_with_helmet.jpg', label: 'Synthetic: Worker (Helmet & Vest)' },
    { name: 'worker_without_helmet.jpg', label: 'Synthetic: No Helmet' },
    { name: 'worker_without_vest.jpg', label: 'Synthetic: No Vest' },
    { name: 'fire.jpg', label: 'Synthetic: Fire Scene' },
  ];

  useEffect(() => {
    api.get('/cameras/').then((res) => {
      const list = Array.isArray(res.data) ? res.data : (res.data?.results || []);
      setCameras(list);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      if (inputPreviewUrl && inputPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(inputPreviewUrl);
      }
    };
  }, [inputPreviewUrl]);

  const handleSelectSample = (name) => {
    setSelectedImageName(name);
    setUploadFile(null);
    setFileError('');
    setAnalysisResult(null);
    setInputPreviewUrl(resolveMediaUrl(`/media/images/${name}`));
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/bmp'];
    const ext = `.${(file.name.split('.').pop() || '').toLowerCase()}`;
    const validExts = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
    if (!validTypes.includes(file.type.toLowerCase()) && !validExts.includes(ext)) {
      setFileError('Invalid file format. Please upload JPG, PNG, WEBP, or BMP image.');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setFileError('File size exceeds the 15MB maximum limit.');
      return;
    }

    setFileError('');
    setSelectedImageName('');
    setUploadFile(file);
    setAnalysisResult(null);
    setInputPreviewUrl(URL.createObjectURL(file));
  };

  const handleRunAnalysis = async () => {
    if (!uploadFile && !selectedImageName) {
      setFileError('Please select a sample image or upload a photo to analyze.');
      return;
    }

    setLoading(true);
    setFileError('');
    setAnalysisResult(null);

    try {
      let res;
      if (uploadFile) {
        const formData = new FormData();
        formData.append('image', uploadFile);
        if (selectedCameraId) formData.append('camera_id', selectedCameraId);
        formData.append('record_violations', String(recordViolations));
        res = await api.post('/analysis/image/', formData);
      } else {
        res = await api.post('/analysis/image/', {
          image_name: selectedImageName,
          camera_id: selectedCameraId || undefined,
          record_violations: recordViolations,
        });
      }

      if (!res?.data || typeof res.data !== 'object') {
        throw new Error('Received an invalid response format from the analysis API.');
      }

      setAnalysisResult({
        ...res.data,
        detections: Array.isArray(res.data.detections) ? res.data.detections : [],
        violations: Array.isArray(res.data.violations) ? res.data.violations : [],
        workers_analysis: Array.isArray(res.data.workers_analysis) ? res.data.workers_analysis : [],
      });
    } catch (err) {
      const msg =
        err.response?.data?.error ||
        (err.code === 'ECONNABORTED' || err.message === 'Network Error'
          ? 'Backend server is waking up or busy processing. Please wait a few seconds and retry.'
          : err.message) ||
        'Image analysis request failed';
      setFileError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleResetWorkspace = () => {
    setUploadFile(null);
    setAnalysisResult(null);
    setFileError('');
    setSelectedImageName('real_construction_worker.jpg');
    setInputPreviewUrl(resolveMediaUrl('/media/images/real_construction_worker.jpg'));
  };

  const outputImageSrc = analysisResult?.output_image_base64 || resolveMediaUrl(analysisResult?.output_url);

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>AI Static Image Analysis Inspection</h1>
        <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
          Select or upload construction photos to execute YOLOv8 object detection, PPE verification, and bounding box extraction.
        </p>
      </div>

      {/* Control Panel */}
      <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Choose Input Sample Image or Upload</h3>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.85rem' }}>
          {sampleImages.map((item) => {
            const isSelected = selectedImageName === item.name && !uploadFile;
            return (
              <div
                key={item.name}
                onClick={() => handleSelectSample(item.name)}
                className="glass-card-interactive"
                style={{
                  padding: '12px',
                  borderRadius: '12px',
                  cursor: 'pointer',
                  background: isSelected ? 'rgba(6, 182, 212, 0.15)' : 'rgba(255, 255, 255, 0.02)',
                  border: isSelected ? '1px solid var(--cyan-primary)' : '1px solid var(--border-dark)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px'
                }}
              >
                <ImageIcon size={20} color={isSelected ? 'var(--cyan-primary)' : 'var(--text-dark-muted)'} style={{ flexShrink: 0 }} />
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: '0.84rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</p>
                  <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-secondary)' }}>{item.label}</p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Camera Location & Upload Controls */}
        <div className="sv-grid-2" style={{ alignItems: 'center' }}>
          <input
            type="file"
            accept=".jpg,.jpeg,.png,.webp,.bmp,image/jpeg,image/png,image/webp"
            onChange={handleFileChange}
            className="input-field"
            style={{ padding: '8px' }}
          />

          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: 1, minWidth: '180px' }}>
              <MapPin size={16} color="var(--amber-primary)" />
              <select
                value={selectedCameraId}
                onChange={(e) => setSelectedCameraId(e.target.value)}
                className="input-field"
                style={{ fontSize: '0.85rem' }}
              >
                <option value="">No Camera Tag (Ad-hoc Upload)</option>
                {cameras.map((cam) => (
                  <option key={cam.camera_id} value={cam.camera_id}>
                    {cam.camera_id} — {cam.site_id} / {cam.zone}
                  </option>
                ))}
              </select>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', color: 'var(--text-dark-secondary)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={recordViolations}
                onChange={(e) => setRecordViolations(e.target.checked)}
              />
              Log Alerts to DB
            </label>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
          <button onClick={handleRunAnalysis} className="btn-primary" disabled={loading} style={{ flex: 1, minWidth: '220px' }}>
            {loading ? <Activity className="animate-spin" size={18} /> : <Scan size={18} />}
            <span>{loading ? 'Running AI Inference...' : 'Execute YOLOv8 Detection'}</span>
          </button>
          <button onClick={handleResetWorkspace} className="btn-secondary" disabled={loading}>
            <RefreshCw size={16} /> Upload / Reset
          </button>
        </div>

        {fileError && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', padding: '12px 14px', borderRadius: '10px', background: 'rgba(244, 63, 94, 0.12)', border: '1px solid rgba(244, 63, 94, 0.3)', color: 'var(--rose-primary)', fontSize: '0.85rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{fileError}</span>
            </div>
            <button onClick={handleRunAnalysis} className="btn-secondary" style={{ padding: '4px 12px', minHeight: '32px', fontSize: '0.8rem' }}>
              Retry
            </button>
          </div>
        )}
      </div>

      {/* Preview & Annotated Output */}
      <div className={analysisResult ? 'sv-grid-2' : undefined}>
        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Source Input Image</h3>
            <span className="badge badge-cyan">{uploadFile ? uploadFile.name : selectedImageName}</span>
          </div>
          <div style={{ width: '100%', height: 'clamp(240px, 40vw, 360px)', backgroundColor: '#050811', borderRadius: '12px', overflow: 'hidden', border: '1px solid var(--border-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {inputPreviewUrl ? (
              <img src={inputPreviewUrl} alt="Source Preview" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
            ) : (
              <div style={{ color: 'var(--text-dark-muted)', fontSize: '0.85rem' }}>No image selected</div>
            )}
          </div>
        </div>

        {analysisResult && (
          <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>AI Bounding Box Output Image</h3>
              {outputImageSrc && (
                <a
                  href={outputImageSrc}
                  download={`safevision_annotated_${Date.now()}.jpg`}
                  className="btn-secondary"
                  style={{ padding: '6px 12px', minHeight: '34px', fontSize: '0.8rem', textDecoration: 'none' }}
                >
                  <Download size={14} /> Download Annotated
                </a>
              )}
            </div>

            <div style={{ width: '100%', height: 'clamp(240px, 40vw, 360px)', backgroundColor: '#050811', borderRadius: '12px', overflow: 'hidden', border: '1px solid var(--border-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {outputImageSrc ? (
                <img src={outputImageSrc} alt="YOLO Annotated Output" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              ) : (
                <div style={{ color: 'var(--text-dark-muted)', fontSize: '0.85rem' }}>Annotated image preview unavailable.</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Detections & PPE Compliance Breakdown */}
      {analysisResult && (
        <div className="glass-panel" style={{ padding: '1.5rem', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700 }}>Detections & Compliance Analytics</h3>
            <span className="badge badge-emerald">Inference Success</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '1rem' }}>
            <div style={{ padding: '1rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-dark-muted)' }}>Site Safety Score</p>
              <p style={{ fontSize: '1.5rem', fontWeight: 800, color: analysisResult.safety_score >= 80 ? 'var(--emerald-primary)' : 'var(--amber-primary)' }}>
                {analysisResult.safety_score ?? 100}/100
              </p>
            </div>
            <div style={{ padding: '1rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-dark-muted)' }}>Total Objects Detected</p>
              <p style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--cyan-primary)' }}>{analysisResult.total_objects ?? analysisResult.detections.length}</p>
            </div>
            <div style={{ padding: '1rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-dark-muted)' }}>Confirmed Violations</p>
              <p style={{ fontSize: '1.5rem', fontWeight: 800, color: analysisResult.violations.length > 0 ? 'var(--rose-primary)' : 'var(--emerald-primary)' }}>
                {analysisResult.violations.length}
              </p>
            </div>
          </div>

          {analysisResult.detections.length === 0 ? (
            <div style={{ padding: '2rem', textAlign: 'center', background: 'rgba(255,255,255,0.02)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
              <Info size={28} color="var(--text-dark-muted)" style={{ margin: '0 auto 8px' }} />
              <p style={{ fontSize: '0.9rem', fontWeight: 600 }}>Zero Target Objects Detected</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '4px' }}>
                The loaded YOLO model did not detect any objects meeting the confidence threshold.
              </p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: '500px', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                    <th style={{ padding: '10px' }}>Class Label</th>
                    <th style={{ padding: '10px' }}>Confidence</th>
                    <th style={{ padding: '10px' }}>Status</th>
                    <th style={{ padding: '10px' }}>Bounding Box [X1, Y1, X2, Y2]</th>
                  </tr>
                </thead>
                <tbody>
                  {analysisResult.detections.map((det, idx) => {
                    const coords = Array.isArray(det.box) ? det.box : (Array.isArray(det.bbox) ? det.bbox : []);
                    return (
                      <tr key={idx} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                        <td style={{ padding: '10px', fontWeight: 700, color: det.label === 'Worker' ? 'var(--cyan-primary)' : 'var(--text-dark-primary)' }}>
                          {det.label}
                        </td>
                        <td style={{ padding: '10px' }}>
                          <span className={`badge ${det.confidence >= 70 ? 'badge-emerald' : 'badge-amber'}`}>
                            {det.confidence}%
                          </span>
                        </td>
                        <td style={{ padding: '10px', fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>
                          {det.compliance_status || 'Detected'}
                        </td>
                        <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: 'var(--text-dark-secondary)' }}>
                          [{coords.length ? coords.join(', ') : 'N/A'}]
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {analysisResult.violations.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <h4 style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--rose-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ShieldAlert size={16} /> Identified Safety Hazards
              </h4>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {analysisResult.violations.map((v, i) => (
                  <span key={i} className="badge badge-rose" style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
                    {v.type} ({v.severity} Severity)
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
