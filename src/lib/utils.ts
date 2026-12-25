import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Frame corre en un celular (lado corto de menos de 600 dp; lo decide index.html antes del primer pintado). */
export const IS_PHONE = typeof document !== 'undefined' && document.documentElement.dataset.device === 'phone';
