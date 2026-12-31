import { Box } from 'lucide-react';
import { ChangeEvent, useRef } from 'react';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { HeightmapGrid } from '../cam/types';
import { useProjectStore } from '../store/projectStore';
import { pushToast } from '../store/toastStore';
import { getDocsUrl } from '../utils/docsUrl';

/** Maximum allowed uploaded STL file size in bytes (`100 MiB`). */
export const MAX_STL_FILE_BYTES = 100 * 1024 * 1024;

/** Maximum allowed triangle count in an imported binary or ASCII STL mesh (`2,000,000`). */
export const MAX_STL_TRIANGLES = 2_000_000;

export interface StlRasterOptions {
  targetWidthMm: number;
  targetHeightMm: number;
  reliefDepthMm: number;
  pixelSizeMm?: number;
  maxResolution?: number;
}

/**
 * Validates raw STL `ArrayBuffer` byte size and binary triangle header count before
 * invoking Three.js `STLLoader.parse()` on the main thread.
 * @param stlBuffer Raw binary or ASCII STL file bytes.
 */
export function validateStlBufferBounds(stlBuffer: ArrayBuffer): void {
  if (!stlBuffer || stlBuffer.byteLength === 0) {
    throw new Error('STL file is empty.');
  }
  if (stlBuffer.byteLength > MAX_STL_FILE_BYTES) {
    throw new Error(
      `STL file (${(stlBuffer.byteLength / (1024 * 1024)).toFixed(1)} MiB) exceeds maximum allowed size (${Math.round(MAX_STL_FILE_BYTES / (1024 * 1024))} MiB).`
    );
  }
  if (stlBuffer.byteLength >= 84) {
    const view = new DataView(stlBuffer);
    const triCount = view.getUint32(80, true);
    const expectedBinarySize = 84 + triCount * 50;
    if (expectedBinarySize === stlBuffer.byteLength && triCount > MAX_STL_TRIANGLES) {
      throw new Error(
        `STL mesh triangle count (${triCount.toLocaleString()}) exceeds maximum allowed limit (${MAX_STL_TRIANGLES.toLocaleString()}) — decimate the mesh before importing.`
      );
    }
  }
}

const HEIGHT_VERTEX_SHADER = /* glsl */ `
  varying float vWorldZ;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldZ = worldPos.z;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const HEIGHT_FLOAT_FRAGMENT_SHADER = /* glsl */ `
  uniform float uMinZ;
  uniform float uMaxZ;
  varying float vWorldZ;
  void main() {
    float span = max(1e-5, uMaxZ - uMinZ);
    float h = clamp((vWorldZ - uMinZ) / span, 0.0, 1.0);
    gl_FragColor = vec4(h, h, h, 1.0);
  }
`;

const HEIGHT_PACKED_FRAGMENT_SHADER = /* glsl */ `
  uniform float uMinZ;
  uniform float uMaxZ;
  varying float vWorldZ;
  void main() {
    float span = max(1e-5, uMaxZ - uMinZ);
    float h = clamp((vWorldZ - uMinZ) / span, 0.0, 1.0);
    float scaled = floor(h * 65535.0 + 0.5);
    float hi = floor(scaled / 256.0) / 255.0;
    float lo = mod(scaled, 256.0) / 255.0;
    gl_FragColor = vec4(hi, lo, 0.0, 1.0);
  }
