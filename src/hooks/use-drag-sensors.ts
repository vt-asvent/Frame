import { KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';

// Fuera, siempre los mismos: con otros en cada repintado, cada tarjeta que se puede arrastrar se repinta también.
const FINGER = { activationConstraint: { delay: 220, tolerance: 8 } };
const KEYS = { coordinateGetter: sortableKeyboardCoordinates };

/** Arrastrar para ordenar: el ratón, en el acto; el dedo, tras mantenerlo un momento (antes de eso, desplaza la página). */
export const useDragSensors = () => useSensors(useSensor(MouseSensor), useSensor(TouchSensor, FINGER), useSensor(KeyboardSensor, KEYS));
