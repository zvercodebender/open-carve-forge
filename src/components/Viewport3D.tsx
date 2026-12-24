import { Grid, OrbitControls } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { getWorkOriginOffsetMm } from '../cam/post/grbl';
import { Contour2D, MOVE_RAPID, WorkOrigin } from '../cam/types';

export interface Viewport3DProps {
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  maxCutDepthMm: number;
  origin: WorkOrigin;
  contours: Contour2D[];
  vertexBuffer: Float32Array | null;
  moveTypeBuffer: Uint8Array | null;
  simWidth: number;
  simHeight: number;
  simHeights: Float32Array | null;
}

/**
 * Maps cutting depth ratio t in [0, 1] (0 = surface, 1 = maxCutDepth) to an RGB color:
 * shallow cyan/emerald -> mid sky-blue -> deep indigo/magenta.
 */
function depthToRgb(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.5) {
    const k = c * 2;
    return [
      0.13 + (0.22 - 0.13) * k,
      0.88 + (0.74 - 0.88) * k,
      0.72 + (0.98 - 0.72) * k,
    ];
  }
  const k = (c - 0.5) * 2;
  return [
    0.22 + (0.85 - 0.22) * k,
    0.74 + (0.27 - 0.74) * k,
    0.98 + (0.94 - 0.98) * k,
  ];
}

function CarvedWoodStock({
  stockWidthMm,
  stockHeightMm,
  stockThicknessMm,
  maxCutDepthMm,
  simWidth,
  simHeight,
  simHeights,
  showCarvedSurface,
}: {
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  maxCutDepthMm: number;
  simWidth: number;
  simHeight: number;
  simHeights: Float32Array | null;
  showCarvedSurface: boolean;
}) {
  const topGeometry = useMemo(() => {
    if (!showCarvedSurface || !simHeights || simWidth < 2 || simHeight < 2) {
      return null;
    }

    const geom = new THREE.PlaneGeometry(
      stockWidthMm,
      stockHeightMm,
      simWidth - 1,
      simHeight - 1
    );
    const pos = geom.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const depthNorm = Math.max(0.5, Math.abs(maxCutDepthMm));

    // PlaneGeometry orders vertices top-to-bottom (row 0 at +Y, row simHeight-1 at -Y)
    // while simHeights is row-major with iy = 0 at Y = 0 and iy = simHeight - 1 at Y = stockHeightMm
    for (let row = 0; row < simHeight; row++) {
      const simRow = simHeight - 1 - row;
      for (let col = 0; col < simWidth; col++) {
        const vIdx = row * simWidth + col;
        const z = simHeights[simRow * simWidth + col] ?? 0;
        pos.setZ(vIdx, z);

        // Subtle procedural wood grain along X
        const grain = 0.03 * Math.sin(row * 0.45 + Math.sin(col * 0.12) * 1.6);

        let r: number;
        let g: number;
        let b: number;
        if (z < -0.015) {
          // Carved surface: fresh warm-dark exposed wood grain deepening with cut depth
          const d = Math.min(1, Math.abs(z) / depthNorm);
          r = 0.52 - 0.24 * d + grain;
          g = 0.32 - 0.17 * d + grain * 0.7;
          b = 0.16 - 0.09 * d + grain * 0.4;
        } else {
          // Top uncarved hardwood board
          r = 0.69 + grain;
          g = 0.48 + grain * 0.8;
          b = 0.30 + grain * 0.5;
        }

        colors[vIdx * 3] = Math.max(0, Math.min(1, r));
        colors[vIdx * 3 + 1] = Math.max(0, Math.min(1, g));
        colors[vIdx * 3 + 2] = Math.max(0, Math.min(1, b));
      }
    }

    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.computeVertexNormals();
    return geom;
  }, [stockWidthMm, stockHeightMm, maxCutDepthMm, simWidth, simHeight, simHeights, showCarvedSurface]);

  useEffect(() => {
    return () => {
      topGeometry?.dispose();
    };
  }, [topGeometry]);

  const skirtHeight = Math.max(0.2, stockThicknessMm);

  return (
    <group>
      {/* Solid board base/sides underneath carved top surface */}
      {topGeometry ? (
        <>
          <mesh
            position={[stockWidthMm / 2, stockHeightMm / 2, 0]}
            geometry={topGeometry}
          >
            <meshStandardMaterial
              vertexColors
              roughness={0.72}
              metalness={0.04}
              side={THREE.DoubleSide}
            />
          </mesh>
          {/* Four outer perimeter walls + bottom cap so carved pockets never Z-fight with a solid box */}
          <mesh position={[stockWidthMm / 2, 0, -skirtHeight / 2]}>
            <boxGeometry args={[stockWidthMm, 0.4, skirtHeight]} />
            <meshStandardMaterial color="#6e472b" roughness={0.85} />
          </mesh>
          <mesh position={[stockWidthMm / 2, stockHeightMm, -skirtHeight / 2]}>
            <boxGeometry args={[stockWidthMm, 0.4, skirtHeight]} />
            <meshStandardMaterial color="#6e472b" roughness={0.85} />
          </mesh>
          <mesh position={[0, stockHeightMm / 2, -skirtHeight / 2]}>
            <boxGeometry args={[0.4, stockHeightMm, skirtHeight]} />
            <meshStandardMaterial color="#5d3b22" roughness={0.85} />
          </mesh>
          <mesh position={[stockWidthMm, stockHeightMm / 2, -skirtHeight / 2]}>
            <boxGeometry args={[0.4, stockHeightMm, skirtHeight]} />
            <meshStandardMaterial color="#5d3b22" roughness={0.85} />
          </mesh>
          <mesh position={[stockWidthMm / 2, stockHeightMm / 2, -skirtHeight]}>
            <boxGeometry args={[stockWidthMm, stockHeightMm, 0.4]} />
            <meshStandardMaterial color="#4a2e1a" roughness={0.9} />
          </mesh>
        </>
      ) : (
        <mesh position={[stockWidthMm / 2, stockHeightMm / 2, -stockThicknessMm / 2]}>
          <boxGeometry args={[stockWidthMm, stockHeightMm, stockThicknessMm]} />
          <meshStandardMaterial color="#7c5334" roughness={0.75} transparent opacity={0.65} />
        </mesh>
      )}
    </group>
  );
}

