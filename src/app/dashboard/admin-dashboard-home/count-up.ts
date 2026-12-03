import { Signal, effect, signal, untracked } from '@angular/core';

/**
 * Signal that eases from its current value to `target()` every time the target changes
 * (first run: from 0). Must be called in an injection context (a field initializer).
 */
export function countUp(target: Signal<number>, durationMs = 1000): Signal<number> {
  const shown = signal(0);

  effect((onCleanup) => {
    const to = target();
    const from = untracked(shown);
    const reduceMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof requestAnimationFrame !== 'function' || reduceMotion || from === to) {
      untracked(() => shown.set(to));
      return;
    }

    let frame = 0;
    const startedAt = performance.now();
    const step = (now: number): void => {
      const progress = Math.min(1, (now - startedAt) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      shown.set(progress === 1 ? to : from + (to - from) * eased);
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    onCleanup(() => cancelAnimationFrame(frame));
  });

  return shown.asReadonly();
}