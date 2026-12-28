import { useEffect, useRef, useState } from 'react';
import { actOf, askAct, faceOf, hasPassed, look, nothingSeen, readOverview, readPhrase, rowShown } from './assetWallet.ts';
import type { Act, ActName, Seen, Value } from './assetWallet.ts';

/** The press that is under way. `answered` once the server said what it made of it, `lost` when no answer came. */
type Pending = { name: ActName; act: Act; answered: boolean; lost: boolean };
type Problem = { act: ActName; code: string; at: number; done?: Act['done'] };

/**
 * The state of the asset wallet's page. It is read from the server again and
 * again, and only a read says what became of a press: an answer can be lost,
 * and another window can press too. One press at a time.
 */
export function useAssetWallet({ id, network }: { id: string; network: string }, every = 2000) {
  const [seen, setSeen] = useState<Seen>(() => nothingSeen(network));
  const [pending, setPending] = useState<Pending | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const live = useRef({ seen, pending, problem, ended: 0, stopped: false, wake: () => {} }).current;

  function set(next: Partial<Pick<typeof live, 'seen' | 'pending' | 'problem'>>) {
    Object.assign(live, next);
    if (next.seen) setSeen(next.seen);
    if ('pending' in next) setPending(next.pending ?? null);
    if ('problem' in next) setProblem(next.problem ?? null);
  }

  /** What a read that began after the last answer says of the press before it. */
  function settle(now: Seen) {
    const { pending: press, problem: before } = live;
    if (!press) {
      // Long enough to be read, also when its cause has passed before the next read.
      if (before && (before.done?.(now) || (Date.now() - before.at > every * 5 && hasPassed(before, now)))) set({ problem: null });
      return;
    }
    const done = press.act.done(now);
    if (done || press.answered) set({ pending: null });
    else if (press.lost && done === false)
      set({ pending: null, problem: { act: press.name, code: 'LOST', at: Date.now(), done: press.act.done } });
  }

  useEffect(() => {
    live.stopped = false;
    void (async () => {
      while (!live.stopped) {
        const { ended } = live;
        const now = await look(live.seen, id);
        // Read before the last press was answered, it may be older than that answer.
        if (live.stopped || ended !== live.ended) continue;
        set({ seen: now });
        if (now.online) settle(now);
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, every);
          live.wake = () => { clearTimeout(timer); resolve(); };
        });
      }
    })();
    return () => { live.stopped = true; live.wake(); };
  }, [id, every]);

  /** True once the server said yes. A lost answer is not one, whatever a read says later. */
  async function run(name: ActName, value?: Value): Promise<boolean> {
    const { pending: busy } = live;
    if (busy) return false;
    const press: Pending = { name, act: actOf(name, live.seen, value), answered: false, lost: false };
    set({ pending: press, problem: null });
    const answer = await askAct(press.act);
    if (live.stopped || live.pending !== press) return false;
    live.ended++;
    const refused = 'code' in answer ? answer.code : undefined;
    const lost = refused === null;
    set({ pending: { ...press, answered: !lost, lost }, problem: refused ? { act: name, code: refused, at: Date.now() } : null });
    live.wake();
    return 'result' in answer;
  }

  /** What was wrong with the last press is of no interest any more. */
  const forget = () => set({ problem: null });

  return { face: faceOf(seen), online: seen.online, unreadable: seen.unreadable, other: seen.other, pending, problem, run, forget, phrase: readPhrase };
}

/** Whether Settings has the row for this network. Without an answer there is none yet, and it is asked again. */
export function useAssetWalletRow(network: string | null, again = 5000): boolean {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!network) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const read = async () => {
      const answer = await readOverview();
      if (stopped) return;
      if ('result' in answer) setShown(rowShown(answer.result, network) ? network : null);
      else if (answer.code === null || answer.code === 'REGISTRY_UNREADABLE') timer = setTimeout(read, again);
    };
    void read();
    return () => { stopped = true; clearTimeout(timer); };
  }, [network, again]);
  return !!network && shown === network;
}
