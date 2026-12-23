import type { ActivityRun } from '@app/contracts';
import { describe, expect, it } from 'vitest';
import { problemOf } from './activity-problem';

const run = (id: string, routineId: string, status: string) => ({ id, routineId, status }) as ActivityRun;

describe('the problem at the top of Activity', () => {
  it('is none when nothing failed', () => {
    expect(problemOf([run('1', 'a', 'complete'), run('2', 'b', 'skipped')])).toBeNull();
  });

  it('says that a routine worked since', () => {
    const failed = run('2', 'a', 'failed');
    expect(problemOf([run('1', 'a', 'quiet'), failed])).toEqual({ run: failed, worked: true });
    expect(problemOf([run('1', 'b', 'complete'), run('0', 'a', 'stopped'), failed])).toEqual({
      run: failed,
      worked: false,
    });
  });

  it('puts one that still fails before a newer one that worked since', () => {
    const still = run('3', 'b', 'failed');
    expect(problemOf([run('1', 'a', 'complete'), run('2', 'a', 'failed'), still])).toEqual({
      run: still,
      worked: false,
    });
  });
});
