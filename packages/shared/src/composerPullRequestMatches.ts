import type {
  PullRequestContextMetadata,
  PullRequestStackMembership,
  ThreadPullRequestKey,
  ThreadPullRequestLink,
} from "@t3tools/contracts";

import { foldPullRequestCompletionSearch } from "./pullRequestComposerTrigger.ts";
import { visibleThreadPullRequests } from "./threadPullRequests.ts";

export interface ComposerPullRequestMatch extends ThreadPullRequestKey {
  readonly projectId: string;
  readonly updatedAt: string;
}

export function composerPullRequestsFromLinks(
  links: ReadonlyArray<ThreadPullRequestLink>,
  projectId: string,
) {
  return visibleThreadPullRequests(links).flatMap((link) =>
    link.snapshot === null
      ? []
      : [
          {
            projectId,
            host: link.host,
            repository: link.repository,
            number: link.number,
            url: link.url,
            title: link.snapshot.title,
            headBranch: link.snapshot.headBranch,
            baseBranch: link.snapshot.baseBranch,
            state: link.snapshot.state,
            isDraft: link.snapshot.isDraft,
            updatedAt: link.snapshot.updatedAt ?? link.linkedAt,
          },
        ],
  );
}

export function filterComposerPullRequestMatches<
  Entry extends ComposerPullRequestMatch,
  Linked extends ComposerPullRequestMatch = never,
>(input: {
  readonly entries: ReadonlyArray<Entry>;
  readonly linked?: ReadonlyArray<Linked>;
  readonly projectId: string;
  readonly repository: string;
  readonly query: string;
  readonly limit: number;
  readonly keyOf: (entry: Entry | Linked) => string;
}): ReadonlyArray<Entry | Linked> {
  const repository = input.repository.trim().toLowerCase();
  const { keyOf } = input;
  // Compare numerically so a zero-padded query like "0042" still finds #42.
  const queryNumber = /^\d+$/u.test(input.query) ? Number(input.query) : Number.NaN;
  const isExactMatch = (entry: ComposerPullRequestMatch) => entry.number === queryNumber;
  const matchesQuery = (entry: ComposerPullRequestMatch) =>
    isExactMatch(entry) || String(entry.number).includes(input.query);
  const linked = (input.linked ?? []).filter(matchesQuery);
  const linkedKeys = new Set(linked.map(keyOf));
  const matchingEntries = input.entries.filter(
    (entry) =>
      entry.projectId === input.projectId &&
      entry.repository.trim().toLowerCase() === repository &&
      matchesQuery(entry),
  );
  const uniqueEntries = new Map<string, Entry | Linked>();
  for (const entry of [...matchingEntries, ...linked]) {
    if (!uniqueEntries.has(keyOf(entry))) {
      uniqueEntries.set(keyOf(entry), entry);
    }
  }
  const isLinked = (entry: Entry | Linked) => linkedKeys.has(keyOf(entry));
  const updatedAtMs = (entry: ComposerPullRequestMatch) => Date.parse(entry.updatedAt) || 0;
  // Hermes has no ES2023 array methods, so sort a fresh array.
  return [...uniqueEntries.values()]
    .sort(
      (left, right) =>
        Number(isExactMatch(right)) - Number(isExactMatch(left)) ||
        Number(isLinked(right)) - Number(isLinked(left)) ||
        updatedAtMs(right) - updatedAtMs(left),
    )
    .slice(0, input.limit);
}

/** Puts the thread's linked pull requests that match a text query ahead of the searched ones. */
export function withLinkedComposerPullRequestsFirst<
  Entry extends ComposerPullRequestMatch,
  Linked extends ComposerPullRequestMatch & {
    readonly title: string;
    readonly headBranch: string;
  },
