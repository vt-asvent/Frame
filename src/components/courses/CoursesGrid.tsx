import { useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from '@/lib/navigation';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCourse } from '@/context/CourseContext';
import CourseSpaceDialog from './CourseSpaceDialog';
import ImagePickerDialog from '@/components/shared/ImagePickerDialog';
import { aspectOf } from '@/components/shared/ImageCropper';
import WaveBackdrop from '@/components/courses/WaveBackdrop';
import { setEntityImage, type ImageSource } from '@/lib/image-refs';
import { useStoredImage } from '@/data/images';
import type { Course, Task, TaskPriority } from '@/types';
import {
  GraduationCap,
  BookOpen,
  StickyNote,
  CalendarClock,
  Camera,
  ChevronLeft,
  Check,
  Layers,
  Pencil,
  X,
} from 'lucide-react';
import CourseCollectionDialog from '@/components/courses/CourseCollectionDialog';
import type { Space } from '@/types';
import { useCardImageStyle, useReportReferenceWidth } from '@/lib/card-image-height';
import { cn } from '@/lib/utils';
import { intlLocale, tr } from '@/lib/i18n';
import { priorityLabel } from '@/lib/enum-labels';
import { byUrgency, isOverdue } from '@/lib/task-due';
import { useTodayKey } from '@/hooks/use-today';

const PRIORITY_COLOR: Record<TaskPriority, string> = {
  Alta: 'text-red-400',
  Media: 'text-yellow-400',
  Baja: 'text-green-400',
};

