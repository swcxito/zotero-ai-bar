export function maskAccountEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  const local = Array.from(email.slice(0, at));
  return `${local[0]}***${local.length > 4 ? local.at(-1) : ''}${email.slice(at)}`;
}
