import { expect, test } from "bun:test";

import { Schema } from "effect";

import { gpuCompatibility, GpuInfo } from "../electron/gpuCompatibility.ts";

const profile = "a".repeat(64);

const launches = (info: typeof GpuInfo.Encoded) => {
  const gpu = Schema.decodeSync(GpuInfo)(info);

  return ["one", "two"].map((session) => gpuCompatibility(gpu, profile, session));
};

const apple = { active: true, vendorId: 0x106b, deviceId: 0 };

const m4 = { ...apple, deviceString: "Apple M4 Pro" };

const build = "Version 26.1 (Build 25B78)";

const named = (deviceString: string) => ({ gpuDevice: [{ ...apple, deviceString }] });

const angle = (chip: string, version = "Unspecified Version") =>
  `ANGLE (Apple, ANGLE Metal Renderer: ${chip}, ${version})`;

const rendered = (glRenderer: string) => ({ gpuDevice: [apple], auxAttributes: { glRenderer } });

const reported = (descriptor: string) => ({ ...rendered(descriptor), ...named(descriptor) });

test("an Apple silicon GPU named by its chip keeps one segment key across launches", () => {
  const [chip, relaunched] = launches({ gpuDevice: [m4] });
  expect(relaunched).toBe(chip);

  const [renderer, rendererRelaunched] = launches(rendered(angle("Apple M4 Pro")));
  expect(rendererRelaunched).toBe(renderer);

  expect(launches(named("Apple M3 Max"))[0]).not.toBe(chip);
});

test("the ANGLE Metal descriptor Chromium reports for Apple silicon keeps one key", () => {
  const [descriptor, relaunched] = launches(reported(angle("Apple M4 Pro", build)));
  expect(relaunched).toBe(descriptor);
});

test.each([
  ["an unnamed Apple GPU", { gpuDevice: [apple] }],
  ["a generic Apple GPU", named("Apple GPU")],
  ["a paravirtual Apple GPU", named("Apple Paravirtual device")],
  ["Virtual Apple M4 Pro", named("Virtual Apple M4 Pro")],
  ["Apple M4 Pro (Virtual)", named("Apple M4 Pro (Virtual)")],
  ["Not Apple M4 Pro", named("Not Apple M4 Pro")],
  [
    "a generic name over a valid renderer",
    { ...rendered(angle("Apple M4 Pro")), ...named("Apple GPU") },
  ],
  ["a bare renderer naming Virtual Apple M4 Pro", rendered("Virtual Apple M4 Pro")],
  ["an ANGLE renderer naming Virtual Apple M4 Pro", rendered(angle("Virtual Apple M4 Pro"))],
  ["an ANGLE renderer with leading words", rendered(`Virtual ${angle("Apple M4 Pro")}`)],
  ["an ANGLE renderer with trailing words", rendered(`${angle("Apple M4 Pro")} (Virtual)`)],
  [
    "an ANGLE descriptor with Virtual before the chip",
    reported(angle("Virtual Apple M4 Pro", build)),
  ],
  ["an ANGLE descriptor with words after the chip", reported(angle("Apple M4 Pro Virtual", build))],
  ["a non-Metal ANGLE backend", reported(angle("Apple M4 Pro", build).replace("Metal", "OpenGL"))],
  ["a malformed ANGLE version", reported(angle("Apple M4 Pro", `${build} (Virtual)`))],
  [
    "an ANGLE descriptor unlike its renderer",
    { ...rendered(angle("Apple M3 Max", build)), ...named(angle("Apple M4 Pro", build)) },
  ],
  ["an inactive Apple M4 Pro", { gpuDevice: [{ ...m4, active: false }] }],
  ["a non-Apple vendor named Apple M4 Pro", { gpuDevice: [{ ...m4, vendorId: 0x1002 }] }],
  [
    "Apple M4 Pro beside a second active GPU",
    { gpuDevice: [m4, { ...apple, deviceString: "Apple GPU" }] },
  ],
])("%s stays per launch", (_, info) => {
  const [first, relaunched] = launches(info);
  expect(relaunched).not.toBe(first);
});
