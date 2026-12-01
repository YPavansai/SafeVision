import React, { useState, useEffect } from 'react';
import { Video, Grid, Camera, Wifi, MapPin, Plus, X, Building2, Lock } from 'lucide-react';
import LiveVideoPlayer from '../components/Monitoring/LiveVideoPlayer';
import api from '../services/api';

export default function LiveMonitoringPage() {
  const [selectedVideo, setSelectedVideo] = useState('construction_1.mp4');
  const [customStreamUrl, setCustomStreamUrl] = useState('');
  const [activeStreamType, setActiveStreamType] = useState('prebuilt');
  const [videoList, setVideoList] = useState([
    'construction_1.mp4',
    'construction_2.mp4',
    'helmet_violation.mp4',
    'fire_alert.mp4',
  ]);
  const [sites, setSites] = useState([]);
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [selectedZone, setSelectedZone] = useState('');
  const [cameras, setCameras] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [sessionLocked, setSessionLocked] = useState(false);
  const [showCamModal, setShowCamModal] = useState(false);
  const [camForm, setCamForm] = useState({
    camera_id: '',
    camera_name: '',
    construction_site: '',
    site_id: '',
    camera_type: 'Laptop Webcam',
    building: 'Main Building',
    floor: 'Ground Floor',
    zone: 'Zone 2',
    monitoring_area: 'Structural Assembly Bay',
    purpose: 'ppe_monitoring',
    status: 'Active',
  });

  useEffect(() => {
    fetchMediaList();
    fetchSitesAndCameras();
  }, []);

  const fetchMediaList = async () => {
    try {
      const res = await api.get('/analysis/media/');
      if (res.data.videos && res.data.videos.length > 0) {
        setVideoList(res.data.videos.map((v) => v.name));
      }
    } catch (e) {
      console.error('Media list fetch error:', e);
    }
  };

  const fetchSitesAndCameras = async () => {
    try {
      const [sRes, cRes] = await Promise.all([
        api.get('/sites/'),
        api.get('/cameras/'),
      ]);
      const siteList = Array.isArray(sRes.data) ? sRes.data : (sRes.data?.results || []);
      const camList = Array.isArray(cRes.data) ? cRes.data : (cRes.data?.results || []);
      setSites(siteList);
      setCameras(camList);

      const activeSites = siteList.filter((s) => s.status !== 'Inactive');
      const initialSite = activeSites[0] || siteList[0] || null;
      if (camList.length > 0 && !selectedCameraId) {
        const ppeCam = camList.find((c) => c.purpose === 'ppe_monitoring') || camList[0];
        setSelectedCameraId(ppeCam.camera_id);
        setSelectedSiteId(ppeCam.site_id || initialSite?.site_id || '');
        setSelectedZone(ppeCam.zone || 'General Zone');
      } else if (initialSite && !selectedSiteId) {
        setSelectedSiteId(initialSite.site_id);
        setSelectedZone('General Zone');
      }

      if (initialSite) {
        setCamForm((prev) => ({
          ...prev,
          construction_site: prev.construction_site || String(initialSite.id),
          site_id: prev.site_id || initialSite.site_id,
        }));
      }
    } catch (e) {
      console.error('Sites/Cameras fetch error:', e);
    }
  };

  const handleCameraChange = (camId) => {
    if (sessionLocked) return;
    setSelectedCameraId(camId);
    const cam = cameras.find((c) => c.camera_id === camId);
    if (cam) {
      if (cam.site_id) setSelectedSiteId(cam.site_id);
      if (cam.zone) setSelectedZone(cam.zone);
    }
  };

  const handleSiteChange = (siteId) => {
    if (sessionLocked) return;
    setSelectedSiteId(siteId);
    if (selectedCameraId) {
      const cam = cameras.find((c) => c.camera_id === selectedCameraId);
      if (cam && cam.site_id && cam.site_id !== siteId) {
        const siteCam = cameras.find((c) => c.site_id === siteId && c.purpose === 'ppe_monitoring')
          || cameras.find((c) => c.site_id === siteId);
        setSelectedCameraId(siteCam ? siteCam.camera_id : '');
        setSelectedZone(siteCam?.zone || 'General Zone');
      }
    }
  };

  const handleCreateCamera = async (e) => {
    e.preventDefault();
    try {
      const siteMatch = sites.find((s) => String(s.id) === String(camForm.construction_site));
      const payload = {
        ...camForm,
        construction_site: camForm.construction_site ? Number(camForm.construction_site) : undefined,
        site_id: siteMatch?.site_id || camForm.site_id,
      };
      const res = await api.post('/cameras/', payload);
      setShowCamModal(false);
      setCamForm((prev) => ({
        ...prev,
        camera_id: '',
        camera_name: '',
        building: 'Main Building',
        floor: 'Ground Floor',
        zone: 'Zone 2',
        monitoring_area: 'General Site Perimeter',
      }));
      await fetchSitesAndCameras();
      setSelectedCameraId(res.data.camera_id);
      if (res.data.site_id) setSelectedSiteId(res.data.site_id);
      if (res.data.zone) setSelectedZone(res.data.zone);
    } catch (err) {
      alert(err.response?.data ? JSON.stringify(err.response.data) : 'Failed to register camera.');
    }
  };

  const activeCameraObj = cameras.find((c) => c.camera_id === selectedCameraId) || null;
  const activeSiteObj = sites.find((s) => s.site_id === selectedSiteId) || null;

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div className="sv-page-header">
        <div>
          <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>Live CCTV Safety Monitoring Station</h1>
          <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
            Camera-tagged YOLOv8 PPE inspection, ByteTrack identity tracking, and automated location-aware violation logging.
          </p>
        </div>

        <button onClick={() => setShowCamModal(true)} className="btn-secondary">
          <Plus size={16} /> Register Camera & Zone
        </button>
      </div>

      {/* Site, Camera & Zone Location Bar (locked during active session) */}
      <div className="glass-panel" style={{ padding: '1rem 1.25rem', borderRadius: '16px', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 230px' }}>
            <Building2 size={18} color="var(--cyan-primary)" />
            <select
              aria-label="Monitoring Construction Site"
              value={selectedSiteId}
              disabled={sessionLocked}
              onChange={(e) => handleSiteChange(e.target.value)}
              className="input-field"
              style={{ fontSize: '0.86rem', opacity: sessionLocked ? 0.65 : 1 }}
            >
              <option value="">-- Select Construction Site --</option>
              {sites.filter((s) => s.status !== 'Inactive').map((s) => (
                <option key={s.id} value={s.site_id}>
                  {s.site_name} ({s.site_id})
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 260px' }}>
            <MapPin size={18} color="var(--amber-primary)" />
            <select
              aria-label="Monitoring Camera Profile"
              value={selectedCameraId}
              disabled={sessionLocked}
              onChange={(e) => handleCameraChange(e.target.value)}
              className="input-field"
              style={{ fontSize: '0.86rem', opacity: sessionLocked ? 0.65 : 1 }}
            >
              <option value="">Direct Source (No Camera Tag)</option>
              {cameras.map((cam) => (
                <option key={cam.camera_id} value={cam.camera_id}>
                  {cam.camera_id} — {cam.camera_name} ({cam.camera_type || 'Laptop Webcam'} • {cam.site_id} / {cam.zone})
                </option>
              ))}
            </select>
          </div>

          <div style={{ flex: '0 1 180px' }}>
            <input
              type="text"
              aria-label="Monitoring Zone"
              placeholder="Monitoring Zone"
              value={selectedZone}
              disabled={sessionLocked}
              onChange={(e) => setSelectedZone(e.target.value)}
              className="input-field"
              style={{ fontSize: '0.84rem', opacity: sessionLocked ? 0.65 : 1 }}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.78rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {activeSiteObj && <span className="badge badge-cyan">Site: {activeSiteObj.site_name} ({activeSiteObj.site_id})</span>}
            {activeCameraObj && (
              <span className="badge badge-amber">
                {activeCameraObj.camera_type || 'Laptop Webcam'} • {activeCameraObj.building} • {selectedZone || activeCameraObj.zone}
              </span>
            )}
            {!activeCameraObj && selectedZone && <span className="badge badge-amber">Zone: {selectedZone}</span>}
          </div>

          {sessionLocked && (
            <span className="badge badge-amber" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Lock size={12} /> Session Active — Stop current monitoring session to switch site, camera, or source
            </span>
          )}
        </div>
      </div>

      <div className="sv-grid-monitor">
        <LiveVideoPlayer
          activeStreamType={activeStreamType}
          selectedVideo={activeStreamType === 'prebuilt' ? selectedVideo : ''}
          customStreamUrl={activeStreamType === 'wireless' ? customStreamUrl : ''}
          selectedCameraId={selectedCameraId}
          cameraMetadata={activeCameraObj}
          selectedSiteObj={activeSiteObj}
          selectedZone={selectedZone}
          onMonitoringStateChange={setSessionLocked}
        />

        <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '20px', display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Grid size={18} color="var(--cyan-primary)" /> Monitoring Source
          </h3>

          <div style={{ display: 'flex', gap: '6px' }}>
            {[
              ['prebuilt', 'Pre-built'],
              ['webcam', 'Webcam'],
              ['wireless', 'IP Stream'],
            ].map(([key, label]) => (
              <button
                key={key}
                disabled={sessionLocked}
                onClick={() => !sessionLocked && setActiveStreamType(key)}
                className={activeStreamType === key ? 'btn-primary' : 'btn-secondary'}
                style={{ flex: 1, padding: '6px', minHeight: '36px', fontSize: '0.76rem', opacity: sessionLocked ? 0.6 : 1 }}
              >
                {label}
              </button>
            ))}
          </div>

          {activeStreamType === 'prebuilt' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {videoList.map((vName) => {
                const isSelected = selectedVideo === vName;
                return (
                  <div
                    key={vName}
                    onClick={() => !sessionLocked && setSelectedVideo(vName)}
                    className="glass-card-interactive"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      cursor: sessionLocked ? 'not-allowed' : 'pointer',
                      opacity: sessionLocked && !isSelected ? 0.55 : 1,
                      background: isSelected ? 'rgba(6, 182, 212, 0.15)' : 'rgba(255, 255, 255, 0.02)',
                      border: isSelected ? '1px solid var(--cyan-primary)' : '1px solid var(--border-dark)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                      <Video size={16} color={isSelected ? 'var(--cyan-primary)' : 'var(--text-dark-secondary)'} />
                      <span style={{ fontSize: '0.84rem', fontWeight: isSelected ? 700 : 500, fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {vName}
                      </span>
                    </div>
                    {isSelected && <span className="pulse-dot" />}
                  </div>
                );
              })}
            </div>
          )}

          {activeStreamType === 'webcam' && (
            <div style={{ padding: '1rem', background: 'rgba(6, 182, 212, 0.08)', borderRadius: '12px', border: '1px solid rgba(6, 182, 212, 0.2)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--cyan-primary)', fontWeight: 700, fontSize: '0.85rem', marginBottom: '6px' }}>
                <Camera size={18} /> Laptop Webcam CCTV
              </div>
              <p style={{ fontSize: '0.76rem', color: 'var(--text-dark-secondary)', lineHeight: '1.4' }}>
                Streams webcam frames through YOLOv8 + ByteTrack + Facial Identity verification with selected camera location tags.
              </p>
            </div>
          )}

          {activeStreamType === 'wireless' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-dark-secondary)' }}>
                IP Camera Stream URL (RTSP / HTTP)
              </label>
              <input
                type="text"
                placeholder="http://192.168.1.100:8080/video"
                value={customStreamUrl}
                disabled={sessionLocked}
                onChange={(e) => setCustomStreamUrl(e.target.value)}
                className="input-field"
                style={{ fontSize: '0.84rem' }}
              />
              <button
                disabled={sessionLocked}
                onClick={() => { if (!customStreamUrl) setCustomStreamUrl('http://192.168.1.100:8080/video'); }}
                className="btn-secondary"
                style={{ padding: '8px', fontSize: '0.8rem' }}
              >
                <Wifi size={14} /> Connect Stream Feed
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Register Camera Modal */}
      {showCamModal && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card">
            <button onClick={() => setShowCamModal(false)} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={20} />
            </button>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '1rem' }}>Register Monitoring Source & Location</h2>
            <form onSubmit={handleCreateCamera} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Camera ID (e.g. CAM-05)</label>
                  <input type="text" value={camForm.camera_id} onChange={(e) => setCamForm({ ...camForm, camera_id: e.target.value })} className="input-field" required />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Camera / Source Name</label>
                  <input type="text" value={camForm.camera_name} onChange={(e) => setCamForm({ ...camForm, camera_name: e.target.value })} className="input-field" required />
                </div>
              </div>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Construction Site</label>
                  <select
                    value={camForm.construction_site}
                    onChange={(e) => {
                      const val = e.target.value;
                      const found = sites.find((s) => String(s.id) === String(val));
                      setCamForm({
                        ...camForm,
                        construction_site: val,
                        site_id: found ? found.site_id : camForm.site_id,
                      });
                    }}
                    className="input-field"
                    required
                  >
                    <option value="">-- Select Site --</option>
                    {sites.map((s) => (
                      <option key={s.id} value={s.id}>{s.site_name} ({s.site_id})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Source Type</label>
                  <select value={camForm.camera_type} onChange={(e) => setCamForm({ ...camForm, camera_type: e.target.value })} className="input-field">
                    <option value="Laptop Webcam">Laptop Webcam</option>
                    <option value="Uploaded Video">Uploaded Video</option>
                    <option value="Uploaded Image">Uploaded Image</option>
                    <option value="IP Stream">IP Stream</option>
                  </select>
                </div>
              </div>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Building</label>
                  <input type="text" value={camForm.building} onChange={(e) => setCamForm({ ...camForm, building: e.target.value })} className="input-field" required />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Floor</label>
                  <input type="text" value={camForm.floor} onChange={(e) => setCamForm({ ...camForm, floor: e.target.value })} className="input-field" required />
                </div>
              </div>
              <div className="sv-grid-2">
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Zone</label>
                  <input type="text" value={camForm.zone} onChange={(e) => setCamForm({ ...camForm, zone: e.target.value })} className="input-field" required />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Monitoring Area</label>
                  <input type="text" value={camForm.monitoring_area} onChange={(e) => setCamForm({ ...camForm, monitoring_area: e.target.value })} className="input-field" />
                </div>
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', color: 'var(--text-dark-secondary)' }}>Purpose</label>
                <select value={camForm.purpose} onChange={(e) => setCamForm({ ...camForm, purpose: e.target.value })} className="input-field">
                  <option value="ppe_monitoring">PPE & Safety Monitoring</option>
                  <option value="entry">Entry Gate Attendance</option>
                  <option value="exit">Exit Gate Attendance</option>
                  <option value="both">Entry / Exit Kiosk</option>
                </select>
              </div>
              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button type="button" onClick={() => setShowCamModal(false)} className="btn-secondary" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ flex: 1 }}>Save Camera</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
