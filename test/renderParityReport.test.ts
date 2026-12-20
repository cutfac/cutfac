import { describe, expect, test } from "bun:test";

import {
  DEFAULT_PSNR_FLOOR,
  psnrFloor,
  SOFTWARE_HDR_PSNR_FLOOR,
  softwareRasterizer,
} from "../tools/render-parity-report.ts";

const SWIFTSHADER =
  "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)";

const LLVMPIPE = "ANGLE (Mesa, llvmpipe (LLVM 20.1.2 128 bits), OpenGL 4.5)";

const METAL = "ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)";

describe("HDR PSNR floor", () => {
  test("software rasterizers are none, SwiftShader and llvmpipe", () => {
    expect(softwareRasterizer("none")).toBe(true);
    expect(softwareRasterizer(" None ")).toBe(true);
    expect(softwareRasterizer(SWIFTSHADER)).toBe(true);
    expect(softwareRasterizer(LLVMPIPE)).toBe(true);
    expect(softwareRasterizer(METAL)).toBe(false);
    expect(softwareRasterizer("unknown")).toBe(false);
    expect(softwareRasterizer("WebKit WebGL (renderer hidden)")).toBe(false);
    expect(softwareRasterizer("")).toBe(false);
    expect(softwareRasterizer(undefined)).toBe(false);
  });

  test("only HDR cases on a software canvas use the lower floor", () => {
    expect(psnrFloor(true, SWIFTSHADER)).toBe(SOFTWARE_HDR_PSNR_FLOOR);
    expect(psnrFloor(true, "none")).toBe(SOFTWARE_HDR_PSNR_FLOOR);
    expect(psnrFloor(true, METAL)).toBe(DEFAULT_PSNR_FLOOR);
    expect(psnrFloor(true, "unknown")).toBe(DEFAULT_PSNR_FLOOR);
    expect(psnrFloor(true, "WebKit WebGL (renderer hidden)")).toBe(DEFAULT_PSNR_FLOOR);
    expect(psnrFloor(false, SWIFTSHADER)).toBe(DEFAULT_PSNR_FLOOR);
    expect(psnrFloor(undefined, "none")).toBe(DEFAULT_PSNR_FLOOR);
    expect(psnrFloor(true, undefined)).toBe(DEFAULT_PSNR_FLOOR);
  });
});