`;

/**
 * Rasterizes an uploaded binary/ASCII STL ArrayBuffer into a top-down orthographic
 * `HeightmapGrid` (`Float32Array`) via Three.js `STLLoader` and `WebGLRenderTarget`,
 * ready to be transferred to `cam.worker.ts`.
 */
export function rasterizeStlBufferToHeightmap(
  stlBuffer: ArrayBuffer,
  options: StlRasterOptions
): HeightmapGrid {
  validateStlBufferBounds(stlBuffer);

  let geometry: THREE.BufferGeometry | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  let renderTarget: THREE.WebGLRenderTarget | null = null;
  let material: THREE.ShaderMaterial | null = null;

  try {
    const loader = new STLLoader();
    geometry = loader.parse(stlBuffer);
    const posAttr = geometry.getAttribute('position');
    const triangleCount = posAttr ? Math.floor(posAttr.count / 3) : 0;
    if (triangleCount > MAX_STL_TRIANGLES) {
      throw new Error(
        `STL mesh triangle count (${triangleCount.toLocaleString()}) exceeds maximum allowed limit (${MAX_STL_TRIANGLES.toLocaleString()}) — decimate the mesh before importing.`
      );
    }
    geometry.computeBoundingBox();

    const bbox = geometry.boundingBox;
    if (!bbox || bbox.isEmpty()) {
      throw new Error('STL mesh contains no valid geometry.');
    }

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    bbox.getSize(size);
    bbox.getCenter(center);

    const meshW = Math.max(1e-4, size.x);
    const meshH = Math.max(1e-4, size.y);
    const meshD = Math.max(1e-4, size.z);

    const scaleXY = Math.min(options.targetWidthMm / meshW, options.targetHeightMm / meshH);
    const physicalW = meshW * scaleXY;
    const physicalH = meshH * scaleXY;

    const maxRes = Math.max(16, Math.min(1024, options.maxResolution ?? 256));
    const requestedPixel = Math.max(0.1, options.pixelSizeMm ?? 0.5);
    const pixelSizeMm = Math.max(
      requestedPixel,
      physicalW / (maxRes - 1),
      physicalH / (maxRes - 1)
    );
    const gridWidth = Math.max(2, Math.min(maxRes, Math.round(physicalW / pixelSizeMm) + 1));
    const gridHeight = Math.max(2, Math.min(maxRes, Math.round(physicalH / pixelSizeMm) + 1));

    renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, depth: true });
    renderer.setSize(gridWidth, gridHeight, false);
    renderer.setClearColor(0x000000, 1);

    const gl = renderer.getContext();
    const supportsFloatRT =
      renderer.capabilities.isWebGL2 && Boolean(gl.getExtension('EXT_color_buffer_float'));

    renderTarget = new THREE.WebGLRenderTarget(gridWidth, gridHeight, {
      type: supportsFloatRT ? THREE.FloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });

    // Position mesh centered at XY = (0, 0), with Z spanning [0, meshD]
    geometry.translate(-center.x, -center.y, -bbox.min.z);

    material = new THREE.ShaderMaterial({
      vertexShader: HEIGHT_VERTEX_SHADER,
      fragmentShader: supportsFloatRT
        ? HEIGHT_FLOAT_FRAGMENT_SHADER
        : HEIGHT_PACKED_FRAGMENT_SHADER,
      uniforms: {
        uMinZ: { value: 0 },
        uMaxZ: { value: meshD },
      },
      side: THREE.DoubleSide,
    });

    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    // Top-down orthographic camera looking along -Z from above the mesh
    const camera = new THREE.OrthographicCamera(
      -meshW / 2,
      meshW / 2,
      meshH / 2,
      -meshH / 2,
      0.01,
      meshD + 10
    );
    camera.position.set(0, 0, meshD + 5);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    renderer.setRenderTarget(renderTarget);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);

    const data = new Float32Array(gridWidth * gridHeight);

    if (supportsFloatRT) {
      const raw = new Float32Array(gridWidth * gridHeight * 4);
      renderer.readRenderTargetPixels(renderTarget, 0, 0, gridWidth, gridHeight, raw);
      for (let i = 0; i < data.length; i++) {
        data[i] = Math.max(0, Math.min(1, raw[i * 4]));
      }
    } else {
      const raw = new Uint8Array(gridWidth * gridHeight * 4);
      renderer.readRenderTargetPixels(renderTarget, 0, 0, gridWidth, gridHeight, raw);
      for (let i = 0; i < data.length; i++) {
        const hi = raw[i * 4];
        const lo = raw[i * 4 + 1];
        data[i] = (hi * 256 + lo) / 65535;
      }
    }

    return {
      width: gridWidth,
      height: gridHeight,
      pixelSizeMm,
      minZMm: -Math.abs(options.reliefDepthMm),
      maxZMm: 0,
      data,
    };
  } finally {
    // Always release all GPU resources even if parsing or rasterization throws
    renderer?.setRenderTarget(null);
    renderTarget?.dispose();
    material?.dispose();
    geometry?.dispose();
    renderer?.dispose();
  }
}

interface StlHeightmapLoaderProps {
  stockWidthMm: number;
  stockHeightMm: number;
  reliefDepthMm: number;
  onHeightmapLoaded: (grid: HeightmapGrid, filename: string) => void;
}

export function StlHeightmapLoader({
  stockWidthMm,
  stockHeightMm,
  reliefDepthMm,
  onHeightmapLoaded,
}: StlHeightmapLoaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      if (file.size > MAX_STL_FILE_BYTES) {
        throw new Error(
          `STL file (${(file.size / (1024 * 1024)).toFixed(1)} MiB) exceeds maximum allowed size (${Math.round(MAX_STL_FILE_BYTES / (1024 * 1024))} MiB).`
        );
      }
      pushToast({
        id: 'import-stl',
        severity: 'info',
        title: `Rasterizing ${file.name}...`,
        durationMs: null,
      });
      const buffer = await file.arrayBuffer();
      const grid = rasterizeStlBufferToHeightmap(buffer, {
        targetWidthMm: Math.max(10, stockWidthMm - 10),
        targetHeightMm: Math.max(10, stockHeightMm - 10),
        reliefDepthMm,
        pixelSizeMm: 0.5,
        maxResolution: 256,
      });
      const store = useProjectStore.getState();
      pushToast({
        id: 'import-stl',
        severity: 'success',
        title: `Loaded ${grid.width}×${grid.height} STL heightmap`,
        description: file.name,
        action:
          store.activeView === '2d'
            ? { label: '3D Preview', onClick: () => store.setActiveView('3d') }
            : undefined,
      });
      onHeightmapLoaded(grid, file.name);
    } catch (err) {
      pushToast({
        id: 'import-stl',
        severity: 'error',
        title: err instanceof Error ? err.message : `Failed to load ${file.name}`,
        description: file.name,
        action: { label: 'Open Docs', href: getDocsUrl('guides/relief.html') },
      });
    }
  };

  return (
    <div className="space-y-1.5">
      <input
        ref={inputRef}
        type="file"
        accept=".stl,model/stl"
        onChange={handleFileChange}
        className="hidden"
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className="w-full flex items-center justify-center gap-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2 py-1.5 text-xs font-medium text-slate-100 transition"
      >
        <Box className="h-3.5 w-3.5 text-amber-400" />
        STL Mesh
      </button>
    </div>
  );
}
