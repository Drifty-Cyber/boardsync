"use client";

import { type ComponentType, useEffect, useRef, useState } from "react";

/** Loads the demo, and Yjs with it, only once the visitor scrolls near it. */
export function DemoLoader() {
  const place = useRef<HTMLDivElement>(null);
  const [Demo, setDemo] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    import("./merge-demo").then(
      (m) => setDemo(() => m.default),
      () => setFailed(true),
    );
  };

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        load();
      },
      { rootMargin: "200px" },
    );
    if (place.current) observer.observe(place.current);
    return () => observer.disconnect();
  }, []);

  if (Demo) return <Demo />;
  return (
    <div ref={place} className="demo demo-empty">
      {failed ? (
        <button type="button" className="btn btn-plain" onClick={load}>
          The demo did not load. Try again
        </button>
      ) : (
        <p>Laying out the cards...</p>
      )}
      <noscript>The demo needs JavaScript.</noscript>
    </div>
  );
}