>(input: {
  readonly matches: ReadonlyArray<Entry>;
  readonly linked: ReadonlyArray<Linked>;
  readonly query: string;
  readonly limit: number;
  readonly keyOf: (entry: Entry | Linked) => string;
}): ReadonlyArray<Entry | Linked> {
  const { keyOf } = input;
  const matchesByKey = new Map(input.matches.map((entry) => [keyOf(entry), entry]));
  const words = foldPullRequestCompletionSearch(input.query).split(/\s+/u).filter(Boolean);
  const linked = input.linked.flatMap((entry): Array<Entry | Linked> => {
    const match = matchesByKey.get(keyOf(entry));
    if (match !== undefined) return [match];
    const text = foldPullRequestCompletionSearch(
      `#${entry.number} ${entry.title} ${entry.repository} ${entry.headBranch}`,
    );
    return words.every((word) => text.includes(word)) ? [entry] : [];
  });
  const linkedKeys = new Set(linked.map(keyOf));
  return [...linked, ...input.matches.filter((entry) => !linkedKeys.has(keyOf(entry)))].slice(
    0,
    input.limit,
  );
}

export type ComposerPullRequestStack = NonNullable<PullRequestContextMetadata["stack"]>;

/**
 * The native stacks a `#` query reaches: the stacks of the pull requests it matched, and the
 * stack it names by number. Built from the listed entries, so it costs no extra host read.
 */
export function composerPullRequestStacks<
  Entry extends ComposerPullRequestMatch & {
    readonly stack?: PullRequestStackMembership | undefined;
  },
>(input: {
  readonly matches: ReadonlyArray<ComposerPullRequestMatch>;
  readonly entries: ReadonlyArray<Entry>;
  readonly projectId: string;
  readonly repository: string;
  readonly query: string;
}): ReadonlyArray<{ readonly top: Entry; readonly stack: ComposerPullRequestStack }> {
  const repository = input.repository.trim().toLowerCase();
  const members = input.entries.filter(
    (entry) =>
      entry.stack !== undefined &&
      entry.projectId === input.projectId &&
      entry.repository.trim().toLowerCase() === repository,
  );
  const stackOf = new Map(members.map((entry) => [entry.number, entry.stack!.number]));
  const queryNumber = /^\d+$/u.test(input.query) ? Number(input.query) : Number.NaN;
  const named = members.some((entry) => entry.stack!.number === queryNumber) ? [queryNumber] : [];
  const stackNumbers = new Set([
    ...named,
    ...input.matches.flatMap((match) => {
      const number = stackOf.get(match.number);
      return number === undefined ? [] : [number];
    }),
  ]);
  return [...stackNumbers].flatMap((number) => {
    const layersByNumber = new Map(
      members
        .filter((entry) => entry.stack!.number === number)
        .map((entry) => [entry.number, entry]),
    );
    const layers = [...layersByNumber.values()].sort(
      (left, right) => left.stack!.position - right.stack!.position,
    );
    const top = layers.at(-1);
    if (top === undefined) return [];
    return [
      {
        top,
        stack: {
          number,
          size: Math.max(top.stack!.size, layers.length),
          base: top.stack!.base,
          layers: layers.slice(-100).map((entry) => entry.number),
        },
      },
    ];
  });
}

/** The agent-facing line that widens a pull request reference to its whole stack. */
export function composerPullRequestStackText(stack: ComposerPullRequestStack): string {
  const layers = stack.layers.map((number) => `#${number}`).join(", ");
  const start = `The user means the whole native stack ${stack.number}: ${stack.size} layers into \`${stack.base}\``;
  return stack.layers.length >= stack.size
    ? `${start}, bottom to top ${layers}. The one above is its top layer.`
    : `${start}. Only ${layers} were listed here, so read the full stack from the host before acting on it.`;
}

/** A stack the host read by number, which lists every layer, as a composer stack topped by `top`. */
export function composerPullRequestStackFromHost<Top>(
  stack: {
    readonly number: number;
    readonly base: string;
    readonly layers: ReadonlyArray<{ readonly number: number }>;
  },
  top: Top,
): { readonly top: Top; readonly stack: ComposerPullRequestStack } {
  return {
    top,
    stack: {
      number: stack.number,
      size: stack.layers.length,
      base: stack.base,
      layers: stack.layers.slice(-100).map((layer) => layer.number),
    },
  };
}
