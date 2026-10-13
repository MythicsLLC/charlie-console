/* The component picker: the catalog is hundreds of components deep, so what
 * matters is that it can be searched, that the hierarchy survives, and that
 * the keyboard reaches everything the mouse does. */

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { BusinessObject, Component, ComponentPath, Module } from '../../api/core';
import { ComponentPicker } from './ComponentPicker';
import type { Reach } from './reach';

let next = 1;

function component(name: string, mandatory = false): Component {
  return {
    id: next++,
    name,
    mandatory,
    parentId: null,
    workspaceCount: 0,
    ruleCount: 0,
    attributeCount: 0,
    template: null,
  };
}

/** The first entry of a catalog that is never built empty. */
function first(entries: ComponentPath[], at = 0): ComponentPath {
  const found = entries[at];
  if (!found) throw new Error('the test catalog is empty');
  return found;
}

/** Two business objects under two modules, as the catalog really nests. */
function catalog(): ComponentPath[] {
  const worker = { id: 900, name: 'Worker', components: [] as Component[] };
  const core = { id: 910, name: 'Core HR', businessObjects: [worker] };
  const requisition = { id: 920, name: 'JobRequisition', components: [] as Component[] };
  const orc = { id: 930, name: 'ORC', businessObjects: [requisition] };
  const under = (module: Module, businessObject: BusinessObject, names: string[]): ComponentPath[] =>
    names.map((name) => {
      const made = component(name, name === 'Worker');
      businessObject.components.push(made);
      return { module, businessObject, component: made };
    });
  return [
    ...under(core, worker, ['Worker', 'Assignment', 'WorkRelationship']),
    ...under(orc, requisition, ['JobRequisition', 'HiringTeam', 'Attachment']),
  ];
}

function Harness({ onChange = vi.fn() }: { onChange?: (reach: Reach) => void }) {
  // Built once: the ids have to stay the same across the re-render that
  // choosing causes, as a real catalog's do.
  const [entries] = useState(catalog);
  const [value, setValue] = useState<Reach>(() => ({
    scope: 'component',
    componentId: first(entries).component.id,
    businessObjectId: null,
  }));
  return (
    <>
      <span id="lbl">Component</span>
      <ComponentPicker
        labelledBy="lbl"
        entries={entries}
        value={value}
        onChange={(reach) => {
          setValue(reach);
          onChange(reach);
        }}
      />
    </>
  );
}

const openPicker = async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('combobox'));

describe('the component picker', () => {
  it('shows the module and business object a component sits under', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    // Closed, the field carries the whole path, so what a rule is written
    // against is readable without opening anything.
    expect(screen.getByRole('combobox')).toHaveTextContent('Core HR › Worker › Worker');

    await openPicker(user);
    // Open, the path is a heading over its components instead of a prefix
    // repeated on every line.
    const group = screen.getByRole('group', { name: 'ORC › JobRequisition' });
    expect(
      within(group)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Any component of JobRequisition', 'JobRequisition', 'HiringTeam', 'Attachment']);
  });

  it('narrows to what was typed, across the whole path', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openPicker(user);
    // Six components, two business objects and the global line.
    expect(screen.getAllByRole('option')).toHaveLength(9);

    // A term from the business object and one from the component: both have
    // to appear, which is how a half-remembered name is found.
    await user.type(screen.getByRole('searchbox'), 'requisition hiring');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Any component of JobRequisition',
      'HiringTeam',
    ]);
    expect(screen.queryByRole('group', { name: 'Core HR › Worker' })).not.toBeInTheDocument();

    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'nothing like this');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });

  it('chooses with the mouse and closes', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);
    await openPicker(user);
    await user.click(screen.getByRole('option', { name: /Assignment/ }));

    expect(chosen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveTextContent('Core HR › Worker › Assignment');
  });

  it('chooses with the keyboard alone', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);
    await openPicker(user);
    // The search field has the focus the moment it opens, so typing narrows
    // without reaching for the mouse first.
    await user.keyboard('work');
    // Every component under the Worker business object matches, because the
    // term is looked for anywhere in the path and that is the point: a
    // business object narrows to its own components. The first line is the
    // business object itself, so the third step down is the third component.
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');

    expect(screen.getByRole('combobox')).toHaveTextContent('Core HR › Worker › WorkRelationship');
    expect(chosen).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape without choosing anything', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);
    await openPicker(user);
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(chosen).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox')).toHaveTextContent('Core HR › Worker › Worker');
  });

  it('is read-only once the rule exists', () => {
    const entries = catalog();
    render(
      <>
        <span id="lbl">Component</span>
        <ComponentPicker
          labelledBy="lbl"
          entries={entries}
          value={{
            scope: 'component',
            componentId: first(entries, 1).component.id,
            businessObjectId: null,
          }}
          readOnly
          onChange={vi.fn()}
        />
      </>,
    );
    // A rule's SQL was verified against one reach, so there is nothing to
    // open: what it was written for is shown and that is all.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText('Assignment')).toBeInTheDocument();
  });

  it('covers a whole business object, or anything at all', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);
    await openPicker(user);

    // The business object is a line of its own, above its components: one
    // rule for all of them, without writing it into each.
    await user.click(screen.getByRole('option', { name: 'Any component of JobRequisition' }));
    expect(chosen).toHaveBeenLastCalledWith({
      scope: 'business_object',
      componentId: null,
      businessObjectId: 920,
    });
    expect(screen.getByRole('combobox')).toHaveTextContent('ORC › Any component of JobRequisition');

    await openPicker(user);
    await user.click(screen.getByRole('option', { name: /Any component global/ }));
    expect(chosen).toHaveBeenLastCalledWith({
      scope: 'global',
      componentId: null,
      businessObjectId: null,
    });
    expect(screen.getByRole('combobox')).toHaveTextContent('Any component');
  });

  it('keeps a business object whole when its own name is what matched', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openPicker(user);
    await user.type(screen.getByRole('searchbox'), 'jobrequisition');

    // Searching for the business object is how you reach "all of it", so its
    // components come too rather than being filtered down to the one that
    // happens to share its name.
    const group = screen.getByRole('group', { name: 'ORC › JobRequisition' });
    expect(
      within(group)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Any component of JobRequisition', 'JobRequisition', 'HiringTeam', 'Attachment']);
  });
});
