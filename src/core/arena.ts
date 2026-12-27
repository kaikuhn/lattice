/**
 * Slot arena for values that are addressed by a stable numeric index.
 * Freed slots are reused by later inserts, so indexes stay small and
 * existing indexes never move.
 */

/** Slot arena: `insert` returns an index that stays valid until `remove`. */
export class Arena<T> {
    private slots: Array<null | T> = [];

    private unused: Array<number> = [];

    truncate(n: number) {
        this.slots.splice(n);
        this.unused = this.unused.filter(i => i < n);
    }

    get(n: number): null | T {
        return this.slots[n];
    }

    /** Stores `v` in a free slot (or appends one) and returns its index. */
    insert(v: T): number {
        let n;
        const slot = this.unused.pop();
        if (slot !== undefined) {
            n = slot;
            this.slots[n] = v;
        } else {
            n = this.slots.length;
            this.slots.push(v);
        }

        return n;
    }

    /** Frees slot `n` for reuse and returns the value that was stored there. */
    remove(n: number): null | T {
        if (this.slots[n] === null) return null;
        const v = this.slots[n];
        this.slots[n] = null;
        this.unused.push(n);
        return v;
    }

    *values(): IterableIterator<T> {
        for (const v of this.slots) {
            if (v !== null) yield v;
        }
    }
}
