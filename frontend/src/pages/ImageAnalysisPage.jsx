import React, { useState, useEffect } from 'react';
import {
  Scan,
  Download,
  Image as ImageIcon,
  Activity,
  Info,
  ShieldAlert,
  AlertCircle,
  RefreshCw,
  MapPin,
  CheckCircle2,
  AlertTriangle,
  Users
} from 'lucide-react';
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
    { name: 'worker_with_helmet.jpg', label: 'Sample: Worker (Helmet & Vest)' },
    { name: 'worker_without_helmet.jpg', label: 'Sample: No Helmet' },
    { name: 'worker_without_vest.jpg', label: 'Sample: No Vest' },
    { name: 'fire.jpg', label: 'Sample: Fire Scene' },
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

      const workersArr = Array.isArray(res.data.workers_analysis) ? res.data.workers_analysis : [];
      const vioArr = Array.isArray(res.data.violations) ? res.data.violations : [];
      const detArr = Array.isArray(res.data.detections) ? res.data.detections : [];
      const fallbackSummary = {
        total_workers: workersArr.length,
        compliant_workers: workersArr.filter((w) => w.compliance_status === 'Compliant').length,
        non_compliant_workers: workersArr.filter((w) => w.compliance_status === 'Non-Compliant').length,
        uncertain_workers: workersArr.filter((w) => !['Compliant', 'Non-Compliant'].includes(w.compliance_status)).length,
        total_violations: vioArr.length,
        violation_categories: vioArr.reduce((acc, v) => {
          acc[v.type] = (acc[v.type] || 0) + 1;
          return acc;
        }, {}),
      };

      setAnalysisResult({
        ...res.data,
        detections: detArr,
        violations: vioArr,
        workers_analysis: workersArr,
        summary: res.data.summary || fallbackSummary,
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
  const caps = analysisResult?.model_capabilities || {};
  const unsupportedPpe = ['helmet', 'safety_vest', 'gloves', 'boots'].filter((k) => caps[k] === false);
  const summary = analysisResult?.summary || {};

  const statusBadgeClass = (status) => {
    if (status === 'Compliant') return 'badge-emerald';
    if (status === 'Non-Compliant' || status === 'Missing') return 'badge-rose';
    return 'badge-amber';
  };

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>AI Static Image Analysis Inspection</h1>
        <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
          YOLOv8 object detection, person-to-PPE spatial association, and compliance audit (Green: Compliant, Red: Violation, Yellow: Uncertain / Needs Review).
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

      {/* Compliance Results, Model Capabilities & Worker Audit */}
      {analysisResult && (
        <div className="glass-panel" style={{ padding: '1.5rem', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700 }}>Worker Compliance & PPE Violation Audit</h3>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {analysisResult.model_info && (
                <span className="badge badge-cyan">
                  Model: {analysisResult.model_info.model_name} ({analysisResult.model_info.total_classes} classes)
                </span>
              )}
              <span className="badge badge-emerald">Inference Complete</span>
            </div>
          </div>

          {/* Transparent Model Capability Notice */}
          {unsupportedPpe.length > 0 && (
            <div style={{ padding: '0.9rem 1.1rem', borderRadius: '12px', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.35)', display: 'flex', alignItems: 'flex-start', gap: '10px', fontSize: '0.84rem' }}>
              <AlertTriangle size={18} color="var(--amber-primary)" style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <strong style={{ color: 'var(--amber-primary)' }}>Model Weights Capability Notice (YELLOW — Needs Review):</strong>{' '}
                Loaded weights (<code>{analysisResult.model_info?.model_name || 'yolov8n.pt'}</code>) contain general COCO classes and do not include native class heads for{' '}
                <strong>{unsupportedPpe.map((c) => c.replace('_', ' ')).join(', ')}</strong>. SafeVision marks unsupported PPE checks as <strong>Unverified / Needs Review</strong> instead of fabricating detections. Set <code>YOLO_MODEL_PATH</code> (or place custom PPE weights <code>best.pt</code> / <code>ppe_yolov8.pt</code> in <code>backend/</code>) for full PPE violation classification.
              </div>
            </div>
          )}

          {/* KPI Summary Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.85rem' }}>
            <div style={{ padding: '0.95rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
              <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>Total Workers</p>
              <p style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--cyan-primary)' }}>{summary.total_workers ?? 0}</p>
            </div>
            <div style={{ padding: '0.95rem', background: 'rgba(16, 185, 129, 0.08)', borderRadius: '12px', border: '1px solid rgba(16, 185, 129, 0.25)' }}>
              <p style={{ fontSize: '0.74rem', color: 'var(--emerald-primary)' }}>Compliant (Green)</p>
              <p style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--emerald-primary)' }}>{summary.compliant_workers ?? 0}</p>
            </div>
            <div style={{ padding: '0.95rem', background: 'rgba(244, 63, 94, 0.08)', borderRadius: '12px', border: '1px solid rgba(244, 63, 94, 0.25)' }}>
              <p style={{ fontSize: '0.74rem', color: 'var(--rose-primary)' }}>Violations (Red)</p>
              <p style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--rose-primary)' }}>{summary.non_compliant_workers ?? 0} Workers / {summary.total_violations ?? 0} Alerts</p>
            </div>
            <div style={{ padding: '0.95rem', background: 'rgba(245, 158, 11, 0.08)', borderRadius: '12px', border: '1px solid rgba(245, 158, 11, 0.25)' }}>
              <p style={{ fontSize: '0.74rem', color: 'var(--amber-primary)' }}>Needs Review (Yellow)</p>
              <p style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--amber-primary)' }}>{summary.uncertain_workers ?? 0}</p>
            </div>
            <div style={{ padding: '0.95rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
              <p style={{ fontSize: '0.74rem', color: 'var(--text-dark-muted)' }}>Safety Score</p>
              <p style={{ fontSize: '1.45rem', fontWeight: 800, color: analysisResult.safety_score >= 80 ? 'var(--emerald-primary)' : 'var(--rose-primary)' }}>
                {analysisResult.safety_score ?? 100}/100
              </p>
            </div>
          </div>

          {/* Per-Worker PPE Audit Breakdown */}
          {analysisResult.workers_analysis.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <h4 style={{ fontSize: '0.95rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Users size={16} color="var(--cyan-primary)" /> Per-Worker PPE Compliance Assessment
              </h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.85rem' }}>
                {analysisResult.workers_analysis.map((w, idx) => (
                  <div key={idx} style={{ padding: '1rem', borderRadius: '14px', background: 'rgba(255, 255, 255, 0.03)', border: '1px solid var(--border-dark)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem', gap: '8px' }}>
                      <strong style={{ fontSize: '0.9rem' }}>
                        {w.worker_name && w.worker_name !== 'UNIDENTIFIED'
                          ? `${w.worker_name} (${w.worker_code})`
                          : `Worker #${w.worker_id} (Unidentified)`}
                      </strong>
                      <span className={`badge ${statusBadgeClass(w.compliance_status)}`}>
                        {w.compliance_status} ({w.confidence}%)
                      </span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', fontSize: '0.78rem' }}>
                      {['helmet', 'vest', 'gloves', 'boots'].map((part) => {
                        const info = w.ppe?.[part] || { status: 'Unverified' };
                        return (
                          <div key={part} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '5px 8px', borderRadius: '8px', background: 'rgba(0,0,0,0.2)' }}>
                            <span style={{ textTransform: 'capitalize', color: 'var(--text-dark-secondary)' }}>{part}</span>
                            <span className={`badge ${statusBadgeClass(info.status)}`} style={{ fontSize: '0.65rem', padding: '2px 7px' }}>
                              {info.display_status || info.status}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Confirmed Violations */}
          {analysisResult.violations.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <h4 style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--rose-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ShieldAlert size={16} /> Confirmed PPE & Safety Violations
              </h4>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {analysisResult.violations.map((v, i) => (
                  <span key={i} className="badge badge-rose" style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
                    {v.type} — {v.worker_name && v.worker_name !== 'UNIDENTIFIED' ? v.worker_name : v.worker_id} ({v.severity})
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div style={{ padding: '0.85rem 1rem', borderRadius: '12px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem' }}>
              <CheckCircle2 size={18} color="var(--emerald-primary)" />
              <span>
                {unsupportedPpe.length > 0
                  ? 'No confirmed violations from supported model classes; PPE classes require custom PPE weights (marked Needs Review above).'
                  : 'Zero PPE safety violations confirmed in this image.'}
              </span>
            </div>
          )}

          {/* Detections Table */}
          {analysisResult.detections.length === 0 ? (
            <div style={{ padding: '1.5rem', textAlign: 'center', background: 'rgba(255,255,255,0.02)', borderRadius: '12px', border: '1px solid var(--border-dark)' }}>
              <Info size={26} color="var(--text-dark-muted)" style={{ margin: '0 auto 8px' }} />
              <p style={{ fontSize: '0.9rem', fontWeight: 600 }}>Zero Target Objects Detected</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-dark-secondary)', marginTop: '4px' }}>
                The loaded YOLO model did not detect any objects meeting the confidence threshold (note: synthetic line-art sample drawings may not trigger real-photo weights).
              </p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: '500px', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                    <th style={{ padding: '10px' }}>Class Label</th>
                    <th style={{ padding: '10px' }}>Confidence</th>
                    <th style={{ padding: '10px' }}>Compliance Status</th>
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
                        <td style={{ padding: '10px', fontSize: '0.8rem' }}>
                          {det.compliance_status ? (
                            <span className={`badge ${statusBadgeClass(det.compliance_status)}`}>{det.compliance_status}</span>
                          ) : (
                            <span style={{ color: 'var(--text-dark-secondary)' }}>Detected</span>
                          )}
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
        </div>
      )}
    </div>
  );
}