// Tarjeta de asignatura: imagen (u olas animadas) arriba, nombre centrado en
// azul primario entre finas líneas divisorias, y abajo tareas pendientes,
// notas y la tarea más próxima con su nivel de relevancia.
function CourseCard({
  course,
  pendingTasks,
  noteCount,
  onOpen,
}: {
  course: Course;
  pendingTasks: Task[];
  noteCount: number;
  onOpen: () => void;
}) {
  // Se relee sola: también cuando la imagen llega de otro dispositivo.
  const [image] = useStoredImage(`courseImage_${course.id}`);
  const { userProfile, advancedMode } = useCourse();
  const [isPickerOpen, setPickerOpen] = useState(false);
  // El encuadre usa la proporción real del hueco de la imagen en esta tarjeta.
  const imageBoxRef = useRef<HTMLDivElement>(null);
  const imageStyle = useCardImageStyle();
  useReportReferenceWidth(imageBoxRef);
  const [pickerAspect, setPickerAspect] = useState<number>();
  const [isCollectionOpen, setCollectionOpen] = useState(false);


  // Guarda la imagen elegida y su referencia: la de la galería viaja como su
  // código a los demás dispositivos; la propia se queda aquí (image-refs.ts).
  const handleSelectImage = async (dataUrl: string, source?: ImageSource) => {
    await setEntityImage(userProfile?.id, `courseImage_${course.id}`, dataUrl, source);
  };

  const todayKey = useTodayKey();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `todayKey`: la que toca cambia al cambiar de día
  const nextTask = useMemo(() => byUrgency(pendingTasks)[0], [pendingTasks, todayKey]);

  return (
    <Card
      className="group cursor-pointer overflow-hidden transition-all hover:border-primary/60 hover:shadow-[0_0_20px_hsl(var(--primary)/0.15)]"
      onClick={onOpen}
    >
      {/* Imagen de la asignatura (u olas animadas sobre fondo transparente) */}
      <div ref={imageBoxRef} className="relative bg-transparent" style={imageStyle}>
        {image ? (
          <img src={image} alt={course.name} className="h-full w-full object-cover" />
        ) : (
          <WaveBackdrop />
        )}
        <div className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          {/* Mover de colección: sin esto, una asignatura creada después de la
              colección se quedaba fuera para siempre. */}
          <button
            className="rounded-full bg-background/70 p-1.5 text-muted-foreground backdrop-blur transition-colors hover:text-primary"
            title={tr('Colección de esta asignatura')}
            onClick={(e) => {
              e.stopPropagation();
              setCollectionOpen(true);
            }}
          >
            <Layers className="h-4 w-4" />
          </button>
          <button
            className="rounded-full bg-background/70 p-1.5 text-muted-foreground backdrop-blur transition-colors hover:text-primary"
            title={image ? tr('Cambiar imagen') : tr('Elegir imagen')}
            onClick={(e) => {
              e.stopPropagation();
              setPickerAspect(aspectOf(imageBoxRef.current));
              setPickerOpen(true);
            }}
          >
            <Camera className="h-4 w-4" />
          </button>
        </div>
        {isCollectionOpen && (
          <div onClick={(e) => e.stopPropagation()}>
            <CourseCollectionDialog
              course={course}
              open={isCollectionOpen}
              onOpenChange={setCollectionOpen}
            />
          </div>
        )}
        {/* Galería nativa + subida propia (se monta solo al abrirse) */}
        {isPickerOpen && (
          <ImagePickerDialog
            open={isPickerOpen}
            onOpenChange={setPickerOpen}
            onSelect={handleSelectImage}
            aspect={pickerAspect}
            title={tr('Imagen de {name}', { name: course.name })}
          />
        )}
      </div>

      {/* Fina línea divisoria + nombre centrado en el azul primario */}
      <div className="border-t border-border/60 px-4 py-2.5">
        <h3 className="flex justify-center text-base font-bold text-primary">
          <button type="button" className="max-w-full truncate rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={(e) => { e.stopPropagation(); onOpen(); }}>{course.name}</button>
        </h3>
        {course.teacherName && (
          <p className="truncate text-center text-[11px] text-muted-foreground">{course.teacherName}</p>
        )}
      </div>

      {/* Divisoria fina que NO llega de extremo a extremo */}
      <div className="mx-8 h-px bg-border/60" />

      {/* Tareas pendientes · notas · tarea más próxima con su relevancia */}
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5 text-primary" />
          {pendingTasks.length} {pendingTasks.length === 1 ? tr('tarea') : tr('tareas', { n: pendingTasks.length })}
        </span>
        <span className="flex items-center gap-1.5">
          <StickyNote className="h-3.5 w-3.5 text-primary" />
          {noteCount === 1 ? tr('1 nota') : tr('{count} notas', { count: noteCount })}
        </span>
        {nextTask && (
          <span className="flex items-center gap-1.5">
            <CalendarClock className="h-3.5 w-3.5 text-primary" />
            <span className={cn(isOverdue(nextTask) && 'text-red-400')}>
              {new Date(nextTask.dueDate!).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' })}
            </span>
            {advancedMode && (
              <span className={cn('font-semibold', PRIORITY_COLOR[nextTask.priority])}>
                · {priorityLabel(nextTask.priority)}
              </span>
            )}
          </span>
        )}
      </div>
    </Card>
  );
}

// Tarjeta de COLECCIÓN: mismo estilo que la de asignatura (imagen u olas,
// nombre centrado) pero mostrando nº de asignaturas y tareas pendientes.
function SpaceCard({
  space,
  courseCount,
  pendingCount,
  onOpen,
}: {
  space: Space;
  courseCount: number;
  pendingCount: number;
  onOpen: () => void;
}) {
  const [image] = useStoredImage(`spaceImage_${space.id}`);
  const { userProfile } = useCourse();
  const [isPickerOpen, setPickerOpen] = useState(false);
  // El encuadre usa la proporción real del hueco de la imagen en esta tarjeta.
  const imageBoxRef = useRef<HTMLDivElement>(null);
  const imageStyle = useCardImageStyle();
  useReportReferenceWidth(imageBoxRef);
  const [pickerAspect, setPickerAspect] = useState<number>();


  const handleSelectImage = async (dataUrl: string, source?: ImageSource) => {
    await setEntityImage(userProfile?.id, `spaceImage_${space.id}`, dataUrl, source);
  };

  return (
    <Card
      className="group cursor-pointer overflow-hidden transition-all hover:border-primary/60 hover:shadow-[0_0_20px_hsl(var(--primary)/0.15)]"
      onClick={onOpen}
    >
      <div ref={imageBoxRef} className="relative bg-transparent" style={imageStyle}>
        {image ? (
          <img src={image} alt={space.name} className="h-full w-full object-cover" />
        ) : (
          <WaveBackdrop />
        )}
        <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-background/70 px-2 py-0.5 text-[10px] font-semibold text-primary backdrop-blur">
          <Layers className="h-3 w-3" />{' '}{tr('Colección')}
        </span>
        <button
          className="absolute right-2 top-2 rounded-full bg-background/70 p-1.5 text-muted-foreground opacity-0 backdrop-blur transition-opacity hover:text-primary group-hover:opacity-100"
          title={image ? tr('Cambiar imagen') : tr('Elegir imagen')}
          onClick={(e) => {
            e.stopPropagation();
            setPickerAspect(aspectOf(imageBoxRef.current));
            setPickerOpen(true);
          }}
        >
          <Camera className="h-4 w-4" />
        </button>
        {isPickerOpen && (
          <ImagePickerDialog
            open={isPickerOpen}
            onOpenChange={setPickerOpen}
            onSelect={handleSelectImage}
            aspect={pickerAspect}
            title={tr('Imagen de {name}', { name: space.name })}
          />
        )}
      </div>

      <div className="border-t border-border/60 px-4 py-2.5">
        <h3 className="flex justify-center text-base font-bold text-primary">
          <button type="button" className="max-w-full truncate rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={(e) => { e.stopPropagation(); onOpen(); }}>{space.name}</button>
        </h3>
      </div>

      <div className="mx-8 h-px bg-border/60" />

      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <GraduationCap className="h-3.5 w-3.5 text-primary" />
          {courseCount} {courseCount === 1 ? tr('asignatura') : tr('asignaturas', { n: courseCount })}
        </span>
        <span className="flex items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5 text-primary" />
          {pendingCount} {pendingCount === 1 ? tr('tarea pendiente') : tr('tareas pendientes', { n: pendingCount })}
        </span>
      </div>
    </Card>
  );
}

// Rejilla de asignaturas estilo Google Classroom: al nivel superior conviven
// las COLECCIONES (tarjetas que agrupan 2+ asignaturas) y las asignaturas
// independientes; al abrir una colección se ven sus asignaturas.
export default function CoursesGrid() {
  const { courses, spaces, tasks, notes, updateSpace } = useCourse();
  // Lo de cada asignatura, contado una vez: cada tarjeta lo enseña y cambia en cuanto cambia.
  const pendingOf = useMemo(() => {
    const each = new Map<string, Task[]>();
    for (const task of [...tasks].sort((a, b) => (a.order || 0) - (b.order || 0))) if (task.progress < 100) each.set(task.courseId, [...(each.get(task.courseId) ?? []), task]);
    return (id: string) => each.get(id) ?? [];
  }, [tasks]);
  const notesOf = useMemo(() => {
    const each = new Map<string, number>();
    for (const note of notes) each.set(note.courseId, (each.get(note.courseId) ?? 0) + 1);
    return (id: string) => each.get(id) ?? 0;
  }, [notes]);
  const router = useRouter();
  // La colección abierta vive en la URL (?space=<id>) además de en el estado:
  // así el botón de retroceso de una asignatura puede devolver AQUÍ dentro y
  // no a la raíz de Asignaturas.
  const searchParams = useSearchParams();
  const [openSpaceId, setOpenSpaceId] = useState<string | null>(
    () => searchParams.get('space')
  );
  // Renombrado en el sitio del nombre de la colección abierta.
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');

  const allCourseIdsInSpaces = useMemo(
    () => new Set(spaces.flatMap((s) => s.courseIds)),
    [spaces]
  );
  const unassigned = useMemo(
    () => courses.filter((c) => !allCourseIdsInSpaces.has(c.id)),
    [courses, allCourseIdsInSpaces]
  );

  const openSpace = useMemo(
    () => spaces.find((s) => s.id === openSpaceId) ?? null,
    [spaces, openSpaceId]
  );
  const openSpaceCourses = useMemo(
    () =>
      (openSpace?.courseIds ?? [])
        .map((id) => courses.find((c) => c.id === id))
        .filter((c): c is NonNullable<typeof c> => !!c),
    [openSpace, courses]
  );

  const pendingCountFor = (courseIds: string[]) => courseIds.reduce((acc, id) => acc + pendingOf(id).length, 0);

  const renderCourseCard = (course: (typeof courses)[number]) => (
    <CourseCard
      key={course.id}
      course={course}
      pendingTasks={pendingOf(course.id)}
      noteCount={notesOf(course.id)}
      onOpen={() =>
        router.push(
          openSpaceId
            ? `/cursos/?id=${course.id}&from=${openSpaceId}`
            : `/cursos/?id=${course.id}`
        )
      }
    />
  );

  // --- Vista interna de una colección ---
  if (openSpace) {
    const commitRename = () => {
      const next = renameValue.trim();
      if (next && next !== openSpace.name) updateSpace(openSpace.id, { name: next });
      setRenaming(false);
    };

    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8 rounded-full border border-border/60"
            onClick={() => {
              setOpenSpaceId(null);
              router.replace('/knowledge', { scroll: false });
            }}
            title={tr('Volver a Asignaturas')}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Layers className="h-5 w-5 shrink-0 text-primary" />

          {/* El nombre se edita en el sitio: pulsar el lápiz lo convierte en
              campo, Enter guarda y Escape descarta. */}
          {renaming ? (
            <Input aria-label={tr('Nombre de la colección')}
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setRenaming(false);
                }
              }}
              autoFocus
              className="h-8 max-w-xs border-primary text-lg font-bold text-primary"
            />
          ) : (
            <h2 className="truncate text-lg font-bold text-primary">{openSpace.name}</h2>
          )}

          <span className="shrink-0 text-xs text-muted-foreground">
            {openSpaceCourses.length} {openSpaceCourses.length === 1 ? tr('asignatura') : tr('asignaturas', { n: openSpaceCourses.length })}
          </span>

          <div className="ml-auto flex shrink-0 items-center gap-1">
            {renaming ? (
              <>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 text-green-500 hover:text-green-600"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={commitRename}
                  title={tr('Guardar el nombre')}
                >
                  <Check className="h-4 w-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setRenaming(false)}
                  title={tr('Descartar')}
                >
                  <X className="h-4 w-4" />
                </Button>
              </>
            ) : (
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 text-muted-foreground hover:text-primary"
                onClick={() => {
                  setRenameValue(openSpace.name);
                  setRenaming(true);
                }}
                title={tr('Cambiar el nombre de la colección')}
              >
                <Pencil className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {openSpaceCourses.map(renderCourseCard)}
        </div>
        <CourseSpaceDialog />
      </div>
    );
  }

  // --- Vista principal: colecciones + asignaturas independientes ---
  const isEmpty = spaces.length === 0 && unassigned.length === 0;

  return (
    <div className="space-y-6">
      {isEmpty ? (
        <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
          <GraduationCap className="h-12 w-12 text-muted-foreground/50" />
          <h3 className="text-lg font-semibold text-foreground">{tr('No hay asignaturas todavía')}</h3>
          <p className="text-xs text-muted-foreground">
            {tr('Usa el botón "Añadir" para crear tu primera asignatura o colección.')}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {spaces.map((space) => (
            <SpaceCard
              key={space.id}
              space={space}
              courseCount={space.courseIds.filter((id) => courses.some((c) => c.id === id)).length}
              pendingCount={pendingCountFor(space.courseIds)}
              onOpen={() => {
              setOpenSpaceId(space.id);
              router.replace(`/knowledge?space=${space.id}`, { scroll: false });
            }}
            />
          ))}
          {unassigned.map(renderCourseCard)}
        </div>
      )}

      <CourseSpaceDialog />
    </div>
  );
}
