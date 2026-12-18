/** A file-selection dialog can request whole-record deletion only while its selection is still complete. */
export function assertRecordedVideoFiles(
    files: ReadonlyArray<{ id: number }> | undefined,
    expectedIds: readonly number[] | undefined,
): void {
    if (expectedIds === undefined) return;
    const expected = new Set(expectedIds);
    const actual = files ?? [];
    if (actual.length !== expected.size || !actual.every(file => expected.has(file.id))) {
        throw new Error('RecordedFilesChanged');
    }
}
