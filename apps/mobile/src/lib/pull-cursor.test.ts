import { commitPullPoint, laterRepullFrom, pullStart, type PullPointWriter } from './pull-cursor';

describe('v0_31_1 pull cursor', () => {
  it('starts at the cursor when nothing was dropped last time', () => {
    expect(pullStart(5000, null)).toBe(5000);
  });

  it('starts at the dropped page when that is earlier than the cursor', () => {
    expect(pullStart(5000, 0)).toBe(0);
    expect(pullStart(5000, 1200)).toBe(1200);
    // Never later than the cursor: that would skip rows nobody has pulled.
    expect(pullStart(5000, 9000)).toBe(5000);
  });

  it('remembers the earliest page that dropped a link', () => {
    let from: number | null = null;
    from = laterRepullFrom(from, 3000);
    from = laterRepullFrom(from, 7000);
    expect(from).toBe(3000);
  });
});

describe('v0_31_16 a finished pull writes its repair point before its cursor', () => {
  /** Records the order the two writes land in, the way a crash between them would see it. */
  function recorder(): { order: string[]; writer: PullPointWriter } {
    const order: string[] = [];
    return {
      order,
      writer: {
        repullFrom: (v) => {
          order.push(`repullFrom=${String(v)}`);
          return Promise.resolve();
        },
        cursor: (v) => {
          order.push(`cursor=${v}`);
          return Promise.resolve();
        },
      },
    };
  }

  it('v0_31_16 the repair point goes first, so a death between them re-pulls instead of losing links', async () => {
    const { order, writer } = recorder();
    await commitPullPoint({ cursor: 9000, repullFrom: 3000 }, writer);
    // The other order would leave a cursor at 9000 with no record that the pages from
    // 3000 dropped a Collection or tag link, and nothing would ever ask for them again.
    expect(order).toEqual(['repullFrom=3000', 'cursor=9000']);
  });

  it('v0_31_16 a run that dropped nothing clears the repair point, still first', async () => {
    const { order, writer } = recorder();
    await commitPullPoint({ cursor: 9000, repullFrom: null }, writer);
    expect(order).toEqual(['repullFrom=null', 'cursor=9000']);
  });
});
