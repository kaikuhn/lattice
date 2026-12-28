/**
 * The files' search section, below the apps. It asks the same search provider
 * GNOME's overview asks (Nautilus), unless it is off in GNOME's search settings.
 */

import Gio from 'gi://Gio';
import * as RemoteSearch from 'resource:///org/gnome/shell/ui/remoteSearch.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import { RESULT_ICON_SIZE, type SearchResult, type SearchSection } from './section.js';

const PROVIDER = 'org.gnome.Nautilus.desktop';
const MAX_RESULTS = 5;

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
        }));
    }
}
