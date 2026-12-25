/** Id del perfil activo (lo comparten todas las ventanas de Frame). */
export function activeProfileId(): string | null {
  try {
    const id = (JSON.parse(localStorage.getItem('userProfile') ?? 'null') as { id?: unknown } | null)?.id;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}
