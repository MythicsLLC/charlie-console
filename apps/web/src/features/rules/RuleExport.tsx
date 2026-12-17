/* Which file the rules leave as.
 *
 * There are two, and they are for two different readers. The spreadsheet is
 * for a person: one row a rule, the catalog's own names in the first
 * columns, and empty columns at the end for whoever is working through four
 * hundred checks recording what has been tried. The bundle is for another
 * console: exact, and read back in by the importer at the other end.
 *
 * They used to be two buttons side by side - "Export 49 rules" and "Excel" -
 * which is two words to tell apart at the moment of pressing one, with the
 * difference that matters (who reads it) written nowhere. So there is one
 * Export, and it asks, with a sentence against each answer.
 *
 * The third road is here too rather than in the bar: the same bundle on the
 * clipboard, for a managed browser that refuses downloads outright and
 * would otherwise leave the rules stuck in a console with an Export button.
 */

import { Button, Modal } from '@charlie/ui';

import { rulesExportName, rulesExportUrl, rulesSheetName, rulesSheetUrl, type Rule } from '../../api/core';
import { download } from '../../lib/download';
import { plural } from '../../lib/format';
import { Choice } from './Choice';

/** Rules that can go into a bundle. A built-in has no written SQL - its
 *  checks are generated for each component from that component's own shape -
 *  so there is nothing of it to carry, and the server refuses the whole file
 *  rather than quietly dropping it. They are left out here instead, where it
 *  can be said. */
const bundleable = (rules: Rule[]): Rule[] => rules.filter((r) => r.scope !== 'common');

export function RuleExport({
  rules,
  whole,
  onCopy,
  onClose,
}: {
  /** What is being exported: the ticked rules, one rule, or the library. */
  rules: Rule[];
  /** The whole library, which the spreadsheet asks for by asking for no ids
   *  in particular - a tracker is of every rule there is. */
  whole?: boolean;
  /** The bundle on the clipboard instead, for a browser that will not take
   *  the download. */
  onCopy: (ids: number[]) => void;
  onClose: () => void;
}) {
  const ids = rules.map((r) => r.id);
  const carried = bundleable(rules);
  const builtIn = rules.length - carried.length;
  const take = (run: () => void) => {
    run();
    onClose();
  };

  /* Why the bundle cannot be had, where it cannot. Only the whole of a
     pick being built-in stops it: some of it being built-in is a file of
     the rest, and the row says how many are left behind. */
  const noBundle = carried.length
    ? ''
    : rules.length === 1
      ? 'This rule is built in: it is generated for each component, so there is no rule text to carry.'
      : 'Every picked rule is built in: they are generated for each component, so there is no rule text to carry.';

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={whole ? 'Export the library' : `Export ${plural(rules.length, 'rule')}`}
      foot={<Button onClick={onClose}>Cancel</Button>}
    >
      <div className="pick-choices">
        <Choice
          glyph="▦"
          label="Excel (.xlsx)"
          autofocus
          onPick={() =>
            take(() =>
              download(whole ? rulesSheetUrl() : rulesSheetUrl(ids), rulesSheetName(whole ? rules.length : ids.length)),
            )
          }
          note="One row a rule, with columns to record what has been tested. For the person working through them."
        />
        <Choice
          glyph="⭳"
          label="JSON (.json)"
          disabled={noBundle}
          onPick={() => take(() => download(rulesExportUrl(carried.map((r) => r.id)), rulesExportName(carried.length)))}
          note={
            builtIn > 0
              ? `The file another Charlie console imports. ${plural(builtIn, 'built-in rule')} left out — every console has those already.`
              : 'The file another Charlie console imports, rule for rule.'
          }
        />
        <Choice
          glyph="⧉"
          label="Copy the JSON"
          disabled={noBundle}
          onPick={() => take(() => onCopy(carried.map((r) => r.id)))}
          note="The same file on the clipboard, for a browser that will not take a download."
        />
      </div>
    </Modal>
  );
}
