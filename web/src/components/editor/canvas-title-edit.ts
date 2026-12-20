import { useEffect, useEffectEvent } from "react";

const listeners = new Set<() => void>();

export function requestTitleEdit(): void {
  for (const listener of listeners) listener();
}

export function useTitleEditRequest(onRequest: () => void): void {
  const request = useEffectEvent(onRequest);

  useEffect(() => {
    const listener = () => request();
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  }, []);
}
