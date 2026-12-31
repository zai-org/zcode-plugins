import {
  ACESFilmicToneMapping,
  Box3,
  Color,
  DirectionalLight,
  GridHelper,
  Group,
  HemisphereLight,
  Material,
  Mesh,
  Object3D,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  Sphere,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { PayloadFormat } from "#blender/contract.ts";

export type ViewPreset = "iso" | "front" | "side" | "top";

export interface ModelStats {
  meshes: number;
  triangles: number;
  size: [number, number, number];
}

export interface ShowcaseViewer {
  loadModel(bytes: Uint8Array, format: PayloadFormat): Promise<ModelStats>;
  clearModel(): void;
  setPreset(preset: ViewPreset): void;
  setWireframe(enabled: boolean): void;
  setGridVisible(visible: boolean): void;
  setTurntable(enabled: boolean): void;
  setTheme(theme: "dark" | "light"): void;
  resize(): void;
  dispose(): void;
}

const DARK_BG = 0x14171d;
const LIGHT_BG = 0xf4f6fa;

function disposeMaterial(material: Material): void {
  const record = material as unknown as Record<string, unknown>;
  for (const value of Object.values(record)) {
    if (value instanceof Texture) value.dispose();
  }
  material.dispose();
}

function disposeObjectTree(root: Object3D): void {
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    node.geometry?.dispose();
    if (Array.isArray(node.material)) {
      for (const mat of node.material) disposeMaterial(mat);
    } else if (node.material) {
      disposeMaterial(node.material);
    }
  });
}

function computeStats(root: Object3D, bounds: Box3): ModelStats {
  let meshes = 0;
  let triangles = 0;
  root.traverse((node) => {
    if (!(node instanceof Mesh) || !node.geometry) return;
    meshes += 1;
    const index = node.geometry.index;
    const position = node.geometry.attributes.position;
    if (index) {
      triangles += Math.floor(index.count / 3);
    } else if (position) {
      triangles += Math.floor(position.count / 3);
    }
  });
  const sizeVec = new Vector3();
  if (!bounds.isEmpty()) bounds.getSize(sizeVec);
  return {
    meshes,
    triangles,
    size: [sizeVec.x, sizeVec.y, sizeVec.z],
  };
}

