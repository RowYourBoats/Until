"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./HorizonBoard.module.css";

/**
 * Full-screen Horizon board: every horizon in its own column. It is layout
 * only: EventList passes in each column's cards (rendered by the same
 * renderSection as the main view, wired to the same handlers), so every
 * action behaves exactly as it does in the list.
 *
 * At BOARD_MIN_WIDTH and wider the columns sit side by side. Narrower (the
 * phone), they become a swipe pager: one column per screen, native
 * scroll-snap. Swiping right past the first column closes the board.
 */

export const BOARD_MIN_WIDTH = 1024;

export interface BoardColumn {
  key: string;
  title: string;
  count: number;
  content: React.ReactNode;
}

interface Props {
  dateLabel: string;
  columns: BoardColumn[];
  themeLabel: string;
  onToggleTheme: () => void;
  onNew: () => void;
  archiveShown: boolean;
  onToggleArchive: () => void;
  onClose: () => void;
  /** Esc doesn't close the board while this is true (e.g. the edit form is open). */
  escBlocked: boolean;
  /** Pager only: the column to open on. */
  initialColumnKey?: string;
}

const isPagerWidth = () => typeof window !== "undefined" && window.innerWidth < BOARD_MIN_WIDTH;

export default function HorizonBoard({ dateLabel, columns, themeLabel, onToggleTheme, onNew, archiveShown, onToggleArchive, onClose, escBlocked, initialColumnKey }: Props) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pager, setPager] = useState(isPagerWidth);
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, columns.findIndex(c => c.key === initialColumnKey)));
  const pagerRef = useRef<HTMLDivElement>(null);
  const edgeSwipe = useRef<{ x: number; y: number; atStart: boolean } | null>(null);

  // Lock the page behind the overlay so only the columns scroll.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    onChange();
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  // Width decides the layout; resizing across the threshold switches it.
  useEffect(() => {
    const onResize = () => setPager(isPagerWidth());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Pager: open on the requested column (and keep the current one on relayout).
  useLayoutEffect(() => {
    const el = pagerRef.current;
    if (!pager || !el) return;
    el.scrollTo({ left: activeIndex * el.clientWidth, behavior: "instant" as ScrollBehavior });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pager]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || escBlocked) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      // In browser fullscreen, the browser takes Esc to leave fullscreen first.
      if (document.fullscreenElement) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, escBlocked]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };

  const onPagerScroll = () => {
    const el = pagerRef.current;
    if (!el || el.clientWidth === 0) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    if (i !== activeIndex) setActiveIndex(i);
  };

  const goTo = (i: number) => {
    const el = pagerRef.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
  };

  // Swiping right on the first column (already at the left edge) closes the board.
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    const el = pagerRef.current;
    edgeSwipe.current = { x: t.clientX, y: t.clientY, atStart: !!el && el.scrollLeft <= 2 };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = edgeSwipe.current;
    edgeSwipe.current = null;
    if (!start?.atStart || escBlocked) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (dx > 70 && Math.abs(dy) < dx * 0.5) onClose();
  };

  const active = columns[Math.min(activeIndex, columns.length - 1)];

  return (
    <div className={`${styles.board} ${pager ? styles.boardPager : ""}`} role="dialog" aria-label="Horizon board">
      <div className={styles.header}>
        {pager ? (
          <div className={styles.pagerTitle}>
            {active?.title} <span className={styles.count}>{active?.count}</span>
          </div>
        ) : (
          <div className={styles.date}>{dateLabel}</div>
        )}
        <div className={styles.actions}>
          <button className={styles.textBtn} onClick={onNew}>New</button>
          <button className={styles.textBtn} onClick={onToggleArchive} style={archiveShown ? { textDecoration: "underline" } : undefined}>Archive</button>
          <button className={styles.textBtn} onClick={onToggleTheme}>{themeLabel}</button>
          {!pager && (
            <button className={styles.textBtn} onClick={toggleFullscreen}>{isFullscreen ? "Exit full screen" : "Full screen"}</button>
          )}
          <button className={styles.textBtn} onClick={onClose} title="Back to list (Esc / B)">Close</button>
        </div>
      </div>

      {pager ? (
        <>
          <div className={styles.dots} role="tablist">
            {columns.map((col, i) => (
              <button
                key={col.key}
                role="tab"
                aria-selected={i === activeIndex}
                aria-label={`${col.title} (${col.count})`}
                className={`${styles.dot} ${i === activeIndex ? styles.dotActive : ""}`}
                onClick={() => goTo(i)}
              />
            ))}
          </div>
          <div
            ref={pagerRef}
            className={styles.pager}
            onScroll={onPagerScroll}
            onTouchStart={onTouchStart}
            onTouchEnd={onTouchEnd}
          >
            {columns.map(col => (
              <section key={col.key} className={styles.page} aria-label={col.title}>
                {col.count > 0 ? col.content : <div className={styles.empty}>Nothing here</div>}
              </section>
            ))}
          </div>
        </>
      ) : (
        <div className={styles.columns}>
          {columns.map(col => (
            <section key={col.key} className={styles.column}>
              <h3 className={styles.columnTitle}>
                {col.title} <span className={styles.count}>{col.count}</span>
              </h3>
              <div className={styles.columnBody}>
                {col.count > 0 ? col.content : <div className={styles.empty}>—</div>}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
