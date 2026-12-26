import { useRef } from 'react';
import { CanvasLayer, useLive, type CanvasSceneProps, type Live } from '@/components/extensions/animaciones/CanvasScenes';
import { readTone, useCanvasLoop, type Scene } from '@/components/extensions/animaciones/canvas-loop';

/**
 * «Constelación»: puntos que derivan despacio y se enlazan con líneas finas al
 * acercarse, con un leve desplazamiento siguiendo al ratón. Los enlaces se
 * agrupan por transparencia: un trazo por nivel.
 */

const AREA_PER_NODE = 19000;
const MAX_NODES = 90;
/** Píxeles por segundo, como mucho. */
const DRIFT = 33;
const ALPHA_LEVELS = 24;
const PARALLAX_RANGE = 34;

interface Node {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  depth: number;
  px: number;
  py: number;
}

type Props = CanvasSceneProps & { linkDistance: number };

function constellationScene(live: Live<Props>): Scene {
  let nodes: Node[] = [];
  let width = 0;
  let height = 0;
  let linkColors: string[] = [];
  let nodeFill = '';
  let painted = -1;
  const buckets: number[][] = Array.from({ length: ALPHA_LEVELS }, () => []);
  const parallax = { x: 0, y: 0, targetX: 0, targetY: 0 };

  const retone = () => {
    const { color, intensity } = live.current;
    const tone = readTone(color);
    linkColors = Array.from({ length: ALPHA_LEVELS }, (_, level) => tone.css(((level + 0.5) / ALPHA_LEVELS) * intensity * 0.3));
    nodeFill = tone.css(intensity * 0.62);
    painted = intensity;
  };

  return {
    retone,
    resize(w, h) {
      width = w;
      height = h;
      const { contained, density } = live.current;
      const count = Math.max(6, Math.min(MAX_NODES, Math.round(((width * height) / (contained ? 1000 : AREA_PER_NODE)) * density)));
      nodes = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * DRIFT,
        vy: (Math.random() - 0.5) * DRIFT,
        r: 0.9 + Math.random() * 1.5,
        depth: 0.35 + Math.random() * 0.65,
        px: 0,
        py: 0,
      }));
    },
    pointer(x, y) {
      parallax.targetX = x * PARALLAX_RANGE;
      parallax.targetY = y * PARALLAX_RANGE;
    },
    frame(ctx, dt) {
      const { intensity, linkDistance, speed } = live.current;
      if (painted !== intensity) retone();
      const ease = 1 - Math.pow(0.93, dt * 60);
      parallax.x += (parallax.targetX - parallax.x) * ease;
      parallax.y += (parallax.targetY - parallax.y) * ease;

      ctx.clearRect(0, 0, width, height);
      for (const node of nodes) {
        node.x += node.vx * speed * dt;
        node.y += node.vy * speed * dt;
        if (node.x < 0 || node.x > width) node.vx = Math.abs(node.vx) * (node.x < 0 ? 1 : -1);
        if (node.y < 0 || node.y > height) node.vy = Math.abs(node.vy) * (node.y < 0 ? 1 : -1);
        node.px = node.x + parallax.x * node.depth;
        node.py = node.y + parallax.y * node.depth;
      }

      // Enlaces primero y puntos encima.
      ctx.lineWidth = 0.7;
      for (const bucket of buckets) bucket.length = 0;
      const linkSq = linkDistance * linkDistance;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = a.px - b.px;
          const dy = a.py - b.py;
          const sq = dx * dx + dy * dy;
          if (sq > linkSq) continue;
          const closeness = 1 - Math.sqrt(sq) / linkDistance;
          buckets[Math.min(ALPHA_LEVELS - 1, Math.floor(closeness * ALPHA_LEVELS))].push(a.px, a.py, b.px, b.py);
        }
      }
      for (let level = 0; level < ALPHA_LEVELS; level++) {
        const segments = buckets[level];
        if (segments.length === 0) continue;
        ctx.strokeStyle = linkColors[level];
        ctx.beginPath();
        for (let k = 0; k < segments.length; k += 4) {
          ctx.moveTo(segments[k], segments[k + 1]);
          ctx.lineTo(segments[k + 2], segments[k + 3]);
        }
        ctx.stroke();
      }
      ctx.fillStyle = nodeFill;
      ctx.beginPath();
      for (const node of nodes) {
        ctx.moveTo(node.px + node.r, node.py);
        ctx.arc(node.px, node.py, node.r, 0, Math.PI * 2);
      }
      ctx.fill();
    },
  };
}

export default function Constellation(props: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useLive(props);
  useCanvasLoop(canvasRef, { contained: props.contained, fps: 30 }, () => constellationScene(live), [props.color, props.density]);
  return <CanvasLayer canvasRef={canvasRef} contained={props.contained} />;
}
