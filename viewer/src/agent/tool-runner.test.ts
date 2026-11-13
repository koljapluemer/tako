import { describe, expect, it } from 'vitest';
import spec from './agent-spec.json';
import { prepareArgs } from './tool-runner';

describe('prepareArgs', () => {
  it('fills schema defaults', () => {
    expect(prepareArgs('context_around', { target: '#1' })).toEqual({ target: '#1', radius: 3, limit: 40 });
    expect(prepareArgs('run_ifcopenshell', { code: 'x', summary: 's' })).toMatchObject({ commit: true });
  });

  it('keeps given values, including falsy ones', () => {
    expect(prepareArgs('run_ifcopenshell', { code: 'x', summary: 's', commit: false })).toMatchObject({ commit: false });
    expect(prepareArgs('move_elements', { elements: ['#1'], x: 2 })).toEqual({ elements: ['#1'], x: 2, y: 0, z: 0 });
  });

  it('rejects missing required arguments and unknown tools', () => {
    expect(() => prepareArgs('get_element', {})).toThrow('get_element is missing element');
    expect(() => prepareArgs('no_such_tool', {})).toThrow('unknown tool');
  });
});

describe('agent spec', () => {
  it('has unique tool names and object schemas', () => {
    const names = spec.tools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of spec.tools) expect(tool.parameters.type).toBe('object');
  });
});
