import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Crosshair, ImageOff, ImagePlus, LoaderCircle, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { FramedImage, useContentRect, useNaturalSize } from '@/components/extensions/background/AppBackground';
import { useToast } from '@/hooks/use-toast';
import {
  CENTERED, clamp, deleteBackgroundImage, MAX_DIM, MIN_DIM, placeCover, saveBackgroundImage, setBackground, useBackground, useBackgroundImage,
  type Background, type Focus,
} from '@/lib/extensions/background';
import { errorText, tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** El panel de «Fondo de la app». Todo se aplica al momento y solo en este equipo. */
export function BackgroundPanel() {
  const { toast } = useToast();
  const look = useBackground();
  const image = useBackgroundImage();
  const fileRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setSaving(true);
    try {
      await saveBackgroundImage(file);
      setBackground({ focus: CENTERED }); // una imagen nueva empieza centrada
    } catch (error) {
      toast({ variant: 'destructive', title: tr('No se pudo poner esa imagen'), description: errorText(error).slice(0, 200) });
    } finally {
      setSaving(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{tr('Detrás del contenido, velada con el color del tema para que el texto se siga leyendo. Tú eliges qué parte se ve.')}</p>
      {image && (
        <div className="flex flex-wrap gap-3">
          <Choice label={tr('Sin imagen')} selected={!look} onClick={() => setBackground(null)}>
            <ImageOff className="h-5 w-5 text-muted-foreground" />
          </Choice>
          <Choice label={tr('Tu imagen')} selected={!!look} onClick={() => setBackground({})}>
            <img src={image} alt="" className="h-full w-full object-cover" />
          </Choice>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={saving}>
          {saving ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-2 h-4 w-4" />}
          {image ? tr('Cambiar tu imagen…') : tr('Elegir una imagen…')}
        </Button>
        {image && (
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => void deleteBackgroundImage()}>
            <Trash2 className="mr-2 h-4 w-4" />
            {tr('Quitar tu imagen')}
          </Button>
        )}
      </div>
      {look && image && (
        <>
          <Framing src={image} look={look} />
          <div className="max-w-xl space-y-2 rounded-lg border border-border/60 bg-card p-3">
            <Range label={tr('Velo')} left={tr('Imagen')} right={tr('Claridad')} value={look.dim} min={MIN_DIM} max={MAX_DIM} step={0.01} onChange={(dim) => setBackground({ dim })} />
            <label className="flex items-center justify-between gap-3 text-xs">
              <span className="font-semibold text-muted-foreground">{tr('Desenfocar la imagen')}</span>
              <Switch checked={look.blur} onCheckedChange={(blur) => setBackground({ blur })} />
            </label>
          </div>
        </>
      )}
    </div>
  );
}

function Range({ label, left, right, ...slider }: { label: string; left: string; right: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  const { value, min, max, step, onChange } = slider;
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 text-xs">
      <span className="font-semibold text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <span className="w-12 text-right text-[11px] text-muted-foreground">{left}</span>
        <Slider value={[value]} min={min} max={max} step={step} onValueChange={([v]) => onChange(v)} aria-label={label} className="flex-1" />
        <span className="w-12 text-[11px] text-muted-foreground">{right}</span>
      </div>
    </div>
  );
}

function Choice({ label, selected, onClick, children }: { label: string; selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected} className="w-28 text-left">
      <span
        className={cn(
          'flex h-16 items-center justify-center overflow-hidden rounded-lg border bg-muted',
          selected ? 'border-primary ring-2 ring-primary/25' : 'border-border/70 hover:border-primary/50'
        )}
      >
        {children}
      </span>
      <span className="mt-1 block truncate text-xs font-medium">{label}</span>
    </button>
  );
}

/**
 * El encuadre: la imagen en una caja con la forma real del área de contenido; se arrastra (o se mueve con las flechas) para
 * elegir qué parte se ve y se acerca con el deslizador. Lo que se ve aquí es lo que se verá detrás del contenido.
 */
function Framing({ src, look }: { src: string; look: Background }) {
  const rect = useContentRect(true);
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [draft, setDraft] = useState<Focus | null>(null);
  const drag = useRef<{ x: number; y: number; focus: Focus; pointer: number } | null>(null);
  const size = useNaturalSize(src);
  const focus = draft ?? look.focus ?? CENTERED;

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(boxRef.current!);
    return () => observer.disconnect();
  }, []);

  const place = size && box.width > 0 ? placeCover(size.width, size.height, box.width, box.height, focus) : null;
  // Lo que sobra de la imagen a cada lado: lo que se puede desplazar.
  const spareX = place ? place.width - box.width : 0;
  const spareY = place ? place.height - box.height : 0;
  const moved = (from: Focus, x: number, y: number): Focus => ({ ...from, x: clamp(from.x + x, 0, 1), y: clamp(from.y + y, 0, 1) });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!place || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, focus, pointer: event.pointerId };
    setDraft(focus);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start?.pointer !== event.pointerId) return;
    // Arrastrar a la derecha mueve la imagen a la derecha: se ve más de su lado izquierdo.
    setDraft(moved(start.focus, spareX > 0.5 ? (start.x - event.clientX) / spareX : 0, spareY > 0.5 ? (start.y - event.clientY) / spareY : 0));
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    if (draft) setBackground({ focus: draft });
    setDraft(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.2 : 0.05;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    setBackground({ focus: moved(focus, ...move) });
  };

  const centered = Math.abs(focus.x - 0.5) < 0.005 && Math.abs(focus.y - 0.5) < 0.005;

  return (
    <div className="max-w-xl space-y-2">
      <div
        ref={boxRef}
        role="group"
        tabIndex={0}
        aria-label={tr('Encuadre de la imagen de fondo')}
        aria-description={tr('Arrastra la imagen o usa las flechas para elegir qué parte se ve.')}
        className={cn(
          'relative w-full touch-none select-none overflow-hidden rounded-lg border border-border/70 bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          place && (draft ? 'cursor-grabbing' : 'cursor-grab')
        )}
        style={{ aspectRatio: String(rect && rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 16 / 10) }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <FramedImage src={src} {...box} look={{ ...look, focus }} blur="scale-110 blur-sm" />
        {/* Una tarjeta de muestra: así se lee lo que va encima. */}
        <div className="pointer-events-none absolute left-3 top-3 max-w-[55%] rounded-md border border-border/60 bg-card px-2.5 py-1.5 shadow-sm">
          <p className="truncate text-xs font-semibold text-foreground">{tr('Así se lee una tarjeta')}</p>
          <p className="truncate text-[10px] text-muted-foreground">{tr('y el texto de los huecos')}</p>
        </div>
        <span className="pointer-events-none absolute bottom-2 left-1/2 max-w-[90%] -translate-x-1/2 truncate rounded-full bg-background/85 px-2.5 py-1 text-[10px] font-medium text-muted-foreground shadow-sm">
          {tr('Arrastra para elegir qué parte se ve')}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[16rem] flex-1">
          <Range label={tr('Acercar')} left="1×" right="3×" value={Math.min(3, focus.zoom)} min={1} max={3} step={0.05} onChange={(zoom) => setBackground({ focus: { ...focus, zoom } })} />
        </div>
        <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setBackground({ focus: { ...focus, x: 0.5, y: 0.5 } })} disabled={centered}>
          <Crosshair className="mr-2 h-4 w-4" />
          {tr('Centrar')}
        </Button>
      </div>
    </div>
  );
}
