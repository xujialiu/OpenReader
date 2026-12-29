/** A Files handoff and Import file can meet while the first Drawer is visible.
 * Keep each response with its own archive until native dismissal finishes. */
interface Choice {
  id: number;
  paths: readonly string[];
  finish(paths: string[]): void;
}

const choices: Choice[] = [];
let next = 0;
const listeners = new Set<() => void>();
function changed() { for (const listen of listeners) listen(); }

export function chooseManuscripts(paths: readonly string[]): Promise<string[]> {
  return new Promise(resolve => {
    const choice: Choice = { id: ++next, paths, finish(selection) {
      if (choice !== choices[0]) return;
      choices.shift();
      changed();
      resolve(selection);
    } };
    choices.push(choice);
    changed();
  });
}

export function subscribeToChoices(listen: () => void) {
  listeners.add(listen);
  return () => { listeners.delete(listen); };
}

export function currentChoice(): Choice | undefined {
  return choices[0];
}
