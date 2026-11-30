import React, { useRef, useState, useEffect } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls, Float } from '@react-three/drei';
import { ShieldCheck } from 'lucide-react';
import * as THREE from 'three';

function SafetyHelmet3D({ animate }) {
  const helmetGroup = useRef();

  useFrame((state) => {
    if (!animate || !helmetGroup.current || document.hidden) return;
    const t = state.clock.getElapsedTime();
    helmetGroup.current.rotation.y = t * 0.4;
    helmetGroup.current.position.y = Math.sin(t * 1.5) * 0.12;
  });

  return (
    <group ref={helmetGroup} scale={1.2}>
      <mesh position={[0, 0.3, 0]}>
        <sphereGeometry args={[0.9, 24, 24, 0, Math.PI * 2, 0, Math.PI * 0.55]} />
        <meshStandardMaterial color="#f59e0b" roughness={0.25} metalness={0.55} />
      </mesh>

      <mesh position={[0, 0.28, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.85, 1.15, 24]} />
        <meshStandardMaterial color="#d97706" roughness={0.35} metalness={0.5} side={THREE.DoubleSide} />
      </mesh>

      <mesh position={[0, 0.4, 0.88]}>
        <boxGeometry args={[0.3, 0.2, 0.1]} />
        <meshStandardMaterial color="#38bdf8" roughness={0.15} metalness={0.85} emissive="#0284c7" emissiveIntensity={0.45} />
      </mesh>
    </group>
  );
}

function ConstructionCrane3D({ animate }) {
  const craneRef = useRef();

  useFrame((state) => {
    if (!animate || !craneRef.current || document.hidden) return;
    craneRef.current.rotation.y = Math.sin(state.clock.getElapsedTime() * 0.3) * 0.25 - 0.5;
  });

  return (
    <group ref={craneRef} position={[-2.8, -1.2, -1.5]} scale={0.7}>
      <mesh position={[0, 2.5, 0]}>
        <boxGeometry args={[0.3, 5, 0.3]} />
        <meshStandardMaterial color="#475569" wireframe />
      </mesh>
      <mesh position={[1.2, 4.8, 0]}>
        <boxGeometry args={[3.2, 0.25, 0.25]} />
        <meshStandardMaterial color="#f59e0b" />
      </mesh>
      <mesh position={[2.2, 3.8, 0]}>
        <cylinderGeometry args={[0.02, 0.02, 2]} />
        <meshStandardMaterial color="#94a3b8" />
      </mesh>
    </group>
  );
}

function ParticleCloud({ animate }) {
  const particlesRef = useRef();
  const count = 24;
  const positions = React.useMemo(() => {
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 9;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 5;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 9;
    }
    return pos;
  }, []);

  useFrame((state) => {
    if (!animate || !particlesRef.current || document.hidden) return;
    particlesRef.current.rotation.y = state.clock.getElapsedTime() * 0.04;
  });

  return (
    <points ref={particlesRef}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" count={count} array={positions} itemSize={3} />
      </bufferGeometry>
      <pointsMaterial size={0.08} color="#06b6d4" transparent opacity={0.55} />
    </points>
  );
}

export default function SafetyScene3D() {
  const [reducedMotion, setReducedMotion] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    const motionMq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const sizeMq = window.matchMedia?.('(max-width: 767px)');

    const updatePrefs = () => {
      setReducedMotion(Boolean(motionMq?.matches));
      setIsCompactViewport(Boolean(sizeMq?.matches));
    };
    updatePrefs();
    motionMq?.addEventListener?.('change', updatePrefs);
    sizeMq?.addEventListener?.('change', updatePrefs);

    try {
      const testCanvas = document.createElement('canvas');
      const gl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl');
      if (!gl) setWebglUnavailable(true);
    } catch {
      setWebglUnavailable(true);
    }

    return () => {
      motionMq?.removeEventListener?.('change', updatePrefs);
      sizeMq?.removeEventListener?.('change', updatePrefs);
    };
  }, []);

  if (webglUnavailable || isCompactViewport) {
    return (
      <div style={{ width: '100%', height: '100%', minHeight: '180px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem', background: 'radial-gradient(circle at center, rgba(6,182,212,0.16), transparent 70%)', borderRadius: '16px' }}>
        <div style={{ width: '76px', height: '76px', borderRadius: '22px', background: 'linear-gradient(135deg, #f59e0b 0%, #06b6d4 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 32px rgba(245, 158, 11, 0.35)' }}>
          <ShieldCheck size={42} color="#ffffff" />
        </div>
        <span style={{ fontSize: '0.8rem', fontWeight: 700, letterSpacing: '0.08em', color: 'var(--cyan-primary)' }}>
          SAFEVISION 3D TELEMETRY CORE
        </span>
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height: '100%', minHeight: '220px', position: 'relative' }}>
      <Canvas
        dpr={[1, 1.5]}
        gl={{ powerPreference: 'low-power', antialias: true }}
        camera={{ position: [0, 1.2, 4], fov: 45 }}
        onCreated={({ gl }) => {
          gl.domElement.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            setWebglUnavailable(true);
          });
        }}
      >
        <ambientLight intensity={0.75} />
        <directionalLight position={[5, 8, 5]} intensity={1.1} color="#ffffff" />
        <pointLight position={[-4, -2, -2]} intensity={0.7} color="#06b6d4" />

        <Float speed={reducedMotion ? 0 : 1.6} rotationIntensity={reducedMotion ? 0 : 0.4} floatIntensity={reducedMotion ? 0 : 0.4}>
          <SafetyHelmet3D animate={!reducedMotion} />
        </Float>

        <ConstructionCrane3D animate={!reducedMotion} />
        <ParticleCloud animate={!reducedMotion} />

        <OrbitControls
          enableZoom={false}
          autoRotate={!reducedMotion}
          autoRotateSpeed={0.7}
          maxPolarAngle={Math.PI / 2}
        />
      </Canvas>
    </div>
  );
}