function ToolpathLayers({
  vertexBuffer,
  moveTypeBuffer,
  maxCutDepthMm,
  showCuts,
  showRapids,
}: {
  vertexBuffer: Float32Array | null;
  moveTypeBuffer: Uint8Array | null;
  maxCutDepthMm: number;
  showCuts: boolean;
  showRapids: boolean;
}) {
  const { cutGeometry, rapidGeometry } = useMemo(() => {
    if (!vertexBuffer || vertexBuffer.length === 0) {
      return { cutGeometry: null, rapidGeometry: null };
    }

    const segCount = Math.floor(vertexBuffer.length / 6);
    const cutPos: number[] = [];
    const cutCol: number[] = [];
    const rapidPos: number[] = [];
    const depthDenom = Math.max(0.5, Math.abs(maxCutDepthMm));

    for (let i = 0; i < segCount; i++) {
      const off = i * 6;
      const x1 = vertexBuffer[off];
      const y1 = vertexBuffer[off + 1];
      const z1 = vertexBuffer[off + 2];
      const x2 = vertexBuffer[off + 3];
      const y2 = vertexBuffer[off + 4];
      const z2 = vertexBuffer[off + 5];

      const isRapid = moveTypeBuffer ? moveTypeBuffer[i] === MOVE_RAPID : false;

      if (isRapid) {
        rapidPos.push(x1, y1, z1, x2, y2, z2);
      } else {
        cutPos.push(x1, y1, z1, x2, y2, z2);
        const [r1, g1, b1] = depthToRgb(Math.max(0, -z1) / depthDenom);
        const [r2, g2, b2] = depthToRgb(Math.max(0, -z2) / depthDenom);
        cutCol.push(r1, g1, b1, r2, g2, b2);
      }
    }

    let cGeom: THREE.BufferGeometry | null = null;
    if (cutPos.length > 0) {
      cGeom = new THREE.BufferGeometry();
      cGeom.setAttribute('position', new THREE.Float32BufferAttribute(cutPos, 3));
      cGeom.setAttribute('color', new THREE.Float32BufferAttribute(cutCol, 3));
    }

    let rGeom: THREE.BufferGeometry | null = null;
    if (rapidPos.length > 0) {
      rGeom = new THREE.BufferGeometry();
      rGeom.setAttribute('position', new THREE.Float32BufferAttribute(rapidPos, 3));
      // Required by Three.js LineDashedMaterial to compute dash lengths
      const lineDistances = new Float32Array(rapidPos.length / 3);
      for (let i = 0; i < rapidPos.length; i += 6) {
        const len = Math.hypot(
          rapidPos[i + 3] - rapidPos[i],
          rapidPos[i + 4] - rapidPos[i + 1],
          rapidPos[i + 5] - rapidPos[i + 2]
        );
        const idx = i / 3;
        lineDistances[idx] = 0;
        lineDistances[idx + 1] = len;
      }
      rGeom.setAttribute('lineDistance', new THREE.BufferAttribute(lineDistances, 1));
    }

    return { cutGeometry: cGeom, rapidGeometry: rGeom };
  }, [vertexBuffer, moveTypeBuffer, maxCutDepthMm]);

  useEffect(() => {
    return () => {
      cutGeometry?.dispose();
      rapidGeometry?.dispose();
    };
  }, [cutGeometry, rapidGeometry]);

  return (
    <group>
      {showCuts && cutGeometry && (
        <lineSegments geometry={cutGeometry}>
          <lineBasicMaterial vertexColors transparent opacity={0.95} />
        </lineSegments>
      )}
      {showRapids && rapidGeometry && (
        <lineSegments geometry={rapidGeometry}>
          <lineDashedMaterial
            color="#f97316"
            dashSize={2.5}
            gapSize={1.5}
            transparent
            opacity={0.85}
          />
        </lineSegments>
      )}
    </group>
  );
}

