"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Script from "next/script";

// Наружный контейнер скрывается только через visibility/transform, НЕ display:none:
// иначе Яндекс отказывается рендерить блок (CONTAINER_IS_HIDDEN).
const RSY_ID = process.env.NEXT_PUBLIC_RSY_ID;
const DESKTOP_BLOCKS = [9, 10, 11].map((n) => `R-A-${RSY_ID}-${n}`);
const MOBILE_BLOCKS = [12, 13, 14].map((n) => `R-A-${RSY_ID}-${n}`);
const ALL_BLOCKS = [...DESKTOP_BLOCKS, ...MOBILE_BLOCKS];
const SHOW_DELAY_MS = 2_000;
const REOPEN_DELAY_MS = 20_000;
const ROTATION_MS = 30_000;
const RENDER_DELAY_MS = 450;
const COUNTDOWN_SECONDS = 5;

// ТЕСТ: реклама включается только после старта скачивания.
const ADS_AFTER_DOWNLOAD_ONLY = true;

const containerId = (blockId: string) => `yandex_rtb_${blockId}`;

declare global {
  interface Window {
    Ya?: {
      Context?: {
        AdvManager?: {
          render: (options: { blockId: string; renderTo: string }) => void;
          destroy?: (options: { blockId: string }) => void;
        };
      };
    };
    yaContextCb?: Array<() => void>;
  }
}

