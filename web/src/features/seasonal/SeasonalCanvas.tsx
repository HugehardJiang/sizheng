import React, { useEffect, useRef } from 'react';
import { prefersReducedMotion } from '../../lib/motion';

interface Snowflake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  swayPhase: number;
  swaySpeed: number;
  alpha: number;
  warm: boolean;
  life?: number;
  maxLife?: number;
}

interface Stardust {
  x: number;
  y: number;
  r: number;
  vy: number;
  alpha: number;
  phase: number;
}

interface FireworkRocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  targetY: number;
  color: string;
}

interface FireworkSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  decay: number;
  color: string;
}

const NY_COLORS = ['#fde047', '#f59e0b', '#fb7185', '#ef4444', '#fef3c7', '#fbbf24'];

export interface SeasonalCanvasProps {
  theme: 'christmas' | 'newyear2027';
  active: boolean;
  burstNonce: number;
}

export const SeasonalCanvas: React.FC<SeasonalCanvasProps> = ({ theme, active, burstNonce }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const burstRef = useRef<((count: number) => void) | null>(null);
  const prevBurstNonceRef = useRef(burstNonce);

  useEffect(() => {
    if (!active || prefersReducedMotion()) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let rafId = 0;
    let lastTs = performance.now();
    let hidden = document.hidden;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const isMobile = width < 640;

    // Christmas particles
    const flakes: Snowflake[] = [];
    if (theme === 'christmas') {
      const baseCount = isMobile ? 28 : 58;
      for (let i = 0; i < baseCount; i++) {
        const layer = i % 3;
        flakes.push({
          x: Math.random() * width,
          y: Math.random() * height,
          r: layer === 0 ? 1.2 + Math.random() * 1.1 : layer === 1 ? 2 + Math.random() * 1.4 : 3 + Math.random() * 1.8,
          vy: (layer === 0 ? 18 : layer === 1 ? 30 : 44) + Math.random() * 16,
          vx: (Math.random() - 0.35) * 14,
          swayPhase: Math.random() * Math.PI * 2,
          swaySpeed: 0.7 + Math.random() * 1.1,
          alpha: layer === 0 ? 0.32 : layer === 1 ? 0.55 : 0.75,
          warm: i % 9 === 0,
        });
      }
    }

    // 2027 New Year particles
    const dusts: Stardust[] = [];
    const rockets: FireworkRocket[] = [];
    const sparks: FireworkSpark[] = [];
    if (theme === 'newyear2027') {
      const dustCount = isMobile ? 14 : 26;
      for (let i = 0; i < dustCount; i++) {
        dusts.push({
          x: Math.random() * width,
          y: Math.random() * height,
          r: 1 + Math.random() * 1.8,
          vy: -(8 + Math.random() * 12),
          alpha: 0.18 + Math.random() * 0.32,
          phase: Math.random() * Math.PI * 2,
        });
      }
    }

    const spawnFireworkShell = (startX?: number, targetY?: number) => {
      const x = startX ?? width * (0.2 + Math.random() * 0.6);
      const tgtY = targetY ?? height * (0.14 + Math.random() * 0.24);
      rockets.push({
        x,
        y: height * 0.92,
        vx: (Math.random() - 0.5) * 45,
        vy: -(460 + Math.random() * 140),
        targetY: tgtY,
        color: NY_COLORS[Math.floor(Math.random() * NY_COLORS.length)],
      });
    };

    const explodeRocket = (rk: FireworkRocket) => {
      const sparkCount = isMobile ? 34 : 56;
      const secondary = NY_COLORS[Math.floor(Math.random() * NY_COLORS.length)];
      for (let i = 0; i < sparkCount; i++) {
        const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.16;
        const speed = 70 + Math.random() * 145;
        sparks.push({
          x: rk.x,
          y: rk.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          r: 1.4 + Math.random() * 1.6,
          alpha: 1,
          decay: 0.72 + Math.random() * 0.52,
          color: i % 3 === 0 ? secondary : rk.color,
        });
      }
    };

    const spawnBurst = (count: number) => {
      if (theme === 'christmas') {
        const originX = width - 44;
        const originY = height - 88;
        for (let i = 0; i < count; i++) {
          const angle = Math.PI * (0.95 + Math.random() * 0.68);
          const speed = 130 + Math.random() * 210;
          flakes.push({
            x: originX,
            y: originY,
            r: 1.8 + Math.random() * 2.5,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            swayPhase: Math.random() * Math.PI * 2,
            swaySpeed: 1.8,
            alpha: 0.95,
            warm: i % 3 === 0,
            life: 0,
            maxLife: 2.2 + Math.random() * 1.1,
          });
        }
      } else {
        spawnFireworkShell(width * (0.28 + Math.random() * 0.2), height * (0.16 + Math.random() * 0.14));
        window.setTimeout(() => {
          if (!hidden) {
            spawnFireworkShell(width * (0.56 + Math.random() * 0.24), height * (0.14 + Math.random() * 0.18));
          }
        }, 220);
      }
    };

    burstRef.current = spawnBurst;

    // Gentle welcome firework once per session for New Year 2027
    let welcomeTimer: number | null = null;
    if (theme === 'newyear2027') {
      try {
        if (sessionStorage.getItem('sizheng_ny2027_welcome') !== '1') {
          sessionStorage.setItem('sizheng_ny2027_welcome', '1');
          welcomeTimer = window.setTimeout(() => {
            if (!hidden) spawnBurst(2);
          }, 600);
        }
      } catch {
        // Ignore storage restrictions
      }
    }

    const onVisibility = () => {
      hidden = document.hidden;
      if (!hidden) {
        lastTs = performance.now();
      }
    };
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);

    const frame = (ts: number) => {
      rafId = window.requestAnimationFrame(frame);
      if (hidden) return;
      const dt = Math.min(50, Math.max(0, ts - lastTs)) / 1000;
      lastTs = ts;
      const isDark = document.documentElement.classList.contains('dark');

      ctx.clearRect(0, 0, width, height);

      if (theme === 'christmas') {
        for (let i = flakes.length - 1; i >= 0; i--) {
          const f = flakes[i];
          f.swayPhase += f.swaySpeed * dt;
          if (f.maxLife !== undefined && f.life !== undefined) {
            f.life += dt;
            if (f.life >= f.maxLife) {
              flakes.splice(i, 1);
              continue;
            }
            f.vy += 120 * dt;
            f.vx *= 0.992;
            f.x += f.vx * dt;
            f.y += f.vy * dt;
            f.alpha = Math.max(0, 1 - f.life / f.maxLife);
          } else {
            f.x += (f.vx + Math.sin(f.swayPhase) * 14) * dt;
            f.y += f.vy * dt;
            if (f.y > height + 8) {
              f.y = -8;
              f.x = Math.random() * width;
            }
            if (f.x > width + 8) f.x = -8;
            if (f.x < -8) f.x = width + 8;
          }

          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          if (f.warm) {
            ctx.fillStyle = isDark
              ? `rgba(253, 224, 71, ${(f.alpha * 0.85).toFixed(3)})`
              : `rgba(217, 119, 6, ${(f.alpha * 0.45).toFixed(3)})`;
          } else {
            ctx.fillStyle = isDark
              ? `rgba(248, 250, 252, ${(f.alpha * 0.72).toFixed(3)})`
              : `rgba(148, 163, 184, ${(f.alpha * 0.5).toFixed(3)})`;
          }
          ctx.fill();
        }
      } else {
        // Subtle floating champagne-gold stardust
        for (const d of dusts) {
          d.phase += dt * 1.4;
          d.y += d.vy * dt;
          if (d.y < -10) {
            d.y = height + 10;
            d.x = Math.random() * width;
          }
          const pulse = 0.65 + 0.35 * Math.sin(d.phase);
          ctx.beginPath();
          ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
          ctx.fillStyle = isDark
            ? `rgba(253, 224, 71, ${(d.alpha * pulse).toFixed(3)})`
            : `rgba(217, 119, 6, ${(d.alpha * pulse * 0.8).toFixed(3)})`;
          ctx.fill();
        }

        // Fireworks rockets
        for (let i = rockets.length - 1; i >= 0; i--) {
          const rk = rockets[i];
          rk.x += rk.vx * dt;
          rk.y += rk.vy * dt;
          rk.vy += 180 * dt;
          ctx.beginPath();
          ctx.arc(rk.x, rk.y, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = rk.color;
          ctx.fill();
          if (rk.y <= rk.targetY || rk.vy >= -40) {
            explodeRocket(rk);
            rockets.splice(i, 1);
          }
        }

        // Fireworks sparks
        for (let i = sparks.length - 1; i >= 0; i--) {
          const sp = sparks[i];
          sp.x += sp.vx * dt;
          sp.y += sp.vy * dt;
          sp.vx *= 0.97;
          sp.vy = sp.vy * 0.97 + 125 * dt;
          sp.alpha -= sp.decay * dt;
          if (sp.alpha <= 0.02) {
            sparks.splice(i, 1);
            continue;
          }
          ctx.globalAlpha = Math.max(0, Math.min(1, sp.alpha));
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
          ctx.fillStyle = sp.color;
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (welcomeTimer !== null) window.clearTimeout(welcomeTimer);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
      burstRef.current = null;
    };
  }, [theme, active]);

  useEffect(() => {
    if (burstNonce !== prevBurstNonceRef.current) {
      prevBurstNonceRef.current = burstNonce;
      burstRef.current?.(theme === 'christmas' ? 28 : 2);
    }
  }, [burstNonce, theme]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[25] h-full w-full"
    />
  );
};
