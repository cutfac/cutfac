export type Vec3 = readonly [number, number, number];

export interface Gpu3DOrbitCamera {
  readonly target: Vec3;
  readonly radius: number;
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
}

export interface Gpu3DCamera {
  readonly fov: number;
  readonly position: Vec3;
  readonly target: Vec3;
  readonly up?: Vec3;
  readonly near?: number;
  readonly far?: number;
  readonly orbit?: Gpu3DOrbitCamera;
}

export interface Gpu3DAmbientLight {
  readonly kind: "ambient";
  readonly color?: string;
  readonly intensity?: number;
}

export interface Gpu3DHemisphereLight {
  readonly kind: "hemisphere";
  readonly skyColor?: string;
  readonly groundColor?: string;
  readonly intensity?: number;
  readonly position?: Vec3;
}

export interface Gpu3DDirectionalLight {
  readonly kind: "directional";
  readonly color?: string;
  readonly intensity?: number;
  readonly position: Vec3;
  readonly target?: Vec3;
  readonly castShadow?: boolean;
  readonly shadowMapSize?: number;
  readonly shadowBounds?: number;
  readonly shadowBias?: number;
}

export interface Gpu3DPointLight {
  readonly kind: "point";
  readonly color?: string;
  readonly intensity?: number;
  readonly position: Vec3;
  readonly distance?: number;
  readonly decay?: number;
  readonly castShadow?: boolean;
}

export interface Gpu3DSpotLight {
  readonly kind: "spot";
  readonly color?: string;
  readonly intensity?: number;
  readonly position: Vec3;
  readonly target?: Vec3;
  readonly angle?: number;
  readonly penumbra?: number;
  readonly distance?: number;
  readonly decay?: number;
  readonly castShadow?: boolean;
}

export type Gpu3DLight =
  | Gpu3DAmbientLight
  | Gpu3DHemisphereLight
  | Gpu3DDirectionalLight
  | Gpu3DPointLight
  | Gpu3DSpotLight;

export interface Gpu3DMaterial {
  readonly color?: string;
  readonly metalness?: number;
  readonly roughness?: number;
  readonly emissive?: string;
  readonly emissiveIntensity?: number;
  readonly opacity?: number;
  readonly wireframe?: boolean;
}

export interface Gpu3DTransform {
  readonly position?: Vec3;
  readonly rotation?: Vec3;
  readonly scale?: Vec3 | number;
  readonly visible?: boolean;
}

// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- shared scene3d contract names the geometry kind `shape`
export type Gpu3DPrimitiveShape = "box" | "sphere" | "cylinder" | "torus" | "plane";

export interface Gpu3DPrimitiveObject extends Gpu3DTransform {
  readonly kind: "primitive";
  readonly id?: string;
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- shared scene3d contract field
  readonly shape: Gpu3DPrimitiveShape;
  readonly size?: Vec3;
  readonly material?: Gpu3DMaterial;
  readonly castShadow?: boolean;
  readonly receiveShadow?: boolean;
}

interface Gpu3DGlbBase extends Gpu3DTransform {
  readonly kind: "glb";
  readonly id: string;
  readonly clipName?: string;
  readonly clipTime?: number;
  readonly clipLoop?: boolean;
  readonly normalizeHeight?: number;
  readonly castShadow?: boolean;
  readonly receiveShadow?: boolean;
}

export type Gpu3DGlbObject =
  | (Gpu3DGlbBase & { readonly src: string; readonly data?: never })
  | (Gpu3DGlbBase & { readonly data: ArrayBuffer | Uint8Array; readonly src?: never });

export type Gpu3DObject = Gpu3DPrimitiveObject | Gpu3DGlbObject;

export interface Gpu3DSceneSpec {
  readonly width: number;
  readonly height: number;
  readonly preview?: {
    readonly width: number;
    readonly height: number;
    readonly shadowScale: number;
    readonly bytes: number;
  };
  readonly background?: string | "transparent";
  readonly environment?: "studio" | "none";
  readonly toneMappingExposure?: number;
  readonly camera: Gpu3DCamera;
  readonly lights?: readonly Gpu3DLight[];
  readonly objects: readonly Gpu3DObject[];
}

export interface ResolvedGpu3DCamera {
  readonly fov: number;
  readonly position: Vec3;
  readonly target: Vec3;
  readonly up: Vec3;
  readonly near: number;
  readonly far: number;
}

export interface AutoFitTransform {
  readonly scale: number;
  readonly offset: Vec3;
}