export default function RsyBanner() {
  const [activated, setActivated] = useState(!ADS_AFTER_DOWNLOAD_ONLY);
  const [visible, setVisible] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [blockIndex, setBlockIndex] = useState(0);
  const [countdown, setCountdown] = useState(COUNTDOWN_SECONDS);
  const [tabHidden, setTabHidden] = useState(false);
  const visibleRef = useRef(false);
  const hasShownRef = useRef(false);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const renderedRef = useRef(new Set<string>());
  const attemptsRef = useRef(new Map<string, number>());
  const retryTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  const disabled = !RSY_ID || !activated;
  const paused = tabHidden;
  const pausedRef = useRef(paused);
  const disabledRef = useRef(disabled);

  const clearShowTimer = useCallback(() => {
    if (showTimerRef.current) clearTimeout(showTimerRef.current);
    showTimerRef.current = null;
  }, []);

  const destroyAds = useCallback(() => {
    clearShowTimer();
    retryTimersRef.current.forEach(clearTimeout);
    retryTimersRef.current.clear();
    for (const blockId of ALL_BLOCKS) {
      try {
        window.Ya?.Context?.AdvManager?.destroy?.({ blockId });
      } catch {}
      document.getElementById(containerId(blockId))?.replaceChildren();
    }
    renderedRef.current.clear();
    attemptsRef.current.clear();
  }, [clearShowTimer]);

  const show = useCallback(() => {
    if (visibleRef.current || pausedRef.current || disabledRef.current) return;
    clearShowTimer();
    visibleRef.current = true;
    hasShownRef.current = true;
    setMobile(window.innerWidth <= 768);
    setBlockIndex(0);
    setCountdown(COUNTDOWN_SECONDS);
    setVisible(true);
  }, [clearShowTimer]);

  const scheduleShow = useCallback(
    (delay: number) => {
      clearShowTimer();
      if (pausedRef.current || disabledRef.current || visibleRef.current) return;
      showTimerRef.current = setTimeout(show, delay);
    },
    [clearShowTimer, show],
  );

  const close = useCallback(() => {
    visibleRef.current = false;
    setVisible(false);
    destroyAds();
    scheduleShow(REOPEN_DELAY_MS);
  }, [destroyAds, scheduleShow]);

  useEffect(() => {
    pausedRef.current = paused;
    disabledRef.current = disabled;
    if (paused || disabled) {
      visibleRef.current = false;
      const hideTimer = window.setTimeout(() => setVisible(false), 0);
      destroyAds();
      return () => window.clearTimeout(hideTimer);
    }
    scheduleShow(SHOW_DELAY_MS);
    return clearShowTimer;
  }, [clearShowTimer, destroyAds, disabled, paused, scheduleShow]);

  useEffect(() => {
    const onDownloadStarted = () => {
      if (!RSY_ID || hasShownRef.current || pausedRef.current) return;
      disabledRef.current = false;
      setActivated(true);
      clearShowTimer();
      show();
    };
    window.addEventListener("savetube-download-started", onDownloadStarted);
    return () => window.removeEventListener("savetube-download-started", onDownloadStarted);
  }, [clearShowTimer, show]);

  useEffect(() => {
    const onVisibility = () => setTabHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    const onResize = () => {
      setMobile(window.innerWidth <= 768);
      setBlockIndex(0);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!visible || paused || disabled) return;
    const timer = setInterval(() => {
      setBlockIndex((current) => (current + 1) % DESKTOP_BLOCKS.length);
    }, ROTATION_MS);
    return () => clearInterval(timer);
  }, [disabled, mobile, paused, visible]);

  useEffect(() => {
    if (!visible || paused || disabled) return;
    let left = COUNTDOWN_SECONDS;
    const timer = setInterval(() => {
      left -= 1;
      setCountdown(left);
      if (left <= 0) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [disabled, paused, visible]);

  const blocks = mobile ? MOBILE_BLOCKS : DESKTOP_BLOCKS;
  const activeBlock = blocks[blockIndex];

  useEffect(() => {
    if (!visible || paused || disabled) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (
        cancelled ||
        pausedRef.current ||
        disabledRef.current ||
        renderedRef.current.has(activeBlock)
      ) {
        return;
      }
      renderedRef.current.add(activeBlock);
      const attempts = (attemptsRef.current.get(activeBlock) ?? 0) + 1;
      attemptsRef.current.set(activeBlock, attempts);
      window.yaContextCb = window.yaContextCb ?? [];
      window.yaContextCb.push(() => {
        if (
          pausedRef.current ||
          disabledRef.current ||
          !renderedRef.current.has(activeBlock) ||
          !document.getElementById(containerId(activeBlock))
        ) {
          return;
        }
        window.Ya?.Context?.AdvManager?.render({
          blockId: activeBlock,
          renderTo: containerId(activeBlock),
        });
      });

      const retryTimer = setTimeout(() => {
        retryTimersRef.current.delete(retryTimer);
        const container = document.getElementById(containerId(activeBlock));
        if (container?.childElementCount === 0 && attempts < 3) {
          renderedRef.current.delete(activeBlock);
        }
      }, 3_000);
      retryTimersRef.current.add(retryTimer);
    }, RENDER_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeBlock, disabled, paused, visible]);

  useEffect(() => {
    return () => {
      visibleRef.current = false;
      destroyAds();
    };
  }, [destroyAds]);

  if (!RSY_ID || !activated) return null;

  return (
    <>
      <Script
        id="savetube-yandex-ads"
        src="https://yandex.ru/ads/system/context.js"
        strategy="lazyOnload"
      />
      <div
        className={`fixed inset-x-0 bottom-0 z-40 bg-white shadow-[0_-4px_16px_rgba(0,0,0,0.12)] transition-[transform,opacity] duration-300 dark:bg-zinc-900 ${
          visible && !paused && !disabled
            ? "visible translate-y-0 opacity-100"
            : "invisible translate-y-full opacity-0 pointer-events-none"
        }`}
        aria-hidden={!visible || paused || disabled}
      >
        <button
          type="button"
          onClick={close}
          disabled={countdown > 0}
          aria-label={countdown > 0 ? `Рекламу можно закрыть через ${countdown}` : "Закрыть рекламу"}
          className={`absolute -top-8 right-0 flex size-8 items-center justify-center rounded-t-lg text-base ${
            countdown > 0
              ? "bg-zinc-700 text-zinc-300"
              : "bg-zinc-900 text-white hover:bg-zinc-700"
          }`}
        >
          {countdown > 0 ? countdown : "✕"}
        </button>
        <div className="w-full">
          {DESKTOP_BLOCKS.map((id) => (
            <div
              key={id}
              className={!mobile && id === activeBlock ? "block w-full" : "hidden"}
            >
              <div id={containerId(id)} className="w-full" />
            </div>
          ))}
          {MOBILE_BLOCKS.map((id) => (
            <div
              key={id}
              className={mobile && id === activeBlock ? "block w-full" : "hidden"}
            >
              <div id={containerId(id)} className="w-full" />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