function ContourOverlay({
  contours,
  visible,
}: {
  contours: Contour2D[];
  visible: boolean;
}) {
  const geometry = useMemo(() => {
    if (!visible || contours.length === 0) return null;
    const verts: number[] = [];
    const zLift = 0.08;

    for (const c of contours) {
      const pts = c.points;
      if (pts.length < 2) continue;
      for (let i = 0; i < pts.length - 1; i++) {
        verts.push(pts[i].x, pts[i].y, zLift, pts[i + 1].x, pts[i + 1].y, zLift);
      }
      if (c.closed && pts.length > 2) {
        const last = pts[pts.length - 1];
        const first = pts[0];
        verts.push(last.x, last.y, zLift, first.x, first.y, zLift);
      }
    }

    if (verts.length === 0) return null;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    return geom;
  }, [contours, visible]);

  useEffect(() => {
    return () => {
      geometry?.dispose();
    };
  }, [geometry]);

  if (!visible || !geometry) return null;

  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial color="#facc15" transparent opacity={0.9} />
    </lineSegments>
  );
}

function WorkOriginGizmo({
  stockWidthMm,
  stockHeightMm,
  origin,
  visible,
}: {
  stockWidthMm: number;
  stockHeightMm: number;
  origin: WorkOrigin;
  visible: boolean;
}) {
  const { offsetX, offsetY } = getWorkOriginOffsetMm(stockWidthMm, stockHeightMm, origin);
  const axisLen = Math.max(8, Math.min(20, Math.min(stockWidthMm, stockHeightMm) * 0.16));

  const gizmoGeometries = useMemo(() => {
    const mkAxis = (x2: number, y2: number, z2: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.15, x2, y2, z2], 3));
      return g;
    };
    return {
      x: mkAxis(axisLen, 0, 0.15),
      y: mkAxis(0, axisLen, 0.15),
      z: mkAxis(0, 0, axisLen * 0.8 + 0.15),
    };
  }, [axisLen]);

  useEffect(() => {
    return () => {
      gizmoGeometries.x.dispose();
      gizmoGeometries.y.dispose();
      gizmoGeometries.z.dispose();
    };
  }, [gizmoGeometries]);

  if (!visible) return null;

  return (
    <group position={[offsetX, offsetY, 0]}>
      <lineSegments geometry={gizmoGeometries.x}>
        <lineBasicMaterial color="#ef4444" />
      </lineSegments>
      <lineSegments geometry={gizmoGeometries.y}>
        <lineBasicMaterial color="#22c55e" />
      </lineSegments>
      <lineSegments geometry={gizmoGeometries.z}>
        <lineBasicMaterial color="#3b82f6" />
      </lineSegments>
      <mesh position={[0, 0, 0.15]}>
        <ringGeometry args={[1.2, 2.0, 24]} />
        <meshBasicMaterial color="#f8fafc" side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

export function Viewport3D({
  stockWidthMm,
  stockHeightMm,
  stockThicknessMm,
  maxCutDepthMm,
  origin,
  contours,
  vertexBuffer,
  moveTypeBuffer,
  simWidth,
  simHeight,
  simHeights,
}: Viewport3DProps) {
  const [showCarved, setShowCarved] = useState(true);
  const [showCuts, setShowCuts] = useState(true);
  const [showRapids, setShowRapids] = useState(true);
  const [showVectors, setShowVectors] = useState(true);
  const [showOrigin, setShowOrigin] = useState(true);

  return (
    <div className="relative h-full w-full">
      <Canvas
        camera={{
          position: [
            stockWidthMm * 0.5,
            -stockHeightMm * 0.9,
            Math.max(stockWidthMm, stockHeightMm) * 1.1,
          ],
          up: [0, 0, 1],
          fov: 45,
          near: 0.1,
          far: 5000,
        }}
      >
        <color attach="background" args={['#090d16']} />
        <ambientLight intensity={0.65} />
        <directionalLight position={[120, -120, 220]} intensity={1.15} />
        <directionalLight position={[-100, 120, 120]} intensity={0.4} />

        <CarvedWoodStock
          stockWidthMm={stockWidthMm}
          stockHeightMm={stockHeightMm}
          stockThicknessMm={stockThicknessMm}
          maxCutDepthMm={maxCutDepthMm}
          simWidth={simWidth}
          simHeight={simHeight}
          simHeights={simHeights}
          showCarvedSurface={showCarved}
        />

        <ContourOverlay contours={contours} visible={showVectors} />

        <ToolpathLayers
          vertexBuffer={vertexBuffer}
          moveTypeBuffer={moveTypeBuffer}
          maxCutDepthMm={maxCutDepthMm}
          showCuts={showCuts}
          showRapids={showRapids}
        />

        <WorkOriginGizmo
          stockWidthMm={stockWidthMm}
          stockHeightMm={stockHeightMm}
          origin={origin}
          visible={showOrigin}
        />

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

      {/* Floating 3D Layer Controls */}
      <div className="absolute top-3 right-3 flex flex-wrap gap-1.5 rounded-lg border border-slate-800 bg-slate-900/90 backdrop-blur px-2.5 py-2 text-xs shadow-lg">
        <button
          type="button"
          onClick={() => setShowCarved((v) => !v)}
          className={`rounded px-2 py-1 font-medium transition ${
            showCarved
              ? 'bg-amber-600/30 text-amber-300 border border-amber-500/50'
              : 'bg-slate-800 text-slate-400 border border-slate-700'
          }`}
        >
          Carved Wood
        </button>
        <button
          type="button"
          onClick={() => setShowVectors((v) => !v)}
          className={`rounded px-2 py-1 font-medium transition ${
            showVectors
              ? 'bg-yellow-500/20 text-yellow-300 border border-yellow-500/50'
              : 'bg-slate-800 text-slate-400 border border-slate-700'
          }`}
        >
          2D Vectors
        </button>
        <button
          type="button"
          onClick={() => setShowCuts((v) => !v)}
          className={`rounded px-2 py-1 font-medium transition ${
            showCuts
              ? 'bg-sky-500/20 text-sky-300 border border-sky-500/50'
              : 'bg-slate-800 text-slate-400 border border-slate-700'
          }`}
        >
          Cuts (G1–G3)
        </button>
        <button
          type="button"
          onClick={() => setShowRapids((v) => !v)}
          className={`rounded px-2 py-1 font-medium transition ${
            showRapids
              ? 'bg-orange-500/20 text-orange-300 border border-orange-500/50'
              : 'bg-slate-800 text-slate-400 border border-slate-700'
          }`}
        >
          Rapids (G0)
        </button>
        <button
          type="button"
          onClick={() => setShowOrigin((v) => !v)}
          className={`rounded px-2 py-1 font-medium transition ${
            showOrigin
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50'
              : 'bg-slate-800 text-slate-400 border border-slate-700'
          }`}
        >
          Origin
        </button>
      </div>

      {/* Depth & Move Legend */}
      <div className="absolute bottom-3 right-3 flex items-center gap-3 rounded-lg border border-slate-800 bg-slate-900/90 backdrop-blur px-3 py-1.5 text-[11px] text-slate-300 shadow-lg">
        <div className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-8 rounded bg-gradient-to-r from-emerald-400 via-sky-400 to-fuchsia-500" />
          <span>Cut Depth (0 → -{maxCutDepthMm.toFixed(1)}mm)</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="inline-block w-4 border-t-2 border-dashed border-orange-500" />
          <span>Rapid (G0)</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="inline-block w-3 border-t-2 border-yellow-400" />
          <span>Contours</span>
        </div>
      </div>
    </div>
  );
}
