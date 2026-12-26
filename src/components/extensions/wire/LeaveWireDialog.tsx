import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { tr } from '@/lib/i18n';

/** Antes de sacar este equipo del relevo. */
export function LeaveWireDialog({ open, onOpenChange, onLeave }: { open: boolean; onOpenChange: (open: boolean) => void; onLeave: () => void }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr('¿Desconectar este equipo del relevo?')}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr('Este equipo deja de subir y bajar, y tus otros equipos dejan de esperarlo. Lo que ya llegó a Frame se queda, y lo que está en Drive sigue ahí para los demás.')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr('Cancelar')}</AlertDialogCancel>
          <AlertDialogAction onClick={onLeave}>{tr('Desconectar')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
