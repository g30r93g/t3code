import { describe, expect, it } from "vite-plus/test";

import type { ThreadPullRequestKey, ThreadPullRequestLink } from "@t3tools/contracts";

import {
  composerPullRequestStackFromHost,
  composerPullRequestStackText,
  composerPullRequestStacks,
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "./composerPullRequestMatches.ts";

const keyOf = (entry: ThreadPullRequestKey) =>
  `${entry.host.trim().toLowerCase()}/${entry.repository.trim().toLowerCase()}#${entry.number}`;

const entry = (number: number, updatedAt: string) => ({
  number,
  host: "github.com",
  projectId: "p1",
  repository: "owner/repo",
  updatedAt,
});

describe("filterComposerPullRequestMatches", () => {
  it("ranks the exact number above newer substring matches", () => {
    const result = filterComposerPullRequestMatches({
      keyOf,
      entries: [entry(1234, "2026-01-03"), entry(123, "2026-01-01"), entry(1230, "2026-01-02")],
      projectId: "p1",
      repository: "owner/repo",
      query: "123",
      limit: 10,
    });
    expect(result.map((match) => match.number)).toEqual([123, 1234, 1230]);
  });

  it("orders by update instant when timestamps carry different UTC offsets", () => {
    const result = filterComposerPullRequestMatches({
      keyOf,
      entries: [entry(401, "2026-10-25T02:50:00+02:00"), entry(499, "2026-10-25T02:10:00+01:00")],
      projectId: "p1",
      repository: "owner/repo",
      query: "4",
      limit: 1,
    });
    expect(result.map((match) => match.number)).toEqual([499]);
  });

  it("matches a zero-padded numeric query to its exact pull request ahead of substring matches", () => {
    const result = filterComposerPullRequestMatches({
      keyOf,
      entries: [entry(10042, "2026-01-03"), entry(42, "2026-01-01"), entry(420, "2026-01-04")],
      projectId: "p1",
      repository: "owner/repo",
      query: "0042",
      limit: 10,
    });
    expect(result.map((match) => match.number)).toEqual([42, 10042]);
  });
});

describe("linked pull requests", () => {
  const link = (
    repository: string,
    number: number,
    overrides: Partial<ThreadPullRequestLink> = {},
  ): ThreadPullRequestLink => ({
    host: "github.com",
    repository,
    number,
    url: `https://github.com/${repository}/pull/${number}`,
    source: "agent",
    linkedAt: "2026-01-01T00:00:00.000Z",
    snapshot: {
      state: "open",
      title: `${repository} ${number}`,
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: "2026-01-02T00:00:00.000Z",
      syncedAt: "2026-01-02T00:00:00.000Z",
    },
    stack: null,
    ...overrides,
  });

  it("offers a linked pull request from another repository above the project's own", () => {
    const result = filterComposerPullRequestMatches({
      keyOf,
      entries: [entry(4, "2026-01-03"), { ...entry(4, "2026-01-04"), repository: "owner/other" }],
      linked: composerPullRequestsFromLinks([link("owner/repo-b", 4)], "p1"),
      projectId: "p1",
      repository: "owner/repo",
      query: "4",
      limit: 10,
    });
    expect(result.map((match) => `${match.repository}#${match.number}`)).toEqual([
      "owner/repo-b#4",
      "owner/repo#4",
    ]);
  });

  it("matches linked pull requests for zero-padded numeric queries", () => {
    const result = filterComposerPullRequestMatches({
      keyOf,
      entries: [entry(42, "2026-01-03")],
      linked: composerPullRequestsFromLinks([link("owner/repo-b", 42)], "p1"),
      projectId: "p1",
      repository: "owner/repo",
      query: "0042",
      limit: 10,
    });
    expect(result.map((match) => `${match.repository}#${match.number}`)).toEqual([
      "owner/repo-b#42",
      "owner/repo#42",
    ]);
  });

  it("keeps linked reviews with the same repository and number on different hosts", () => {
    const github = link("wireshark/wireshark", 1);
    const gitlab = link("wireshark/wireshark", 1, {
      host: "gitlab.com",
      url: "https://gitlab.com/wireshark/wireshark/-/merge_requests/1",
    });
    const result = filterComposerPullRequestMatches({
      keyOf,
      entries: [],
      linked: composerPullRequestsFromLinks([github, gitlab], "p1"),
      projectId: "p1",
      repository: "wireshark/wireshark",
      query: "1",
      limit: 10,
    });
    expect(result.map((match) => match.url)).toEqual([github.url, gitlab.url]);
  });

  it("keeps one row for a linked pull request the project listing already has", () => {
    const result = filterComposerPullRequestMatches({
      keyOf,
      entries: [entry(4, "2026-01-03")],
      linked: composerPullRequestsFromLinks([link("Owner/Repo", 4)], "p1"),
      projectId: "p1",
      repository: "owner/repo",
      query: "",
      limit: 10,
    });
    expect(result).toEqual([entry(4, "2026-01-03")]);
  });

  it("puts linked pull requests ahead of a text search, before and after it returns", () => {
    const linked = composerPullRequestsFromLinks(
      [
        link("owner/repo", 7, {
          snapshot: { ...link("owner/repo", 7).snapshot!, title: "Fix login" },
        }),
        link("owner/repo", 8),
        link("owner/repo", 8, {
          host: "gitlab.com",
          url: "https://gitlab.com/owner/repo/-/merge_requests/8",
          snapshot: { ...link("owner/repo", 8).snapshot!, title: "Fix CI" },
        }),
      ],
      "p1",
    );
    const searching = withLinkedComposerPullRequestsFirst({
      keyOf,
      matches: [],
      linked,
      query: "fix",
      limit: 10,
    });
    expect(searching.map((match) => match.number)).toEqual([7, 8]);
    const searched = withLinkedComposerPullRequestsFirst({
      keyOf,
      matches: [entry(9, "2026-01-05"), entry(8, "2026-01-03")],
      linked,
      query: "fix",
      limit: 10,
    });
    expect(searched).toEqual([
      linked[0],
      entry(8, "2026-01-03"),
      linked[2],
      entry(9, "2026-01-05"),
    ]);
  });

  it("matches linked pull requests across NFC and NFD Unicode forms", () => {
    const linked = composerPullRequestsFromLinks(
      [
        link("owner/repo", 7, {
          snapshot: { ...link("owner/repo", 7).snapshot!, title: "Fix caf\u00e9" },
        }),
      ],
      "p1",
    );
    expect(
      withLinkedComposerPullRequestsFirst({
        keyOf,
        matches: [],
        linked,
        query: "cafe\u0301",
        limit: 10,
      }).map((match) => match.number),
    ).toEqual([7]);
  });

  it("offers a linked Greek-titled pull request when the query uses medial sigma", () => {
    const review = link("owner/other", 7);
    const linked = composerPullRequestsFromLinks(
      [{ ...review, snapshot: { ...review.snapshot!, title: "Έλεγχος σύνδεσης" } }],
      "p1",
    );

    expect(
      withLinkedComposerPullRequestsFirst({
        keyOf,
        matches: [],
        linked,
        query: "έλεγχοσ",
        limit: 10,
      }).map((match) => match.title),
    ).toEqual(["Έλεγχος σύνδεσης"]);
  });
});

describe("composerPullRequestStacks", () => {
  const layer = (
    number: number,
    stackNumber: number,
    position: number,
    repository = "owner/repo",
  ) => ({
    ...entry(number, "2026-01-01"),
    repository,
    stack: { number: stackNumber, position, size: 3, base: "main" },
  });
  const entries = [
    layer(4812, 12, 3),
    layer(4810, 12, 1),
    layer(4811, 12, 2),
    layer(4900, 13, 1, "other/repo"),
    entry(4700, "2026-01-01"),
  ];

  it("offers the stack of a matched layer, topped by its highest layer", () => {
    const [result, ...rest] = composerPullRequestStacks({
      matches: [entry(4811, "2026-01-01"), entry(4700, "2026-01-01")],
      entries,
      projectId: "p1",
      repository: "owner/repo",
      query: "auth",
    });
    expect(rest).toEqual([]);
    expect(result?.top.number).toBe(4812);
    expect(result?.stack).toEqual({
      number: 12,
      size: 3,
      base: "main",
      layers: [4810, 4811, 4812],
    });
  });

  it("offers a stack named by number and ignores other repositories", () => {
    const named = composerPullRequestStacks({
      matches: [],
      entries,
      projectId: "p1",
      repository: "owner/repo",
      query: "12",
    });
    expect(named.map((result) => result.stack.number)).toEqual([12]);
    expect(
      composerPullRequestStacks({
        matches: [],
        entries,
        projectId: "p1",
        repository: "owner/repo",
        query: "13",
      }),
    ).toEqual([]);
  });
});

describe("composerPullRequestStackText", () => {
  it("names the stack, its base and its layers bottom to top", () => {
    expect(
      composerPullRequestStackText({
        number: 12,
        size: 3,
        base: "main",
        layers: [4810, 4811, 4812],
      }),
    ).toBe(
      "The user means the whole native stack 12: 3 layers into `main`, bottom to top #4810, #4811, #4812. The one above is its top layer.",
    );
  });

  it("says when only some layers were listed", () => {
    expect(
      composerPullRequestStackText({ number: 12, size: 6, base: "main", layers: [4810, 4812] }),
    ).toBe(
      "The user means the whole native stack 12: 6 layers into `main`. Only #4810, #4812 were listed here, so read the full stack from the host before acting on it.",
    );
  });
});

describe("composerPullRequestStackFromHost", () => {
  it("counts every layer the host listed, bottom to top", () => {
    const { stack } = composerPullRequestStackFromHost(
      { number: 12, base: "main", layers: [{ number: 4810 }, { number: 4811 }, { number: 4812 }] },
      { number: 4812 },
    );
    expect(stack).toEqual({ number: 12, size: 3, base: "main", layers: [4810, 4811, 4812] });
  });
});
