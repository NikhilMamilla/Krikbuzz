import { describe, expect, it } from 'vitest';
import { hashOf, readRoute, TABS } from './route';

describe('the screen in the address', () => {
  it('reads back every address it writes', () => {
    for (const tab of TABS) for (const login of [false, true]) expect(readRoute(hashOf({ tab, login }))).toEqual({ tab, login });
  });

  it('opens Live for an empty or unknown address', () => {
    for (const hash of ['', '#', '#main', '#nope/login', '#__proto__']) expect(readRoute(hash)).toEqual({ tab: 'Live', login: false });
  });
});
