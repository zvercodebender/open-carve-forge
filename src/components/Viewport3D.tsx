import { OrbitControls, Grid } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { useMemo } from 'react';
import * as THREE from 'three';

interface Viewport3DProps {
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  vertexBuffer: Float32Array | null;
}

export function Viewport3D({
  stockWidthMm,
  stockHeightMm,
  stockThicknessMm,
  vertexBuffer,
}: Viewport3DProps) {
  const lineGeometry = useMemo(() => {
    const geom = new THREE.BufferGeometry();
    if (vertexBuffer && vertexBuffer.length > 0) {
      geom.setAttribute('position', new THREE.BufferAttribute(vertexBuffer, 3));
    }
    return geom;
  }, [vertexBuffer]);

  return (
    <Canvas
      camera={{
        position: [stockWidthMm * 0.5, -stockHeightMm * 0.9, Math.max(stockWidthMm, stockHeightMm) * 1.1],
        up: [0, 0, 1],
        fov: 45,
        near: 0.1,
        far: 5000,
      }}
    >
      <color attach="background" args={['#090d16']} />
      <ambientLight intensity={0.7} />
      <directionalLight position={[100, -100, 200]} intensity={1.1} />

      {/* Stock Material Block (Top surface at Z = 0) */}
      <mesh position={[stockWidthMm / 2, stockHeightMm / 2, -stockThicknessMm / 2]}>
        <boxGeometry args={[stockWidthMm, stockHeightMm, stockThicknessMm]} />
        <meshStandardMaterial color="#7c5334" roughness={0.75} transparent opacity={0.85} />
      </mesh>

      {/* Computed Toolpath Segments */}
      {vertexBuffer && vertexBuffer.length > 0 && (
        <lineSegments geometry={lineGeometry}>
          <lineBasicMaterial color="#38bdf8" linewidth={2} />
        </lineSegments>
      )}

      <Grid
        rotation={[Math.PI / 2, 0, 0]}
        position={[stockWidthMm / 2, stockHeightMm / 2, -stockThicknessMm]}
        args={[400, 400]}
        cellSize={10}
        sectionSize={50}
        cellColor="#1e293b"
        sectionColor="#334155"
      />
      <OrbitControls target={[stockWidthMm / 2, stockHeightMm / 2, 0]} makeDefault />
    </Canvas>
  );
}
