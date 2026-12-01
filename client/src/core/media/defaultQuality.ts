/** Select the configured quality when available, otherwise clamp the saved index to the available options. */
export function getDefaultQualityIndex(
    qualities: readonly string[],
    preferredQuality: string | null,
    savedIndex: number,
): number {
    const preferredIndex = preferredQuality === null ? -1 : qualities.indexOf(preferredQuality);
    if (preferredIndex >= 0) return preferredIndex;
    return Math.min(Math.max(savedIndex, 0), Math.max(qualities.length - 1, 0));
}
