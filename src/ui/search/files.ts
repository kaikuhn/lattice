/**
 * The files' search section, below the apps. It asks the same search provider
 * GNOME's overview asks (Nautilus), unless it is off in GNOME's search settings.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as RemoteSearch from 'resource:///org/gnome/shell/ui/remoteSearch.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as log from '../../utils/log.js';
import { RESULT_ICON_SIZE, type SearchResult, type SearchSection } from './section.js';

const PROVIDER = 'org.gnome.Nautilus.desktop';
const MAX_RESULTS = 5;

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

export class FilesSection implements SearchSection {
    heading = _('Files');
    above = false;
    private provider: any = RemoteSearch.loadRemoteSearchProviders(new Gio.Settings({ schema_id: 'org.gnome.desktop.search-providers' }))
        .find((provider: any) => provider.appInfo.get_id() === PROVIDER) ?? null;

    async search(text: string, cancellable: Gio.Cancellable): Promise<SearchResult[]> {
        if (!this.provider) return [];
        const terms = text.split(/\s+/);
        const ids = await this.provider.getInitialResultSet(terms, cancellable);
        if (ids.length === 0) return [];
        const metas = await this.provider.getResultMetas(this.provider.filterResults(ids, MAX_RESULTS), cancellable);
        return metas.map((meta: any) => ({
            icon: meta.createIcon(RESULT_ICON_SIZE),
            name: meta.name,
            description: meta.description,
            activate: () => this.provider.activateResult(meta.id, terms),
            // Nautilus uses a result's URI as its id.
            secondary: {
                icon_name: 'folder-open-symbolic',
                accessible_name: _('Show in the file manager'),
                activate: () => show_in_file_manager(meta.id),
            },
        }));
    }
}
