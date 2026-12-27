/**
 * Error with an optional cause. Note that this shadows the built-in `Error`
 * in modules that import it.
 */
/** A small error type with a chain of causes, used in `Result` values. */

export class Error {
    reason: string;

    cause: Error | null = null;

    constructor(reason: string) {
        this.reason = reason;
    }

    /** Wraps this error in a new one that describes the higher-level failure. */
    context(why: string): Error {
        const error = new Error(why);
        error.cause = this;
        return error;
    }

    /** Iterates from this error down through its causes. */
    *chain(): IterableIterator<Error> {
        let current: Error | null = this;

        while (current != null) {
            yield current;
            current = current.cause;
        }
    }

    /** Formats the error and all its causes, one per line. */
    format(): string {
        const causes = this.chain();

        let buffer: string = causes.next().value.reason;

        for (const error of causes) {
            buffer += `\n    caused by: ` + error.reason;
        }

        return buffer + `\n`;
    }
}
