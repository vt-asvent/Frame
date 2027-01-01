import type { ReactNode } from 'react';
import FrameLogo from '@/components/layout/FrameLogo';
import chaskiGo from '@m/assets/chaski-go.png';

// ============================================================
// Las apps del panel único de métricas (1.7.3, pedido del 5-nov-2026):
// una tarjeta por app. «inside» se analiza aquí, tras el código del
// autenticador; «link» tiene aún su propio panel (con su propia llave) y se
// abre en otra pestaña mientras se integra; «none» todavía no mide el uso.
// ============================================================

export type AppAccess = { kind: 'inside' } | { kind: 'link'; href: string; note: string } | { kind: 'none'; note: string };

export interface MetricsApp {
  id: string;
  name: string;
  logo: ReactNode;
  /** Qué es, en una línea (se ve siempre). */
  tagline: string;
  access: AppAccess;
}

export const METRICS_APPS: MetricsApp[] = [
  {
    id: 'frame',
    name: 'Frame',
    logo: <FrameLogo className="h-full w-full" />,
    tagline: 'Estudio · Windows y Android',
    access: { kind: 'inside' },
  },
  {
    id: 'chaski-go',
    name: 'Chaski Go',
    logo: <img src={chaskiGo} alt="" className="h-full w-full rounded-[22%]" />,
    tagline: 'Reservar y recoger · Android',
    access: { kind: 'none', note: 'Aún no mide el uso.' },
  },
];

export const appById = (id: string | null) => METRICS_APPS.find((app) => app.id === id) ?? null;
