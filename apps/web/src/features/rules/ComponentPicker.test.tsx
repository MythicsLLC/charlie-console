/* Choosing what a rule is written for, three lists deep. What matters is
 * that each list narrows the next, that every step leaves a reach that means
 * something, and that the three cover all four levels a rule can reach. */

import { render, screen } from '@testing-library/react';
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

/** Two modules, each with its own business object, as the catalog nests.
 *  Components are numbered from 1 each time, so a test can name one. */
function catalog(): ComponentPath[] {
  next = 1;
  const worker: BusinessObject = { id: 900, name: 'Worker', components: [] };
  const core: Module = { id: 910, name: 'Core HR', businessObjects: [worker] };
  const requisition: BusinessObject = { id: 920, name: 'JobRequisition', components: [] };
  const orc: Module = { id: 930, name: 'ORC', businessObjects: [requisition] };
  const under = (module: Module, businessObject: BusinessObject, names: string[]): ComponentPath[] =>
    names.map((name) => {
      const made = component(name, name === 'Worker');
      businessObject.components.push(made);
      return { module, businessObject, component: made };
    });
  return [
    ...under(core, worker, ['Worker', 'Assignment', 'WorkRelationship']),
    ...under(orc, requisition, ['JobRequisition', 'HiringTeam']),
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
    moduleId: null,
  }));
  return (
    <ComponentPicker
      entries={entries}
      value={value}
      onChange={(reach) => {
        setValue(reach);
        onChange(reach);
      }}
    />
  );
}

const modules = () => screen.getByLabelText('Module');
const businessObjects = () => screen.getByLabelText('Business object');
const components = () => screen.getByLabelText('Component');
const options = (select: HTMLElement) => Array.from(select.querySelectorAll('option')).map((o) => o.textContent);

describe('the component picker', () => {
  it('shows where the chosen component sits, one list per level', () => {
    render(<Harness />);
    expect(modules()).toHaveValue('910');
    expect(businessObjects()).toHaveValue('900');
    expect(components()).toHaveValue('1');
  });

  it('narrows each list to what the one before it chose', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    // Only Core HR's business objects, and only Worker's components.
    expect(options(businessObjects())).toEqual(['All business objects of Core HR', 'Worker']);
    expect(options(components())).toEqual([
      'All components of Worker',
      'Worker (mandatory)',
      'Assignment',
      'WorkRelationship',
    ]);

    await user.selectOptions(modules(), '930');
    expect(options(businessObjects())).toEqual(['All business objects of ORC', 'JobRequisition']);
    // The module itself is chosen, so there is no one business object whose
    // components the list below could show.
    expect(components()).toBeDisabled();
    await user.selectOptions(businessObjects(), '920');
    expect(options(components())).toEqual(['All components of JobRequisition', 'JobRequisition', 'HiringTeam']);
  });

  it('leaves a reach that means something at every step', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);

    // Picking a module means the module, not a half-made choice and not one
    // of the business objects under it.
    await user.selectOptions(modules(), '930');
    expect(chosen).toHaveBeenLastCalledWith({
      scope: 'module',
      componentId: null,
      businessObjectId: null,
      moduleId: 930,
    });

    await user.selectOptions(businessObjects(), '920');
    await user.selectOptions(components(), '5');
    expect(chosen).toHaveBeenLastCalledWith({
      scope: 'component',
      componentId: 5,
      businessObjectId: null,
      moduleId: null,
    });
  });

  it('covers a whole business object from the component list', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);
    await user.selectOptions(components(), 'All components of Worker');

    expect(chosen).toHaveBeenLastCalledWith({
      scope: 'business_object',
      componentId: null,
      businessObjectId: 900,
      moduleId: null,
    });
    // The two lists above it still say where that business object is.
    expect(modules()).toHaveValue('910');
    expect(businessObjects()).toHaveValue('900');
  });

  it('covers everything from the module list, and says so', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);
    await user.selectOptions(modules(), 'Any module — every component');

    expect(chosen).toHaveBeenLastCalledWith({
      scope: 'global',
      componentId: null,
      businessObjectId: null,
      moduleId: null,
    });
    // Nothing left to narrow, and the lists say as much rather than offering
    // a choice that would mean nothing.
    expect(businessObjects()).toBeDisabled();
    expect(components()).toBeDisabled();
    expect(options(businessObjects())).toEqual(['All of them']);
  });

  it('covers a whole module from the business object list', async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={chosen} />);
    // A rule for everything Core HR loads, across its business objects:
    // between one business object and the whole catalog, which is where most
    // of what an implementation checks actually sits.
    await user.selectOptions(businessObjects(), 'All business objects of Core HR');

    expect(chosen).toHaveBeenLastCalledWith({
      scope: 'module',
      componentId: null,
      businessObjectId: null,
      moduleId: 910,
    });
    // The module stays where it was, and there is no one business object
    // left to narrow to a component.
    expect(modules()).toHaveValue('910');
    expect(components()).toBeDisabled();
  });

  it('is read-only once the rule exists', () => {
    const entries = catalog();
    render(
      <ComponentPicker
        entries={entries}
        value={{
          scope: 'component',
          componentId: first(entries, 1).component.id,
          businessObjectId: null,
          moduleId: null,
        }}
        readOnly
        onChange={vi.fn()}
      />,
    );
    // A rule's SQL was verified against one reach, so there is nothing to
    // choose: what it was written for is shown and that is all.
    expect(screen.queryByLabelText('Module')).not.toBeInTheDocument();
    expect(screen.getByText('Assignment')).toBeInTheDocument();
    expect(screen.getByText(/This rule is for/)).toBeInTheDocument();
  });
});
