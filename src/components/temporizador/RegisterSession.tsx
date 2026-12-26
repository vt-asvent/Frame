import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SessionSubjectPicker } from '@/components/temporizador/SubjectPickCard';
import { tr } from '@/lib/i18n';

/** El cuerpo y el pie de «registrar una sesión»: qué se estudió y, abajo, lo que falta para poder guardarla. */
export function RegisterSession({ subjectIds, taskIds, onChange, needsFocus, needsSubject, onDiscard, onSubmit, hints = false }: {
  subjectIds: string[];
  taskIds: string[];
  onChange: (next: { subjectIds: string[]; taskIds: string[] }) => void;
  needsFocus: boolean;
  needsSubject: boolean;
  onDiscard: () => void;
  onSubmit: () => void;
  /** Al pasar por el botón apagado, qué hay que hacer. */
  hints?: boolean;
}) {
  return (
    <>
      {/* ÚNICO carril de scroll: cabecera y pie quedan fijos. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <SessionSubjectPicker subjectIds={subjectIds} taskIds={taskIds} onChange={onChange} />
      </div>

      {/* ---------- Pie fijo ---------- */}
      <div aria-hidden className="mx-6 h-px shrink-0 bg-border" />
      <div className="flex shrink-0 items-center justify-between gap-3 px-6 py-3">
        <Button type="button" variant="gris" size="sm" className="text-xs" onClick={onDiscard}>
          <Trash2 className="h-4 w-4" />
          {tr('Descartar')}
        </Button>

        {/* Lo que falta, dicho en el pie y no en un aviso emergente: el botón deshabilitado sin explicación es de las cosas que
            más desconciertan. */}
        <div className="flex items-center gap-3">
          {(needsFocus || needsSubject) && (
            <span className="text-right text-[10px] leading-tight text-amber-600 dark:text-amber-400">
              {needsFocus && needsSubject ? tr('Falta el enfoque y la asignatura') : needsFocus ? tr('Falta marcar tu enfoque') : tr('Falta marcar la asignatura')}
            </span>
          )}
          <Button
            type="button"
            size="sm"
            onClick={onSubmit}
            disabled={needsSubject || needsFocus}
            className="min-w-[9rem]"
            title={
              !hints ? undefined : needsFocus ? tr('Marca tu nivel de enfoque (1-20) para registrar la sesión') : needsSubject ? tr('Marca al menos una asignatura para registrar la sesión') : undefined
            }
          >
            {tr('Registrar sesión')}
          </Button>
        </div>
      </div>
    </>
  );
}
