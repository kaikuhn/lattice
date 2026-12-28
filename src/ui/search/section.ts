/**
 * The interface of the menu page's search sections. A section turns the search
 * text into results; the menu page shows them as rows, in a section of their
 * own. To add one, implement `SearchSection` and list it in `Menu.enable()`.
 */

import type Gio from 'gi://Gio';
import type St from 'gi://St';

export const RESULT_ICON_SIZE = 32;

/** One result, shown as a row: icon, name and a line below it. */
export interface SearchResult {
    icon: St.Widget | null;
    name: string;
    description?: string;
    /** Runs on a click or Enter. Returns a new search text, or nothing to close the menu page. */
    activate(): string | void;
    /** A button at the right end of the row; a click runs it and closes the menu page. */
    secondary?: { icon_name: string; accessible_name: string; activate(): void };
}

export interface SearchSection {
    heading: string; // Shown above the results
    above: boolean; // Shown above the app grid, rather than below it
    /** The results for the search `text`, which is never empty. A newer search cancels `cancellable`. */
    search(text: string, cancellable: Gio.Cancellable): SearchResult[] | Promise<SearchResult[]>;
    /** Frees what the section holds, when the extension is disabled. */
    destroy?(): void;
}
