export type PreviewRole = "playhead" | "comparison" | "poster" | "strip";

const owners = new Set<object>();

const idle = new Set<() => void>();

const busy = new Set<() => void>();

export function subscribePreviewBusy(listener: () => void): () => void {
  const offBusy = onPreviewBusy(listener);
  const offIdle = onPreviewIdle(listener);

  return () => {
    offBusy();
    offIdle();
  };
}

export function previewBusy(): boolean {
  return owners.size !== 0;
}

// oxlint-disable-next-line anti-slop/no-object-parameters -- Demand is keyed only by object identity.
export function setPreviewDemand(owner: object, active: boolean): void {
  const before = previewBusy();

  if (active) owners.add(owner);
  else owners.delete(owner);

  if (before === previewBusy()) return;

  for (const callback of active ? busy : idle) callback();
}

export function onPreviewIdle(callback: () => void): () => void {
  idle.add(callback);

  return () => idle.delete(callback);
}

export function onPreviewBusy(callback: () => void): () => void {
  busy.add(callback);

  return () => busy.delete(callback);
}
