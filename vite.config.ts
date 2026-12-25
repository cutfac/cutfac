import { fileURLToPath } from "node:url";

import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const server = `http://localhost:${process.env["CUTFAC_PORT"] ?? 4317}`;

export default defineConfig(({ mode }) => ({
  root: "web",
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  // Vite's dependency scan doesn't follow `new Worker(new URL(...))`, so scan the workers as entries too.
  optimizeDeps: { entries: ["**/*.html", "src/**/*-worker.ts"] },
  resolve: { alias: { "@": fileURLToPath(new URL("./web/src", import.meta.url)) } },
  build:
    mode === "trial"
      ? {
          outDir: "../dist/trial",
          emptyOutDir: true,
          rolldownOptions: { input: fileURLToPath(new URL("./web/try.html", import.meta.url)) },
        }
      : { outDir: "../dist/web", emptyOutDir: true },
  server: {
    // Keep the board's own Host, so the server sees its requests as same-origin.
    proxy: {
      "/api": {
        target: server,
        changeOrigin: false,
        configure(proxy) {
          // Bun's watch restart closes the upstream without ending the proxied event stream.
          proxy.on("proxyRes", (upstream, _request, response) => {
            if (!upstream.headers["content-type"]?.startsWith("text/event-stream")) return;
            upstream.once("close", () => {
              if (!upstream.complete && !response.writableEnded) response.end();
            });
          });
        },
      },
      "/files": { target: server, changeOrigin: false },
    },
  },
}));
