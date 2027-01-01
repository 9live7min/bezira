import React, { useEffect, useRef, useState } from 'react';
import { evalMathExpr } from '../utils/math-expr.js';

export interface NumericExprInputProps {
  label?: string;
  title?: string;
  ariaLabel?: string;
  value: number;
  suffix?: string;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  disabled?: boolean;
  onCommit: (nextValue: number) => void;
}

function formatNumber(n: number, precision: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Number(n.toFixed(precision));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export const NumericExprInput: React.FC<NumericExprInputProps> = ({
  label,
  title,
  ariaLabel,
  value,
  suffix = '',
  min,
  max,
  step = 1,
  precision = 2,
  disabled = false,
  onCommit,
}) => {
  const [text, setText] = useState(() => formatNumber(value, precision));
  const [focused, setFocused] = useState(false);
  const scrubRef = useRef<{ startX: number; startVal: number } | null>(null);
  const skipNextBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) {
      setText(formatNumber(value, precision));
    }
  }, [value, precision, focused]);

  const clampValue = (v: number): number => {
    let next = v;
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    return Number(next.toFixed(precision));
  };

  const commitText = () => {
    const parsed = evalMathExpr(text);
    if (parsed === null) {
      setText(formatNumber(value, precision));
      return;
    }
    const clamped = clampValue(parsed);
    setText(formatNumber(clamped, precision));
    if (Math.abs(clamped - value) > 1e-6) {
      onCommit(clamped);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      skipNextBlurRef.current = true;
      commitText();
      e.currentTarget.blur();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      skipNextBlurRef.current = true;
      setText(formatNumber(value, precision));
      e.currentTarget.blur();
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const delta = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
      const next = clampValue(value + delta);
      setText(formatNumber(next, precision));
      onCommit(next);
    }
  };

  const handleLabelPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (disabled) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    scrubRef.current = { startX: e.clientX, startVal: value };

    const onMove = (ev: PointerEvent) => {
      if (!scrubRef.current) return;
      const mult = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      const dx = ev.clientX - scrubRef.current.startX;
      const next = clampValue(scrubRef.current.startVal + dx * step * 0.5 * mult);
      setText(formatNumber(next, precision));
      onCommit(next);
    };

    const onUp = () => {
      scrubRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className="vec-input-box" title={title}>
      {label && (
        <span
          className="vec-input-label"
          onPointerDown={handleLabelPointerDown}
          title={title}
        >
          {label}
        </span>
      )}
      <input
        className="vec-input tabular-nums"
        type="text"
        value={focused ? text : `${text}${suffix}`}
        disabled={disabled}
        aria-label={ariaLabel ?? title ?? label}
        onFocus={(e) => {
          skipNextBlurRef.current = false;
          setFocused(true);
          setText(formatNumber(value, precision));
          e.currentTarget.select();
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          setFocused(false);
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false;
            return;
          }
          commitText();
        }}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
};
