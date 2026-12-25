'use client';

import { useEffect, useRef } from 'react';
import { HAND_CONNECTIONS } from '@/lib/sign/mediapipe-tracker';
import type { MotionSample, PreviewPoint } from '@/types/sign';

interface SkeletonPreviewProps {
  motion: MotionSample | null;
  width?: number;
  height?: number;
  label?: string;
}

function drawHand(
  ctx: CanvasRenderingContext2D,
  points: PreviewPoint[] | null,
  width: number,
  height: number,
  strokeColor: string,
  dotColor: string
) {
  if (!points || points.length < 21) return;

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  for (const [a, b] of HAND_CONNECTIONS) {
    const pa = points[a];
    const pb = points[b];
    if (!pa || !pb) continue;
    ctx.beginPath();
    ctx.moveTo(pa.x * width, pa.y * height);
    ctx.lineTo(pb.x * width, pb.y * height);
    ctx.stroke();
  }

  ctx.fillStyle = dotColor;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, i % 4 === 0 ? 3.2 : 2.1, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function SkeletonPreview({
  motion,
  width = 160,
  height = 112,
  label = '匿名手語骨架參數重播',
}: SkeletonPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!motion || !motion.frames || motion.frames.length === 0) {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#edf2ef';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#415952';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('尚無骨架參數', width / 2, height / 2 + 4);
      return;
    }

    const previewFrames = motion.frames.filter((f) => f.previewLeft || f.previewRight);
    const activeFrames = previewFrames.length > 0 ? previewFrames : motion.frames;
    const frameIntervalMs = activeFrames.length <= 14 ? 130 : 80;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    let frameIdx = 0;
    let lastTime = 0;

    const renderFrame = (idx: number) => {
      const f = activeFrames[idx % activeFrames.length];
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#f2f6f4';
      ctx.fillRect(0, 0, width, height);

      // Subtle reference shoulder line + head oval (pure schematic, zero video)
      ctx.strokeStyle = '#c8d6d0';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(width * 0.5, height * 0.25, Math.min(width, height) * 0.11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(width * 0.26, height * 0.52);
      ctx.lineTo(width * 0.74, height * 0.52);
      ctx.stroke();

      // NMM brow indicator if high
      if (f.nmm.browRaise >= 0.45) {
        ctx.strokeStyle = '#b86200';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(width * 0.5, height * 0.23, 8, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      }

      drawHand(ctx, f.previewLeft, width, height, '#2b8a7d', '#142622');
      drawHand(ctx, f.previewRight, width, height, '#0f6b5e', '#b86200');

      // Subtle progress bar at bottom
      ctx.fillStyle = '#0f6b5e';
      ctx.fillRect(0, height - 3, width * ((idx + 1) / activeFrames.length), 3);
    };

    if (reducedMotion) {
      renderFrame(Math.floor(activeFrames.length / 2));
      return;
    }

    const tick = (ts: number) => {
      if (ts - lastTime >= frameIntervalMs) {
        renderFrame(frameIdx);
        frameIdx = (frameIdx + 1) % activeFrames.length;
        lastTime = ts;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [motion, width, height]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      role="img"
      aria-label={label}
      className="block rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]"
    />
  );
}
