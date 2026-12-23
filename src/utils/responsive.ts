/**
 * Escala visual moderada basada en el ancho lógico (dp) de la pantalla.
 * React Native ya convierte dp a píxeles físicos; esta función solo ajusta
 * tipografía e iconografía para evitar extremos entre móviles y tabletas.
 */
export function getResponsiveScale(width: number): number {
  return Math.max(0.9, Math.min(1.08, width / 390));
}

export function scaledSize(value: number, scale: number, min = value * 0.9, max = value * 1.08): number {
  return Math.max(min, Math.min(max, value * scale));
}
