import { Predicate } from "effect";

import { watchDeviceLoss } from "./gpu-device";

// Three subscribes to device.lost with a closure over the entire renderer, and
// assigns onuncapturederror. Give each preview a detachable view of both events.
export function sceneDevice(device: GPUDevice, context: GPUCanvasContext) {
  const loss = Promise.withResolvers<GPUDeviceLostInfo>();
  const off = watchDeviceLoss(device, loss.resolve);
  const methods = new Map<PropertyKey, unknown>();
  let handler: GPUDevice["onuncapturederror"] = null;

  const view = new Proxy(device, {
    get(target, key: keyof GPUDevice) {
      if (key === "lost") return loss.promise;

      if (key === "onuncapturederror") return handler;

      if (methods.has(key)) return methods.get(key);
      const value: unknown = target[key];

      if (!Predicate.isFunction(value)) return value;
      const method: unknown = value.bind(target);
      methods.set(key, method);

      return method;
    },
    set(_, key, value: GPUDevice["onuncapturederror"]) {
      if (key !== "onuncapturederror") return false;

      if (handler) device.removeEventListener("uncapturederror", handler);
      handler = value;

      if (handler) device.addEventListener("uncapturederror", handler);

      return true;
    },
  });

  return {
    device: view,
    // WebIDL requires the native device in GPUCanvasConfiguration, not a proxy.
    context: {
      canvas: context.canvas,
      configure: (options: GPUCanvasConfiguration) => context.configure({ ...options, device }),
      getConfiguration: () => context.getConfiguration(),
      getCurrentTexture: () => context.getCurrentTexture(),
      unconfigure: () => context.unconfigure(),
    },
    dispose() {
      off();
      view.onuncapturederror = null;
    },
  };
}
