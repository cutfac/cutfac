import { createHash } from "node:crypto";
import { release } from "node:os";

import { Schema } from "effect";

const driver = {
  driverVendor: Schema.optionalKey(Schema.String),
  driverVersion: Schema.optionalKey(Schema.String),
};

export const GpuInfo = Schema.Struct({
  gpuDevice: Schema.Array(
    Schema.Struct({
      active: Schema.optionalKey(Schema.Boolean),
      vendorId: Schema.optionalKey(Schema.Int),
      deviceId: Schema.optionalKey(Schema.Int),
      vendorString: Schema.optionalKey(Schema.String),
      deviceString: Schema.optionalKey(Schema.String),
      ...driver,
    }),
  ),
  auxAttributes: Schema.optionalKey(
    Schema.Struct({
      glVendor: Schema.optionalKey(Schema.String),
      glRenderer: Schema.optionalKey(Schema.String),
      glVersion: Schema.optionalKey(Schema.String),
      ...driver,
    }),
  ),
});

const APPLE_VENDOR = 0x106b;

const CHIP = String.raw`Apple [AM]\d+(?: (?:Pro|Max|Ultra))?`;

const appleChip = new RegExp(`^${CHIP}$`);

const VERSION = String.raw`Unspecified Version|Version \d+(?:\.\d+){0,2} \(Build [0-9A-Za-z]+\)`;

const angleMetal = new RegExp(
  String.raw`^ANGLE \(Apple, ANGLE Metal Renderer: ${CHIP}, (?:${VERSION})\)$`,
);

// Apple silicon GPUs are not PCI devices, so Chromium reports device ID 0 and names the chip.
function namesAppleChip(gpu: typeof GpuInfo.Type) {
  const [device, ...others] = gpu.gpuDevice.filter((candidate) => candidate.active);

  if (device === undefined || others.length > 0) return false;

  if (device.vendorId !== APPLE_VENDOR || (device.deviceId ?? 0) !== 0) return false;

  const name = device.deviceString;
  const glRenderer = gpu.auxAttributes?.glRenderer;

  if (!name) return angleMetal.test(glRenderer ?? "");

  return appleChip.test(name) || (angleMetal.test(name) && (!glRenderer || glRenderer === name));
}

export function gpuCompatibility(gpu: typeof GpuInfo.Type, profile: string, sessionId: string) {
  const identified =
    gpu.gpuDevice.some(
      (device) => device.active && (device.vendorId ?? 0) > 0 && (device.deviceId ?? 0) > 0,
    ) || namesAppleChip(gpu);

  const renderer = {
    revision: "cutfac-gpu-segment-v1",
    platform: process.platform,
    os: process.getSystemVersion?.() ?? release(),
    kernel: release(),
    arch: process.arch,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    gpu,
    profile,
    session: identified ? null : sessionId,
  };

  return createHash("sha256").update(JSON.stringify(renderer)).digest("hex");
}
