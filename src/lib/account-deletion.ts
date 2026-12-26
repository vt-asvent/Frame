// Marca de «cuenta en proceso de borrado».
//
// Tras borrar la cuenta en el servidor la app sigue viva unos segundos (muestra
// el resultado). Su ciclo de respaldo de 2 minutos, al no encontrar la fila,
// volvía a SUBIR todo el estado local y la cuenta «eliminada» resucitaba en la
// nube. Con esta marca, nada vuelve a escribir en la nube hasta recargar.
// Vive en su propio módulo para que la sincronización pueda leerla sin importar
// el resto de la gestión de cuentas.
let deletionInProgress = false;
export const SUPPORT_EMAIL = 'vt.asvent@gmail.com';

/** `false`: la nube no la borró, y todo sigue como estaba. */
export const markAccountDeletion = (on = true): void => {
  deletionInProgress = on;
};

export const isAccountDeletionInProgress = (): boolean => deletionInProgress;

const NOTICE_KEY = 'frameAccountDeleted';

/** Qué se borró, para enseñarlo en la pantalla de acceso DESPUÉS de haberlo borrado y recargado. */
export const leaveDeletedNotice = (title: string, text: string): void => {
  try {
    sessionStorage.setItem(NOTICE_KEY, JSON.stringify({ title, text }));
  } catch {
    /* sin almacenamiento: se vuelve al acceso sin el aviso */
  }
};

/** El aviso, una sola vez. */
export const takeDeletedNotice = (): { title: string; text: string } | null => {
  try {
    const saved = sessionStorage.getItem(NOTICE_KEY);
    sessionStorage.removeItem(NOTICE_KEY);
    return saved ? (JSON.parse(saved) as { title: string; text: string }) : null;
  } catch {
    return null;
  }
};
