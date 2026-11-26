// Build notifications only from captured fields; never infer travel details from chat text.
type ContactSnapshot = {
  firstName?: string | null; lastName?: string | null; waId?: string | null;
  phone?: string | null; email?: string | null; city?: string | null;
};
type InquirySnapshot = {
  country?: { name: string } | null; location?: { name: string } | null;
  family?: { name: string } | null; program?: { name: string } | null;
  accommodationType?: { name: string } | null; studentAge?: number | null;
  preferredStartMonth?: number | null; preferredStartYear?: number | null;
  weeks?: number | null; cityOfResidence?: string | null; qualificationJson?: unknown;
};
export function notificationText(value: string, limit: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function notificationProspectData(contact?: ContactSnapshot | null, inquiry?: InquirySnapshot | null, profileName?: string | null) {
  const phone = (contact?.waId || contact?.phone)?.trim();
  const fullName = [contact?.firstName, contact?.lastName].filter(Boolean).join(' ').trim();
  const prospect = notificationText(fullName || profileName?.trim() || phone || 'Nuevo prospecto', 120);
  const fields: string[] = [];
  const add = (label: string, value: string | null | undefined) => {
    if (value?.trim()) fields.push(`${label}: ${notificationText(value, 100)}`);
  };
  add('WhatsApp', phone ? phone.startsWith('+') ? phone : `+${phone}` : null);
  add('Correo', contact?.email);
  if (inquiry) {
    const qualification = typeof inquiry.qualificationJson === 'object' && inquiry.qualificationJson !== null && !Array.isArray(inquiry.qualificationJson)
      ? inquiry.qualificationJson as Record<string, unknown> : {};
    add('Destino', [inquiry.country?.name, inquiry.location?.name].filter(Boolean).join(', '));
    add('Programa', inquiry.program?.name || inquiry.family?.name);
    if (inquiry.studentAge != null) add('Edad', `${inquiry.studentAge} años`);
    const month = inquiry.preferredStartMonth;
    if (month != null && month >= 1 && month <= 12) {
      const label = new Intl.DateTimeFormat('es-MX', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, month - 1, 1)));
      add('Inicio', `${label}${inquiry.preferredStartYear ? ` ${inquiry.preferredStartYear}` : ''}`);
    } else if (qualification.preferredStartStatus === 'UNDECIDED') add('Inicio', 'Por definir');
    else if (inquiry.preferredStartYear) add('Año de inicio', String(inquiry.preferredStartYear));
    if (qualification.requestMode === 'CIRCUITS' && typeof qualification.tripDays === 'number' && qualification.tripDays > 0) add('Duración', `${qualification.tripDays} días`);
    else if (inquiry.weeks != null) add('Duración', `${inquiry.weeks} ${inquiry.weeks === 1 ? 'semana' : 'semanas'}`);
    else if (qualification.weeksStatus === 'UNDECIDED') add('Duración', 'Por definir');
    add('Alojamiento', inquiry.accommodationType?.name);
    add('Residencia', [inquiry.cityOfResidence || contact?.city, typeof qualification.residenceCountry === 'string' ? qualification.residenceCountry : null].filter(Boolean).join(', '));
  }
  return { prospect, details: notificationText(fields.join(' · ') || 'Datos pendientes de captura', 650) };
}
