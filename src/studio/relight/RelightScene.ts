import * as THREE from 'three';
import type { RgbaImage } from '../../shared/image/rgba';
import { PREVIEW_LIGHT_Z_BASE, PREVIEW_POSITION_SCALE, type PreviewLighting, type Vec3 } from './rig';

const VIEW_HEIGHT = 6;
const MAX_SPRITE_WIDTH = 7;
const MAX_SPRITE_HEIGHT = 4;

interface LightEntry {
  light: THREE.PointLight;
  handle: THREE.Group;
  materials: THREE.MeshBasicMaterial[];
}

function textureFrom(image: RgbaImage, colorSpace: string): THREE.DataTexture {
  const texture = new THREE.DataTexture(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.colorSpace = colorSpace;
  texture.flipY = true;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Fixed-camera Three.js preview: only normal-mapped shading changes when lights move. */
export class RelightScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-4, 4, VIEW_HEIGHT / 2, -VIEW_HEIGHT / 2, 0.1, 50);
  private readonly ambient = new THREE.AmbientLight(0xffffff, 0.18);
  private readonly handles = new THREE.Group();
  private mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private diffuseTexture: THREE.DataTexture | null = null;
  private normalTexture: THREE.DataTexture | null = null;
  private lights: LightEntry[] = [];
  private frame = 0;
  private running = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.scene.background = new THREE.Color('#06080b');
    this.camera.position.set(0, 0, 10);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.ambient, this.handles);
    this.resize();
  }

  resize(): void {
    const width = Math.max(1, Math.round(this.canvas.clientWidth || 800));
    const height = Math.max(1, Math.round(this.canvas.clientHeight || 520));
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    this.camera.left = (-VIEW_HEIGHT * aspect) / 2;
    this.camera.right = (VIEW_HEIGHT * aspect) / 2;
    this.camera.top = VIEW_HEIGHT / 2;
    this.camera.bottom = -VIEW_HEIGHT / 2;
    this.camera.updateProjectionMatrix();
  }

  setSprite(diffuse: RgbaImage, normal: RgbaImage): void {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
    }
    this.diffuseTexture?.dispose();
    this.normalTexture?.dispose();
    this.diffuseTexture = textureFrom(diffuse, THREE.SRGBColorSpace);
    this.normalTexture = textureFrom(normal, THREE.NoColorSpace);
    const aspect = diffuse.width / diffuse.height;
    const height = Math.min(MAX_SPRITE_HEIGHT, MAX_SPRITE_WIDTH / aspect);
    const width = height * aspect;
    const material = new THREE.MeshStandardMaterial({
      map: this.diffuseTexture,
      normalMap: this.normalTexture,
      normalScale: new THREE.Vector2(1.35, 1.35),
      transparent: true,
      alphaTest: 16 / 255,
      roughness: 0.88,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    this.mesh.position.set(0, 0, 0);
    this.scene.add(this.mesh);
  }

  setLighting(lighting: PreviewLighting): void {
    this.ambient.intensity = lighting.ambient;
    if (this.lights.length !== lighting.lights.length) {
      for (const entry of this.lights) {
        this.scene.remove(entry.light);
        this.handles.remove(entry.handle);
        entry.handle.traverse((object) => {
          if (object instanceof THREE.Mesh) object.geometry.dispose();
        });
        entry.materials.forEach((material) => material.dispose());
      }
      this.lights = lighting.lights.map(() => this.createLight());
    }
    this.lights.forEach((entry, index) => {
      const source = lighting.lights[index]!;
      entry.light.color.set(source.resolvedColor);
      entry.light.intensity = source.intensity;
      entry.light.distance = source.range * PREVIEW_POSITION_SCALE;
      entry.light.position.set(...source.position);
      entry.handle.position.set(...source.position);
      entry.materials.forEach((material) => material.color.set(source.resolvedColor));
    });
  }

  private createLight(): LightEntry {
    const light = new THREE.PointLight(0xffffff, 1, 0, 0);
    light.decay = 0;
    const handle = new THREE.Group();
    const discMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, toneMapped: false });
    const ringMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, toneMapped: false, transparent: true, opacity: 0.85 });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.075, 24), discMaterial);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.145, 32), ringMaterial);
    disc.renderOrder = 20;
    ring.renderOrder = 19;
    handle.add(disc, ring);
    this.scene.add(light);
    this.handles.add(handle);
    return { light, handle, materials: [discMaterial, ringMaterial] };
  }

  hitLight(clientX: number, clientY: number): number {
    const rect = this.canvas.getBoundingClientRect();
    const visibleWidth = VIEW_HEIGHT * (rect.width / rect.height);
    let nearest = -1;
    let nearestDistance = 32;
    this.lights.forEach((entry, index) => {
      const worldX = ((clientX - rect.left) / rect.width - 0.5) * visibleWidth;
      const worldY = (0.5 - (clientY - rect.top) / rect.height) * VIEW_HEIGHT;
      const px = (entry.light.position.x - worldX) * (rect.width / visibleWidth);
      const py = (entry.light.position.y - worldY) * (rect.height / VIEW_HEIGHT);
      const distance = Math.hypot(px, py);
      if (distance <= nearestDistance) {
        nearest = index;
        nearestDistance = distance;
      }
    });
    return nearest;
  }

  worldFromPointer(clientX: number, clientY: number, lightIndex: number): Vec3 {
    const rect = this.canvas.getBoundingClientRect();
    const visibleWidth = VIEW_HEIGHT * (rect.width / rect.height);
    const x = ((clientX - rect.left) / rect.width - 0.5) * visibleWidth;
    const y = (0.5 - (clientY - rect.top) / rect.height) * VIEW_HEIGHT;
    const z = this.lights[lightIndex]?.light.position.z ?? PREVIEW_LIGHT_Z_BASE;
    return [x, y, z];
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const render = () => {
      if (!this.running) return;
      this.renderer.render(this.scene, this.camera);
      this.frame = requestAnimationFrame(render);
    };
    this.frame = requestAnimationFrame(render);
  }

  dispose(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.diffuseTexture?.dispose();
    this.normalTexture?.dispose();
    this.mesh?.geometry.dispose();
    this.mesh?.material.dispose();
    for (const entry of this.lights) {
      entry.handle.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose();
      });
      entry.materials.forEach((material) => material.dispose());
    }
    this.renderer.dispose();
  }
}
