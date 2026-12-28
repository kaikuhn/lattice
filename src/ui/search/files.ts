/**
 * The files' search section, below the apps. It asks GNOME's search index
 * (LocalSearch) for file names in the home folder, a few at a time. Nautilus'
 * search provider has no such limit and took seconds for short search texts.
 * Which folders are indexed is set in GNOME's search settings; folders holding
 * a `.git` are left out by the index.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as log from '../../utils/log.js';
import { RESULT_ICON_SIZE, type SearchResult, type SearchSection } from './section.js';

const INDEX = 'org.freedesktop.Tracker3.Miner.Files'; // The name Nautilus connects to
const MAX_RESULTS = 5;
// The full-text index of a file object holds only its name, so this matches names,
// also by the start of a word. A file's type would cost a join over all matches,
// so the icons come from the file system instead.
const QUERY = `SELECT ?url WHERE {
    GRAPH tracker:FileSystem {
        ?file a nfo:FileDataObject ; nie:url ?url .
        ?file fts:match ~match .
        BIND(fts:rank(?file) AS ?rank)
    }
    FILTER(STRSTARTS(?url, ~home))
} ORDER BY DESC(?rank) LIMIT ${MAX_RESULTS}`;

/** Runs a GIO-style asynchronous call as a promise. */
function promise<T>(start: (callback: (source: any, result: Gio.AsyncResult) => void) => void, finish: (source: any, result: Gio.AsyncResult) => T): Promise<T> {
    return new Promise((resolve, reject) => start((source, result) => {
        try {
            resolve(finish(source, result));
        } catch (e) {
            reject(e);
        }
    }));
}

/**
 * Opens the file manager with the file or folder at `uri` selected, through the
 * freedesktop FileManager1 interface, which Nautilus and other file managers offer.
 */
function show_in_file_manager(uri: string) {
    Gio.DBus.session.call(
        'org.freedesktop.FileManager1',
        '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1',
        'ShowItems',
        new GLib.Variant('(ass)', [[uri], '']),
        null,
        Gio.DBusCallFlags.NONE,
        -1,
        null,
        (connection, result) => {
            try {
                connection!.call_finish(result);
            } catch (e) {
                log.warn(`showing ${uri} in the file manager failed: ${e}`);
            }
        },
    );
}

/** Opens the file at `uri` with its default app. */
function open(uri: string) {
    Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null, (_source, result) => {
        try {
            Gio.AppInfo.launch_default_for_uri_finish(result);
        } catch (e) {
            log.warn(`opening ${uri} failed: ${e}`);
        }
    });
}

export class FilesSection implements SearchSection {
    heading = _('Files');
    above = false;
    private connection: any = null;
    private statement: Promise<any> | null = null; // Prepared on the first search; null inside if there is no index

    async search(text: string, cancellable: Gio.Cancellable): Promise<SearchResult[]> {
        const statement = await (this.statement ??= this.prepare());
        if (!statement || cancellable.is_cancelled()) return [];
        statement.bind_string('match', text);
        // Percent-encoded, as the index stores URIs: a space or umlaut in the path would never match.
        statement.bind_string('home', `${GLib.filename_to_uri(GLib.get_home_dir(), null)}/`);

        const uris: string[] = [];
        try {
            const cursor = await promise((cb) => statement.execute_async(cancellable, cb), (_s, r) => statement.execute_finish(r));
            while (await promise((cb) => cursor.next_async(cancellable, cb), (_s, r) => cursor.next_finish(r))) {
                uris.push(cursor.get_string(0)[0]);
            }
            cursor.close();
        } catch (e) {
            // A search text that is no valid full-text query, e.g. a lone quote, finds nothing.
            if (!cancellable.is_cancelled()) log.debug(`file search for "${text}" failed: ${e}`);
            return [];
        }

        const results = await Promise.all(uris.map((uri) => this.result(uri, cancellable)));
        return results.filter((result): result is SearchResult => result !== null);
    }

    destroy() {
        this.connection?.close();
        this.connection = null;
        this.statement = null;
    }

    /** Connects to the index. Without TinySPARQL or LocalSearch there are no file results. */
    private async prepare(): Promise<any> {
        try {
            const { default: Tsparql } = await import('gi://Tsparql?version=3.0');
            this.connection = await promise(
                (cb) => Tsparql.SparqlConnection.bus_new_async(INDEX, null, null, null, cb),
                (_s, r) => Tsparql.SparqlConnection.bus_new_finish(r),
            );
            return this.connection.query_statement(QUERY, null);
        } catch (e) {
            log.warn(`file search is unavailable: ${e}`);
            return null;
        }
    }

    /** The row for `uri`, with the file's own icon; null if the file is gone since it was indexed. */
    private async result(uri: string, cancellable: Gio.Cancellable): Promise<SearchResult | null> {
        const file = Gio.File.new_for_uri(uri);
        let info: Gio.FileInfo;
        try {
            info = await promise(
                (cb) => file.query_info_async('standard::icon,standard::display-name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, cb),
                (_s, r) => file.query_info_finish(r),
            );
        } catch {
            return null;
        }
        const parent = file.get_parent()?.get_path();
        return {
            icon: new St.Icon({ gicon: info.get_icon(), icon_size: RESULT_ICON_SIZE }),
            name: info.get_display_name(),
            description: parent?.replace(GLib.get_home_dir(), '~'),
            activate: () => open(uri),
            secondary: {
                icon_name: 'folder-open-symbolic',
                accessible_name: _('Show in the file manager'),
                activate: () => show_in_file_manager(uri),
            },
        };
    }
}
