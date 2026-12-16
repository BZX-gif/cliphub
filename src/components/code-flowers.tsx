'use client';

/**
 * CodeFlowers — the decorative canvas on the BlazeZoneX home stage.
 *
 * All of the generative work lives in `src/lib/code-flowers-engine.ts`; this
 * component only owns the canvas element, the animation loop and the input it
 * reacts to (resize, pointer, tab visibility, reduced-motion preference).
 */

import { useEffect, useRef } from 'react';
import { FlowerField, type Pointer } from '@/lib/code-flowers-engine';

export function CodeFlowers({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pointer: Pointer = { x: 0.5, y: 0.5, active: false };
    const rect = canvas.getBoundingClientRect();
    const field = new FlowerField(rect.width, rect.height, reduced);

    let frame = 0;
    let last = 0;
    let running = false;

    function size() {
      const box = canvas!.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas!.width = Math.round(Math.max(320, box.width) * dpr);
      canvas!.height = Math.round(Math.max(320, box.height) * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      field.resize(box.width, box.height);
      if (reduced) {
        field.bloomNow();
        field.render(ctx!, 0, pointer);
      }
    }

    function loop(now: number) {
      if (!running) return;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      field.advance(dt, now / 1000);
      field.render(ctx!, now / 1000, pointer);
      frame = requestAnimationFrame(loop);
    }

    function start() {
      if (reduced || running) return;
      running = true;
      last = 0;
      frame = requestAnimationFrame(loop);
    }

    function stop() {
      running = false;
      cancelAnimationFrame(frame);
    }

    function onPointer(event: PointerEvent) {
      pointer.x = event.clientX / Math.max(1, window.innerWidth);
      pointer.y = event.clientY / Math.max(1, window.innerHeight);
      pointer.active = true;
    }

    function onPointerLeave() {
      pointer.active = false;
    }

    function onVisibility() {
      if (document.hidden) stop();
      else start();
    }

    size();
    if (!reduced) start();

    window.addEventListener('resize', size);
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stop();
      window.removeEventListener('resize', size);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
