import { useCourse } from '@/context/CourseContext';
import { useState, useRef, useEffect, useMemo, useLayoutEffect, Fragment } from 'react';
import type { Habit, HabitPhase } from '@/types';
import { PHASE_ICON, PhaseMenu } from '@/components/habits/HabitPhases';
import ScheduleMenu from '@/components/habits/ScheduleMenu';
import NewHabitDialog, { MAX_HABITS_PER_PHASE } from '@/components/habits/NewHabitDialog';
import { isScheduled } from '@/lib/habit-schedule';
import { habitStreak, habitView, habitViews, tallyDay, type DayTally } from '@/lib/habit-tally';
import { markHabitDay } from '@/lib/habit-days';
import { HABIT_PHASES, phaseLabel, phaseRank, usesPhases } from '@/lib/habit-phases';
import { Button } from '@/components/ui/button';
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
import { IS_ANDROID, IS_PHONE } from '@/lib/platform';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Plus, Trash2, Pencil, Archive, RefreshCcw, ArchiveRestore } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipProvider, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  addWeeks,
  startOfWeek,
  isAfter,
  isBefore,
  startOfToday,
  subDays,
  addDays,
  format
} from 'date-fns';
import { useTodayKey } from '@/hooks/use-today';
import HabitsInsights from '@/components/habits/HabitsInsights';
import { dateLocale, tr } from '@/lib/i18n';
import { useMediaQuery } from '@/hooks/use-media-query';
import { dayInitials } from '@/lib/day-names';

/** Qué parte de lo que tocaba se cumplió (0 a 100). null: no tocaba nada todavía. */
const rateOf = (days: DayTally[]): number | null => {
  const due = days.reduce((sum, day) => sum + day.due, 0);
  return due > 0 ? (days.reduce((sum, day) => sum + day.done, 0) / due) * 100 : null;
};
const rateText = (rate: number | null): string => (rate === null ? '—' : `${Math.round(rate)}%`);

/** Un hábito puede llamarse con una frase entera: si no cabe, se desplaza solo. */
const HABIT_NAME_MAX = 140;


// #region Helper Components
// ======================================================================================

