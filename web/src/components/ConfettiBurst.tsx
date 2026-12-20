import React, { useEffect, useRef } from 'react';
import { prefersReducedMotion } from '../lib/motion';

interface ConfettiBurstProps {
  trigger: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rot: number;
  vRot: number;
  colorIdx: number;
}

const LIGHT_COLORS = ['#09090b', '#52525b', '#a1a1aa', '#5b7a4a', '#10b981', '#f97316'] as const;
const DARK_COLORS = ['#fafafa', '#a1a1aa', '#52525b', '#7fa36b', '#34d399', '#fb923c'] as const;

export const ConfettiBurst: React.FC<ConfettiBurstProps> = React.memo(({ trigger }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (trigger <= 0 || prefersReducedMotion()) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isDark = document.documentElement.classList.contains('dark');
    const palette = isDark ? DARK_COLORS : LIGHT_COLORS;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;

    const originX = width * 0.5;
    const originY = height * 0.36;

    const buckets: Particle[][] = Array.from({ length: palette.length }, () => []);
    for (let i = 0; i < 56; i++) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.85;
      const speed = 5 + Math.random() * 8.5;
      const colorIdx = Math.floor(Math.random() * palette.length);
      buckets[colorIdx].push({
        x: originX + (Math.random() - 0.5) * 56,
        y: originY + (Math.random() - 0.5) * 20,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1.5,
        w: 6 + Math.random() * 4,
        h: 3.5 + Math.random() * 3.5,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.24,
        colorIdx,
      });
    }

    let rafId = 0;
    const start = performance.now();
    const duration = 1650;

    const tick = (now: number) => {
      const elapsed = now - start;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const alpha = Math.max(0, 1 - Math.max(0, elapsed - 850) / (duration - 850));
      ctx.globalAlpha = alpha;

      for (let c = 0; c < buckets.length; c++) {
        const list = buckets[c];
        if (list.length === 0) continue;
        ctx.fillStyle = palette[c];
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          p.x += p.vx;
          p.y += p.vy;
          p.vy += 0.28;
          p.vx *= 0.99;
          p.rot += p.vRot;

          const cos = Math.cos(p.rot) * dpr;
          const sin = Math.sin(p.rot) * dpr;
          ctx.setTransform(cos, sin, -sin, cos, p.x * dpr, p.y * dpr);
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        }
      }

      if (elapsed < duration) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.width = 0;
        canvas.height = 0;
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [trigger]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 h-full w-full"
    />
  );
});
