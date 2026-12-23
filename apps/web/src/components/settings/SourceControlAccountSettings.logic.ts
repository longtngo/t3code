import type {
  RepositoryIdentity,
  SourceControlProviderAuth,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import {
  type HostCredentialSettings,
  hostAccountsFor,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";

export type DiscoveredAccount = NonNullable<SourceControlProviderAuth["accounts"]>[number];

export interface HostAccountGroup {
  readonly host: string;
  /** The CLI's active login: used with no pin and where a folder names no login the CLI holds. */
  readonly activeAccount: string | null;
  /** False when the CLI holds the active login but cannot use it, so falling back to it fails. */
  readonly activeUsable: boolean;
  /** Stored logins that work and can be pinned. */
  readonly selectable: ReadonlyArray<string>;
  readonly broken: ReadonlyArray<DiscoveredAccount>;
  readonly environmentVariable: string | null;
}

/**
 * What the account picker shows for a host. A pin is `signedOut` when the CLI no longer holds it
 * (the server falls back to the active login) and `broken` when held but refused. `warning` shows
 * only while the pin is what requests use: host on, no saved or environment token (saved wins).
 */
export function hostAccountPickerState(input: {
  readonly pin: string | undefined;
  readonly enabled: boolean;
  readonly savedToken: boolean;
  readonly group: Pick<HostAccountGroup, "selectable" | "broken" | "environmentVariable">;
}): {
  readonly pinProblem: "signedOut" | "broken" | null;
  readonly warning: "signedOut" | "broken" | null;
  readonly override: "savedToken" | "environment" | null;
} {
  const { pin, group } = input;
  const override = !input.enabled
    ? null
    : input.savedToken
      ? "savedToken"
      : group.environmentVariable
        ? "environment"
        : null;
  const pinProblem =
    pin === undefined || group.selectable.includes(pin)
      ? null
      : group.broken.some((entry) => entry.account === pin)
        ? "broken"
        : "signedOut";
  return {
    pinProblem,
    warning: input.enabled && override === null ? pinProblem : null,
    override,
  };
}

export function groupHostAccounts(
  accounts: ReadonlyArray<DiscoveredAccount>,
): ReadonlyArray<HostAccountGroup> {
  const hosts = [...new Set(accounts.map((entry) => entry.host))];
  return hosts.map((host) => {
    const entries = accounts.filter((entry) => entry.host === host);
    const stored = entries.filter((entry) => entry.environmentVariable === undefined);
    const selectable = stored.filter((entry) => entry.authenticated);
    // The CLI uses its active login even when it is broken, so the fallback names that one.
    const active = stored.find((entry) => entry.active) ?? selectable[0];
    return {
      host,
      activeAccount: active?.account ?? null,
      activeUsable: active?.authenticated ?? true,
      selectable: selectable.map((entry) => entry.account),
      broken: stored.filter((entry) => !entry.authenticated),
      environmentVariable:
        entries.find((entry) => entry.environmentVariable)?.environmentVariable ?? null,
    };
  });
}

/** A host with no discovered login. Its saved rules stay listed so they can be cleared. */
export function emptyHostAccountGroup(host: string): HostAccountGroup {
  return {
    host,
    activeAccount: null,
    activeUsable: true,
    selectable: [],
    broken: [],
    environmentVariable: null,
  };
}

/** The discovered hosts, then every other host that still has saved rules. */
export function withSavedRuleHosts(
  groups: ReadonlyArray<HostAccountGroup>,
  hosts: HostCredentialSettings["hosts"],
): ReadonlyArray<HostAccountGroup> {
  const saved = Object.entries(hosts)
    .filter(
      ([host, choice]) =>
        !groups.some((group) => group.host === host) &&
        (Object.keys(choice.owners ?? {}).length > 0 ||
          Object.keys(choice.repositories ?? {}).length > 0),
    )
    .map(([host]) => emptyHostAccountGroup(host));
  return [...groups, ...saved];
}

type AccountRules = Readonly<Record<string, string>>;

const hasRules = (rules: AccountRules | undefined): rules is AccountRules =>
  rules !== undefined && Object.keys(rules).length > 0;

export function nextHostAccountChoices(
  current: HostCredentialSettings["hosts"],
  host: string,
  change: {
    readonly enabled?: boolean;
    readonly account?: string | null;
    readonly owners?: AccountRules;
    readonly repositories?: AccountRules;
  },
): HostCredentialSettings["hosts"] {
  const previous = current[host];
  const enabled = change.enabled ?? previous?.enabled ?? true;
  const account = change.account === undefined ? previous?.account : (change.account ?? undefined);
  const owners = change.owners ?? previous?.owners;
  const repositories = change.repositories ?? previous?.repositories;
  const { [host]: _replaced, ...rest } = current;
  if (enabled && account === undefined && !hasRules(owners) && !hasRules(repositories)) {
    return rest;
  }
  return {
    ...rest,
    [host]: {
      enabled,
      ...(account === undefined ? {} : { account }),
      ...(hasRules(owners) ? { owners } : {}),
      ...(hasRules(repositories) ? { repositories } : {}),
    },
  };
}

/** Sets or, with `null`, clears the login for an owner or `owner/name` repository. */
export function nextAccountRules(
  current: AccountRules | undefined,
  key: string,
  account: string | null,
): AccountRules {
  const normalized = key.trim().toLowerCase();
  const { [normalized]: _replaced, ...rest } = current ?? {};
  return account === null ? rest : { ...rest, [normalized]: account };
}

/** A project's `owner/name` on its forge host, for a project on that forge. */
export function projectRepositoryOn(
  kind: SourceControlProviderKind,
  identity: RepositoryIdentity | null | undefined,
): { readonly host: string; readonly repository: string } | null {
  const owner = identity?.owner?.trim().toLowerCase();
  const name = identity?.name?.trim().toLowerCase();
  if (!identity || identity.provider !== kind || !owner || !name) return null;
  return {
    host: sourceControlClients.changeRequestHost(identity, kind),
    repository: `${owner}/${name}`,
  };
}

const sorted = (values: Iterable<string>) =>
  [...values].toSorted((left, right) => left.localeCompare(right));

/** The owners and repositories of the projects on `host` that have no rule yet, sorted. */
export function accountRuleCandidates(
  kind: SourceControlProviderKind,
  host: string,
  identities: ReadonlyArray<RepositoryIdentity | null | undefined>,
  choice: HostCredentialSettings["hosts"][string] | undefined,
): { readonly owners: ReadonlyArray<string>; readonly repositories: ReadonlyArray<string> } {
  const owners = new Set<string>();
  const repositories = new Set<string>();
  for (const identity of identities) {
    const project = projectRepositoryOn(kind, identity);
    if (project?.host !== host) continue;
    const owner = project.repository.split("/")[0]!;
    if (!Object.hasOwn(choice?.owners ?? {}, owner)) owners.add(owner);
    if (!Object.hasOwn(choice?.repositories ?? {}, project.repository)) {
      repositories.add(project.repository);
    }
  }
  return { owners: sorted(owners), repositories: sorted(repositories) };
}

/** The saved rules on a host, owners first, each list sorted. */
export function accountOverrides(
  choice: HostCredentialSettings["hosts"][string] | undefined,
): ReadonlyArray<{
  readonly kind: "owner" | "repository";
  readonly name: string;
  readonly account: string;
}> {
  const entries = (kind: "owner" | "repository", rules: AccountRules | undefined) =>
    sorted(Object.keys(rules ?? {})).map((name) => ({ kind, name, account: rules![name]! }));
  return [...entries("owner", choice?.owners), ...entries("repository", choice?.repositories)];
}

/** The login a new override starts on: the first one that differs from what it reads as now. */
export function newOverrideAccount(
  group: HostAccountGroup,
  choice: HostCredentialSettings["hosts"][string] | undefined,
  kind: "owner" | "repository",
  name: string,
): string | null {
  const current = effectiveHostAccount(group, choice, kind === "owner" ? "" : name);
  return group.selectable.find((account) => account !== current) ?? group.selectable[0] ?? null;
}

/** The login a repository or owner reads as now: its rules, the host's pin, then the CLI's. */
export function effectiveHostAccount(
  group: HostAccountGroup,
  choice: HostCredentialSettings["hosts"][string] | undefined,
  repository: string,
): string | null {
  return (
    hostAccountsFor(choice, repository).find((account) => group.selectable.includes(account)) ??
    group.activeAccount
  );
}
