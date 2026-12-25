import { GPU_PAGE, GPU_SEGMENT_TOO_LARGE } from "../../../src/gpuProtocol.ts";

if (location.pathname === GPU_PAGE) {
  let busy = false;
  let last = 0;

  Object.defineProperty(window, "cutfacGpuJob", {
    value: async (id: number) => {
      if (busy || !Number.isSafeInteger(id) || id <= last) throw new Error("Invalid GPU job");
      busy = true;
      last = id;
      const controller = new AbortController();
      const abort = () => controller.abort();
      window.addEventListener("pagehide", abort, { once: true });

      try {
        const { render } = await import("./render.ts");
        const profile = await render(id, controller.signal);
        controller.signal.throwIfAborted();

        return { id, profile };
      } catch (error) {
        controller.signal.throwIfAborted();
        const message = error instanceof Error ? error.message : "";

        const failure =
          message === GPU_SEGMENT_TOO_LARGE
            ? "size"
            : /WebGPU|WebCodecs|adapter|supported AVC encoder/i.test(message)
              ? "device"
              : "encode";

        return { id, failure };
      } finally {
        window.removeEventListener("pagehide", abort);
        abort();
        busy = false;
      }
    },
  });
} else {
  void import("../main.tsx");
}
