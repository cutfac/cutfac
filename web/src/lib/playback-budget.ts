export interface Lease<Role> {
  role: Role;
  evict(): void;
  release(): void;
}

class WorkerBudget<Role extends string> {
  readonly #leased = new Set<Lease<Role>>();

  constructor(
    private readonly capacity: number,
    private readonly order: readonly Role[],
    private readonly latest: boolean,
    private readonly singleton?: Role,
  ) {}

  reserve(role: Role, evict: () => void): Lease<Role> | undefined {
    if (role === this.singleton)
      for (const lease of this.#leased) if (lease.role === role) lease.evict();

    if (this.#leased.size >= this.capacity) {
      let victim: Lease<Role> | undefined;
      let rank = this.order.indexOf(role) + (this.latest ? 1 : 0);

      for (const lease of this.#leased) {
        const priority = this.order.indexOf(lease.role);

        if (priority >= rank) continue;
        rank = priority;
        victim = lease;
      }

      if (!victim) return undefined;
      victim.evict();

      if (this.#leased.size >= this.capacity) return undefined;
    }

    const lease: Lease<Role> = {
      role,
      evict,
      release: () => this.#leased.delete(lease),
    };

    this.#leased.add(lease);

    return lease;
  }
}

export type PlaybackRole = "prime" | "probe" | "standby" | "comparison" | "primary";

export type ScrubRole = "warm" | "prefetch" | "scrub";

export const playbackBudget = new WorkerBudget<PlaybackRole>(
  2,
  ["prime", "probe", "standby", "comparison", "primary"],
  false,
  "prime",
);

export const scrubBudget = new WorkerBudget<ScrubRole>(1, ["warm", "prefetch", "scrub"], true);
