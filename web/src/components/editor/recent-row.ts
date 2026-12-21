import { useEffect, useRef, useState } from "react";

/** The row just placed, marked for a moment so the user sees where it landed. */
export function useRecentRow() {
  const [recentRowId, setRecentRowId] = useState<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  function markRecent(id: string) {
    setRecentRowId(id);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setRecentRowId(undefined), 1600);
  }

  return { recentRowId, markRecent };
}