export function createShowcaseViewer(host: HTMLElement): ShowcaseViewer {
  const renderer = new WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: "default",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.domElement.style.display = "block";
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  host.appendChild(renderer.domElement);

  const scene = new Scene();
  scene.background = new Color(DARK_BG);

  const pmrem = new PMREMGenerator(renderer);
  const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  const camera = new PerspectiveCamera(42, 1, 0.01, 2000);
  camera.position.set(4, 3, 5);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  controls.target.set(0, 0.5, 0);
  controls.update();

  const hemi = new HemisphereLight(0xffffff, 0x3b4252, 0.35);
  scene.add(hemi);

  const keyLight = new DirectionalLight(0xffffff, 1.0);
  keyLight.position.set(6, 10, 7);
  scene.add(keyLight);

  const fillLight = new DirectionalLight(0xdbeafe, 0.35);
  fillLight.position.set(-7, 4, -5);
  scene.add(fillLight);

  let theme: "dark" | "light" = "dark";
  let gridVisible = true;
  let wireframe = false;
  let turntable = false;
  let userDragging = false;
  let disposed = false;
  let rafId = 0;
  let lastFrameMs = 0;
  let gridY = 0;
  let gridSize = 10;

  let grid = createGrid(gridSize, theme, gridY);
  scene.add(grid);

  const content = new Group();
  scene.add(content);

  const loader = new GLTFLoader();
  let modelCenter = new Vector3(0, 0.5, 0);
  let modelRadius = 1.5;

  function createGrid(size: number, activeTheme: "dark" | "light", y: number): GridHelper {
    const major = activeTheme === "dark" ? 0x3f4756 : 0xb4bcc8;
    const minor = activeTheme === "dark" ? 0x252b36 : 0xdbe0e8;
    const helper = new GridHelper(size, 20, major, minor);
    helper.position.y = y;
    helper.visible = gridVisible;
    return helper;
  }

  function rebuildGrid(): void {
    scene.remove(grid);
    grid.geometry.dispose();
    if (Array.isArray(grid.material)) {
      for (const m of grid.material) m.dispose();
    } else {
      grid.material.dispose();
    }
    grid = createGrid(gridSize, theme, gridY);
    scene.add(grid);
  }

  function renderOnce(): void {
    if (disposed) return;
    renderer.render(scene, camera);
  }

  function stopLoop(): void {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastFrameMs = 0;
  }

  function tick(now: number): void {
    if (disposed || !turntable || document.hidden) {
      stopLoop();
      return;
    }
    if (lastFrameMs > 0 && !userDragging) {
      const dt = Math.min((now - lastFrameMs) / 1000, 0.1);
      const offset = camera.position.clone().sub(controls.target);
      offset.applyAxisAngle(new Vector3(0, 1, 0), dt * 0.45);
      camera.position.copy(controls.target).add(offset);
      camera.lookAt(controls.target);
    }
    lastFrameMs = now;
    renderOnce();
    rafId = requestAnimationFrame(tick);
  }

  function syncLoop(): void {
    if (turntable && !document.hidden && !disposed) {
      if (!rafId) rafId = requestAnimationFrame(tick);
    } else {
      stopLoop();
    }
  }

  function applyWireframe(): void {
    content.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const mat of mats) {
        if (mat && "wireframe" in mat) {
          (mat as Material & { wireframe: boolean }).wireframe = wireframe;
        }
      }
    });
  }

  function setPreset(preset: ViewPreset): void {
    const vFov = (camera.fov * Math.PI) / 180;
    const aspect = Math.max(0.25, camera.aspect || 1);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const limitingFov = Math.min(vFov, hFov);
    const dist = Math.max(0.25, (modelRadius / Math.sin(limitingFov / 2)) * 1.28);
    const dir = new Vector3(1, 0.72, 1.15);
    if (preset === "front") dir.set(0, 0.12, 1);
    else if (preset === "side") dir.set(1, 0.12, 0);
    else if (preset === "top") dir.set(0, 1, 0.001);
    dir.normalize();

    controls.target.copy(modelCenter);
    camera.position.copy(modelCenter).addScaledVector(dir, dist);
    camera.near = Math.max(0.005, dist / 200);
    camera.far = Math.max(100, dist * 40);
    camera.updateProjectionMatrix();
    controls.minDistance = Math.max(0.02, modelRadius * 0.15);
    controls.maxDistance = Math.max(20, modelRadius * 20);
    controls.update();
    renderOnce();
  }

  function resize(): void {
    if (disposed) return;
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    renderOnce();
  }

  function clearModel(): void {
    while (content.children.length > 0) {
      const child = content.children[0];
      content.remove(child);
      disposeObjectTree(child);
    }
    renderOnce();
  }

  // On-demand rendering: only redraw when OrbitControls moves, never spin idle rAF loops.
  controls.addEventListener("change", renderOnce);
  controls.addEventListener("start", () => {
    userDragging = true;
  });
  controls.addEventListener("end", () => {
    userDragging = false;
  });

  const onVisibility = () => syncLoop();
  document.addEventListener("visibilitychange", onVisibility);

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(host);
  resize();

  return {
    async loadModel(bytes: Uint8Array, format: PayloadFormat): Promise<ModelStats> {
      const parsed = await new Promise<Object3D>((resolveParse, rejectParse) => {
        const input: string | ArrayBuffer =
          format === "gltf"
            ? new TextDecoder().decode(bytes)
            : new Uint8Array(bytes).buffer;
        loader.parse(
          input,
          "",
          (gltf) => resolveParse(gltf.scene),
          (error) => rejectParse(error instanceof Error ? error : new Error(String(error))),
        );
      });

      if (disposed) {
        disposeObjectTree(parsed);
        return { meshes: 0, triangles: 0, size: [0, 0, 0] };
      }

      clearModel();
      content.add(parsed);
      content.updateMatrixWorld(true);

      const bounds = new Box3().setFromObject(content);
      const stats = computeStats(content, bounds);

      if (!bounds.isEmpty()) {
        const sphere = new Sphere();
        bounds.getBoundingSphere(sphere);
        modelCenter = sphere.center.clone();
        modelRadius = Math.max(0.05, sphere.radius);
        gridY = bounds.min.y;
        const span = Math.max(stats.size[0], stats.size[2], modelRadius * 2);
        gridSize = Math.max(4, Math.ceil(span * 2.5));
      } else {
        modelCenter = new Vector3(0, 0, 0);
        modelRadius = 1.5;
        gridY = 0;
        gridSize = 10;
      }

      rebuildGrid();
      applyWireframe();
      setPreset("iso");
      return stats;
    },

    clearModel,
    setPreset,

    setWireframe(enabled: boolean): void {
      wireframe = enabled;
      applyWireframe();
      renderOnce();
    },

    setGridVisible(visible: boolean): void {
      gridVisible = visible;
      grid.visible = visible;
      renderOnce();
    },

    setTurntable(enabled: boolean): void {
      turntable = enabled;
      syncLoop();
    },

    setTheme(nextTheme: "dark" | "light"): void {
      if (theme === nextTheme) return;
      theme = nextTheme;
      scene.background = new Color(theme === "dark" ? DARK_BG : LIGHT_BG);
      hemi.groundColor.setHex(theme === "dark" ? 0x3b4252 : 0xd5dce6);
      rebuildGrid();
      renderOnce();
    },

    resize,

    dispose(): void {
      if (disposed) return;
      disposed = true;
      stopLoop();
      document.removeEventListener("visibilitychange", onVisibility);
      resizeObserver.disconnect();
      controls.dispose();
      clearModel();
      envTarget.dispose();
      grid.geometry.dispose();
      if (Array.isArray(grid.material)) {
        for (const m of grid.material) m.dispose();
      } else {
        grid.material.dispose();
      }
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
