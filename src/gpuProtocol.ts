export const GPU_STDIN = "CUTFAC_GPU_STDIN";

export const GPU_READY = "cutfac:gpu:ready";

export const GPU_PAGE = "/gpu-render";

export const GPU_API = "/api/desktop/gpu";

export const GPU_SEGMENT_BYTES = 32 * 1024 * 1024;

export const GPU_SEGMENT_TOO_LARGE = "GPU segment exceeds the upload limit.";

export const gpuJobPath = (route: string, id: number) => `${GPU_API}/${route}?job=${id}`;

export const GPU_UNAVAILABLE =
  "The desktop GPU renderer is unavailable. Restart Cutfac Desktop and retry the export.";
