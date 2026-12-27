/** Holds a value that is computed on first access and then reused. */
/** Lazily computed value, used to cache window properties that never change. */

export class OnceCell<T> {
    value: T | undefined;

    constructor() {}

    /** Returns the cached value, computing it with `callback` on first use. */
    get_or_init(callback: () => T): T {
        if (this.value === undefined) {
            this.value = callback();
        }

        return this.value;
    }
}
