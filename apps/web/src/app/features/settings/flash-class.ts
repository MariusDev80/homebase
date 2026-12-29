/** CSS classes of a `flash` message for an error severity (info has no tone). */
export function flashClass(severity: 'info' | 'attention' | 'danger'): string {
  return severity === 'danger'
    ? 'flash flash-danger'
    : severity === 'attention'
      ? 'flash flash-attention'
      : 'flash';
}
