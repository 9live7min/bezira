import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface LiveColorInputProps {
  value: string;
  ariaLabel?: string;
  className?: string;
  style?: React.CSSProperties;
  debounceMs?: number;
  onPreview?: (hex: string) => void;
  onCommit: (hex: string) => void;
}

/**
 * High-frequency-safe `<input type="color">` wrapper.
 *
 * Windows Chromium fires React `onChange` (native `input`) 60-120 times/sec while
 * dragging inside the color picker popup. Dispatching a document transaction +
 * WAL fsync + WebSocket sync on every tick floods the undo stack (`v1 -> v167`)
 * and stalls the main thread.
 *
 * This component:
 * 1. Updates its own swatch value immediately (0ms UI latency).
 * 2. Coalesces `onPreview` into at most one call per `requestAnimationFrame`.
 * 3. Debounces `onCommit` (default 180ms) and flushes immediately on native
 *    `change` (picker closed), `blur`, or component unmount.
 */
export const LiveColorInput: React.FC<LiveColorInputProps> = ({
  value,
  ariaLabel,
  className = 'vec-swatch-input',
  style,
  debounceMs = 180,
  onPreview,
  onCommit,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [liveHex, setLiveHex] = useState<string | null>(null);

  const pendingHexRef = useRef<string | null>(null);
  const previewHexRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const onPreviewRef = useRef(onPreview);
  const onCommitRef = useRef(onCommit);
  onPreviewRef.current = onPreview;
  onCommitRef.current = onCommit;

  const cancelScheduled = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    previewHexRef.current = null;
  }, []);

  const flushCommit = useCallback(() => {
    const pending = pendingHexRef.current;
    cancelScheduled();
    if (pending !== null) {
      pendingHexRef.current = null;
      setLiveHex(null);
      onCommitRef.current(pending);
    }
  }, [cancelScheduled]);

  // Flush immediately when the browser fires native `change` (color popup closed)
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const handleNativeChange = () => {
      flushCommit();
    };
    el.addEventListener('change', handleNativeChange);
    return () => {
      el.removeEventListener('change', handleNativeChange);
    };
  }, [flushCommit]);

  // Flush any pending commit on unmount (e.g. switching selection or closing panel)
  useEffect(() => {
    return () => {
      const pending = pendingHexRef.current;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (pending !== null) {
        pendingHexRef.current = null;
        onCommitRef.current(pending);
      }
    };
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextHex = e.target.value;
    pendingHexRef.current = nextHex;
    setLiveHex(nextHex);

    if (onPreviewRef.current) {
      previewHexRef.current = nextHex;
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          const latest = previewHexRef.current;
          previewHexRef.current = null;
          if (latest !== null && pendingHexRef.current !== null) {
            onPreviewRef.current?.(latest);
          }
        });
      }
    }

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flushCommit();
    }, debounceMs);
  };

  return (
    <input
      ref={inputRef}
      type="color"
      className={className}
      style={style}
      aria-label={ariaLabel}
      value={liveHex ?? value}
      onChange={handleChange}
      onBlur={flushCommit}
    />
  );
};
