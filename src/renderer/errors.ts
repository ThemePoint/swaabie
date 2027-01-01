/** Main's own message, without what Electron puts around errors of an IPC call. */
export const cleanError = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
