/**
 * Ambient declarations for the Node builtins the Host half imports.
 *
 * This package deliberately carries no `@types/node`: the client half must not
 * see Node globals, and the Host build targets Node anyway. Each module below is
 * declared only as far as this package uses it.
 */
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { cwd: string; maxBuffer: number; windowsHide: boolean },
    callback: (error: Error | null, stdout: string) => void,
  ): void
}

declare module 'node:fs/promises' {
  export function mkdir(path: string, options: { recursive: boolean }): Promise<string | undefined>
  export function writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>
  /** Create a file, refusing one that already exists when `flag` is `'wx'`. */
  export function writeFile(path: string, data: string, options: { encoding: 'utf8'; flag: 'wx' }): Promise<void>
  export function rename(from: string, to: string): Promise<void>
  export function access(path: string): Promise<void>
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function dirname(path: string): string
  export function resolve(...parts: string[]): string
  export function relative(from: string, to: string): string
  export function isAbsolute(path: string): boolean
}
