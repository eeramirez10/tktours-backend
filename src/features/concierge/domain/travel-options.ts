import { resourceStayCompatibility } from '../../resources/domain/resource-stay-compatibility.js';
import { resourceTripCompatibility } from '../../resources/domain/resource-trip-compatibility.js';
type OptionResource = { resourceTitle: string; year: number | null; validFrom: string | null; validUntil: string | null; minWeeks: number | null; maxWeeks: number | null };
export function travelOptions(resources: OptionResource[], field: 'preferredStartMonth' | 'weeks', month: number | null, weeks: number | null, year: number | null): string {
  const lines = resources.flatMap((r) => {
    if (field === 'preferredStartMonth') {
      const months = Array.from({ length: 12 }, (_, i) => i + 1).filter((m) =>
        (weeks != null ? resourceStayCompatibility(r, m, weeks, year) : resourceTripCompatibility(r, m, year)) === 'CONFIRMED');
      return months.length ? [`• ${r.resourceTitle}: ${months.map((m) => new Intl.DateTimeFormat('es-MX', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, m - 1, 1)))).join(', ')}.`] : [];
    }
    if (r.minWeeks == null || r.maxWeeks == null) return [`• ${r.resourceTitle}: duración por confirmar.`];
    const durations = Array.from({ length: Math.max(0, r.maxWeeks - r.minWeeks + 1) }, (_, i) => r.minWeeks! + i)
      .filter((w) => month == null || resourceStayCompatibility(r, month, w, year) === 'CONFIRMED');
    return durations.length ? [`• ${r.resourceTitle}: ${durations.join(', ')} semanas.`] : [];
  });
  return `${lines.length ? lines.join('\n') : 'Las opciones para esas preferencias requieren confirmación de un asesor.'}\nTambién puedes indicar que aún no lo tienes definido.`;
}
