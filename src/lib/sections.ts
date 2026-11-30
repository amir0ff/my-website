export const MOUNT_SECTIONS_EVENT = "amiroff:mount-sections";

export const loadPortfolio = () => import("../components/Portfolio");
export const loadBlog = () => import("../components/Blog");
export const loadContact = () => import("../components/Contact");

let preloadPromise: Promise<void> | null = null;
let allMounted = false;

export function areAllSectionsRequested(): boolean {
  return allMounted;
}

function nextTwoFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

/**
 * Preload all lazy below-fold sections and signal DeferredSection wrappers
 * to mount so scroll target coordinates remain stable.
 */
export async function requestMountAllSections(): Promise<void> {
  allMounted = true;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(MOUNT_SECTIONS_EVENT));
  }
  if (!preloadPromise) {
    preloadPromise = Promise.all([
      loadPortfolio(),
      loadBlog(),
      loadContact(),
    ]).then(() => undefined);
  }
  await preloadPromise;
  await nextTwoFrames();
}
