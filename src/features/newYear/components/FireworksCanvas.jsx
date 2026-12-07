import React, { useEffect, useRef } from 'react';

const PALETTE = [
  '251, 191, 36',  // gold
  '245, 158, 11',  // amber
  '254, 240, 138', // champagne
  '56, 189, 248',  // cyan
  '168, 85, 247',  // violet
  '244, 114, 182', // rose
];

/**
 * Lightweight 60 FPS HTML5 Canvas fireworks & golden stardust renderer.
 * Scales particle density down automatically for low performance mode and
 * pauses cleanly when reduced motion is preferred.
 */
export const FireworksCanvas = React.memo(function FireworksCanvas({
  active = false,
  burstNow = false,
  lowPerformance = false,
  className = '',
}) {
  const canvasRef = useRef(null);
  const burstTriggeredRef = useRef(false);

  useEffect(() => {
    if (!active) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const prefersReduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return undefined;

    let ctx = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return undefined;
    }
    if (!ctx) return undefined;

    const dpr = Math.min(window.devicePixelRatio || 1, lowPerformance ? 1 : 2);
    let width = window.innerWidth;
    let height = window.innerHeight;

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const particles = [];
    const maxParticles = lowPerformance ? 90 : 220;

    const spawnBurst = (cx, cy, count, speedScale = 1) => {
      const color = PALETTE[Math.floor(Math.random() * PALETTE.length)];
      const accent = PALETTE[Math.floor(Math.random() * 3)]; // warm gold accent
      for (let i = 0; i < count; i++) {
        if (particles.length >= maxParticles) break;
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.25;
        const speed = (1.8 + Math.random() * 4.6) * speedScale;
        particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.8,
          size: 1.5 + Math.random() * 2.4,
          alpha: 1,
          decay: 0.011 + Math.random() * 0.014,
          color: i % 3 === 0 ? accent : color,
          gravity: 0.045,
          drag: 0.975,
        });
      }
    };

    // Immediate celebratory center burst when supernova triggers
    if (burstNow && !burstTriggeredRef.current) {
      burstTriggeredRef.current = true;
      const baseCount = lowPerformance ? 28 : 54;
      spawnBurst(width * 0.5, height * 0.44, baseCount, 1.35);
      setTimeout(() => spawnBurst(width * 0.24, height * 0.3, Math.round(baseCount * 0.7), 1.0), 220);
      setTimeout(() => spawnBurst(width * 0.76, height * 0.32, Math.round(baseCount * 0.7), 1.0), 420);
    }

    let frameId = null;
    let lastSpawn = performance.now();
    const spawnInterval = lowPerformance ? 1350 : 780;

    const tick = (now) => {
      ctx.clearRect(0, 0, width, height);

      if (burstNow && now - lastSpawn >= spawnInterval) {
        lastSpawn = now;
        const rx = width * (0.16 + Math.random() * 0.68);
        const ry = height * (0.14 + Math.random() * 0.42);
        spawnBurst(rx, ry, lowPerformance ? 18 : 34, 0.95);
      }

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.vx *= p.drag;
        p.vy = p.vy * p.drag + p.gravity;
        p.x += p.vx;
        p.y += p.vy;
        p.alpha -= p.decay;

        if (p.alpha <= 0.01) {
          particles.splice(i, 1);
          continue;
        }

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${p.color}, ${p.alpha.toFixed(3)})`;
        ctx.fill();
      }

      frameId = requestAnimationFrame(tick);
    };

    frameId = requestAnimationFrame(tick);

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      window.removeEventListener('resize', resize);
    };
  }, [active, burstNow, lowPerformance]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={className}
    />
  );
});
