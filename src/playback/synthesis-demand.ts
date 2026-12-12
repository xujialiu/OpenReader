/** A retired Reading is not a Provider failure. Play can ask again. */
export class SupersededClip extends Error {
  override name = 'SupersededClip';
}

/** Identical speech can be shared across a seek, or by a Reading and a
 * Download. Check every caller before dispatch. Once sent, the response
 * is still worth caching even if all of them subsequently leave (#576). */
export class SynthesisDemand {
  private readonly callers = new Set<() => boolean>();

  constructor(wanted?: () => boolean) {
    this.add(wanted);
  }

  add(wanted: () => boolean = () => true) {
    this.callers.add(wanted);
  }

  wanted = (): boolean => {
    for (const caller of this.callers) if (caller()) return true;
    return false;
  };

  check(): void {
    if (!this.wanted()) throw new SupersededClip();
  }
}
