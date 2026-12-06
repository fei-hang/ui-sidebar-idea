/**
 * Test environment shim.
 *
 * The panel state reads `localStorage` as a bare global, the way a page exposes
 * it. Under this Node version jsdom leaves that global undefined, so the suite
 * installs a small in-memory Storage with the same three calls the code makes.
 * Nothing about the assertions changes: they still observe what is written.
 */
class MemoryStorage implements Storage {
  private readonly entries = new Map<string, string>()

  get length(): number {
    return this.entries.size
  }

  clear(): void {
    this.entries.clear()
  }

  getItem(key: string): string | null {
    return this.entries.get(String(key)) ?? null
  }

  key(index: number): string | null {
    return [...this.entries.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.entries.delete(String(key))
  }

  setItem(key: string, value: string): void {
    this.entries.set(String(key), String(value))
  }
}

if (typeof (globalThis as { localStorage?: Storage }).localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: new MemoryStorage(),
  })
}
