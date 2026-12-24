import { describe, expect, it } from 'vitest';
import { find } from '../src/core/names.ts';

const members = [
  { id: 'm1', name: 'John Doe' },
  { id: 'm2', name: 'Aisha Khan' },
];
const findMember = (query: string, items = members) => find('member', items, query, (m) => m.name);

describe('find', () => {
  it('matches a name whatever its case, spacing or punctuation', () => {
    const lists = [{ id: '1', name: 'To-Do' }];
    for (const query of ['To-Do', 'to do', 'TODO', ' to-do ']) {
      expect(find('list', lists, query, (l) => l.name).id).toBe('1');
    }
  });

  it('matches an ID', () => {
    expect(findMember('m2').name).toBe('Aisha Khan');
  });

  it('matches names in any script', () => {
    const lists = [
      { id: '1', name: 'کرنا ہے' },
      { id: '2', name: 'مکمل' },
    ];
    expect(find('list', lists, 'مکمل', (l) => l.name).id).toBe('2');
  });

  it('matches names that are only symbols, and does not mix them up', () => {
    const lists = [
      { id: '1', name: '🚀' },
      { id: '2', name: '✅' },
    ];
    expect(find('list', lists, '✅', (l) => l.name).id).toBe('2');
    expect(() => find('list', lists, '🔥', (l) => l.name)).toThrow('No list called "🔥"');
  });

  it('prefers the closest spelling when punctuation is the only difference', () => {
    const lists = [
      { id: '1', name: 'To-Do' },
      { id: '2', name: 'To Do' },
    ];
    expect(find('list', lists, 'to do', (l) => l.name).id).toBe('2');
  });

  it('lists the options instead of guessing at a partial name', () => {
    expect(() => findMember('John')).toThrow(
      'No member called "John". Available: "John Doe", "Aisha Khan".',
    );
  });

  it('asks for an ID when names are duplicated', () => {
    const twins = [...members, { id: 'm3', name: 'john doe' }];
    expect(() => findMember('John Doe', twins)).toThrow(
      '2 members are called "John Doe". Use an ID instead: m1, m3.',
    );
  });

  it('says so when there is nothing to choose from', () => {
    expect(() => findMember('John', [])).toThrow('There are no members yet.');
  });

  it('shortens long lists of options', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `${i}`, name: `Task ${i}` }));
    expect(() => findMember('nope', many)).toThrow('"Task 29", and 10 more.');
  });
});
