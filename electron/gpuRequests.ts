import type { OnBeforeRequestListenerDetails } from "electron";

import { GPU_API, GPU_PAGE, gpuJobPath } from "../src/gpuProtocol.ts";

type Request = Pick<
  OnBeforeRequestListenerDetails,
  "webContentsId" | "initiatorOrigin" | "resourceType" | "method" | "url"
>;

export interface GpuPage {
  readonly origin: string;
  readonly viteRoot?: string;
}

function viteModule(url: URL, root: string) {
  if ([...url.searchParams.keys()].some((key) => !["v", "t", "import"].includes(key))) return false;

  if (url.pathname === "/@vite/client" || url.pathname === "/@react-refresh") return true;

  if (/^\/@id\/__vite-browser-external(?::(?:node:)?[\w/-]+)?$/.test(url.pathname)) return true;
  const path = url.pathname.replace(/^\/@fs\/+/, "/@fs/");
  const relative = path.startsWith(root) ? path.slice(root.length) : path.slice(1);

  return /^(?:(?:web\/)?src|node_modules)\/[\w@./+-]+\.[cm]?[jt]sx?$/.test(relative);
}

/** Only fetches for the current job carry the key. Never authorize a script, even on localhost. */
export function gpuRequest(
  page: GpuPage,
  contentsId: number,
  request: Request,
  jobId: number,
): "deny" | "asset" | "job" {
  if (request.webContentsId !== contentsId || request.resourceType === "subFrame") return "deny";
  const url = URL.parse(request.url);

  if (url === null || url.username !== "" || url.password !== "") return "deny";
  const get = request.method === "GET";

  if (request.resourceType === "mainFrame")
    return get && url.href === page.origin + GPU_PAGE ? "asset" : "deny";

  if (
    request.initiatorOrigin !== undefined &&
    URL.parse(request.initiatorOrigin)?.origin !== page.origin
  )
    return "deny";

  const fetch = request.resourceType === "xhr" || request.resourceType === "other";

  if (get && (url.protocol === "blob:" || url.protocol === "data:"))
    return request.resourceType === "image" || fetch ? "asset" : "deny";

  if (url.origin !== page.origin) return "deny";

  if (fetch && url.pathname.startsWith(`${GPU_API}/`)) {
    const route = url.pathname.slice(GPU_API.length + 1);

    if (url.href !== page.origin + gpuJobPath(route, jobId)) return "deny";

    if (get && (route === "manifest" || /^(source|caption)\/\d+$/.test(route))) return "job";

    if (request.method === "POST" && route === "result") return "job";
  }

  if (!get) return "deny";

  if (url.pathname === "/favicon.svg") return "asset";

  if (request.resourceType !== "script") return "deny";

  if (/^\/assets\/[\w.-]+\.js$/.test(url.pathname)) return "asset";

  return page.viteRoot !== undefined && viteModule(url, page.viteRoot) ? "asset" : "deny";
}
