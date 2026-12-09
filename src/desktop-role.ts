/** Desktop 0.41 decorates each native Thread independently, including rows hidden by the tree. */
export const AGENT_ICON_ATTRIBUTE = "data-codexhost-sidebar-agent-icon";
const ROLE_AVATAR_ATTRIBUTE = "data-codexhost-sidebar-role-avatar";
const ROLE_BADGE_ATTRIBUTE = "data-codexhost-sidebar-role-badge";
const DECORATIONS = `[${AGENT_ICON_ATTRIBUTE}], [${ROLE_BADGE_ATTRIBUTE}]`;

export interface SidebarThreadRole {
  slot: HTMLElement;
  avatar: HTMLElement;
  badge: HTMLElement | null;
  signature: number;
}

const roleMutations: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
  attributeFilter: [
    AGENT_ICON_ATTRIBUTE, ROLE_AVATAR_ATTRIBUTE, ROLE_BADGE_ATTRIBUTE,
    "src", "style", "title", "aria-label",
  ],
};

function readRole(row: HTMLElement, signature: number): SidebarThreadRole | undefined {
  const slot = row.querySelector<HTMLElement>(`[${AGENT_ICON_ATTRIBUTE}]`);
  const avatar = slot?.querySelector<HTMLElement>(`:scope > [${ROLE_AVATAR_ATTRIBUTE}]`);
  if (!slot || !avatar) return undefined;
  const sibling = slot.nextElementSibling;
  const badge = sibling?.hasAttribute(ROLE_BADGE_ATTRIBUTE) ? sibling as HTMLElement : null;
  return { slot, avatar, badge, signature };
}

function containsDecoration(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  return element.matches(DECORATIONS) || element.querySelector(DECORATIONS) !== null;
}

/** Desktop's observeRows reports row identities. Watch decorations on the sources of drawn rows. */
export function observeDesktopRoles(
  Observer: typeof MutationObserver | undefined,
  schedule: () => void,
) {
  let sources = new Map<Element, SidebarThreadRole | undefined>();
  let revision = 0;

  function invalidate(records: MutationRecord[]): boolean {
    let changed = false;
    for (const record of records) {
      const target = record.target.nodeType === 1
        ? record.target as Element
        : record.target.parentElement;
      if (!target) continue;
      if (
        !target.closest(DECORATIONS) &&
        record.attributeName !== AGENT_ICON_ATTRIBUTE &&
        record.attributeName !== ROLE_BADGE_ATTRIBUTE &&
        ![...record.addedNodes, ...record.removedNodes].some(containsDecoration)
      ) continue;
      for (let row: Element | null = target; row; row = row.parentElement) {
        if (sources.delete(row)) {
          changed = true;
          break;
        }
      }
    }
    return changed;
  }

  const observer = Observer
    ? new Observer((records) => {
        if (invalidate(records)) schedule();
      })
    : null;

  return {
    beginRead() {
      // A synchronous host notification can start a pass before mutation callbacks run.
      if (observer) invalidate(observer.takeRecords());
      observer?.disconnect();
      const previous = sources;
      sources = new Map();
      return (rows: readonly HTMLElement[] | undefined): SidebarThreadRole | undefined => {
        for (const row of rows ?? []) {
          if (!sources.has(row)) {
            observer?.observe(row, roleMutations);
            const role = observer && previous.has(row) ? previous.get(row) : readRole(row, ++revision);
            sources.set(row, role);
          }
          const role = sources.get(row);
          if (role) return role;
        }
        return undefined;
      };
    },
    disconnect() {
      observer?.disconnect();
      sources.clear();
    },
  };
}
