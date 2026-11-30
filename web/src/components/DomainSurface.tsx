'use client';

import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { DEFAULT_DOMAIN_SPRAY_BRUSH, DOMAIN_SPRAY_LAYERS, DOMAIN_SPRAY_POINTS, DOMAIN_SPRAY_SPACE, type DomainSprayBrush, type DomainSprayColor, type DomainSprayPaths, type DomainSprayPoint, type DomainSprayStroke } from '@/lib/domain-spray';

const empty: DomainSprayStroke[] = [];

function renderSpray(ctx: CanvasRenderingContext2D, path: DomainSprayPaths, width: number, height: number) {
  ctx.fillStyle = path.color;
  const size = Math.min(width, height);
  const scaleX = width / DOMAIN_SPRAY_SPACE, scaleY = height / DOMAIN_SPRAY_SPACE;
  const [firstX, firstY] = path.points[0];
  if (path.brush === 'solid') {
    const thickness = size * .11;
    ctx.beginPath();
    if (path.points.length === 1) {
      ctx.arc(firstX * scaleX, firstY * scaleY, thickness / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.strokeStyle = path.color;
    ctx.lineWidth = thickness;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.moveTo(firstX * scaleX, firstY * scaleY);
    for (const [x, y] of path.points.slice(1)) ctx.lineTo(x * scaleX, y * scaleY);
    ctx.stroke();
    return;
  }
  const radius = size * (path.brush === 'fine' ? .12 : .24);
  let seed = firstX * 2029 + firstY + 1;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function mist(x: number, y: number) {
    for (let i = 0; i < 26; i++) {
      const angle = random() * Math.PI * 2, distance = Math.pow(random(), .8) * radius;
      const dot = Math.max(.65, (random() + .25) * radius * .076);
      ctx.globalAlpha = .14 + random() * .28;
      ctx.fillRect(x + Math.cos(angle) * distance, y + Math.sin(angle) * distance, dot, dot);
    }
  }
  for (let i = 0; i < path.points.length; i++) {
    const [x, y] = path.points[i];
    if (i === 0) {
      mist(x * scaleX, y * scaleY);
      continue;
    }
    const [fromX, fromY] = path.points[i - 1];
    const steps = Math.min(24, Math.ceil(Math.hypot((x - fromX) * scaleX, (y - fromY) * scaleY) / (radius * .25)));
    for (let step = 1; step <= steps; step++) {
      mist((fromX + (x - fromX) * step / steps) * scaleX, (fromY + (y - fromY) * step / steps) * scaleY);
    }
  }
  ctx.globalAlpha = 1;
}

export function DomainSurface({ strokes = empty, color, brush = DEFAULT_DOMAIN_SPRAY_BRUSH, onPaint }: {
  strokes?: DomainSprayStroke[];
  color?: DomainSprayColor;
  brush?: DomainSprayBrush;
  onPaint?: (path: DomainSprayPaths) => Promise<DomainSprayStroke>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<number | null>(null);
  const draft = useRef<DomainSprayPaths | null>(null);
  const [pending, setPending] = useState<DomainSprayPaths | null>(null);
  const [local, setLocal] = useState<DomainSprayStroke[]>([]);
  const invalidate = useRef<() => void>(() => {});
  const lastSaved = strokes.at(-1)?.id ?? 0;

  useLayoutEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext('2d');
    if (!node || !ctx) return;
    let frame = 0;
    let width = 0, height = 0;
    function draw() {
      frame = 0;
      if (!ctx || !width || !height) return;
      ctx.clearRect(0, 0, width, height);
      for (const stroke of strokes) renderSpray(ctx, stroke, width, height);
      for (const stroke of local) if (stroke.id > lastSaved) renderSpray(ctx, stroke, width, height);
      if (pending) renderSpray(ctx, pending, width, height);
      if (draft.current && color) renderSpray(ctx, draft.current, width, height);
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(draw); }
    function measure() {
      if (!node || !ctx) return;
      const rect = node.getBoundingClientRect();
      width = rect.width; height = rect.height;
      if (!width || !height) return;
      const density = Math.min(2, window.devicePixelRatio || 1);
      node.width = Math.ceil(width * density); node.height = Math.ceil(height * density);
      ctx.setTransform(node.width / width, 0, 0, node.height / height, 0, 0);
      draw();
    }
    invalidate.current = schedule;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [strokes, color, pending, local, lastSaved]);

  function appendPoint(event: PointerEvent<HTMLCanvasElement>) {
    if (!draft.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const coordinate = (n: number) => Math.max(0, Math.min(DOMAIN_SPRAY_SPACE, Math.round(n * DOMAIN_SPRAY_SPACE)));
    const point: DomainSprayPoint = [coordinate((event.clientX - rect.left) / rect.width), coordinate((event.clientY - rect.top) / rect.height)];
    const points = draft.current.points;
    const last = points.at(-1);
    if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < 16) return;
    if (points.length >= DOMAIN_SPRAY_POINTS) draft.current.points = points.filter((_, index) => index % 2 === 0);
    draft.current.points.push(point);
    invalidate.current();
  }

  async function save(path: DomainSprayPaths) {
    if (!onPaint) return;
    setPending(path);
    try {
      const stroke = await onPaint(path);
      setLocal(list => [...list.filter(item => item.id > lastSaved), stroke].slice(-DOMAIN_SPRAY_LAYERS));
    } catch { /* The caller shows the save error. */ }
    finally { setPending(null); }
  }

  return <canvas ref={canvas} className="domain-spray-surface" data-painting={!!color || undefined}
    aria-hidden={!color} aria-label={color ? '域横条，按空格在中央喷漆' : undefined}
    tabIndex={color ? 0 : undefined}
    onKeyDown={event => {
      if (!color || pending || event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      void save({ color, brush, points: [[500, 500]] });
    }}
    onPointerDown={event => {
      if (!color || pending || !event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pointer.current = event.pointerId;
      draft.current = { color, brush, points: [] };
      appendPoint(event);
    }}
    onPointerMove={event => { if (pointer.current === event.pointerId) appendPoint(event); }}
    onPointerUp={event => {
      if (pointer.current !== event.pointerId) return;
      appendPoint(event);
      const path = draft.current;
      pointer.current = null;
      draft.current = null;
      if (path?.points.length) void save(path);
    }}
    onLostPointerCapture={() => { pointer.current = null; draft.current = null; invalidate.current(); }}
  />;
}
