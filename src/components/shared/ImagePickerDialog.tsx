import { IS_ANDROID } from '@/lib/platform';
import { useRef, useState } from 'react';
import { LoaderCircle, Upload } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import ImageCropper, { type CropBox } from '@/components/shared/ImageCropper';
import type { ImageSource } from '@/lib/image-refs';
import {
  NATIVE_PICTURE_CATEGORIES,
  nativePictureToDataUrl,
  pictureFile,
  type NativePictureCategory,
} from '@/lib/native-pictures';
import { EchoHeader } from '@/components/shared/EchoWord';
import { tr } from '@/lib/i18n';

// ============================================================
// Selector de imagen unificado de Frame: al presionar un botón de
// "elegir imagen" se abren DOS caminos:
//   1. La galería nativa (categorías arriba, miniaturas abajo).
//   2. "Subir imagen": el usuario escoge su propio archivo.
// En ambos casos devuelve un data-URL, así que quien lo usa lo
// guarda exactamente igual que una imagen subida a mano. Desde la 1.6.8, si
// es de la galería, devuelve además su origen y su encuadre: con eso viaja a
// los demás dispositivos como un código (image-refs.ts).
//
// Con `aspect` (ancho/alto del hueco donde se verá), antes de guardar se
// abre el encuadre: zoom y desplazamiento dentro de un marco de esa misma
// proporción (ImageCropper). Sin `aspect`, la imagen se guarda tal cual.
// ============================================================

export default function ImagePickerDialog({
  open,
  onOpenChange,
  onSelect,
  title = tr('Elegir imagen'),
  aspect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `source`: de la galería de Frame (con su encuadre); ausente si es propia. */
  onSelect: (dataUrl: string, source?: ImageSource) => void | Promise<void>;
  title?: string;
  /** Proporción del hueco de destino: si llega, se encuadra antes de guardar. */
  aspect?: number;
}) {
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  /** Ruta de la imagen de la galería que se está encuadrando (null: propia). */
  const [cropNative, setCropNative] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cropping = Boolean(aspect && aspect > 0 && Number.isFinite(aspect));

  /** Imagen elegida: al encuadre, o directa si no hay proporción. */
  const accept = async (dataUrl: string, native: string | null) => {
    if (cropping) {
      setCropSrc(dataUrl);
      setCropNative(native);
      return;
    }
    await onSelect(dataUrl, native ? { native } : undefined);
    onOpenChange(false);
  };

  const saveCrop = async (dataUrl: string, crop: CropBox) => {
    setSaving(true);
    try {
      await onSelect(dataUrl, cropNative ? { native: cropNative, crop: crop.box, out: crop.out } : undefined);
      setCropSrc(null);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };
  const [category, setCategory] = useState<NativePictureCategory['id']>('ciudades');
  const [busySrc, setBusySrc] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const active = NATIVE_PICTURE_CATEGORIES.find((c) => c.id === category)!;

  const handlePick = async (src: string) => {
    if (busySrc) return;
    setBusySrc(src);
    try {
      const dataUrl = await nativePictureToDataUrl(src);
      await accept(dataUrl, src);
    } finally {
      setBusySrc(null);
    }
  };

  const handleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      await accept(reader.result as string, null);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setCropSrc(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-2xl" onClick={(e) => e.stopPropagation()}>
        <EchoHeader word={cropSrc ? tr('Encuadrar') : tr('Imagen')}>
          <DialogHeader>
            <DialogTitle className="text-xl text-primary font-bold text-center">
              {cropSrc ? tr('Encuadra la imagen') : title}
            </DialogTitle>
          </DialogHeader>
        </EchoHeader>

        {cropSrc && aspect ? (
          <ImageCropper
            src={cropSrc}
            aspect={aspect}
            busy={saving}
            onCancel={() => setCropSrc(null)}
            onConfirm={saveCrop}
          />
        ) : (
        <>

        {/* Las categorías de la galería nativa */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {NATIVE_PICTURE_CATEGORIES.map((c) => (
            <Button
              key={c.id}
              size="sm"
              variant={category === c.id ? 'default' : 'fantasma'}
              className="text-xs"
              onClick={() => setCategory(c.id)}
            >
              {c.label}
            </Button>
          ))}
        </div>

        {/* Miniaturas de la categoría activa */}
        <ScrollArea className="h-[340px] rounded-md border p-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {active.pictures.map((pic) => (
              <button
                key={pic.src}
                type="button"
                disabled={!!busySrc}
                onClick={() => void handlePick(pic.src)}
                className={cn(
                  'group relative overflow-hidden rounded-md border border-border/60 text-left transition-all',
                  'hover:border-primary hover:shadow-[0_0_12px_hsl(var(--primary)/0.25)]',
                  busySrc && busySrc !== pic.src && 'opacity-50'
                )}
              >
                <img
                  src={pictureFile(pic.src)}
                  alt={pic.label}
                  loading="lazy"
                  // `decoding="async"`: la tablet descomprime la imagen sin
                  // bloquear el hilo que dibuja la interfaz, y `sizes` le
                  // dice que basta con una miniatura.
                  decoding="async"
                  sizes="220px"
                  className="aspect-video w-full object-cover transition-transform group-hover:scale-105"
                />
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pb-1 pt-4 text-[10px] font-semibold text-white">
                  {pic.label}
                </span>
                {busySrc === pic.src && (
                  <span className="absolute inset-0 flex items-center justify-center bg-background/60">
                    <LoaderCircle className="h-5 w-5 animate-spin text-primary" />
                  </span>
                )}
              </button>
            ))}
          </div>
        </ScrollArea>

        <Separator />

        {/* Segunda opción: subir material propio */}
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {tr(IS_ANDROID ? '¿Prefieres tu propia imagen? Súbela desde tu dispositivo.' : '¿Prefieres tu propia imagen? Súbela desde tu equipo.')}
          </p>
          <Button variant="outline" size="sm" className="text-xs" onClick={() => fileRef.current?.click()}>
            <Upload className="mr-2 h-4 w-4" />
            {tr('Subir imagen')}
          </Button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleUpload} />
        </div>
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}
