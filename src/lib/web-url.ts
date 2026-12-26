/** Una dirección como la escribió la persona («clase.com»), lista para abrirse. Sin su «https://» se tomaría por una pantalla de Frame. */
export const webUrl = (raw: string | undefined): string => {
  const value = (raw ?? '').trim();
  return !value || /^https?:\/\//i.test(value) ? value : `https://${value}`;
};
