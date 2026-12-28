/** The calculator's search section: the result of a calculation, above the apps. */

import Gio from 'gi://Gio';
import St from 'gi://St';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import { calculate } from '../../utils/calc.js';
import { RESULT_ICON_SIZE, type SearchResult, type SearchSection } from './section.js';

export class CalculatorSection implements SearchSection {
    heading = _('Calculator');
    above = true;

    search(text: string): SearchResult[] {
        const result = calculate(text);
        if (result === null) return [];
        return [{
            icon: new St.Icon({
                gicon: new Gio.ThemedIcon({ names: ['org.gnome.Calculator', 'accessories-calculator'] }),
                icon_size: RESULT_ICON_SIZE,
            }),
            name: `= ${result}`,
            description: _('Calculate on with the result'),
            // Into the search box, not the clipboard: extensions.gnome.org would have
            // the extension's description announce clipboard use.
            activate: () => result,
        }];
    }
}
