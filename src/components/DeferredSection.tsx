import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  areAllSectionsRequested,
  MOUNT_SECTIONS_EVENT,
  requestMountAllSections,
} from "@/lib/sections";
import { refreshLenisDimensions, scrollToTarget } from "@/lib/lenis";

const DEFERRED_HASHES = new Set(["#portfolio", "#blog", "#contact"]);

/**
 * Mount children when nearing the viewport, on post-load idle, or when
 * hash navigation is requested. Keeps a stable `id` anchor before mount.
 */
export default function DeferredSection({
  id,
  children,
  rootMargin = "400px",
  minHeight = 420,
  className,
  scrollOffset = -70,
}: {
  id?: string;
  children: ReactNode;
  rootMargin?: string;
  minHeight?: number;
  className?: string;
  scrollOffset?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => {
    if (typeof IntersectionObserver === "undefined") return true;
    if (areAllSectionsRequested()) return true;
    if (typeof location !== "undefined" && DEFERRED_HASHES.has(location.hash)) {
      return true;
    }
    return false;
  });

  useEffect(() => {
    const mount = () => setVisible(true);
    const onHashChange = () => {
      if (DEFERRED_HASHES.has(location.hash)) {
        void requestMountAllSections();
        setVisible(true);
      }
    };

    window.addEventListener(MOUNT_SECTIONS_EVENT, mount);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener(MOUNT_SECTIONS_EVENT, mount);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    if (visible) return;
    const el = ref.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [rootMargin, visible]);

  // Handle initial page load with a deep-link hash (e.g. /#contact).
  useEffect(() => {
    if (!id || typeof location === "undefined") return;
    if (location.hash !== `#${id}`) return;

    let cancelled = false;
    void requestMountAllSections().then(() => {
      if (!cancelled) {
        refreshLenisDimensions();
        scrollToTarget(`#${id}`, { offset: scrollOffset });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [id, scrollOffset]);

  return (
    <div
      id={id}
      ref={ref}
      className={className}
      style={visible ? undefined : { minHeight }}
    >
      {visible ? children : null}
    </div>
  );
}
