import { GPU_API, GPU_PAGE } from "../../../src/gpuProtocol.ts";

if (location.pathname === GPU_PAGE) {
  const controller = new AbortController();
  window.addEventListener("pagehide", () => controller.abort(), { once: true });

  void import("./render.ts")
    .then(({ render }) => render(controller.signal))
    .catch((error) => {
      if (controller.signal.aborted) return;

      const message = error instanceof Error ? error.message : "";

      const reason = /512 MiB/.test(message)
        ? "size"
        : /WebGPU|WebCodecs|adapter|supported AVC encoder/i.test(message)
          ? "device"
          : "encode";

      return fetch(`${GPU_API}/failed`, {
        method: "POST",
        headers: { "x-cutfac-failure": reason },
        redirect: "error",
      }).catch(() => undefined);
    });
} else {
  void import("../main.tsx");
}
