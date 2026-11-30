import { lazy, Suspense, useEffect } from "react";
import Navbar from "./components/Navbar";
import Hero from "./components/Hero";
import About from "./components/About";
import BackToTop from "./components/BackToTop";
import DeferredSection from "./components/DeferredSection";
import {
  loadBlog,
  loadContact,
  loadPortfolio,
  requestMountAllSections,
} from "./lib/sections";

const Portfolio = lazy(loadPortfolio);
const Blog = lazy(loadBlog);
const Contact = lazy(loadContact);

function SectionFallback({ minHeight }: { minHeight: number }) {
  return <div style={{ minHeight }} aria-hidden="true" />;
}

export default function App() {
  useEffect(() => {
    let idleId: number | undefined;
    let timeoutId: number | undefined;

    const mountAfterPaint = () => {
      if (typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(
          () => {
            void requestMountAllSections();
          },
          { timeout: 1500 },
        );
      } else {
        timeoutId = setTimeout(() => {
          void requestMountAllSections();
        }, 600);
      }
    };

    if (document.readyState === "complete") {
      mountAfterPaint();
    } else {
      window.addEventListener("load", mountAfterPaint, { once: true });
    }

    return () => {
      window.removeEventListener("load", mountAfterPaint);
      if (idleId !== undefined && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    };
  }, []);

  return (
    <main className="min-h-screen bg-[#141414]">
      <Navbar />
      <Hero />
      <About />

      <DeferredSection id="portfolio" minHeight={720}>
        <Suspense fallback={<SectionFallback minHeight={720} />}>
          <Portfolio />
        </Suspense>
      </DeferredSection>

      <DeferredSection id="blog" minHeight={640}>
        <Suspense fallback={<SectionFallback minHeight={640} />}>
          <Blog />
        </Suspense>
      </DeferredSection>

      <DeferredSection id="contact" minHeight={640}>
        <Suspense fallback={<SectionFallback minHeight={640} />}>
          <Contact />
        </Suspense>
      </DeferredSection>

      <BackToTop />

      <footer className="bg-[#EDEDED] py-8 text-center text-[#666666] text-xs">
        <p>&copy; {new Date().getFullYear()} Amir Off. All rights reserved.</p>
      </footer>
    </main>
  );
}
