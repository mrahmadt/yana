// Dates, times and numbers. For now they keep the browser's own language, as before; when a language can be chosen,
// this is the one place that switches them to it.
const locale: string | undefined = undefined;

export function formatDate(iso: string | Date, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, options).format(typeof iso === 'string' ? new Date(iso) : iso);
}
