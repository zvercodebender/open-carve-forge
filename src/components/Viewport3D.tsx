import { Grid, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { getWorkOriginOffsetMm } from '../cam/post/grbl';
import {
  Contour2D,
  MOVE_ARC,
  MOVE_RAPID,
  ToolBit,
  ToolpathToolMeta,
  WorkOrigin,
} from '../cam/types';
import { GCodeHighlightMove } from '../utils/gcodeInspector';
import {
  depthToThemeRgb,
  getToolAccentColor,
  getViewportPalette,
  WorkshopTheme,
} from '../utils/theme';
import {
  buildPlaybackIndex,
  CameraPreset,
  compositePerToolSimHeights,
  computeCameraPresetPose,
  PLAYBACK_SPEEDS,
  PlaybackIndex,
  PlaybackPose,
  samplePlaybackPose,
} from '../utils/toolpathPlayback';
import { DisplayUnit, mmToDisplay, unitLabel } from '../utils/units';

export interface Viewport3DProps {
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  maxCutDepthMm: number;
  origin: WorkOrigin;
  contours: Contour2D[];
  vertexBuffer: Float32Array | null;
  moveTypeBuffer: Uint8Array | null;
  /** Per-segment tool palette indices (`0..255`) for multi-bit coloring, filtering, and playback. */
  toolIndexBuffer?: Uint8Array | null;
  /** Ordered distinct tools present in the computed toolpath. */
  toolPalette?: ToolpathToolMeta[];
  /** Optional set of tool IDs currently hidden across 2D & 3D previews and carved wood simulation. */
  hiddenToolIds?: ReadonlySet<string>;
  /** Toggle visibility of a single tool by `toolId`. */
  onToggleToolVisibility?: (toolId: string) => void;
  /** Clear all hidden tool filters. */
  onShowAllTools?: () => void;
  simWidth: number;
  simHeight: number;
  simHeights: Float32Array | null;
  /** Optional per-tool carved heightfields aligned to `toolPalette` for instant tool-filtered wood stock. */
  perToolSimHeights?: Float32Array[] | null;
  /** Optional active tool bit used to shape the animated 3D playback cutter mesh. */
  tool?: ToolBit;
  /** Optional display unit (`mm` or `in`) for playback Z readout (defaults to `'mm'`). */
  displayUnit?: DisplayUnit;
  /** Optional G-code line move selected in the G-Code Inspector to highlight in 3D. */
  highlightedMove?: GCodeHighlightMove | null;
  /** Active workspace theme (`'dark'` default or `'bright'` high-contrast workshop mode). */
  theme?: WorkshopTheme;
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
  toolIndexBuffer,
  toolPalette,
  hiddenToolIds,
  colorMode,
  maxCutDepthMm,
  showCuts,
  showRapids,
  theme,
}: {
  vertexBuffer: Float32Array | null;
  moveTypeBuffer: Uint8Array | null;
  toolIndexBuffer?: Uint8Array | null;
  toolPalette: ToolpathToolMeta[];
  hiddenToolIds?: ReadonlySet<string>;
  colorMode: 'tool' | 'depth';
  maxCutDepthMm: number;
  showCuts: boolean;
  showRapids: boolean;
  theme: WorkshopTheme;
}) {
  const palette = getViewportPalette(theme);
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
      const toolIdx =
        toolIndexBuffer && i < toolIndexBuffer.length ? toolIndexBuffer[i] : 0;
      if (hiddenToolIds && hiddenToolIds.size > 0) {
        const meta = toolPalette[toolIdx];
        if (meta && hiddenToolIds.has(meta.toolId)) continue;
      }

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
        if (colorMode === 'tool') {
          const [tr, tg, tb] = getToolAccentColor(toolIdx, theme).rgb;
          const d1 = Math.max(0, Math.min(1, -z1 / depthDenom));
          const d2 = Math.max(0, Math.min(1, -z2 / depthDenom));
          // Subtle brightness modulation preserves depth cues while keeping each tool's color unmistakable
          const shade1 = theme === 'bright' ? 1 - 0.18 * d1 : 0.78 + 0.22 * (1 - d1);
          const shade2 = theme === 'bright' ? 1 - 0.18 * d2 : 0.78 + 0.22 * (1 - d2);
          cutCol.push(tr * shade1, tg * shade1, tb * shade1, tr * shade2, tg * shade2, tb * shade2);
        } else {
          const [r1, g1, b1] = depthToThemeRgb(Math.max(0, -z1) / depthDenom, theme);
          const [r2, g2, b2] = depthToThemeRgb(Math.max(0, -z2) / depthDenom, theme);
          cutCol.push(r1, g1, b1, r2, g2, b2);
        }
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
  }, [
    vertexBuffer,
    moveTypeBuffer,
    toolIndexBuffer,
    toolPalette,
    hiddenToolIds,
    colorMode,
    maxCutDepthMm,
    theme,
  ]);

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
            color={palette.rapid3D}
            dashSize={2.5}
            gapSize={1.5}
            transparent
            opacity={theme === 'bright' ? 0.92 : 0.85}
          />
        </lineSegments>
      )}
    </group>
  );
}

