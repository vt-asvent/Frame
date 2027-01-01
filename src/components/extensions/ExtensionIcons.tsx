import { ImageIcon, Library, Music, Puzzle } from 'lucide-react';
import claudeLogo from '@/assets/extensiones/claude.webp';
import { BACKGROUND } from '@/lib/extensions/ext-data';
import { cn } from '@/lib/utils';
import type { ExtensionManifest } from '@/lib/extensions/manifest';

const TILE = 'flex shrink-0 items-center justify-center rounded-lg h-9 w-9';

/**
 * Icono de cada extensión, en su baldosa. Las Conexiones con IA llevan el de Claude; las demás de Asvent, el acento de Frame; las
 * de terceros, una nota musical en gris (son fuentes de música): se distinguen de un vistazo.
 */
export function ExtensionIcon({ id, manifest, className }: { id: string; manifest?: ExtensionManifest | null; className?: string }) {
  if (id === 'frame.ia') {
    return (
      <span className={cn(TILE, 'overflow-hidden', className)}>
        <img src={claudeLogo} alt="" aria-hidden draggable={false} className="h-full w-full object-contain" />
      </span>
    );
  }
  const official: Record<string, typeof Puzzle> = { [BACKGROUND]: ImageIcon, 'frame.aklore': Library };
  const Icon = official[id] ?? (manifest?.contributes?.musicSource ? Music : Puzzle);
  return (
    <span className={cn(TILE, official[id] ? 'bg-primary/10 text-primary ring-1 ring-primary/20' : 'bg-muted text-muted-foreground ring-1 ring-border', className)}>
      <Icon className="h-5 w-5" />
    </span>
  );
}
