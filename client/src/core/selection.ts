/** Keep selected IDs that are still present in the currently displayed list. */
export function reconcileSelection<Id>(selected: Set<Id>, visibleIds: ReadonlySet<Id>): Set<Id> {
    const next = new Set([...selected].filter(id => visibleIds.has(id)));
    if (next.size === selected.size) return selected;
    return next;
}