function ContourOverlay({
  contours,
  visible,
  color,
}: {
  contours: Contour2D[];
  visible: boolean;
  color: string;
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
      <lineBasicMaterial color={color} transparent opacity={0.9} />
    </lineSegments>
  );
}

function WorkOriginGizmo({
  stockWidthMm,
  stockHeightMm,
  origin,
  visible,
  ringColor,
}: {
  stockWidthMm: number;
  stockHeightMm: number;
  origin: WorkOrigin;
  visible: boolean;
  ringColor: string;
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
        <meshBasicMaterial color={ringColor} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function CameraPresetController({
  presetRequest,
  stockWidthMm,
  stockHeightMm,
  stockThicknessMm,
  controlsRef,
}: {
  presetRequest: { preset: CameraPreset; seq: number } | null;
  stockWidthMm: number;
  stockHeightMm: number;
  stockThicknessMm: number;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
}) {
  const { camera } = useThree();

  useEffect(() => {
    if (!presetRequest) return;
    const pose = computeCameraPresetPose(
      presetRequest.preset,
      stockWidthMm,
      stockHeightMm,
      stockThicknessMm
    );
    camera.up.set(pose.up[0], pose.up[1], pose.up[2]);
    camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    const controls = controlsRef.current;
    if (controls) {
      controls.target.set(pose.target[0], pose.target[1], pose.target[2]);
      controls.update();
    } else {
      camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
    }
  }, [presetRequest, stockWidthMm, stockHeightMm, stockThicknessMm, camera, controlsRef]);

  return null;
}

function AnimatedCncBit({
  pose,
  tool,
  toolAccentHex,
  isPlaying,
  playbackIndex,
  speedMultiplier,
  onAdvance,
}: {
  pose: PlaybackPose | null;
  tool?: ToolBit;
  /** Optional multi-tool accent hex color overriding default cut flute color. */
  toolAccentHex?: string;
  isPlaying: boolean;
  playbackIndex: PlaybackIndex;
  speedMultiplier: number;
  onAdvance: (deltaProgress: number) => void;
}) {
  const spinGroupRef = useRef<THREE.Group | null>(null);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    if (spinGroupRef.current) {
      // Visual spindle rotation around vertical Z axis
      const spinRadPerSec = isPlaying ? 26 : 3.5;
      spinGroupRef.current.rotation.z += dt * spinRadPerSec;
    }
    if (isPlaying && playbackIndex.totalLengthMm > 0) {
      // Complete a full job traversal in ~18 seconds at 1x speed
      const baseDurationSec = 18;
      onAdvance((dt * speedMultiplier) / baseDurationSec);
    }
  });

  if (!pose) return null;

  const diameter = Math.max(1.2, Math.min(28, tool?.diameterMm ?? 6.35));
  const radius = diameter / 2;
  const shankRadius = Math.max(1.5, Math.min(radius, 3.175));
  const toolType = tool?.type ?? 'vbit';
  const isRapid = pose.moveType === MOVE_RAPID;
  const accentColor = isRapid
    ? '#f97316'
    : toolAccentHex
      ? toolAccentHex
      : pose.moveType === MOVE_ARC
        ? '#34d399'
        : '#38bdf8';

  const vAngleDeg = Math.max(15, Math.min(150, tool?.angleDeg ?? 60));
  const coneHeight =
    toolType === 'vbit'
      ? Math.max(3, Math.min(18, radius / Math.tan(((vAngleDeg / 2) * Math.PI) / 180)))
      : toolType === 'tapered_ballnose'
        ? 14
        : 10;
  const tipRadius =
    toolType === 'tapered_ballnose'
      ? Math.max(0.25, Math.min(radius * 0.5, (tool?.tipDiameterMm ?? 0.5) / 2))
      : toolType === 'vbit'
        ? Math.max(0.05, (tool?.tipDiameterMm ?? 0.1) / 2)
        : radius;

  return (
    <group position={[pose.x, pose.y, pose.z]}>
      {/* Highlight ring right around active tip */}
      <mesh position={[0, 0, 0.05]}>
        <ringGeometry args={[Math.max(1.0, radius * 0.7), Math.max(1.6, radius * 1.15), 24]} />
        <meshBasicMaterial color={accentColor} side={THREE.DoubleSide} transparent opacity={0.85} />
      </mesh>

      {/* Spinning tool geometry oriented along +Z (tip at local Z=0) */}
      <group ref={spinGroupRef}>
        {/* Cutting profile */}
        {toolType === 'vbit' ? (
          <mesh position={[0, 0, coneHeight / 2]} rotation={[-Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[tipRadius, radius, coneHeight, 20]} />
            <meshStandardMaterial color="#e2e8f0" metalness={0.75} roughness={0.25} />
          </mesh>
        ) : toolType === 'tapered_ballnose' ? (
          <>
            <mesh position={[0, 0, tipRadius]}>
              <sphereGeometry args={[tipRadius, 16, 12]} />
              <meshStandardMaterial color="#e2e8f0" metalness={0.75} roughness={0.25} />
            </mesh>
            <mesh position={[0, 0, tipRadius + coneHeight / 2]} rotation={[-Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[tipRadius, radius, coneHeight, 20]} />
              <meshStandardMaterial color="#e2e8f0" metalness={0.75} roughness={0.25} />
            </mesh>
          </>
        ) : (
          <mesh position={[0, 0, coneHeight / 2]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[radius, radius, coneHeight, 20]} />
            <meshStandardMaterial color="#e2e8f0" metalness={0.75} roughness={0.25} />
          </mesh>
        )}

        {/* Flute accent fins so rotation is clearly visible */}
        <mesh position={[0, 0, coneHeight * 0.55]}>
          <boxGeometry args={[radius * 1.95, Math.max(0.35, radius * 0.2), coneHeight * 0.5]} />
          <meshStandardMaterial color={accentColor} metalness={0.4} roughness={0.35} />
        </mesh>

        {/* Shank */}
        <mesh position={[0, 0, coneHeight + 9]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[shankRadius, shankRadius, 18, 16]} />
          <meshStandardMaterial color="#94a3b8" metalness={0.8} roughness={0.3} />
        </mesh>

        {/* Collet nut */}
        <mesh position={[0, 0, coneHeight + 21]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[shankRadius * 2.0, shankRadius * 1.8, 7, 6]} />
          <meshStandardMaterial color="#334155" metalness={0.65} roughness={0.4} />
        </mesh>
      </group>
    </group>
  );
}

const CAMERA_PRESETS: Array<{ id: CameraPreset; label: string; title: string }> = [
  { id: 'top', label: 'Top', title: 'Top-down orthographic-style view (XY plane)' },
  { id: 'front', label: 'Front', title: 'Front elevation view (XZ plane)' },
  { id: 'side', label: 'Side', title: 'Right-side elevation view (YZ plane)' },
  { id: 'iso', label: 'Iso', title: 'Isometric 3D angle' },
  { id: 'fit', label: 'Fit Stock', title: 'Reset camera to fit full stock' },
];

function HighlightedGCodeMove({
  move,
  theme,
}: {
  move: GCodeHighlightMove | null | undefined;
  theme: WorkshopTheme;
}) {
  const palette = getViewportPalette(theme);
  const accentColor =
    move?.kind === 'rapid' ? palette.highlightRapid : palette.highlightCut;

  const lineObj = useMemo(() => {
    if (!move) return null;
    const pts =
      move.arcPoints && move.arcPoints.length >= 6
        ? move.arcPoints
        : [move.x1, move.y1, move.z1, move.x2, move.y2, move.z2];
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({
      color: accentColor,
      depthTest: false,
      transparent: true,
      opacity: 0.98,
    });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 15;
    return line;
  }, [move, accentColor]);

  useEffect(() => {
    return () => {
      if (lineObj) {
        lineObj.geometry.dispose();
        (lineObj.material as THREE.Material).dispose();
      }
    };
  }, [lineObj]);

  if (!move) return null;

  const hasSpan =
    Math.hypot(move.x2 - move.x1, move.y2 - move.y1, move.z2 - move.z1) > 1e-4;

  return (
    <group>
      {lineObj && hasSpan && <primitive object={lineObj} />}
      {hasSpan && (
        <mesh position={[move.x1, move.y1, move.z1]} renderOrder={16}>
          <sphereGeometry args={[0.9, 12, 12]} />
          <meshBasicMaterial color={palette.highlightStart} depthTest={false} />
        </mesh>
      )}
      <mesh position={[move.x2, move.y2, move.z2]} renderOrder={17}>
        <sphereGeometry args={[1.35, 16, 16]} />
        <meshBasicMaterial color={accentColor} depthTest={false} />
      </mesh>
      {/* Vertical beacon pin above the selected endpoint for instant visibility */}
      <mesh position={[move.x2, move.y2, move.z2 + 6]} rotation={[Math.PI / 2, 0, 0]} renderOrder={16}>
        <cylinderGeometry args={[0.25, 0.25, 12, 8]} />
        <meshBasicMaterial
          color={accentColor}
          depthTest={false}
          transparent
          opacity={0.85}
        />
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
  toolIndexBuffer = null,
  toolPalette = [],
  hiddenToolIds,
  onToggleToolVisibility,
  onShowAllTools,
  simWidth,
  simHeight,
  simHeights,
  perToolSimHeights = null,
  tool,
  displayUnit = 'mm',
  highlightedMove = null,
  theme = 'dark',
}: Viewport3DProps) {
  const palette = getViewportPalette(theme);
  const isMultiTool = toolPalette.length > 1;
  const [showCarved, setShowCarved] = useState(true);
  const [showCuts, setShowCuts] = useState(true);
  const [showRapids, setShowRapids] = useState(true);
  const [showVectors, setShowVectors] = useState(true);
  const [showOrigin, setShowOrigin] = useState(true);
  const [colorMode, setColorMode] = useState<'tool' | 'depth'>('tool');
  const effectiveColorMode: 'tool' | 'depth' = isMultiTool ? colorMode : 'depth';

  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const [cameraPresetReq, setCameraPresetReq] = useState<{
    preset: CameraPreset;
    seq: number;
  } | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [showBit, setShowBit] = useState(false);

  const playbackIndex = useMemo(
    () => buildPlaybackIndex(vertexBuffer, toolIndexBuffer),
    [vertexBuffer, toolIndexBuffer]
  );

  // Reset playback state cleanly whenever toolpath geometry changes
  useEffect(() => {
    setIsPlaying(false);
    setPlaybackProgress(0);
  }, [vertexBuffer]);

  const currentPose = useMemo(
    () =>
      showBit || isPlaying || playbackProgress > 0
        ? samplePlaybackPose(
            playbackIndex,
            vertexBuffer,
            moveTypeBuffer,
            playbackProgress,
            toolIndexBuffer
          )
        : null,
    [
      showBit,
      isPlaying,
      playbackProgress,
      playbackIndex,
      vertexBuffer,
      moveTypeBuffer,
      toolIndexBuffer,
    ]
  );

  const activePlaybackToolMeta =
    currentPose && toolPalette.length > 0
      ? (toolPalette[currentPose.toolIndex] ?? toolPalette[0])
      : undefined;
  const activePlaybackTool = activePlaybackToolMeta?.tool ?? tool;
  const activePlaybackToolAccent =
    isMultiTool && currentPose
      ? getToolAccentColor(currentPose.toolIndex, theme).hex
      : undefined;

  const toolIds = useMemo(() => toolPalette.map((t) => t.toolId), [toolPalette]);
  const activeSimHeights = useMemo(
    () =>
      compositePerToolSimHeights(
        perToolSimHeights,
        hiddenToolIds ?? new Set<string>(),
        toolIds,
        simHeights
      ),
    [perToolSimHeights, hiddenToolIds, toolIds, simHeights]
  );

  const handleTogglePlay = () => {
    if (playbackIndex.segmentCount === 0) return;
    setShowBit(true);
    if (!isPlaying && playbackProgress >= 0.999) {
      setPlaybackProgress(0);
    }
    setIsPlaying((prev) => !prev);
  };

  const handleAdvancePlayback = (deltaProgress: number) => {
    setPlaybackProgress((prev) => {
      const next = prev + deltaProgress;
      if (next >= 1) {
        setIsPlaying(false);
        return 1;
      }
      return next;
    });
  };

  const handleCameraPreset = (preset: CameraPreset) => {
    setCameraPresetReq((prev) => ({ preset, seq: (prev?.seq ?? 0) + 1 }));
  };

  const uLabel = unitLabel(displayUnit);
  const zDisplay = currentPose
    ? mmToDisplay(currentPose.z, displayUnit).toFixed(displayUnit === 'in' ? 3 : 2)
    : null;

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
        <color attach="background" args={[palette.sceneBg]} />
        <ambientLight intensity={theme === 'bright' ? 0.8 : 0.65} />
        <directionalLight position={[120, -120, 220]} intensity={1.15} />
        <directionalLight position={[-100, 120, 120]} intensity={0.4} />

        <CameraPresetController
          presetRequest={cameraPresetReq}
          stockWidthMm={stockWidthMm}
          stockHeightMm={stockHeightMm}
          stockThicknessMm={stockThicknessMm}
          controlsRef={controlsRef}
        />

        <CarvedWoodStock
          stockWidthMm={stockWidthMm}
          stockHeightMm={stockHeightMm}
          stockThicknessMm={stockThicknessMm}
          maxCutDepthMm={maxCutDepthMm}
          simWidth={simWidth}
          simHeight={simHeight}
          simHeights={activeSimHeights}
          showCarvedSurface={showCarved}
        />

        <ContourOverlay contours={contours} visible={showVectors} color={palette.contour3D} />

        <ToolpathLayers
          vertexBuffer={vertexBuffer}
          moveTypeBuffer={moveTypeBuffer}
          toolIndexBuffer={toolIndexBuffer}
          toolPalette={toolPalette}
          hiddenToolIds={hiddenToolIds}
          colorMode={effectiveColorMode}
          maxCutDepthMm={maxCutDepthMm}
          showCuts={showCuts}
          showRapids={showRapids}
          theme={theme}
        />

        <HighlightedGCodeMove move={highlightedMove} theme={theme} />

        <AnimatedCncBit
          pose={currentPose}
          tool={activePlaybackTool}
          toolAccentHex={activePlaybackToolAccent}
          isPlaying={isPlaying}
          playbackIndex={playbackIndex}
          speedMultiplier={playbackSpeed}
          onAdvance={handleAdvancePlayback}
        />

        <WorkOriginGizmo
          stockWidthMm={stockWidthMm}
          stockHeightMm={stockHeightMm}
          origin={origin}
          visible={showOrigin}
          ringColor={palette.originRing3D}
        />

        <Grid
          rotation={[Math.PI / 2, 0, 0]}
          position={[stockWidthMm / 2, stockHeightMm / 2, -stockThicknessMm]}
          args={[400, 400]}
          cellSize={10}
          sectionSize={50}
          cellColor={palette.gridCell}
          sectionColor={palette.gridSection}
        />
        <OrbitControls
          ref={controlsRef}
          target={[stockWidthMm / 2, stockHeightMm / 2, 0]}
          makeDefault
        />
      </Canvas>

      {/* Top-Left Quick Camera Preset Bar */}
      <div
        className="absolute top-3 left-3 flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/90 backdrop-blur px-2 py-1.5 text-[11px] shadow-lg"
        role="toolbar"
        aria-label="3D camera presets"
      >
        {CAMERA_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            title={preset.title}
            onClick={() => handleCameraPreset(preset.id)}
            className={`rounded px-2 py-0.5 font-medium transition ${
              cameraPresetReq?.preset === preset.id
                ? 'bg-sky-600/30 text-sky-200 border border-sky-500/50'
                : 'bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 hover:text-white'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {highlightedMove && (
        <div className="absolute top-14 left-3 flex items-center gap-2 rounded-lg border border-amber-400/50 bg-slate-950/90 backdrop-blur px-2.5 py-1 text-[11px] font-mono tabular-nums text-amber-200 shadow-lg">
          <span className="font-semibold text-amber-300">Line {highlightedMove.lineNumber}</span>
          <span className="text-slate-400">·</span>
          <span className="uppercase">{highlightedMove.kind}</span>
          <span className="text-slate-400">·</span>
          <span>
            Z {mmToDisplay(highlightedMove.z2, displayUnit).toFixed(displayUnit === 'in' ? 3 : 2)}{' '}
            {uLabel}
          </span>
        </div>
      )}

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
        {isMultiTool && (
          <button
            type="button"
            onClick={() => setColorMode((m) => (m === 'tool' ? 'depth' : 'tool'))}
            title="Switch 3D toolpath coloring between distinct Tool colors and Z-Depth gradient"
            className={`rounded px-2 py-1 font-medium transition ${
              effectiveColorMode === 'tool'
                ? 'bg-purple-500/20 text-purple-200 border border-purple-500/50'
                : 'bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700'
            }`}
          >
            {effectiveColorMode === 'tool' ? 'Color: Tool' : 'Color: Depth'}
          </button>
        )}
      </div>

      {/* Bottom-Left Toolpath Playback Scrubber */}
      {playbackIndex.segmentCount > 0 && (
        <div
          className="absolute bottom-3 left-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/95 backdrop-blur px-2.5 py-1.5 text-[11px] text-slate-200 shadow-lg max-w-[min(640px,calc(100%-24px))]"
          aria-label="Toolpath playback controls"
        >
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Pause toolpath playback' : 'Play toolpath playback'}
            title={isPlaying ? 'Pause animated bit preview' : 'Play animated bit preview'}
            className={`flex items-center justify-center rounded p-1.5 transition ${
              isPlaying
                ? 'bg-sky-600 text-white hover:bg-sky-500'
                : 'bg-slate-800 text-sky-300 border border-slate-700 hover:bg-slate-700'
            }`}
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setPlaybackProgress(0);
              setShowBit(false);
            }}
            aria-label="Reset toolpath playback"
            title="Reset bit to start and hide playback preview"
            className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <div className="relative flex items-center">
            <input
              type="range"
              aria-label="Toolpath playback timeline"
              min={0}
              max={1000}
              value={Math.round(playbackProgress * 1000)}
              onChange={(e) => {
                setShowBit(true);
                setIsPlaying(false);
                setPlaybackProgress(Number(e.target.value) / 1000);
              }}
              className="w-28 sm:w-36 accent-sky-500 cursor-pointer"
            />
            {isMultiTool &&
              playbackIndex.toolChanges.map((tc, idx) => {
                const nextColor = getToolAccentColor(tc.toToolIndex, theme).hex;
                const nextName =
                  toolPalette[tc.toToolIndex]?.toolName ?? `Tool ${tc.toToolIndex + 1}`;
                return (
                  <button
                    key={`tc-${tc.segmentIndex}-${idx}`}
                    type="button"
                    onClick={() => {
                      setShowBit(true);
                      setIsPlaying(false);
                      setPlaybackProgress(tc.progress);
                    }}
                    title={`Jump to tool change → ${nextName} (${Math.round(tc.progress * 100)}%)`}
                    style={{
                      left: `calc(${(tc.progress * 100).toFixed(2)}% - 3px)`,
                      backgroundColor: nextColor,
                    }}
                    className="absolute -top-1 h-2 w-1.5 rounded-full ring-1 ring-slate-950 hover:scale-125 transition"
                  />
                );
              })}
          </div>

          <select
            aria-label="Playback speed"
            value={playbackSpeed}
            onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
            className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 tabular-nums"
            title="Playback speed multiplier"
          >
            {PLAYBACK_SPEEDS.map((spd) => (
              <option key={spd} value={spd}>
                {spd}×
              </option>
            ))}
          </select>

          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
            {Math.round(playbackProgress * 100)}%
          </span>

          {currentPose && (
            <>
              {isMultiTool && activePlaybackToolMeta && (
                <span
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800/90 px-1.5 py-0.5 text-[10px] font-medium text-slate-100"
                  title={`Active bit during playback: ${activePlaybackToolMeta.toolName}`}
                >
                  <span
                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: activePlaybackToolAccent }}
                  />
                  <span className="truncate max-w-[140px]">
                    {activePlaybackToolMeta.toolName}
                  </span>
                </span>
              )}
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                  currentPose.moveType === MOVE_RAPID
                    ? 'border-orange-700/70 bg-orange-950/60 text-orange-300'
                    : currentPose.moveType === MOVE_ARC
                      ? 'border-emerald-700/70 bg-emerald-950/60 text-emerald-300'
                      : 'border-sky-700/70 bg-sky-950/60 text-sky-300'
                }`}
              >
                {currentPose.moveType === MOVE_RAPID
                  ? 'G0 Rapid'
                  : currentPose.moveType === MOVE_ARC
                    ? 'G2/G3 Arc'
                    : 'G1 Cut'}
              </span>
              <span className="font-mono text-[10px] text-slate-200 tabular-nums">
                Z {zDisplay} {uLabel}
              </span>
            </>
          )}
        </div>
      )}

      {/* Multi-Tool Interactive Filter Legend (shown for 2+ bit jobs) OR Depth & Move Legend */}
      {isMultiTool ? (
        <div
          className="absolute bottom-3 right-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/90 backdrop-blur px-2.5 py-1.5 text-[11px] text-slate-300 shadow-lg max-w-[min(480px,calc(100%-24px))]"
          role="group"
          aria-label="3D multi-tool path and carved wood filter"
        >
          {toolPalette.map((meta) => {
            const swatch = getToolAccentColor(meta.toolIndex, theme);
            const isHidden = hiddenToolIds?.has(meta.toolId) ?? false;
            return (
              <button
                key={meta.toolId}
                type="button"
                onClick={() => onToggleToolVisibility?.(meta.toolId)}
                title={`${isHidden ? 'Show' : 'Hide'} toolpaths & carved wood for ${meta.toolName}`}
                className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10px] font-medium transition ${
                  isHidden
                    ? 'border-slate-700/70 bg-slate-900/60 text-slate-500 line-through opacity-60'
                    : 'border-slate-700 bg-slate-800/90 text-slate-100 hover:bg-slate-700'
                }`}
              >
                <span
                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: swatch.hex }}
                />
                <span className="truncate max-w-[155px]">{meta.toolName}</span>
              </button>
            );
          })}
          {hiddenToolIds && hiddenToolIds.size > 0 && onShowAllTools && (
            <button
              type="button"
              onClick={onShowAllTools}
              className="rounded border border-sky-700/70 bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 hover:bg-sky-900/70 transition"
            >
              All
            </button>
          )}
        </div>
      ) : (
        <div className="absolute bottom-3 right-3 hidden xl:flex items-center gap-3 rounded-lg border border-slate-800 bg-slate-900/90 backdrop-blur px-3 py-1.5 text-[11px] text-slate-300 shadow-lg">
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
      )}
    </div>
  );
}