// This component renders the CELLS for a single habit row
function HabitRowCells({ habit, isEditing, index, weekDates, weekOffset, isStreakView, isArchiveMode, showArchived }: { 
    habit: Habit; 
    isEditing: boolean; 
    index: number; 
    weekDates: Date[]; 
    weekOffset: number; 
    isStreakView: boolean;
    isArchiveMode: boolean;
    showArchived: boolean;
}) {
  const { habits, updateHabit, deleteHabit } = useCourse();
  const [name, setName] = useState(habit.name);
  const [confirming, setConfirming] = useState(false);
  // Los anillos admiten cinco hábitos por fase: una fase llena no acepta más.
  const fullPhases = useMemo(
    () =>
      HABIT_PHASES.map((p) => p.id).filter(
        (id) => habits.filter((h) => !h.isArchived && h.phase === id).length >= MAX_HABITS_PER_PHASE
      ),
    [habits]
  );
  const inputRef = useRef<HTMLInputElement>(null);

  // Marquee logic
  const nameContainerRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const today = startOfToday();

  // Effect to check for text overflow
  useLayoutEffect(() => {
    const container = nameContainerRef.current;
    if (isEditing || !container) {
      setIsOverflowing(false);
      return;
    }
    const checkOverflow = () => {
      const hasOverflow = container.scrollWidth > container.clientWidth;
      if (hasOverflow !== isOverflowing) {
        setIsOverflowing(hasOverflow);
      }
    };
    const resizeObserver = new ResizeObserver(checkOverflow);
    if(container) {
      resizeObserver.observe(container);
    }
    checkOverflow();
    return () => resizeObserver.disconnect();
  }, [habit.name, isEditing, isOverflowing]);


  useEffect(() => {
    if (!isEditing) {
      setName(habit.name);
    }
  }, [isEditing, habit.name]);

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setName(e.target.value);
  };

  const handleNameBlur = () => {
    if (name.trim() === '') {
      setName(habit.name);
    } else if (name.trim() !== habit.name) {
      updateHabit(habit.id, { name: name.trim() });
    }
  };

  const handleCheckboxChange = (dayIndex: number) => {
    const dateToToggle = weekDates[dayIndex];
    const dateString = format(dateToToggle, 'yyyy-MM-dd');

    updateHabit(habit.id, markHabitDay(habit, dateString, !habit.completedOn.includes(dateString)));
  };
  
  const handleArchive = () => {
    updateHabit(habit.id, { isArchived: true });
  }

  const handleUnarchive = () => {
    updateHabit(habit.id, { isArchived: false, order: Date.now() });
  }
  
  const view = useMemo(() => habitView(habit), [habit]);
  // Solo lo que ya tocaba de esta semana. null: aún nada.
  const successRate = rateOf(weekDates.map((date) => tallyDay([view], date)));
  /** Hasta el último día de la semana que se mira: con sesenta días seguidos, el lunes decía 1. */
  const streak = isStreakView ? habitStreak(view, isAfter(weekDates[6], today) ? today : weekDates[6]) : 0;

  return (
    <Fragment>
      {/* Un toque en la papelera se llevaba años de marcas sin preguntar. */}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr('¿Eliminar el hábito?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {tr(IS_ANDROID ? '«{name}» se eliminará con todos sus días marcados ({n}). Puedes deshacerlo unos segundos.' : '«{name}» se eliminará con todos sus días marcados ({n}). Puedes deshacerlo unos segundos con Ctrl+Z.', { name: habit.name, n: habit.completedOn.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr('Cancelar')}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => deleteHabit(habit.id)}>{tr('Eliminar')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Index Cell */}
      <div className="h-[52px] border-r border-b flex items-center justify-center text-sm text-muted-foreground">
        {showArchived ? (
          <Button variant="ghost" size="icon" className="h-8 w-8 text-primary" onClick={handleUnarchive} aria-label={tr('Recuperar «{name}»', { name: habit.name })}>
            <ArchiveRestore className="h-4 w-4" />
          </Button>
        ) : isArchiveMode ? (
          <Button variant="ghost" size="icon" className="h-8 w-8 text-primary" onClick={handleArchive} aria-label={tr('Archivar «{name}»', { name: habit.name })}>
            <Archive className="h-4 w-4" />
          </Button>
        ) : isEditing ? (
          <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={tr('Eliminar')} title={tr('Eliminar')} onClick={() => (habit.completedOn.length > 0 ? setConfirming(true) : deleteHabit(habit.id))}>
            <Trash2 className="h-4 w-4" />
          </Button>
        ) : (
          index + 1
        )}
      </div>

      {/* Name Cell */}
      <div className="h-[52px] border-r border-b flex items-center min-w-0 px-4">
        {isEditing && !showArchived ? (
          <div className="flex items-center gap-2 w-full">
            <Input
              ref={inputRef}
              value={name}
              onChange={handleNameChange}
              onBlur={handleNameBlur}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              className="bg-transparent border-none focus-visible:ring-1 focus-visible:ring-primary h-8 flex-grow text-sm p-1"
              placeholder={tr('Nombre del hábito')}
              maxLength={HABIT_NAME_MAX}
            />
            <PhaseMenu value={habit.phase} fullPhases={fullPhases} onChange={(phase) => updateHabit(habit.id, { phase })} />
            <ScheduleMenu value={habit.days} onChange={(days) => updateHabit(habit.id, { days })} />
          </div>
        ) : (
          <TooltipProvider delayDuration={300}>
            <Tooltip>
              <TooltipTrigger asChild>
                <div ref={nameContainerRef} className={cn("w-full overflow-hidden whitespace-nowrap cursor-default py-1", showArchived && "opacity-50")}>
                  <p className={cn("text-sm", isOverflowing && "inline-block animate-marquee")}>
                    {habit.name}
                    {isOverflowing && <span className="inline-block w-8" />}
                    {isOverflowing && habit.name}
                  </p>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                <p>{habit.name}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </div>

      {/* Checkbox Cells */}
      {weekDates.map((date, dayIndex) => {
        const dateString = format(date, 'yyyy-MM-dd');
        const isChecked = habit.completedOn.includes(dateString);
        
        // Archivados y días futuros, no: un hábito no se cumple por adelantado. Lo de los últimos siete días se corrige con el
        // lápiz, también lo del domingo cuando ya es lunes.
        const isDisabled = showArchived || isAfter(date, today) || (isBefore(date, today) && !(isEditing && isAfter(date, subDays(today, 7))));

        // «Cada cierto tiempo»: los días que no le tocan no tienen casilla.
        // (Si ya hay una marca ese día —de antes de cambiar la frecuencia—,
        // se conserva visible para poder quitarla.)
        if (!isScheduled(habit, date) && !isChecked) {
          return (
            <div
              key={dayIndex}
              className="flex h-[52px] items-center justify-center border-b"
              title={tr('Este día no le toca')}
            >
              <span className="h-1 w-1 rounded-full bg-muted-foreground/25" />
            </div>
          );
        }

        return (
            <div key={dayIndex} className="h-[52px] border-b flex items-center justify-center">
                <Checkbox
                    checked={isChecked}
                    onCheckedChange={() => handleCheckboxChange(dayIndex)}
                    disabled={isDisabled}
                    aria-label={`${habit.name}, ${format(date, tr("EEEE d 'de' MMMM"), { locale: dateLocale() })}`}
                />
            </div>
        );
      })}
      
      {/* Streak / Success Rate Cell */}
      <div className={cn("h-[52px] border-l border-b flex items-center justify-center text-sm font-semibold", showArchived && "opacity-50")}>
        {isStreakView ? (
          <span className="text-primary">{streak}</span>
        ) : (
          <span className="text-muted-foreground">{rateText(successRate)}</span>
        )}
      </div>
    </Fragment>
  );
}

// #endregion

export default function HabitsView({ weekOffset }: { weekOffset: number }) {
  const { habits, addHabit } = useCourse();
  const wideTable = useMediaQuery('(min-width: 640px)');
  const [isEditing, setIsEditing] = useState(false);
  const [isStreakView, setIsStreakView] = useState(false);
  const [isArchiveMode, setIsArchiveMode] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  
  /** El recuadro de alta: nombre, momento del día y frecuencia. */
  const [isAdding, setIsAdding] = useState(false);

  // Repinta al cambiar de fecha: con la app abierta toda la noche, las marcas
  // del lunes se guardaban en el lunes de la semana anterior.
  useTodayKey();
  const today = startOfToday();
  const weekStart = startOfWeek(addWeeks(today, weekOffset), { weekStartsOn: 1 });
  const weekDates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  // Agrupados por fase del día (mañana, tarde, noche, todo el día) y, dentro de
  // cada una, en el orden propio del usuario.
  const byPhaseThenOrder = (a: Habit, b: Habit) =>
    phaseRank(a.phase) - phaseRank(b.phase) || (a.order || 0) - (b.order || 0);
  const activeHabits = useMemo(() => habits.filter(h => !h.isArchived).sort(byPhaseThenOrder), [habits]);
  const archivedHabits = useMemo(() => habits.filter(h => h.isArchived).sort(byPhaseThenOrder), [habits]);
  const groupedByPhase = usesPhases(activeHabits);
  const habitsToDisplay = showArchived ? archivedHabits : activeHabits;
  const isLimitReached = activeHabits.length >= 99;

  useEffect(() => {
    if (showArchived) {
        setIsEditing(false);
        setIsArchiveMode(false);
    }
    if (isArchiveMode && !showArchived) {
        setShowArchived(false);
    }
  }, [showArchived, isArchiveMode]);

  useEffect(() => {
    if (isEditing) setIsAdding(false);
  }, [isEditing]);

  const handleCreate = (name: string, phase: HabitPhase, days: number[] | undefined) => isLimitReached || addHabit(name, phase, days) !== null;

  const views = useMemo(() => habitViews(habits), [habits]); // uno archivado cuenta en los días en que no lo estaba
  const dailyTallies = weekDates.map((date) => tallyDay(views, date));
  const dailyRates = dailyTallies.map((day) => rateOf([day]));
  // El de la semana: tres partes, la media de los días; una, la de los hábitos, cada uno contra SUS días.
  const average = (rates: (number | null)[]): number | null => {
    const known = rates.filter((rate): rate is number => rate !== null);
    return known.length > 0 ? known.reduce((sum, rate) => sum + rate, 0) / known.length : null;
  };
  const byDay = average(dailyRates);
  const byHabit = average(views.map((view) => rateOf(weekDates.map((date) => tallyDay([view], date)))));
  const weekRate = byDay === null || byHabit === null ? null : byDay * 0.75 + byHabit * 0.25;

  return (
    <div className="px-6 pb-8 phone:px-4 md:px-8 space-y-16">
        {/* En un celular (2.0.1, Diego) la tabla no se aprieta al ancho de la pantalla: conserva el nombre
            del hábito y cada día, y se desplaza a lo ancho con su barra abajo. */}
        <div className={cn(IS_PHONE && 'frame-scrollbar overflow-x-auto pb-2')}>
        <div
          className={cn('grid border', IS_PHONE && 'min-w-[670px]')}
          // En una tablet en vertical (menos de 640 px) las casillas se estrechan para que el nombre del
          // hábito conserve su sitio (1.1.8).
          style={{
            gridTemplateColumns: wideTable
              ? '42px minmax(0, 1fr) repeat(7, 68px) 70px'
              : IS_PHONE
                ? '36px minmax(180px, 1fr) repeat(7, 56px) 60px'
                : '32px minmax(0, 1fr) repeat(7, 38px) 48px',
          }}
        >
            {/* Header Row */}
            <div className="group col-span-2 border-r border-b bg-card/50 flex items-center justify-center p-2 relative min-h-[48px]">
              <div className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <TooltipProvider><Tooltip><TooltipTrigger asChild>
                    <Button aria-label={tr('Ver archivados')} variant={showArchived ? "secondary" : "ghost"} size="icon" className="text-muted-foreground h-7 w-7" onClick={() => setShowArchived(prev => !prev)}>
                      <RefreshCcw className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger><TooltipContent><p>{tr('Ver archivados')}</p></TooltipContent></Tooltip></TooltipProvider>
                  <TooltipProvider><Tooltip><TooltipTrigger asChild>
                    <Button aria-label={tr('Archivar hábitos')} variant={isArchiveMode ? "secondary" : "ghost"} size="icon" className="text-muted-foreground h-7 w-7" onClick={() => setIsArchiveMode(prev => !prev)} disabled={showArchived}>
                      <Archive className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger><TooltipContent><p>{tr('Archivar hábitos')}</p></TooltipContent></Tooltip></TooltipProvider>
              </div>
              <div className="flex-1">
                  <h3 className="text-base font-semibold text-foreground text-center">
                    {showArchived ? tr('Hábitos Archivados') : tr('Hábitos')}
                  </h3>
              </div>
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center opacity-0 group-hover:opacity-100 transition-opacity">
                  <TooltipProvider><Tooltip><TooltipTrigger asChild>
                     <Button 
                        variant="ghost" 
                        size="icon" 
                        aria-label={tr('Editar nombres')}
                        onClick={() => setIsEditing(!isEditing)}
                        className={cn(
                            'h-7 w-7', 
                            isEditing ? 'bg-accent text-primary' : 'text-muted-foreground',
                            (showArchived || isArchiveMode) && "hidden"
                        )}
                        disabled={showArchived || isArchiveMode}
                     >
                         <Pencil className="h-4 w-4"/>
                     </Button>
                  </TooltipTrigger><TooltipContent><p>{tr('Editar nombres')}</p></TooltipContent></Tooltip></TooltipProvider>
              </div>
            </div>
            {dayInitials().map((day, index) => (
                <div key={index} className={cn(
                  "border-b border-r bg-card/50 flex items-center justify-center text-xs font-bold text-muted-foreground p-2 min-h-[48px]",
                )}>
                  {day}
                </div>
            ))}
            <button 
              onClick={() => setIsStreakView(prev => !prev)}
              className="border-l border-b bg-card/50 flex items-center justify-center text-xs font-bold text-muted-foreground p-2 min-h-[48px] text-center hover:bg-accent transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {isStreakView ? tr('Racha') : tr('% Éxito')}
            </button>
            
            {/* Habit Rows (con una franja por fase del día, si se usan fases) */}
            {habitsToDisplay.map((habit, index) => {
              const startsGroup =
                groupedByPhase && !showArchived && (index === 0 || habitsToDisplay[index - 1].phase !== habit.phase);
              const PhaseIcon = PHASE_ICON[habit.phase ?? 'all'] ?? PHASE_ICON.all;
              return (
                <Fragment key={habit.id}>
                  {startsGroup && (
                    <div className="col-span-full flex items-center gap-2 border-b bg-primary/5 px-4 py-1.5 text-[10px] font-bold text-primary">
                      <PhaseIcon className="h-3.5 w-3.5" />
                      {phaseLabel(habit.phase)}
                    </div>
                  )}
                  <HabitRowCells
                    habit={habit}
                    isEditing={isEditing}
                    index={index}
                    weekDates={weekDates}
                    weekOffset={weekOffset}
                    isStreakView={isStreakView}
                    isArchiveMode={isArchiveMode}
                    showArchived={showArchived}
                  />
                </Fragment>
              );
            })}



            {/* Footer Row */}
            <div className="col-span-2 border-r border-b flex items-center justify-center min-w-0 min-h-[48px]">
                {!isEditing && !showArchived && !isArchiveMode && (
                     <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <div className="w-full h-full">
                                    <Button
                                        variant="ghost"
                                        onClick={() => { if (!isLimitReached) setIsAdding(true); }}
                                        className="w-full h-full justify-center whitespace-normal leading-tight text-muted-foreground hover:text-foreground px-2 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                                        disabled={isLimitReached}
                                    >
                                        <Plus className="mr-2 h-4 w-4 text-primary" />
                                        {tr('Añadir un hábito')}
                                    </Button>
                                </div>
                            </TooltipTrigger>
                            {isLimitReached && (
                                <TooltipContent>
                                    <p>{tr('Límite de 99 hábitos alcanzado.')}</p>
                                </TooltipContent>
                            )}
                        </Tooltip>
                    </TooltipProvider>
                )}
                 {(isEditing || showArchived || isArchiveMode) && <div className="h-full p-2">&nbsp;</div>}
            </div>
            {dailyRates.map((rate, index) => (
                <div key={index} className={cn(
                  "border-b border-r flex items-center justify-center text-sm font-semibold text-muted-foreground min-h-[48px]",
                  )}>
                    {rateText(rate)}
                </div>
            ))}
            <div className="border-l border-b flex items-center justify-center min-h-[48px] text-sm font-semibold">
              {isStreakView ? (
                  <span className="text-muted-foreground">-</span>
              ) : (
                  <span className="text-primary font-semibold">{rateText(weekRate)}</span>
              )}
            </div>
        </div>
        </div>


        {/* Lectura seria del tracker: cumplimiento, rachas, perfil semanal y
            qué hábito se está apagando. Autónoma (tiene su propio periodo). */}
        {!showArchived && <div className="mt-16"><HabitsInsights weekOffset={weekOffset} /></div>}

        <NewHabitDialog
          open={isAdding}
          onOpenChange={setIsAdding}
          habits={activeHabits}
          onCreate={handleCreate}
        />
    </div>
  );
}
