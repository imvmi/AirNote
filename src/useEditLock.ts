import { useEffect, useState } from "react";
/** Serialize editing of a note across tabs on the same origin. Cloud conflicts use versions. */
export function useEditLock(id: string | null) {
  const [held, setHeld] = useState<string | null>(null);
  useEffect(() => {
    setHeld(null);
    if (!id) return;
    if (!navigator.locks) {
      setHeld(id);
      return;
    }
    let disposed = false,
      release: (() => void) | undefined;
    const controller = new AbortController();
    void navigator.locks
      .request(
        "qingjian-edit-" + id,
        { signal: controller.signal },
        async () => {
          if (disposed) return;
          setHeld(id);
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      )
      .catch(() => {});
    return () => {
      disposed = true;
      controller.abort();
      release?.();
    };
  }, [id]);
  return !id || held === id;
}
