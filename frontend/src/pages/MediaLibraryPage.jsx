import React, { useState, useEffect } from 'react';
import { Play, Scan, Image as ImageIcon, Video as VideoIcon, X, Activity, Pause } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import api, { resolveMediaUrl } from '../services/api';

export default function MediaLibraryPage() {
  const [media, setMedia] = useState({ videos: [], images: [] });
  const [activeTab, setActiveTab] = useState('videos');
  const [playingVideo, setPlayingVideo] = useState(null);
  const [videoFrameData, setVideoFrameData] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentFrame, setCurrentFrame] = useState(0);
  const navigate = useNavigate();

  useEffect(() => {
    fetchMedia();
  }, []);

  useEffect(() => {
    let interval;
    if (playingVideo && isPlaying) {
      interval = setInterval(() => {
        if (document.hidden) return;
        setCurrentFrame((prev) => {
          const next = (prev + 1) % 60;
          fetchModalFrame(playingVideo.name, next);
          return next;
        });
      }, 450);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [playingVideo, isPlaying]);

  const fetchMedia = async () => {
    try {
      const res = await api.get('/analysis/media/');
      setMedia(res.data);
    } catch (e) {
      console.error('Media fetch error:', e);
    }
  };

  const openVideoModal = (video) => {
    setPlayingVideo(video);
    setIsPlaying(true);
    setCurrentFrame(0);
    fetchModalFrame(video.name, 0);
  };

  const fetchModalFrame = async (videoName, frameNum) => {
    try {
      const res = await api.post('/analysis/video-frame/', {
        video_name: videoName,
        frame_num: frameNum,
      });
      setVideoFrameData(res.data);
    } catch (e) {
      console.error('Failed to fetch modal frame:', e);
    }
  };

  const closeVideoModal = () => {
    setPlayingVideo(null);
    setIsPlaying(false);
    setVideoFrameData(null);
  };

  return (
    <div className="page-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h1 style={{ fontSize: 'clamp(1.35rem, 2.5vw, 1.8rem)', fontWeight: 800 }}>Media Asset Library</h1>
        <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem' }}>
          Browse stored construction site videos, inspection photos, and processed AI outputs.
        </p>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', borderBottom: '1px solid var(--border-dark)', paddingBottom: '1rem' }}>
        <button onClick={() => setActiveTab('videos')} className={activeTab === 'videos' ? 'btn-primary' : 'btn-secondary'} style={{ padding: '8px 16px', fontSize: '0.85rem' }}>
          <VideoIcon size={16} /> Videos ({media.videos.length})
        </button>
        <button onClick={() => setActiveTab('images')} className={activeTab === 'images' ? 'btn-primary' : 'btn-secondary'} style={{ padding: '8px 16px', fontSize: '0.85rem' }}>
          <ImageIcon size={16} /> Inspection Photos ({media.images.length})
        </button>
      </div>

      {activeTab === 'videos' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1.15rem' }}>
          {media.videos.map((v) => (
            <div key={v.name} className="glass-panel glass-card-interactive" style={{ padding: '1.25rem', borderRadius: '18px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1rem' }}>
                <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: 'rgba(6, 182, 212, 0.15)', color: 'var(--cyan-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <VideoIcon size={20} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: '0.88rem', fontWeight: 700, fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.name}</p>
                  <span className="badge badge-amber">Sample Video</span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button onClick={() => openVideoModal(v)} className="btn-secondary" style={{ flex: 1, fontSize: '0.8rem' }}>
                  <Play size={14} /> Play
                </button>
                <button onClick={() => navigate('/monitoring')} className="btn-primary" style={{ padding: '8px 12px', fontSize: '0.8rem' }}>
                  <Scan size={14} /> CCTV AI
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1.15rem' }}>
          {media.images.map((img) => (
            <div key={img.name} className="glass-panel glass-card-interactive" style={{ padding: '1.25rem', borderRadius: '18px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1rem' }}>
                <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: 'rgba(245, 158, 11, 0.15)', color: 'var(--amber-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <ImageIcon size={20} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: '0.88rem', fontWeight: 700, fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{img.name}</p>
                  <span className="badge badge-cyan">Static Image</span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <a href={resolveMediaUrl(img.url)} target="_blank" rel="noreferrer" className="btn-secondary" style={{ flex: 1, textDecoration: 'none', fontSize: '0.8rem' }}>
                  View Image
                </a>
                <button onClick={() => navigate('/image-analysis')} className="btn-primary" style={{ padding: '8px 12px', fontSize: '0.8rem' }}>
                  <Scan size={14} /> Analyze
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {playingVideo && (
        <div className="sv-modal-backdrop">
          <div className="glass-panel sv-modal-card" style={{ maxWidth: '680px' }}>
            <button onClick={closeVideoModal} style={{ position: 'absolute', right: '1.25rem', top: '1.25rem', background: 'none', border: 'none', color: 'var(--text-dark-muted)', cursor: 'pointer' }}>
              <X size={22} />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1rem' }}>
              <VideoIcon color="var(--cyan-primary)" size={22} />
              <h3 style={{ fontSize: '1.1rem', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>{playingVideo.name}</h3>
            </div>

            <div style={{ width: '100%', aspectRatio: '16 / 9', backgroundColor: '#050811', borderRadius: '16px', overflow: 'hidden', border: '1px solid var(--border-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative' }}>
              {videoFrameData?.frame_b64 ? (
                <img src={videoFrameData.frame_b64} alt="Video Frame" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              ) : (
                <div style={{ color: 'var(--text-dark-muted)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                  <Activity className="animate-spin" size={32} color="var(--cyan-primary)" />
                  <p>Loading AI Stream Frames...</p>
                </div>
              )}

              <div style={{ position: 'absolute', bottom: '0.75rem', left: '0.75rem', right: '0.75rem', display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(15, 23, 42, 0.88)', padding: '8px 12px', borderRadius: '10px' }}>
                <button onClick={() => setIsPlaying(!isPlaying)} className="btn-primary" style={{ padding: '6px 12px', minHeight: '34px', fontSize: '0.8rem' }}>
                  {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                  <span>{isPlaying ? 'Pause' : 'Play'}</span>
                </button>
                <span style={{ fontSize: '0.78rem', fontFamily: 'var(--font-mono)', color: 'var(--text-dark-secondary)' }}>
                  Frame: {currentFrame}/60
                </span>
                <button onClick={() => { closeVideoModal(); navigate('/monitoring'); }} className="btn-secondary" style={{ padding: '6px 12px', minHeight: '34px', fontSize: '0.8rem' }}>
                  <Scan size={14} /> CCTV Station
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
