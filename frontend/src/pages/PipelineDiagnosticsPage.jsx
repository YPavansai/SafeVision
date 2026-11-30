import React, { useState, useEffect } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, XCircle, HelpCircle, ShieldCheck } from 'lucide-react';
import api from '../services/api';

function StatusBadge({ status }) {
  if (status === 'PASS') {
    return (
      <span className="badge badge-emerald" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        <CheckCircle2 size={13} /> PASS
      </span>
    );
  }
  if (status === 'FAIL') {
    return (
      <span className="badge badge-rose" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        <XCircle size={13} /> FAIL
      </span>
    );
  }
  if (status === 'NOT CONFIGURED') {
    return (
      <span className="badge badge-amber" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        <AlertTriangle size={13} /> NOT CONFIGURED
      </span>
    );
  }
  return (
    <span className="badge badge-cyan" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
      <HelpCircle size={13} /> {status || 'NOT TESTED'}
    </span>
  );
}

export default function PipelineDiagnosticsPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    runDiagnostics();
  }, []);

  const runDiagnostics = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/system/pipeline-diagnostics/');
      setData(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to run pipeline diagnostics.');
    } finally {
      setLoading(false);
    }
  };

  const checks = data?.checks || [];
  const ppeCaps = data?.supported_ppe_categories || {};

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div className="sv-page-header">
        <div>
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>End-to-End Pipeline Diagnostics</h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Real functional verification of Worker DB, YuNet + ArcFace biometrics, YOLOv8 + ByteTrack, PPE evaluation, Violation DB, and Reports.
          </p>
        </div>

        <button onClick={runDiagnostics} disabled={loading} className="btn-primary">
          <RefreshCw size={17} className={loading ? 'animate-spin' : ''} />
          <span>{loading ? 'Running Live Checks...' : 'Re-Run Diagnostics'}</span>
        </button>
      </div>

      {error && (
        <div style={{ padding: '1rem', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.14)', border: '1px solid rgba(244, 63, 94, 0.35)', color: 'var(--rose-primary)', fontWeight: 600 }}>
          {error}
        </div>
      )}

      {data && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
            <div className="glass-panel" style={{ padding: '1.1rem', borderRadius: '16px' }}>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-dark-muted)', fontWeight: 600 }}>Loaded YOLO Model</div>
              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--cyan-primary)', fontFamily: 'var(--font-mono)', marginTop: '4px' }}>
                {data.loaded_yolo_model}
              </div>
            </div>
            <div className="glass-panel" style={{ padding: '1.1rem', borderRadius: '16px' }}>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-dark-muted)', fontWeight: 600 }}>Face Biometric Engine</div>
              <div style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--emerald-primary)', marginTop: '4px' }}>
                {data.face_model?.model_name || 'YuNet + ArcFace'} ({data.face_model?.embedding_dim || 512}-d)
              </div>
            </div>
            <div className="glass-panel" style={{ padding: '1.1rem', borderRadius: '16px' }}>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-dark-muted)', fontWeight: 600 }}>PPE Class Support</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '6px' }}>
                {Object.entries(ppeCaps).map(([cat, supported]) => (
                  <span key={cat} className={`badge ${supported ? 'badge-emerald' : 'badge-amber'}`} style={{ fontSize: '0.66rem' }}>
                    {cat}: {supported ? 'YES' : 'NO'}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="glass-panel" style={{ padding: 'clamp(1rem, 2.5vw, 1.5rem)', borderRadius: '20px', overflowX: 'auto' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '1rem' }}>
              <ShieldCheck size={18} color="var(--cyan-primary)" />
              <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Component Health Matrix ({checks.length} Checks)</h3>
            </div>
            <table style={{ width: '100%', minWidth: '720px', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-dark)', color: 'var(--text-dark-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '10px' }}>Pipeline Component</th>
                  <th style={{ padding: '10px' }}>Status</th>
                  <th style={{ padding: '10px' }}>Measured Metric</th>
                  <th style={{ padding: '10px' }}>Diagnostic Finding</th>
                </tr>
              </thead>
              <tbody>
                {checks.map((item) => (
                  <tr key={item.component} style={{ borderBottom: '1px solid var(--border-dark)' }}>
                    <td style={{ padding: '10px', fontWeight: 700 }}>{item.component}</td>
                    <td style={{ padding: '10px' }}><StatusBadge status={item.status} /></td>
                    <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: 'var(--cyan-primary)' }}>{item.metric}</td>
                    <td style={{ padding: '10px', color: 'var(--text-dark-secondary)' }}>{item.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
