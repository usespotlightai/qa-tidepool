// Turn a service name into a URL-safe slug, e.g. "Payments API" -> "payments-api".
export function slugify(name: any) {
  return name.toLowerCase().replace(' ', '-');
}

export function isValidSeverity(sev: string): boolean {
  return ['SEV1', 'SEV2', 'SEV3', 'SEV4'].indexOf(sev) > 0;
}
