import { useNavigate } from 'react-router-dom';
import { ChevronRight, Puzzle } from 'lucide-react';
import { useInstalledExtensions } from '@/lib/extensions/store';
import { tr } from '@/lib/i18n';
import type { UserProfile } from '@/types';

/** La fila de Ajustes que lleva a Extensiones (/extensiones). En Android hay otras, y son fijas: la suya es otro archivo. */
export function ExtensionsButton(_: { userProfile: UserProfile | null }) {
  return <ExtensionsRow active={useInstalledExtensions().filter((e) => e.enabled).length} />;
}

export function ExtensionsRow({ active }: { active: number }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate('/extensiones')}
      className="flex w-full items-center gap-3 rounded-lg border border-border/60 bg-card px-4 py-3 text-left transition-colors hover:bg-muted/40"
    >
      <Puzzle className="h-5 w-5 shrink-0 text-primary" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-foreground">{tr('Extensiones')}</span>
        <span className="block text-xs text-muted-foreground">{active === 1 ? tr('1 activa') : active > 1 ? tr('{count} activas', { count: active }) : tr('Añade funciones a Frame')}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
