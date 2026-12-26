import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { intlLocale, tr } from '@/lib/i18n';

// Aparte de la tarjeta del temporizador (1.7.0): la ventana flotante lo
// importaba de MiniTimerCard y con él cargaba la app entera —el contexto, la
// sincronización, Supabase…, unos 420 KB— que esa ventana nunca usa.

// ============================================================
// Hora de Perú (America/Lima), segundo a segundo, con el reloj del equipo.
// ============================================================
export const PERU_CLOCK_KEY = 'miniTimerShowPeruClock';

/** Bandera del Perú (franjas rojo-blanco-rojo), para acompañar a su hora. */
export function PeruFlag({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 30 20" className={cn('shrink-0 rounded-[1.5px] ring-1 ring-border/70', className)} aria-hidden>
      <rect width="10" height="20" fill="#D91023" />
      <rect x="10" width="10" height="20" fill="#FFFFFF" />
      <rect x="20" width="10" height="20" fill="#D91023" />
    </svg>
  );
}

export function PeruClock({ compact = false }: { compact?: boolean }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    // Tick alineado al segundo para que el cambio de dígito sea exacto.
    let interval: ReturnType<typeof setInterval> | undefined;
    const align = setTimeout(() => {
      setNow(Date.now());
      interval = setInterval(() => setNow(Date.now()), 1000);
    }, 1000 - (Date.now() % 1000));
    return () => {
      clearTimeout(align);
      if (interval) clearInterval(interval);
    };
  }, []);

  const time = new Date(now).toLocaleTimeString(intlLocale(), {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  if (compact) {
    return (
      <span className="font-mono text-xs font-semibold text-muted-foreground tabular-nums">
        {time}
      </span>
    );
  }
  return (
    <div className="mt-2 flex items-center justify-center gap-1.5 text-muted-foreground">
      <PeruFlag className="h-2.5 w-[15px]" />
      <span className="text-[10px] font-semibold">{tr('Perú')}</span>
      <span className="font-mono text-sm font-bold text-foreground tabular-nums">{time}</span>
    </div>
  );
}
