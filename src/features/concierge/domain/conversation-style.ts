// Style only: never use prose to infer commercial state or customer preferences.
export function conversationalStyle(text: string, recent: string[] = []): string {
  const choices = ['Claro', 'Muy bien', 'Gracias', 'Con gusto'];
  const replacement = choices.find((word) => !recent.slice(-2).some((line) => line.includes(word))) ?? 'Muy bien';
  // Replace conversational acknowledgements, preserving resource names and quoted content.
  return text.replace(/(^|\n)([¡\s]*)perfecto\b([!,.\s😊✨📎]*)/gi, (_all, start, _prefix, suffix) => `${start}${replacement}${suffix.replace(/!/g, '')}`);
}
